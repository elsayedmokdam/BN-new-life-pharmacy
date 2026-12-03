import { DateTime } from "luxon";
import { BUSINESS_TIMEZONE, WEEK_START_DAY } from "../../config.js";
import { BadRequestException } from "../exceptions/index.js";

const zone = BUSINESS_TIMEZONE;

export const nowInZone = () => DateTime.now().setZone(zone);

/** "2026-11-19" + optional "14:30" (business timezone) -> JS Date (UTC instant). */
export const combineDateTime = (date, time = "00:00") => {
  const dt = DateTime.fromISO(`${date}T${time.length === 5 ? time : "00:00"}`, {
    zone,
  });
  if (!dt.isValid)
    throw BadRequestException({ message: "Invalid transaction date/time" });
  return dt.toJSDate();
};

/** Date -> { date: "YYYY-MM-DD", time: "HH:mm" } in the business timezone. */
export const splitDateTime = (d) => {
  const dt = DateTime.fromJSDate(new Date(d), { zone });
  return { date: dt.toFormat("yyyy-MM-dd"), time: dt.toFormat("HH:mm") };
};

const startOfDay = (dt) => dt.startOf("day");
const endOfDay = (dt) => dt.endOf("day");

const startOfWeek = (dt) => {
  // luxon weekday: 1=Mon..7=Sun ; WEEK_START_DAY: 0=Sun..6=Sat
  const jsDay = dt.weekday % 7; // Sun=0
  const diff = (jsDay - WEEK_START_DAY + 7) % 7;
  return dt.minus({ days: diff }).startOf("day");
};

/**
 * Resolves a dashboard/report period to an inclusive [from, to] range of instants,
 * using the business timezone for the day boundaries.
 */
export const resolvePeriod = ({ period, from, to } = {}) => {
  const now = nowInZone();
  let start;
  let end;
  switch (period) {
    case "today":
      start = startOfDay(now);
      end = endOfDay(now);
      break;
    case "yesterday":
      start = startOfDay(now.minus({ days: 1 }));
      end = endOfDay(now.minus({ days: 1 }));
      break;
    case "this_week":
      start = startOfWeek(now);
      end = endOfDay(start.plus({ days: 6 }));
      break;
    case "this_month":
      start = now.startOf("month");
      end = now.endOf("month");
      break;
    case "last_month":
      start = now.minus({ months: 1 }).startOf("month");
      end = now.minus({ months: 1 }).endOf("month");
      break;
    case "custom": {
      const f = DateTime.fromISO(from ?? "", { zone });
      const t = DateTime.fromISO(to ?? "", { zone });
      if (!f.isValid || !t.isValid)
        throw BadRequestException({ message: "Invalid date range" });
      if (f > t)
        throw BadRequestException({
          message: "Start date must be before end date",
        });
      start = startOfDay(f);
      end = endOfDay(t);
      break;
    }
    case "all":
      return {
        period: "all",
        from: null,
        to: null,
        fromDate: null,
        toDate: null,
      };
    default:
      start = now.startOf("month");
      end = now.endOf("month");
      period = "this_month";
  }
  return {
    period,
    from: start.toFormat("yyyy-MM-dd"),
    to: end.toFormat("yyyy-MM-dd"),
    fromDate: start.toJSDate(),
    toDate: end.toJSDate(),
  };
};

export const dayRange = (date) =>
  resolvePeriod({ period: "custom", from: date, to: date });

export const monthRange = (month) => {
  const start = DateTime.fromFormat(month ?? "", "yyyy-MM", { zone });
  if (!start.isValid)
    throw BadRequestException({ message: "Invalid month (expected YYYY-MM)" });
  return resolvePeriod({
    period: "custom",
    from: start.toFormat("yyyy-MM-dd"),
    to: start.endOf("month").toFormat("yyyy-MM-dd"),
  });
};

/** Mongo date-to-string expression in the business timezone. */
export const dayKeyExpr = (field = "$transactionDate") => ({
  $dateToString: { format: "%Y-%m-%d", date: field, timezone: zone },
});
export const monthKeyExpr = (field = "$transactionDate") => ({
  $dateToString: { format: "%Y-%m", date: field, timezone: zone },
});
