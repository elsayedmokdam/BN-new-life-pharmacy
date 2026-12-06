// Pure, deterministic inventory demand forecasting, coverage, alert-transition,
// and reorder recommendation calculations (zero DB I/O).
import { DateTime } from "luxon";
import {
  ForecastAlertLevelEnum,
  ForecastDataQualityEnum,
  StockStatusEnum,
} from "../../common/enum/index.js";
import { BUSINESS_TIMEZONE } from "../../config.js";

export const DEFAULT_FORECASTING_CONFIG = Object.freeze({
  analysisPeriodDays: 90,
  approachingLowDays: 30,
  warningDays: 14,
  criticalDays: 6,
  /** Recent 30d = 50%, Middle 30d = 30%, Oldest 30d = 20% */
  weights: [0.5, 0.3, 0.2],
  minObservationDays: 14,
  minActiveSaleDays: 3,
  defaultLeadTimeDays: null,
  fallbackLeadTimeDays: 7,
  defaultSafetyStockDays: 7,
  defaultReorderCoverageDays: 30,
});

const ALERTING_LEVELS = new Set([
  ForecastAlertLevelEnum.APPROACHING_LOW,
  ForecastAlertLevelEnum.WARNING,
  ForecastAlertLevelEnum.CRITICAL,
  ForecastAlertLevelEnum.OUT_OF_STOCK,
]);

const round2 = (n) => Math.round(n * 100) / 100;
const round1 = (n) => Math.round(n * 10) / 10;

export const normalizeForecastConfig = (
  tenantForecasting = {},
  medicineForecasting = {},
) => {
  const tf = tenantForecasting || {};
  const mf = medicineForecasting || {};

  const analysisPeriodDays = Math.min(
    180,
    Math.max(
      30,
      Math.trunc(
        mf.analysisPeriodDays ??
          tf.analysisPeriodDays ??
          DEFAULT_FORECASTING_CONFIG.analysisPeriodDays,
      ),
    ),
  );

  const criticalDays = Math.max(
    1,
    Math.trunc(tf.criticalDays ?? DEFAULT_FORECASTING_CONFIG.criticalDays),
  );
  const warningDays = Math.max(
    criticalDays + 1,
    Math.trunc(tf.warningDays ?? DEFAULT_FORECASTING_CONFIG.warningDays),
  );
  const approachingLowDays = Math.max(
    warningDays + 1,
    Math.trunc(
      tf.approachingLowDays ?? DEFAULT_FORECASTING_CONFIG.approachingLowDays,
    ),
  );

  const rawWeights =
    Array.isArray(tf.weights) &&
    tf.weights.length === 3 &&
    tf.weights.every((w) => typeof w === "number" && w >= 0) &&
    tf.weights.reduce((a, b) => a + b, 0) > 0
      ? tf.weights
      : DEFAULT_FORECASTING_CONFIG.weights;
  const weightSum = rawWeights.reduce((a, b) => a + b, 0);
  const weights = rawWeights.map((w) => w / weightSum);

  const explicitLeadTime =
    mf.leadTimeDays !== undefined && mf.leadTimeDays !== null
      ? Math.max(0, Math.trunc(mf.leadTimeDays))
      : tf.defaultLeadTimeDays !== undefined && tf.defaultLeadTimeDays !== null
        ? Math.max(0, Math.trunc(tf.defaultLeadTimeDays))
        : null;

  const safetyStockDays = Math.max(
    0,
    Math.trunc(
      mf.safetyStockDays ??
        tf.defaultSafetyStockDays ??
        DEFAULT_FORECASTING_CONFIG.defaultSafetyStockDays,
    ),
  );

  const desiredCoverageDays = Math.max(
    1,
    Math.trunc(
      mf.desiredCoverageDays ??
        tf.defaultReorderCoverageDays ??
        DEFAULT_FORECASTING_CONFIG.defaultReorderCoverageDays,
    ),
  );

  const alertsEnabled =
    mf.alertsEnabled !== undefined ? Boolean(mf.alertsEnabled) : true;

  return {
    analysisPeriodDays,
    approachingLowDays,
    warningDays,
    criticalDays,
    weights,
    minObservationDays: DEFAULT_FORECASTING_CONFIG.minObservationDays,
    minActiveSaleDays: DEFAULT_FORECASTING_CONFIG.minActiveSaleDays,
    explicitLeadTimeDays: explicitLeadTime,
    effectiveLeadTimeDays:
      explicitLeadTime ?? DEFAULT_FORECASTING_CONFIG.fallbackLeadTimeDays,
    leadTimeApproximate: explicitLeadTime === null,
    safetyStockDays,
    desiredCoverageDays,
    alertsEnabled,
  };
};

