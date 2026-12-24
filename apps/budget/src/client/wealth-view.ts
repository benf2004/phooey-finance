import { parseCSV } from "../../../../packages/shared/csv";
import type { Data } from "../model";
import { portfolio, price, projection, type Price } from "../wealth";
import { parseCurrency } from "../currency";
import { balancesAt } from "../engine-reports";
import { addDays, periodAt } from "../engine-calendar";

export function datedWealth(data: Data, day: string) {
  const { currency } = data.settings;
  // Derive all account balances in their original currencies. Only portfolio
  // applies replacements and converts a dated balance into household currency.
  const { balances } = balancesAt(
    { ...data, assets: undefined },
    data.accounts,
    data.transactions.filter((t) => !t.pending),
    day,
  );
  const values = portfolio(data, day, currency, balances);
  return { day, ...values, balances };
}
export type Snapshot = ReturnType<typeof datedWealth>;
export type WealthRow = Snapshot["rows"][number];
export function wealthHistory(data: Data, day: string) {
  const dates = [day];
  for (let i = 1; i < 7; i++)
    dates.unshift(addDays(periodAt(data, dates[0]).start, -1));
  return dates.map((date) => datedWealth(data, date));
}

export function projectionSeries(
  start: number,
  annual: number,
  years: number,
  growth: number,
) {
  if (
    !Number.isInteger(years) ||
    years < 1 ||
    years > 100 ||
    growth < -100 ||
    growth > 100 ||
    !Number.isFinite(growth) ||
    annual < 0
  )
    return null;
  const result = [start];
  for (let i = 1; i <= years; i++) {
    const value = projection(result[i - 1], annual, 1, growth);
    if (!Number.isSafeInteger(value)) return null;
    result.push(value);
  }
  return result;
}
export type PricePreview = {
  line: number;
  label: string;
  value?: Price;
  error?: string;
  override?: string;
};
export function previewPrices(data: Data, text: string): PricePreview[] {
  const [headers, ...rows] = parseCSV(text);
  if (
    !headers ||
    headers.map((x) => x.trim().toLowerCase()).join(",") !==
      "symbol,date,price,currency"
  )
    throw Error(
      "Use these four columns in order — Symbol, Date, Price, Currency.",
    );
  if (!rows.length || rows.length > 250)
    throw Error("Include 1–250 prices in this file.");
  const keys = new Set<string>();
  return rows.map((row, i) => {
    const [symbol, date, amount, currency] = row.map((s) => s.trim());
    const line = i + 2,
      label = row.join(" · ");
    try {
      if (row.length !== 4 || !symbol)
        throw Error("Include a symbol, date, price and currency.");
      const matching =
        data.assets?.filter(
          (a) =>
            a.kind !== "loan" &&
            a.symbol?.toUpperCase() === symbol.toUpperCase() &&
            a.currency === currency.toUpperCase(),
        ) ?? [];
      if (matching.length !== 1)
        throw Error("Choose a symbol and currency matching one investment.");
      const asset = matching[0];
      const check = price.safeParse({
        id: crypto.randomUUID(),
        assetId: asset.id,
        date,
        amount: parseCurrency(amount, asset.currency),
        source: "file",
      });
      if (!check.success || date < asset.date)
        throw Error(
          "Check the value and date. Use YYYY-MM-DD on or after " +
            asset.date +
            ".",
        );
      const key = asset.id + ":" + date;
      if (keys.has(key)) throw Error("Duplicate symbol and date in this file.");
      keys.add(key);
      const override = data.prices
        ?.filter(
          (p) =>
            p.assetId === asset.id && p.source === "manual" && p.date <= date,
        )
        .sort((a, b) => b.date.localeCompare(a.date))[0]?.date;
      return { line, label, value: check.data, override };
    } catch (error) {
      return {
        line,
        label,
        error: error instanceof Error ? error.message : "Check this row.",
      };
    }
  });
}
