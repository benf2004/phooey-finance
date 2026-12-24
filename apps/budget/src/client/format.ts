import { budgetPortion } from "../transfers";
import { statementPayee } from "../server/categorization";
import { parseMoney, amountInput } from "../../../../packages/shared/money";

import { addDays } from "../engine-calendar";
import type {
  Account,
  Category,
  Data,
  Period,
  Schedule,
  Transaction,
} from "../model";

import { parseCurrency, currencyDigits } from "../currency";
export { inputFor } from "../currency";
export function amountFor(input: string, currency: string, allowZero = false) {
  const v = parseCurrency(input, currency);
  if (v < 0 || (!v && !allowZero)) throw Error("Enter a positive amount.");
  return v;
}
export const asInput = amountInput;
let locale = "en-US",
  display: "code" | "symbol" = "symbol";
export function configureFormat(language: string, style: string) {
  locale = language || "en-US";
  display = style === "code" ? "code" : "symbol";
  currencies.clear();
  ledgerDates = dateFormats(language || "en-GB");
}
const currencies = new Map<string, Intl.NumberFormat>();
export function money(value: number | null, currency: string) {
  if (value === null) return "—";
  const formatter =
    currencies.get(currency) ??
    new Intl.NumberFormat(locale, {
      currencyDisplay: display,
      style: "currency",
      currency,
      minimumFractionDigits: currencyDigits(currency),
      maximumFractionDigits: currencyDigits(currency),
    });
  currencies.set(currency, formatter);
  return formatter.format(
    (value === 0 ? 0 : value) / 10 ** currencyDigits(currency),
  );
}
export function amount(input: string, allowZero = false) {
  const value = parseMoney(input);
  if (value < 0 || (!allowZero && value === 0))
    throw new Error(
      allowZero
        ? "Enter zero or a positive amount."
        : "Enter an amount greater than zero.",
    );
  return value;
}
export const signedAmount = parseMoney;
function dateFormats(language: string) {
  const options = { day: "numeric", month: "short", timeZone: "UTC" } as const;
  return {
    compact: new Intl.DateTimeFormat(language, options),
    full: new Intl.DateTimeFormat(language, { ...options, year: "numeric" }),
  };
}
let ledgerDates = dateFormats("en-GB");
export function ledgerDate(iso: string, compact = false) {
  return (compact ? ledgerDates.compact : ledgerDates.full).format(
    new Date(iso + "T00:00:00Z"),
  );
}
export function calendarRange(start: string, end: string) {
  return dateFormats(locale).full.formatRange(
    new Date(start + "T00:00:00Z"),
    new Date(end + "T00:00:00Z"),
  );
}
export function calendarDate(value: string, withYear = false) {
  const day = new Date(value + "T00:00:00Z");
  return day.toLocaleDateString(locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(withYear && { year: "numeric" }),
  });
}
export function range(period: Period) {
  const last = addDays(period.end, -1);
  const first = new Date(period.start + "T00:00:00Z");
  const isMonth =
    first.getUTCDate() === 1 &&
    period.end.endsWith("-01") &&
    period.start.slice(0, 7) === last.slice(0, 7);
  if (isMonth)
    return first.toLocaleDateString(locale, {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    });
  if (period.start === last) return calendarDate(last, true);
  return (
    calendarDate(period.start, period.start.slice(0, 4) !== last.slice(0, 4)) +
    " – " +
    calendarDate(last, true)
  );
}
export function frequency(schedule: Schedule) {
  if (schedule.unit === "twice-monthly") return "Twice a month";
  if (schedule.interval === 1)
    return { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" }[
      schedule.unit
    ];
  return "Every " + schedule.interval + " " + schedule.unit + "s";
}
export function describeError(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Try again.";
}
export const active = <T extends Account | Category>(
  items: T[],
  include?: string,
) => items.filter((item) => !item.archived || item.id === include);
export function transactionLabel(t: Transaction, categories: Category[]) {
  if (t.type === "transfer") return "Transfer";
  if (t.splits?.length) return "Split · " + t.splits.length;
  return (
    categories.find((c) => c.id === t.categoryId)?.name ??
    (t.type === "income" ? "Income" : "Uncategorized")
  );
}
export type RegisterQuery = {
  returnToPlan?: boolean;
  budgetScope?: string;
  allowed?: Record<string, string[]>;
  account?: string;
  category?: string;
  search?: string;
  start?: string;
  end?: string;
  currency?: string;
  type?: string;
  status?: string;
  principal?: Record<string, number>;
  sourceIds?: string[];
  categoryIds?: string[];
};
// Filtering must preserve the original entry for editing while displaying and
// exporting just the matching allocations that contributed to a report.
export function selectedParts(t: Transaction, query: RegisterQuery) {
  if (query.type === "transfer" && t.transferOrigin?.allocated) {
    if (query.category || query.categoryIds || query.allowed) return [];
    return [{ amount: t.transferOrigin.allocated, categoryId: "" }];
  }
  if (
    query.category ||
    query.categoryIds ||
    query.allowed ||
    query.type ||
    query.sourceIds
  )
    t = budgetPortion(t);
  const principal =
    query.principal && Object.hasOwn(query.principal, t.id)
      ? query.principal[t.id]
      : 0;
  const assigned = principal
    ? [{ categoryId: t.categoryId ?? "", amount: t.amount + principal }]
    : t.splits?.length
      ? t.splits
      : [{ amount: t.amount, categoryId: t.categoryId ?? "" }];
  const allowed = query.allowed?.[t.id];
  const parts = allowed
    ? assigned.filter((p) => allowed.includes(p.categoryId))
    : assigned;
  const ids = query.category ? [query.category] : query.categoryIds;
  if (!ids) return parts;
  return parts.filter((part) =>
    ids.some((id) =>
      id === "" || id === "uncategorized"
        ? t.type === "expense" && !part.categoryId
        : part.categoryId === id,
    ),
  );
}