/**
 * Maps predictive alert level to legacy `StockStatusEnum` so POS, availability,
 * and existing inventory badges share one consistent source of truth.
 */
export const alertLevelToStockStatus = (alertLevel, availableSellableStock) => {
  if (
    availableSellableStock <= 0 ||
    alertLevel === ForecastAlertLevelEnum.OUT_OF_STOCK
  ) {
    return StockStatusEnum.OUT_OF_STOCK;
  }
  if (
    alertLevel === ForecastAlertLevelEnum.CRITICAL ||
    alertLevel === ForecastAlertLevelEnum.WARNING ||
    alertLevel === ForecastAlertLevelEnum.APPROACHING_LOW
  ) {
    return StockStatusEnum.LOW_STOCK;
  }
  return StockStatusEnum.IN_STOCK;
};

/**
 * Winsorizes extreme single-day sales spikes (e.g., one-time institutional bulk
 * purchases) when sufficient active-sale days exist, preventing distorted forecasts.
 */
export const winsorizeDailySales = (dailySeries) => {
  const positiveValues = dailySeries
    .filter((d) => d.netQty > 0)
    .map((d) => d.netQty)
    .sort((a, b) => a - b);

  if (positiveValues.length < 5) {
    return {
      series: dailySeries.map((d) => ({ ...d, adjustedQty: d.netQty, capped: false })),
      outliersCappedCount: 0,
      outlierCapThreshold: null,
    };
  }

  const mid = Math.floor(positiveValues.length / 2);
  const median =
    positiveValues.length % 2 === 0
      ? (positiveValues[mid - 1] + positiveValues[mid]) / 2
      : positiveValues[mid];
  const mean =
    positiveValues.reduce((acc, v) => acc + v, 0) / positiveValues.length;
  const variance =
    positiveValues.reduce((acc, v) => acc + (v - mean) ** 2, 0) /
    positiveValues.length;
  const stdDev = Math.sqrt(variance);

  const capThreshold = Math.max(
    1,
    Math.ceil(Math.max(median * 4, mean + 3 * stdDev)),
  );

  let outliersCappedCount = 0;
  const series = dailySeries.map((d) => {
    if (d.netQty > capThreshold) {
      outliersCappedCount += 1;
      return { ...d, adjustedQty: capThreshold, capped: true };
    }
    return { ...d, adjustedQty: d.netQty, capped: false };
  });

  return { series, outliersCappedCount, outlierCapThreshold: capThreshold };
};

/**
 * Core medicine-branch inventory forecast calculator (pure function).
 *
 * @param {object} params
 * @param {number} params.availableSellableStock - Non-expired active batch units (base units)
 * @param {number} [params.confirmedIncomingStock=0] - Approved incoming transfer units ONLY (base units)
 * @param {Map<string, number>|Record<string, number>} [params.dailyNetSalesByKey] - YYYY-MM-DD -> net sold base units
 * @param {Date|string|null} [params.firstObservedAt] - Earliest stock/movement/sale timestamp
 * @param {boolean} [params.isStripBased=false]
 * @param {number} [params.stripsPerPack=1]
 * @param {object} [params.tenantForecasting]
 * @param {object} [params.medicineForecasting]
 * @param {string} [params.timezone]
 * @param {Date} [params.now]
 */
