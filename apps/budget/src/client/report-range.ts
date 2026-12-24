import { addDays, periodFor } from "../engine-calendar";

export const presets = {
  month: "This month",
  lastMonth: "Last month",
  quarter: "This quarter",
  year: "This year",
};

export type ReportDates = { start: string; end: string };
export type ReportRange = keyof typeof presets | ReportDates;

// Report endpoints are inclusive. Calendar presets follow the household clock,
// independent of the budget schedule or the period selected on another tab.
export function reportDates(
  today: string,
  selection: ReportRange,
): ReportDates {
  if (typeof selection !== "string") return selection;
  const month = today.slice(0, 7) + "-01";
  const period = periodFor(
    {
      anchor: today.slice(0, 4) + "-01-01",
      unit: "month",
      interval: selection === "year" ? 12 : selection === "quarter" ? 3 : 1,
    },
    selection === "lastMonth" ? addDays(month, -1) : today,
  );
  return { start: period.start, end: addDays(period.end, -1) };
}

// Balances and projections need a single observation day within the range.
export function reportDay(today: string, { start, end }: ReportDates) {
  return today < start ? start : today > end ? end : today;
}
