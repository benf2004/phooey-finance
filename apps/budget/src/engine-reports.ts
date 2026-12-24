import { portfolio } from "./wealth";
import { pathAt } from "./planning";
import type {
  Account,
  BalanceRecord,
  Data,
  Filters,
  Flow,
  Period,
  Result,
  Totals,
  Transaction,
} from "./model";
import { addDays, daysBetween, periodAt } from "./engine-calendar";

export function cents(value: number) {
  if (!Number.isSafeInteger(value))
    throw new RangeError("Amount exceeds safe integer range");
  return value;
}

export function addAmount(
  map: Map<string, number>,
  key: string,
  value: number,
) {
  map.set(key, cents((map.get(key) ?? 0) + value));
}

export function allocations(t: Transaction) {
  return t.splits?.length
    ? t.splits
    : [{ categoryId: t.categoryId ?? "", amount: t.amount }];
}

function select(transactions: Transaction[], filters: Filters): Transaction[] {
  const payee = filters.payee?.toLowerCase().trim();
  const result: Transaction[] = [];
  for (const t of transactions) {
    if (
      (filters.accountId && t.accountId !== filters.accountId) ||
      (filters.type && t.type !== filters.type) ||
      (payee && !t.payee.toLowerCase().includes(payee))
    )
      continue;
    if (filters.categoryId === undefined) result.push(t);
    else if (
      filters.categoryId === "" ||
      filters.categoryId === "uncategorized"
    ) {
      if (t.type === "expense" && !t.splits?.length && !t.categoryId)
        result.push(t);
    } else {
      // Keep the transaction identity for drill-down, but only count
      // allocations belonging to the requested category.
      const splits = allocations(t).filter(
        (s) => s.categoryId === filters.categoryId,
      );
      if (splits.length)
        result.push({
          ...t,
          categoryId: filters.categoryId,
          amount: cents(splits.reduce((sum, s) => sum + s.amount, 0)),
          splits: t.splits?.length ? splits : undefined,
        });
    }
  }
  return result;
}

function totals(rows: Transaction[]): Totals {
  let income = 0,
    expenses = 0;
  for (const t of rows) {
    if (t.type === "expense") expenses = cents(expenses - t.amount);
    if (t.type === "income") income = cents(income + t.amount);
  }
  const net = cents(income - expenses);
  return {
    income,
    expenses,
    net,
    savingsRate: income > 0 ? (100 * net) / income : null,
  };
}