export const computeMedicineForecast = ({
  availableSellableStock = 0,
  confirmedIncomingStock = 0,
  dailyNetSalesByKey = new Map(),
  firstObservedAt = null,
  isStripBased = false,
  stripsPerPack = 1,
  tenantForecasting = {},
  medicineForecasting = {},
  timezone = BUSINESS_TIMEZONE,
  now = new Date(),
}) => {
  const tz = timezone || BUSINESS_TIMEZONE;
  const cfg = normalizeForecastConfig(tenantForecasting, medicineForecasting);
  const safeStock = Math.max(0, Math.trunc(Number(availableSellableStock) || 0));
  const safeIncoming = Math.max(0, Math.trunc(Number(confirmedIncomingStock) || 0));
  const safeStripsPerPack = isStripBased ? Math.max(2, Math.trunc(stripsPerPack) || 2) : 1;

  const salesMap =
    dailyNetSalesByKey instanceof Map
      ? dailyNetSalesByKey
      : new Map(Object.entries(dailyNetSalesByKey || {}));

  const todayLocal = DateTime.fromJSDate(new Date(now), { zone: tz }).startOf("day");

  // Build complete calendar day series [oldest .. today], including 0-sale days
  const dailySeries = [];
  for (let offset = cfg.analysisPeriodDays - 1; offset >= 0; offset -= 1) {
    const dt = todayLocal.minus({ days: offset });
    const dayKey = dt.toISODate();
    const rawQty = Math.max(0, Number(salesMap.get(dayKey) ?? 0));
    dailySeries.push({ dayKey, offsetFromToday: offset, netQty: rawQty });
  }

  const activeSaleDays = dailySeries.filter((d) => d.netQty > 0).length;
  const rawNetSoldQty = dailySeries.reduce((acc, d) => acc + d.netQty, 0);

  // Determine observation age in calendar days
  let observationAgeDays = 0;
  if (firstObservedAt) {
    const obsDay = DateTime.fromJSDate(new Date(firstObservedAt), {
      zone: tz,
    }).startOf("day");
    observationAgeDays = Math.max(
      0,
      Math.floor(todayLocal.diff(obsDay, "days").days) + 1,
    );
  } else if (activeSaleDays > 0) {
    const earliestSale = dailySeries.find((d) => d.netQty > 0);
    observationAgeDays = earliestSale ? earliestSale.offsetFromToday + 1 : 0;
  }

  // Outlier protection
  const { series: adjustedSeries, outliersCappedCount, outlierCapThreshold } =
    winsorizeDailySales(dailySeries);
  const adjustedNetSoldQty = adjustedSeries.reduce(
    (acc, d) => acc + d.adjustedQty,
    0,
  );

  // Simple averages over full analysis period (includes zero-sale days in denominator)
  const rawAvgDaily = rawNetSoldQty / cfg.analysisPeriodDays;
  const avgDailySales = round2(rawAvgDaily);
  const avgMonthlySales = round2(rawAvgDaily * 30);

  // Partition analysis period into 3 buckets: Recent, Middle, Oldest
  const baseBucketLen = Math.floor(cfg.analysisPeriodDays / 3);
  const remainder = cfg.analysisPeriodDays - baseBucketLen * 3;
  const bucketLengths = [
    baseBucketLen + (remainder > 0 ? 1 : 0),
    baseBucketLen + (remainder > 1 ? 1 : 0),
    baseBucketLen,
  ];
  const bucketStarts = [0, bucketLengths[0], bucketLengths[0] + bucketLengths[1]];
  const bucketTotals = [0, 0, 0];

  for (const d of adjustedSeries) {
    if (d.offsetFromToday < bucketStarts[1]) {
      bucketTotals[0] += d.adjustedQty;
    } else if (d.offsetFromToday < bucketStarts[2]) {
      bucketTotals[1] += d.adjustedQty;
    } else {
      bucketTotals[2] += d.adjustedQty;
    }
  }

  // Weight active observation buckets (prevents diluting newly stocked medicines with pre-existence days)
  const effectiveAge =
    observationAgeDays > 0
      ? Math.min(cfg.analysisPeriodDays, observationAgeDays)
      : cfg.analysisPeriodDays;

  const bucketDailyRates = [0, 0, 0];
  let weightedSum = 0;
  let activeWeightSum = 0;

  for (let i = 0; i < 3; i += 1) {
    const effectiveBucketDays = Math.max(
      0,
      Math.min(bucketLengths[i], effectiveAge - bucketStarts[i]),
    );
    if (effectiveBucketDays > 0) {
      const rate = bucketTotals[i] / effectiveBucketDays;
      bucketDailyRates[i] = round2(rate);
      weightedSum += cfg.weights[i] * rate;
      activeWeightSum += cfg.weights[i];
    }
  }

  const rawForecastedDaily = activeWeightSum > 0 ? weightedSum / activeWeightSum : 0;
  const forecastedDailyDemand = round2(rawForecastedDaily);

  // Data quality classification
  let dataQuality;
  if (
    observationAgeDays < cfg.minObservationDays &&
    activeSaleDays < cfg.minActiveSaleDays
  ) {
    dataQuality = ForecastDataQualityEnum.INSUFFICIENT_DATA;
  } else if (rawForecastedDaily <= 0) {
    dataQuality = ForecastDataQualityEnum.NO_DEMAND;
  } else {
    dataQuality = ForecastDataQualityEnum.SUFFICIENT;
  }

  // Alert level, remaining coverage days, stockout date, and urgency sort rank
  let alertLevel;
  let predictedDaysRemaining = null;
  let predictedStockoutDate = null;
  let urgencyRank;

  if (safeStock === 0) {
    // Actual zero sellable stock ALWAYS triggers out_of_stock regardless of sales history!
    alertLevel = ForecastAlertLevelEnum.OUT_OF_STOCK;
    predictedDaysRemaining = 0;
    predictedStockoutDate = todayLocal.toJSDate();
    urgencyRank = 0;
  } else if (dataQuality === ForecastDataQualityEnum.INSUFFICIENT_DATA) {
    alertLevel = ForecastAlertLevelEnum.NORMAL;
    urgencyRank = 6;
  } else if (dataQuality === ForecastDataQualityEnum.NO_DEMAND) {
    alertLevel = ForecastAlertLevelEnum.NORMAL;
    urgencyRank = 5;
  } else {
    const exactDays = safeStock / rawForecastedDaily;
    predictedDaysRemaining = round1(exactDays);
    const wholeDays = Math.min(3650, Math.floor(exactDays));
    predictedStockoutDate = todayLocal.plus({ days: wholeDays }).toJSDate();

    if (exactDays <= cfg.criticalDays) {
      alertLevel = ForecastAlertLevelEnum.CRITICAL;
      urgencyRank = 1;
    } else if (exactDays <= cfg.warningDays) {
      alertLevel = ForecastAlertLevelEnum.WARNING;
      urgencyRank = 2;
    } else if (exactDays <= cfg.approachingLowDays) {
      alertLevel = ForecastAlertLevelEnum.APPROACHING_LOW;
      urgencyRank = 3;
    } else {
      alertLevel = ForecastAlertLevelEnum.NORMAL;
      urgencyRank = 4;
    }
  }

  // Reorder recommendation (never auto-orders)
  let safetyStockUnits = 0;
  let reorderPointUnits = 0;
  let targetStockUnits = 0;
  let suggestedReorderUnits = 0;
  let suggestedReorderPacks = 0;

  if (
    dataQuality === ForecastDataQualityEnum.SUFFICIENT &&
    rawForecastedDaily > 0
  ) {
    safetyStockUnits = Math.ceil(rawForecastedDaily * cfg.safetyStockDays);
    reorderPointUnits =
      Math.ceil(rawForecastedDaily * cfg.effectiveLeadTimeDays) +
      safetyStockUnits;
    targetStockUnits =
      Math.ceil(
        rawForecastedDaily *
          (cfg.effectiveLeadTimeDays + cfg.desiredCoverageDays),
      ) + safetyStockUnits;
    suggestedReorderUnits = Math.max(
      0,
      targetStockUnits - (safeStock + safeIncoming),
    );
    suggestedReorderPacks =
      suggestedReorderUnits > 0
        ? Math.ceil(suggestedReorderUnits / safeStripsPerPack)
        : 0;
  }

  return {
    availableSellableStock: safeStock,
    confirmedIncomingStock: safeIncoming,
    isStripBased: Boolean(isStripBased),
    stripsPerPackSnapshot: safeStripsPerPack,
    analysisPeriodDays: cfg.analysisPeriodDays,
    observationAgeDays,
    activeSaleDays,
    rawNetSoldQty,
    adjustedNetSoldQty,
    outliersCappedCount,
    outlierCapThreshold,
    avgDailySales,
    avgMonthlySales,
    forecastedDailyDemand,
    bucketRates: {
      recentDaily: bucketDailyRates[0],
      middleDaily: bucketDailyRates[1],
      oldestDaily: bucketDailyRates[2],
      weights: cfg.weights,
    },
    predictedDaysRemaining,
    predictedStockoutDate,
    urgencyRank,
    dataQuality,
    alertLevel,
    stockStatus: alertLevelToStockStatus(alertLevel, safeStock),
    alertsEnabled: cfg.alertsEnabled,
    reorderPointUnits,
    safetyStockUnits,
    targetStockUnits,
    suggestedReorderUnits,
    suggestedReorderPacks,
    effectiveLeadTimeDays: cfg.effectiveLeadTimeDays,
    leadTimeApproximate: cfg.leadTimeApproximate,
    safetyStockDays: cfg.safetyStockDays,
    desiredCoverageDays: cfg.desiredCoverageDays,
    dailySeries: adjustedSeries,
  };
};

