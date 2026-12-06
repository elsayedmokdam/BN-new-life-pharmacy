import mongoose from "mongoose";
import {
  ForecastAlertLevelEnum,
  ForecastDataQualityEnum,
} from "../../common/enum/index.js";

const stockForecastSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
      immutable: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
      immutable: true,
    },

    // Snapshot of sellable & incoming inventory (base units)
    availableSellableStock: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    confirmedIncomingStock: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    isStripBased: { type: Boolean, default: false },
    stripsPerPackSnapshot: {
      type: Number,
      default: 1,
      min: 1,
      validate: Number.isInteger,
    },

    // Demand & Forecasting metrics (base units)
    analysisPeriodDays: {
      type: Number,
      default: 90,
      min: 14,
      max: 365,
      validate: Number.isInteger,
    },
    observationAgeDays: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    activeSaleDays: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    rawNetSoldQty: { type: Number, default: 0, min: 0 },
    adjustedNetSoldQty: { type: Number, default: 0, min: 0 },
    outliersCappedCount: { type: Number, default: 0, min: 0 },
    avgDailySales: { type: Number, default: 0, min: 0 },
    avgMonthlySales: { type: Number, default: 0, min: 0 },
    forecastedDailyDemand: { type: Number, default: 0, min: 0 },
    bucketRates: {
      type: new mongoose.Schema(
        {
          recentDaily: { type: Number, default: 0 },
          middleDaily: { type: Number, default: 0 },
          oldestDaily: { type: Number, default: 0 },
          weights: { type: [Number], default: [0.5, 0.3, 0.2] },
        },
        { _id: false },
      ),
      default: () => ({}),
    },

    // Stockout prediction
    predictedDaysRemaining: { type: Number, default: null },
    /** Urgency sort rank: out_of_stock=0, critical=1, warning=2, approaching_low=3, normal=4, no_demand=5, insufficient_data=6 */
    urgencyRank: { type: Number, default: 4, index: true },
    predictedStockoutDate: { type: Date, default: null },
    dataQuality: {
      type: String,
      enum: Object.values(ForecastDataQualityEnum),
      default: ForecastDataQualityEnum.INSUFFICIENT_DATA,
      required: true,
    },
    alertLevel: {
      type: String,
      enum: Object.values(ForecastAlertLevelEnum),
      default: ForecastAlertLevelEnum.NORMAL,
      required: true,
    },
    alertsEnabled: { type: Boolean, default: true },

    // Reorder recommendation (never auto-orders!)
    reorderPointUnits: { type: Number, default: 0, min: 0 },
    safetyStockUnits: { type: Number, default: 0, min: 0 },
    targetStockUnits: { type: Number, default: 0, min: 0 },
    suggestedReorderUnits: { type: Number, default: 0, min: 0 },
    suggestedReorderPacks: { type: Number, default: 0, min: 0 },
    effectiveLeadTimeDays: { type: Number, default: 7, min: 0 },
    leadTimeApproximate: { type: Boolean, default: true },
    safetyStockDays: { type: Number, default: 7, min: 0 },
    desiredCoverageDays: { type: Number, default: 30, min: 1 },

    // Notification transition tracking & stale-record recovery
    lastNotifiedAlertLevel: {
      type: String,
      enum: [...Object.values(ForecastAlertLevelEnum), null],
      default: null,
    },
    lastNotifiedAt: { type: Date, default: null },
    calculatedAt: { type: Date, default: Date.now, required: true },
    stale: { type: Boolean, default: false },
    lastError: { type: String, default: null, maxlength: 500 },
  },
  {
    collection: "stock_forecasts",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

stockForecastSchema.index(
  { ownerId: 1, branchId: 1, medicineId: 1 },
  { unique: true },
);
stockForecastSchema.index({
  ownerId: 1,
  alertLevel: 1,
  urgencyRank: 1,
  predictedDaysRemaining: 1,
});
stockForecastSchema.index({
  ownerId: 1,
  branchId: 1,
  alertLevel: 1,
  urgencyRank: 1,
  predictedDaysRemaining: 1,
});
stockForecastSchema.index({ ownerId: 1, dataQuality: 1 });
stockForecastSchema.index({ stale: 1, calculatedAt: 1 });

export const StockForecastModel =
  mongoose.models.stock_forecasts ||
  mongoose.model("stock_forecasts", stockForecastSchema);