// Present older, untouched imports without rewriting the saved ledger.
export function registerPayee(data: Data, t: Transaction) {
  if (
    t.edited ||
    t.payeeId ||
    t.rawPayee ||
    t.ruleFields?.payee ||
    t.type === "transfer" ||
    !t.source ||
    t.source === "manual"
  )
    return t;
  const { payee, rawPayee } = statementPayee(data, t.payee);
  return { payee, note: t.note ?? rawPayee };
}

export function registerRows(data: Data, query: RegisterQuery) {
  const search = query.search?.trim().toLocaleLowerCase();
  const accounts = new Set(
    data.accounts
      .filter((a) => !query.currency || a.currency === query.currency)
      .map((a) => a.id),
  );
  const restricting = query.sourceIds ? new Set(query.sourceIds) : null;
  return data.transactions
    .filter((t) => {
      if (!accounts.has(t.accountId) || (restricting && !restricting.has(t.id)))
        return false;
      if (
        (query.account && t.accountId !== query.account) ||
        (query.type &&
          t.type !== query.type &&
          budgetPortion(t).type !== query.type) ||
        (query.start && t.date < query.start) ||
        (query.end && t.date > query.end) ||
        (query.status === "pending" && !t.pending) ||
        (query.status === "posted" && t.pending) ||
        (query.status === "review" && !t.review)
      )
        return false;
      if (
        (query.category || query.categoryIds || query.allowed) &&
        !selectedParts(t, query).length
      )
        return false;
      return (
        !search ||
        [
          t.payee,
          t.rawPayee,
          registerPayee(data, t).payee,
          t.note,
          transactionLabel(t, data.categories),
        ].some((s) => s?.toLocaleLowerCase().includes(search))
      );
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}
export function toCSV(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((v) => {
          const cell =
            typeof v === "string" && /^[\s]*[=+@-]/.test(v)
              ? "'" + v
              : String(v);
          return '"' + cell.replace(/"/g, '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
export function downloadCSV(name: string, rows: (string | number)[][]) {
  const url = URL.createObjectURL(
    new Blob([toCSV(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
