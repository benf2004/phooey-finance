import type { Data, Period, Schedule } from "./model";

// All stored days are local calendar dates. Use UTC only as a day counter so a
// daylight saving transition cannot change the length of a period.
const DAY_MS = 86_400_000;

function timestamp(day: string): number {
  const ms = Date.parse(day + "T00:00:00Z");
  if (day.length !== 10 || !Number.isFinite(ms) || dateString(ms) !== day)
    throw new RangeError("Expected a valid YYYY-MM-DD date");
  return ms;
}

function dateString(ms: number): string {
  const day = new Date(ms).toISOString();
  if (day.length !== 24) throw new RangeError("Date outside calendar range");
  return day.slice(0, 10);
}

export function dateInZone(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return [get("year").padStart(4, "0"), get("month"), get("day")].join("-");
}

export function addDays(day: string, count: number): string {
  if (!Number.isSafeInteger(count)) throw new RangeError("Expected whole days");
  return dateString(timestamp(day) + count * DAY_MS);
}

export function daysBetween(start: string, end: string): number {
  return (timestamp(end) - timestamp(start)) / DAY_MS;
}

function monthNumber(day: string): number {
  return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
}

function dateInMonth(month: number, anchorDay: number): string {
  const date = new Date(0);
  date.setUTCFullYear(0, month + 1, 0);
  date.setUTCDate(Math.min(anchorDay, date.getUTCDate()));
  return dateString(date.getTime());
}

// Month steps use the original anchor even after a short month. For a
// half-month step, alternate between the two dates 15 days apart.
function shiftHalfMonth(start: string, count: number): string {
  const d = Number(start.slice(8));
  const slot = count + Number(d > 15);
  const offset = Math.floor(slot / 2);
  const first = d > 15 ? d - 15 : d;
  return dateInMonth(
    monthNumber(start) + offset,
    first + 15 * (slot - offset * 2),
  );
}

export function validateSchedule(schedule: Schedule): boolean {
  if (
    !schedule ||
    !Number.isSafeInteger(schedule.interval) ||
    schedule.interval < 1 ||
    !["day", "week", "month", "year", "twice-monthly"].includes(schedule.unit)
  )
    return false;
  try {
    timestamp(schedule.anchor);
    occurrenceDate(schedule, 1);
    return true;
  } catch {
    return false;
  }
}

export function occurrenceDate(schedule: Schedule, index: number): string {
  const { anchor, unit, interval } = schedule;
  const step = index * interval;
  if (unit === "day" || unit === "week")
    return addDays(anchor, step * (unit === "week" ? 7 : 1));
  if (unit === "twice-monthly") return shiftHalfMonth(anchor, step);
  return dateInMonth(
    monthNumber(anchor) + step * (unit === "year" ? 12 : 1),
    Number(anchor.slice(8)),
  );
}

// Index the last occurrence on or before a day without replaying each one.
function indexOnDay(schedule: Schedule, day: string): number {
  const { anchor, interval, unit } = schedule;
  const span = daysBetween(anchor, day);
  if (unit === "day" || unit === "week")
    return Math.floor(span / (interval * (unit === "week" ? 7 : 1)));
  const months = monthNumber(day) - monthNumber(anchor);
  let index =
    unit === "twice-monthly"
      ? Math.floor(
          (months * 2 - Number(Number(anchor.slice(8)) > 15) + 1) / interval,
        )
      : Math.floor(months / (interval * (unit === "year" ? 12 : 1)));
  // At most two candidate boundaries fall in this calendar month.
  while (occurrenceDate(schedule, index) > day) index--;
  return index;
}

function indexAtOrAfter(schedule: Schedule, day: string): number {
  if (day <= schedule.anchor) return 0;
  const i = indexOnDay(schedule, day);
  return occurrenceDate(schedule, i) === day ? i : i + 1;
}

export function occurrences(
  schedule: Schedule,
  { start, end }: Period,
): number {
  if (!validateSchedule(schedule) || end < start)
    throw new RangeError("Invalid recurrence");
  return indexAtOrAfter(schedule, end) - indexAtOrAfter(schedule, start);
}

export function periodFor(schedule: Schedule, day: string): Period {
  if (!validateSchedule(schedule))
    throw new RangeError("Invalid budget schedule");
  const index = indexOnDay(schedule, day);
  return {
    start: occurrenceDate(schedule, index),
    end: occurrenceDate(schedule, index + 1),
  };
}

// Changes take effect on an explicit anchor. An old period can never
// overlap a later schedule, even when a custom period spans a month.
export function periodAt(data: Pick<Data, "settings">, day: string): Period {
  let current: Schedule | undefined, next: Schedule | undefined;
  for (const schedule of [
    ...(data.settings.history ?? []),
    data.settings.schedule,
  ]) {
    if (schedule.anchor <= day) {
      if (!current || schedule.anchor >= current.anchor) current = schedule;
    } else if (!next || schedule.anchor < next.anchor) next = schedule;
  }
  const period = periodFor(current ?? next!, day);
  if (next && next.anchor < period.end) period.end = next.anchor;
  return period;
}

// Distinct household periods from a bill's first installment through the
// due date. Count complete runs algebraically, including a change of calendar.
export function periodCount(
  data: Pick<Data, "settings">,
  first: string,
  last: string,
): number {
  if (first > last) return 0;
  const schedules = [
    ...(data.settings.history ?? []),
    data.settings.schedule,
  ].sort((a, b) => a.anchor.localeCompare(b.anchor));
  let start = first;
  let count = 0;
  for (let i = 0; i < schedules.length; i++) {
    const s = schedules[i];
    const next = schedules[i + 1];
    if (next && next.anchor <= first) continue;
    const end = next && next.anchor <= last ? addDays(next.anchor, -1) : last;
    if (start <= end) {
      if (!validateSchedule(s)) throw new RangeError("Invalid budget schedule");
      count += 1 + indexOnDay(s, end) - indexOnDay(s, start);
    }
    if (end === last) break;
    start = next.anchor;
  }
  return count;
}
