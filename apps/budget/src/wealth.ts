import { z } from "zod";
import type { Data, Action, BalanceRecord } from "./model";
import { currencyDigits } from "./currency";
import { daysBetween } from "./engine-calendar";
const key = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const text = z.string().trim().min(1).max(128);
const money = z.number().int().min(0).max(1e12);
const code = z
  .string()
  .refine((c) => Intl.supportedValuesOf("currency").includes(c));
const decimal = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,10})?$/)
  .refine((v) => Number(v) > 0);
const activity = z.object({
  id: key,
  date: z.iso.date(),
  kind: z.enum([
    "buy",
    "sale",
    "expense",
    "distribution",
    "repayment",
    "contribution",
  ]),
  amount: money,
  interest: money.optional(),
  units: decimal.optional(),
  transactionId: key.optional(),
});
export const asset = z.object({
  id: key,
  name: text,
  kind: z.enum([
    "holding",
    "loan",
    "property",
    "vehicle",
    "valuable",
    "venture",
    "watch",
  ]),
  currency: code,
  date: z.iso.date(),
  cost: money,
  units: decimal.optional(),
  accountId: key.optional(),
  symbol: text.optional(),
  platform: text.optional(),
  status: text.optional(),
  providerId: text.optional(),
  alert: money.optional(),
  annualRate: z.number().min(0).max(100).optional(),
  months: z.number().int().min(1).max(1200).optional(),
  loanId: key.optional(),
  activity: z.array(activity).max(2000).optional(),
});
export const price = z.object({
  id: key,
  assetId: key,
  date: z.iso.date(),
  amount: money,
  units: decimal.optional(),
  cost: money.optional(),
  source: z.enum(["manual", "lunchflow", "file"]),
});
export const rate = z
  .object({
    id: key,
    from: code,
    to: code,
    date: z.iso.date(),
    value: decimal,
    source: z.enum(["manual", "ecb"]),
  })
  .refine((r) => r.from !== r.to);
export const view = z.object({
  id: key,
  name: text,
  dimension: z.enum(["category", "payee", "account", "month", "type"]),
  column: z.enum(["month", "account", "type", "payee", "category"]),
  currency: code,
  heatmap: z.boolean(),
  categoryId: key.optional(),
  accountId: key.optional(),
});
export type Asset = z.infer<typeof asset>;
export type Price = z.infer<typeof price>;
export type Rate = z.infer<typeof rate>;
export type View = z.infer<typeof view>;
export type WealthAction =
  | { kind: "asset"; value: Asset }
  | { kind: "price"; value: Price }
  | { kind: "rate"; value: Rate }
  | { kind: "view"; value: View }
  | {
      kind: "removeValue";
      collection: "assets" | "prices" | "rates" | "views";
      id: string;
    }
  | { kind: "deleteAccount"; id: string; name: string };