function flows(
  amounts: Map<string, number>,
  names?: Map<string, string>,
): Flow[] {
  return Array.from(amounts, ([id, amount]) => ({
    id,
    name: names?.get(id) ?? (id || "Uncategorized"),
    amount,
  })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

// Start at the first recorded balance for each account and undo only the
// entries it already includes. Keep this derived opening out of the ledger.
export function historicalOpenings(
  data: Data,
  accounts: Account[],
  posted: Transaction[],
) {
  const first = new Map(
    accounts.map((a) => [
      a.id,
      {
        date: a.date,
        balance: a.balance,
        opening: !a.providerId,
        earliest: a.date,
        change: 0,
      },
    ]),
  );
  for (const o of data.observations) {
    const anchor = first.get(o.accountId);
    // A manual opening precedes a reconciliation on the same day.
    if (
      anchor &&
      (o.date < anchor.date || (o.date === anchor.date && !anchor.opening))
    )
      first.set(o.accountId, {
        ...o,
        opening: false,
        earliest: o.date,
        change: 0,
      });
  }
  for (const t of posted) {
    const anchor = first.get(t.accountId);
    if (
      !anchor ||
      t.date > anchor.date ||
      (t.date === anchor.date && anchor.opening)
    )
      continue;
    anchor.change = cents(anchor.change + t.amount);
    if (t.date < anchor.earliest) anchor.earliest = t.date;
  }
  const openings = new Map<
    string,
    { date: string; balance: number; source: BalanceRecord }
  >();
  for (const [id, { date, earliest, balance, opening, change }] of first) {
    if (earliest < date)
      openings.set(id, {
        date: addDays(earliest, -1),
        balance: cents(balance - change),
        source: { date, balance, opening },
      });
  }
  return openings;
}

// A manual opening balance is before that day's first entry. A provider
// snapshot or reconciliation is a closing balance through the given day.
export function balancesAt(
  data: Data,
  accounts: Account[],
  posted: Transaction[],
  day: string,
  currency = accounts[0]?.currency ?? data.settings.currency,
  accountId?: string,
  openings = historicalOpenings(data, accounts, posted),
) {
  const current = new Map<
    string,
    (BalanceRecord & { source?: BalanceRecord }) | null
  >();
  for (const a of accounts) {
    const prior = openings.get(a.id);
    if (a.date <= day)
      current.set(a.id, {
        date: a.date,
        balance: a.balance,
        opening: !a.providerId,
      });
    else if (prior && prior.date <= day)
      current.set(a.id, { ...prior, opening: false });
    else current.set(a.id, null);
  }
  for (const o of data.observations) {
    const value = current.get(o.accountId);
    if (
      value !== undefined &&
      o.date <= day &&
      (!value || o.date >= value.date)
    )
      current.set(o.accountId, {
        date: o.date,
        balance: o.balance,
        opening: false,
      });
  }
  for (const t of posted) {
    const value = current.get(t.accountId);
    if (!value || t.date > day) continue;
    if (t.date > value.date || (t.date === value.date && value.opening))
      value.balance = cents(value.balance + t.amount);
  }
  let netWorth: number | null = 0,
    cash = 0;
  const balances = accounts.map((a) => {
    const value = current.get(a.id);
    const balance = value?.balance ?? null;
    const date = value?.source?.date ?? value?.date ?? null;
    if (!a.archived) {
      netWorth =
        balance === null || netWorth === null
          ? null
          : cents(netWorth + balance);
      if (a.kind === "cash" && balance !== null) cash = cents(cash + balance);
    }
    return { accountId: a.id, balance, date, reconstructedFrom: value?.source };
  });
  const assets = data.assets?.filter((a) => a.currency === currency);
  if (assets?.length)
    netWorth = portfolio(
      { ...data, assets },
      day,
      currency,
      balances,
      accountId,
    ).total;
  return { netWorth, cash, balances };
}

export function reports(
  data: Data,
  day: string,
  period: Period,
  posted: Transaction[],
  accounts: Account[],
  filters: Filters,
): Pick<Result, "balances" | "cash" | "netWorth" | "report" | "trend"> {
  const start = filters.start ?? period.start,
    end = filters.end ?? addDays(period.end, -1);
  if (daysBetween(start, end) < 0)
    throw new RangeError("Report ends before its start");
  const selected = select(posted, filters);
  const transactions = selected
    .filter((t) => t.date >= start && t.date <= end)
    .sort((a, b) => b.date.localeCompare(a.date));
  const names = new Map(
    data.categories.map((c) => [c.id, pathAt(data.categories, c.id, end)]),
  );
  const byCategory = new Map<string, number>(),
    byPayee = new Map<string, number>();
  for (const t of transactions) {
    if (t.type !== "expense") continue;
    addAmount(byPayee, t.payee, -t.amount);
    for (const split of allocations(t))
      addAmount(byCategory, split.categoryId, -split.amount);
  }

  const report = {
    ...totals(transactions),
    start,
    end,
    transactions,
    categories: flows(byCategory, names),
    payees: flows(byPayee),
  };
  const active = accounts.filter(
    (a) => !filters.accountId || a.id === filters.accountId,
  );
  const accountIds = new Set(active.map((a) => a.id));
  const booked = data.transactions.filter(
    (t) => !t.pending && accountIds.has(t.accountId),
  );
  const openings = historicalOpenings(data, active, booked);
  const cashIds = new Set(
    active.filter((a) => !a.archived && a.kind === "cash").map((a) => a.id),
  );
  const trend: Result["trend"] = [];
  let window = periodAt(data, end);
  // Keep the rolling six-period overview, but cover an explicit range in
  // full. Combine older periods for very long ranges to bound chart work.
  const limit = filters.start ? 366 : 6;
  for (let n = 0; n < limit; n++) {
    if (filters.start && window.end <= start) break;
    const from =
      filters.start && (start > window.start || n === limit - 1)
        ? start
        : window.start;
    const last = addDays(window.end, -1);
    const until = end < last ? end : last;
    const { netWorth, cash, balances } = balancesAt(
      data,
      active,
      booked,
      until < day ? until : day,
      filters.currency ?? data.settings.currency,
      filters.accountId,
      openings,
    );
    // As on the Home chart, show the sum of known cash balances. Leave
    // periods without any cash history blank, including future periods.
    const hasCash = balances.some(
      (b) => cashIds.has(b.accountId) && b.balance !== null,
    );
    const rows = selected.filter((t) => t.date >= from && t.date <= until);
    trend.unshift({
      start: from,
      end: addDays(until, 1),
      ...totals(rows),
      netWorth: from > day ? null : netWorth,
      cash: from > day || !hasCash ? null : cash,
    });
    if (filters.start && from === start) break;
    if (n + 1 < limit) window = periodAt(data, addDays(window.start, -1));
  }
  return {
    ...balancesAt(
      data,
      active,
      booked,
      day,
      filters.currency ?? data.settings.currency,
      filters.accountId,
      openings,
    ),
    report,
    trend,
  };
}