/**
 * Pure state-transition evaluator preventing duplicate notifications during
 * repeated recalculations while notifying again after recovery -> relapse.
 */
export const evaluateAlertTransition = ({
  prevNotifiedAlertLevel = null,
  newAlertLevel,
  alertsEnabled = true,
}) => {
  if (!alertsEnabled) {
    return {
      shouldNotify: false,
      shouldResolve: Boolean(prevNotifiedAlertLevel),
      severity: "info",
      nextLastNotifiedAlertLevel: null,
    };
  }

  if (!ALERTING_LEVELS.has(newAlertLevel)) {
    return {
      shouldNotify: false,
      shouldResolve: Boolean(prevNotifiedAlertLevel),
      severity: "info",
      nextLastNotifiedAlertLevel: null,
    };
  }

  if (newAlertLevel === prevNotifiedAlertLevel) {
    return {
      shouldNotify: false,
      shouldResolve: false,
      severity: "info",
      nextLastNotifiedAlertLevel: prevNotifiedAlertLevel,
    };
  }

  const severity =
    newAlertLevel === ForecastAlertLevelEnum.OUT_OF_STOCK ||
    newAlertLevel === ForecastAlertLevelEnum.CRITICAL
      ? "critical"
      : newAlertLevel === ForecastAlertLevelEnum.WARNING
        ? "warning"
        : "info";

  return {
    shouldNotify: true,
    shouldResolve: false,
    severity,
    nextLastNotifiedAlertLevel: newAlertLevel,
  };
};