function requireValue(v: unknown, message: string): asserts v {
  if (!v) throw Error(message);
}
export function validateWealth(data: Data) {
  const linked = new Set<string>();
  for (const a of data.assets ?? []) {
    asset.parse(a);
    if (a.kind === "loan" && a.accountId)
      requireValue(
        !data.assets?.some((v) => v.id !== a.id && v.accountId === a.accountId),
        "Use a separate account for each debt.",
      );
    if (a.accountId)
      requireValue(
        data.accounts.some(
          (v) => v.id === a.accountId && v.currency === a.currency,
        ),
        "Select an account in the same currency.",
      );
    if (a.loanId)
      requireValue(
        a.kind !== "loan" &&
          data.assets?.some((v) => v.id === a.loanId && v.kind === "loan"),
        "Select a valid loan.",
      );
    for (const e of a.activity ?? []) {
      requireValue(
        e.date >= a.date && (e.interest ?? 0) <= e.amount,
        "Check the date and interest.",
      );
      if (e.transactionId) {
        const t = data.transactions.find((t) => t.id === e.transactionId);
        requireValue(
          t &&
            !t.pending &&
            (e.kind !== "repayment" ||
              (t.type === "expense" && t.amount < 0 && !t.splits?.length)) &&
            Math.abs(t.amount) === e.amount &&
            t.date === e.date &&
            !linked.has(t.id) &&
            data.accounts.some(
              (ac) => ac.id === t.accountId && ac.currency === a.currency,
            ),
          "Match a posted entry of the same amount, date and currency only once.",
        );
        linked.add(t.id);
      }
    }
    position(a, "9999-12-31");
  }
  for (const p of data.prices ?? []) {
    price.parse(p);
    requireValue(
      data.assets?.some((a) => a.id === p.assetId && a.date <= p.date),
      "Choose a holding active on the valuation date.",
    );
  }
  for (const r of data.rates ?? []) rate.parse(r);
  for (const v of data.views ?? []) view.parse(v);
}
export function accountImpact(d: Data, id: string) {
  const rows = d.transactions.filter((t) => t.accountId === id);
  const ids = new Set(rows.map((row) => row.id));
  const linkedRow = (entry?: string) => !!entry && ids.has(entry);
  return {
    rows: rows.length,
    bills: d.bills.filter((b) => b.accountId === id || b.toAccountId === id)
      .length,
    assets: d.assets?.filter((a) => a.accountId === id).length ?? 0,
    linked:
      rows.some(
        (t) => t.providerId || t.transferId || t.paymentId || t.refundOf,
      ) ||
      d.transactions.some((t) => linkedRow(t.refundOf)) ||
      d.assets?.some((a) =>
        a.activity?.some((e) => linkedRow(e.transactionId)),
      ) ||
      d.funding?.some((f) => f.accounts.includes(id)) ||
      d.plans?.some((p) => p.type === "accounts" && p.accounts.includes(id)) ||
      d.targets.some((t) => t.accounts?.includes(id)) ||
      d.goals?.some((g) => g.accountId === id || g.entries?.some(linkedRow)) ||
      !!d.projects?.some((p) => p.entries.some(linkedRow)),
  };
}
export function applyWealth(d: Data, a: Action) {
  function put<T extends { id: string }>(list: T[], item: T) {
    const i = list.findIndex((t) => t.id === item.id);
    if (i < 0) list.push(item);
    else list[i] = item;
  }
  switch (a.kind) {
    case "deleteAccount": {
      const existing = d.accounts.find((x) => x.id === a.id);
      const impact = accountImpact(d, a.id);
      requireValue(
        existing &&
          existing.name === a.name &&
          !existing.providerId &&
          !impact.linked &&
          !impact.bills &&
          !impact.assets,
        "Archive this account or resolve linked records first.",
      );
      d.accounts = d.accounts.filter((x) => x.id !== a.id);
      d.transactions = d.transactions.filter((t) => t.accountId !== a.id);
      d.observations = d.observations.filter((o) => o.accountId !== a.id);
      d.rules = d.rules.filter((r) => r.accountId !== a.id);
      d.templates = d.templates?.filter((t) => t.entry.accountId !== a.id);
      d.trash = d.trash?.filter(
        (t) => !t.rows.some((r) => r.accountId === a.id),
      );
      d.edits = d.edits?.filter(
        (t) => ![...t.before, ...t.after].some((r) => r.accountId === a.id),
      );
      d.views = d.views?.filter((v) => v.accountId !== a.id);
      break;
    }
    case "asset": {
      const v = asset.parse(a.value);
      const prior = d.assets?.find((x) => x.id === v.id);
      requireValue(
        !prior || v.currency === prior.currency,
        "Currency cannot change after creation.",
      );
      put((d.assets ??= []), v);
      break;
    }
    case "rate":
      put((d.rates ??= []), rate.parse(a.value));
      break;
    case "price":
      put((d.prices ??= []), price.parse(a.value));
      break;
    case "view":
      put((d.views ??= []), view.parse(a.value));
      break;
    case "removeValue": {
      const c = z
        .enum(["assets", "prices", "views", "rates"])
        .parse(a.collection);
      const list = d[c];
      const i = list?.findIndex((x) => x.id === a.id) ?? -1;
      if (i >= 0) list!.splice(i, 1);
      if (c === "assets")
        d.prices = d.prices?.filter((p) => p.assetId !== a.id);
      break;
    }
    default:
      return false;
  }
  validateWealth(d);
  return true;
}
const scale = 10n ** 10n;
function fixed(v: string) {
  const [w, f = ""] = v.split(".");
  return BigInt(w) * scale + BigInt(f.padEnd(10, "0"));
}
function round(n: bigint, d: bigint): number {
  if (n < 0) return -round(-n, d);
  const v = Number((n + d / 2n) / d);
  if (!Number.isSafeInteger(v))
    throw Error("Valuation exceeds safe precision.");
  return v;
}
export function observation<T extends { date: string; source: string }>(
  all: T[],
  date: string,
) {
  const eligible = all.filter((p) => p.date <= date);
  const manual = eligible.filter((p) => p.source === "manual");
  return (manual.length ? manual : eligible)
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1);
}
export function convert(
  d: Data,
  n: number,
  from: string,
  to: string,
  date: string,
) {
  if (from === to) return n;
  const r = observation(
    (d.rates ?? []).filter(
      (r) =>
        (r.from === from && r.to === to) || (r.from === to && r.to === from),
    ),
    date,
  );
  if (!r) return null;
  const f = fixed(r.value),
    direct = r.from === from;
  return round(
    BigInt(n) * (direct ? f : scale) * 10n ** BigInt(currencyDigits(to)),
    (direct ? scale : f) * 10n ** BigInt(currencyDigits(from)),
  );
}
function position(a: Asset, day: string) {
  let units = fixed(a.units ?? "1"),
    basis = a.cost,
    realized = 0,
    contributions = a.cost;
  for (const e of (a.activity ?? [])
    .filter((x) => x.date <= day)
    .sort((a, b) => a.date.localeCompare(b.date))) {
    if (e.kind === "repayment") {
      basis -= e.amount - (e.interest ?? 0);
      requireValue(basis >= 0, "Payment exceeds remaining principal.");
    } else if (e.kind === "sale") {
      const sold = e.units ? fixed(e.units) : units;
      requireValue(units > 0 && sold <= units, "Sale exceeds units held.");
      const cost = round(BigInt(basis) * sold, units);
      realized += e.amount - cost;
      basis -= cost;
      units -= sold;
    } else if (e.kind === "buy" || e.kind === "contribution") {
      if (e.units) units += fixed(e.units);
      basis += e.amount;
      contributions += e.amount;
    } else realized += e.kind === "expense" ? -e.amount : e.amount;
  }
  return { units, basis, realized, contributions };
}
export function valuation(d: Data, a: Asset, day: string) {
  const snapshot = (d.prices ?? [])
    .filter((p) => p.assetId === a.id && p.units && p.date <= day)
    .sort((p, q) => p.date.localeCompare(q.date))
    .at(-1);
  const { units, basis, realized, contributions } = position(
    snapshot
      ? { ...a, units: snapshot.units, cost: snapshot.cost ?? a.cost }
      : a,
    day,
  );
  const p = observation(
    (d.prices ?? []).filter((v) => v.assetId === a.id),
    day,
  );
  const value =
    day < a.date
      ? null
      : a.kind === "loan"
        ? -basis
        : !units
          ? 0
          : p
            ? round(BigInt(p.amount) * units, scale)
            : null;
  const stale = !!p && daysBetween(p.date, day) > 7;
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    currency: a.currency,
    units: Number(units) / Number(scale),
    basis,
    realized,
    contributions,
    value,
    unrealized: value == null || a.kind === "loan" ? null : value - basis,
    price: p,
    stale,
    alert: !!p && !stale && a.alert !== undefined && p.amount >= a.alert,
  };
}
export function principalOnly(d: Data, id: string) {
  for (const a of d.assets ?? [])
    if (a.kind === "loan") {
      const e = a.activity?.find(
        (e) => e.kind === "repayment" && e.transactionId === id,
      );
      if (e) return e.amount - (e.interest ?? 0);
    }
  return 0;
}
export function portfolio(
  d: Data,
  day: string,
  currency: string,
  balances: {
    accountId: string;
    balance: number | null;
    reconstructedFrom?: BalanceRecord;
  }[],
  account?: string,
) {
  const assets = (d.assets ?? []).filter(
    (a) =>
      a.kind !== "watch" &&
      a.date <= day &&
      (!account || a.accountId === account) &&
      (!a.accountId ||
        d.accounts.some(
          (ac) => ac.id === a.accountId && !ac.archived && !ac.excluded,
        )),
  );
  const linked = new Set(assets.map((a) => a.accountId));
  const items = assets.map((a) => valuation(d, a, day));
  const included = balances
    .filter(
      (b) =>
        !linked.has(b.accountId) &&
        (!account || account === b.accountId) &&
        d.accounts.some(
          (a) => a.id === b.accountId && !a.excluded && !a.archived,
        ),
    )
    .map((b) => ({
      account: d.accounts.find((a) => a.id === b.accountId)!,
      value: b.balance,
      reconstructedFrom: b.reconstructedFrom,
    }));
  const rows = [
    ...included.map(({ account, value, reconstructedFrom }) => ({
      account,
      reconstructedFrom,
      asset: undefined,
      name: account.name,
      currency: account.currency,
      value,
      debt:
        value === null
          ? account.kind === "loan" || account.kind === "credit"
          : value < 0,
    })),
    ...items.map((item, i) => ({
      account: undefined,
      asset: assets[i],
      name: item.name,
      currency: item.currency,
      value: item.value,
      debt: item.kind === "loan",
    })),
  ].map((row) => ({
    ...row,
    amount:
      row.value === null
        ? null
        : convert(d, row.value, row.currency, currency, day),
  }));
  function sum(debt: boolean) {
    let value = 0;
    for (const row of rows) {
      if (row.debt !== debt) continue;
      if (row.amount === null) return null;
      value += row.amount;
      if (!Number.isSafeInteger(value))
        throw Error("Valuation exceeds safe precision.");
    }
    return value;
  }
  const positive = sum(false),
    negative = sum(true);
  const total =
    positive === null || negative === null ? null : positive + negative;
  return {
    total,
    items,
    rows,
    assets: positive,
    debts: negative === null ? null : Math.abs(negative),
  };
}
export function repayment(
  principal: number,
  annualRate: number,
  months: number,
) {
  const r = annualRate / 1200;
  return Math.round(
    r ? (principal * r) / (1 - (1 + r) ** -months) : principal / months,
  );
}
export function projection(
  start: number,
  annual: number,
  years: number,
  growth: number,
) {
  let v = start;
  for (let i = 0; i < years; i++)
    v = Math.round(v * (1 + growth / 100)) + annual;
  return v;
}

// Decompose a change in value using end-of-period FX for local movements
// and beginning units for the separate exchange-rate effect.
export function valueChange(
  d: Data,
  a: Asset,
  start: string,
  end: string,
  to: string,
) {
  const opening = valuation(d, a, start),
    closing = valuation(d, a, end);
  const initial = a.date > start ? 0 : opening.value;
  if (initial === null || closing.value === null || end < a.date) return null;
  const prior = initial === 0 ? 0 : convert(d, initial, a.currency, to, start);
  const rebased = initial === 0 ? 0 : convert(d, initial, a.currency, to, end);
  const value = convert(d, closing.value, a.currency, to, end);
  const basis = convert(
    d,
    closing.basis - (a.date > start ? 0 : opening.basis),
    a.currency,
    to,
    end,
  );
  if (prior === null || rebased === null || value === null || basis === null)
    return null;
  const debt = a.kind === "loan" ? value - rebased : 0;
  const capital = a.kind === "loan" ? 0 : basis;
  return {
    change: value - prior,
    fx: rebased - prior,
    capital,
    debt,
    market: value - rebased - capital - debt,
  };
}
export function paymentSchedule(a: Asset) {
  if (a.kind !== "loan" || !a.months) return [];
  const annual = a.annualRate ?? 0;
  const payment = repayment(a.cost, annual, a.months);
  const list: {
    number: number;
    principal: number;
    interest: number;
    remaining: number;
  }[] = [];
  let remaining = a.cost;
  for (let n = 1; n <= a.months && remaining > 0; n++) {
    const interest = Math.round((remaining * annual) / 1200);
    const principal =
      n === a.months
        ? remaining
        : Math.min(remaining, Math.max(0, payment - interest));
    remaining -= principal;
    list.push({ number: n, principal, interest, remaining });
  }
  return list;
}
