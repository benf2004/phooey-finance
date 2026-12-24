import { budgetPortion } from "./transfers";
import { limitLookup, purchaseAssignment } from "./named";
import { principalOnly } from "./wealth";
import { displayCoverage, planAccounts, splitCarry } from "./planning";
import { plannedAmount, skipped } from "./planned-postings";
import type {
  Account,
  Bill,
  CategoryBalance,
  Data,
  DueEvent,
  Filters,
  LimitBalance,
  Period,
  Result,
  Target,
  Transaction,
} from "./model";
import {
  addDays,
  daysBetween,
  occurrenceDate,
  occurrences,
  periodAt,
  periodCount,
  validateSchedule,
} from "./engine-calendar";
import { addAmount, allocations, cents, reports } from "./engine-reports";
export {
  addDays,
  dateInZone,
  daysBetween,
  periodAt,
  periodFor,
  validateSchedule,
} from "./engine-calendar";

// One bill can have many cycles. A cycle owns its own savings, even when two
// bills share a category. The event is the actual cash movement, while the
// installments only contribute to the category's spending target.
type Installment = {
  accountId: string;
  occurrence: string;
  amount: number;
  periodsLeft: number;
  count: number;
  spread: boolean;
};
type Window = {
  period: Period;
  count: number;
  spent: Transaction[];
  installments: Map<string, Installment[]>;
  committed: { accountId: string; categoryId: string; amount: number }[];
};

function makeWindows(
  data: Data,
  day: string,
  current: Period,
  lastDay: string,
  posted: Transaction[],
  bills: Bill[],
  cashIds: Set<string>,
  planning: boolean,
) {
  // Source records remain authoritative. Fold only from the first rule capable
  // of carrying money into this period. A late edit needs no cache invalidation.
  let first = current.start;
  if (planning) {
    for (const t of data.targets)
      if (t.rollover && t.from < first) first = t.from;
    for (const b of bills)
      if (b.mode === "spread" && b.from < first) first = b.from;
  }
  first = periodAt(data, first).start;
  const end = periodAt(data, lastDay).end;

  // Keep each period with edits, spending or a bill boundary separate.
  // Between events, a run of empty periods contributes exactly the sum of
  // its scheduled targets. Fold the run in one step (even for daily budgets).
  const dates = new Set([first]);
  const calendar = new Map<string, Period>();
  function mark(date: string) {
    let p = calendar.get(date);
    if (!p) {
      p = periodAt(data, date);
      calendar.set(date, p);
      if (p.start >= first && p.start < end) dates.add(p.start);
      if (p.end >= first && p.end < end) dates.add(p.end);
    }
    return p;
  }
  for (let cursor = current.start; cursor < end;) cursor = mark(cursor).end;
  if (planning) {
    for (const t of data.targets) {
      if (t.from >= first && t.from < end) mark(t.from);
      if (t.snooze && t.snooze >= first && t.snooze < end) mark(t.snooze);
      if (t.by && t.by >= first && t.by < end) mark(t.by);
    }
    for (const e of data.envelopes ?? []) {
      if (e.from >= first && e.from < end) mark(e.from);
      if (e.until && e.until >= first && e.until < end) mark(e.until);
    }
    for (const p of data.plans ?? [])
      if (p.period >= first && p.period < end) mark(p.period);
    for (const c of data.categories)
      for (const m of c.moves ?? [])
        if (m.from >= first && m.from < end) mark(m.from);
    for (const o of data.overrides)
      if (o.period >= first && o.period < end) mark(o.period);
  }
  const postedMatches = new Map<string, string>();
  const events: DueEvent[] = [];
  const spending = new Map<string, Transaction[]>();
  for (let t of posted) {
    if (t.occurrence) {
      postedMatches.set(t.occurrence, t.date);
      // A matched posting later than the as-of date has not reached the
      // starting balance yet. Substitute its real amount and real cash date.
      if (t.date > day && t.date <= lastDay && cashIds.has(t.accountId))
        events.push({
          occurrence: t.occurrence,
          billId: t.occurrence.split(":")[0],
          date: t.date,
          name: t.payee,
          amount: t.amount,
        });
    }
    t = budgetPortion(t);
    if (t.date < first || t.date >= end || t.type !== "expense") continue;
    const { start } = mark(t.date);
    const amounts = spending.get(start) ?? [];
    const principal = principalOnly(data, t.id);
    if (!principal) amounts.push(t);
    else if (t.amount + principal !== 0)
      amounts.push({ ...t, amount: t.amount + principal, splits: undefined });
    spending.set(start, amounts);
  }

  const commitments = new Map<string, Window["committed"]>();
  const cycles: {
    bill: Bill;
    occurrence: string;
    due: string;
    begin: string;
    matched?: string;
  }[] = [];
  for (const bill of bills) {
    if (bill.from >= end) continue;
    const repeat = bill.repeat && { ...bill.repeat, anchor: bill.due };
    if (repeat && !validateSchedule(repeat))
      throw new RangeError("Invalid bill recurrence");
    const sourceCash = cashIds.has(bill.accountId);
    const destCash = !!bill.toAccountId && cashIds.has(bill.toAccountId);
    const planned =
      planning &&
      bill.mode !== "scheduled" &&
      bill.amount < 0 &&
      !bill.toAccountId;
    const spread = planned && bill.mode === "spread";
    const earliest = planned ? first : day;
    let index =
      repeat && bill.due < earliest
        ? occurrences(repeat, { start: bill.due, end: earliest })
        : 0;
    let due = repeat ? occurrenceDate(repeat, index) : bill.due;
    let firstSaving = spread ? mark(bill.from).start : due;
    while (due < end || (spread && firstSaving < end)) {
      if (bill.ends && due >= bill.ends) break;
      if (skipped(bill, due)) {
        if (
          !repeat ||
          due >= end ||
          (bill.paused && (!bill.pausedFrom || due >= bill.pausedFrom))
        )
          break;
        if (spread) firstSaving = mark(due).end;
        due = occurrenceDate(repeat, ++index);
        if (spread && firstSaving > due) firstSaving = mark(due).start;
        continue;
      }
      const payment = plannedAmount(bill, due);
      const occurrence = bill.id + ":" + due;
      const matched = postedMatches.get(occurrence);
      if (!matched && due >= day && due < end) {
        if (sourceCash !== destCash && due <= lastDay)
          events.push({
            occurrence,
            billId: bill.id,
            date: due,
            name: bill.name,
            amount: sourceCash ? payment : -payment,
          });
        if (bill.amount < 0 && !bill.toAccountId) {
          const { start } = mark(due);
          const amounts = commitments.get(start) ?? [];
          amounts.push({
            accountId: bill.accountId,
            categoryId: bill.categoryId ?? "",
            amount: -payment,
          });
          commitments.set(start, amounts);
        }
      }
      if (planned && due >= first) {
        const duePeriod = mark(due);
        const begin = spread ? firstSaving : duePeriod.start;
        if (matched && matched < due) mark(matched);
        cycles.push({ bill, occurrence, due, begin, matched });
        firstSaving = duePeriod.end;
      }
      if (!repeat || due >= end) break;
      due = occurrenceDate(repeat, ++index);
      // Multiple payments may be due within the very same budget period.
      if (spread && firstSaving > due) firstSaving = mark(due).start;
    }
  }

  const windows = new Map<string, Window>();
  const sorted = [...dates].sort();
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i],
      stop = sorted[i + 1] ?? end;
    const count =
      start >= current.start ? 1 : periodCount(data, start, addDays(stop, -1));
    windows.set(start, {
      period: { start, end: stop },
      count,
      spent: spending.get(start) ?? [],
      installments: new Map(),
      committed: commitments.get(start) ?? [],
    });
  }
  for (const { bill, occurrence, due, begin, matched } of cycles) {
    const categoryId = bill.categoryId ?? "";
    const count = periodCount(data, begin, due);
    let cursor = begin,
      periodsLeft = count;
    while (periodsLeft > 0 && cursor < end && (!matched || matched >= cursor)) {
      const window = windows.get(cursor)!;
      const items = window.installments.get(categoryId) ?? [];
      items.push({
        accountId: bill.accountId,
        occurrence,
        amount: -plannedAmount(bill, due),
        periodsLeft,
        count,
        spread: bill.mode === "spread",
      });
      window.installments.set(categoryId, items);
      periodsLeft -= window.count;
      cursor = window.period.end;
    }
  }
  return {
    windows,
    events: events.sort((a, b) => a.date.localeCompare(b.date)),
  };
}

function historicalRate(
  data: Data,
  posted: Transaction[],
  cash: Account[],
  current: Period,
) {
  let start = current.start;
  for (let n = 0; n < 3; n++) start = periodAt(data, addDays(start, -1)).start;
  if (!cash.length) return null;
  const covered = new Set(cash.filter((a) => a.date <= start).map((a) => a.id));
  const cashIds = new Set(cash.map((a) => a.id));
  for (const o of data.observations)
    if (o.date <= start) covered.add(o.accountId);
  let amount = 0;
  for (const t of posted) {
    if (!cashIds.has(t.accountId)) continue;
    if (t.date <= start) covered.add(t.accountId);
    if (
      t.type !== "expense" ||
      t.occurrence ||
      t.date < start ||
      t.date >= current.start
    )
      continue;
    amount = cents(amount - t.amount - principalOnly(data, t.id));
  }
  // No synthetic zero baseline for an account whose history starts midway.
  if (cash.some((a) => !covered.has(a.id))) return null;
  return Math.max(0, amount) / daysBetween(start, current.start);
}

function forecast(
  day: string,
  horizon: number,
  cash: number,
  dailyRate: number | null,
  events: DueEvent[],
  budgets: Map<string, number>,
): Result["forecast"] {
  const days: Result["forecast"]["days"] = [];
  let scheduled = cash,
    allowance = 0,
    cursor = 0;
  for (let i = 0; i < horizon; i++) {
    const date = addDays(day, i);
    while (events[cursor]?.date === date)
      scheduled = cents(scheduled + events[cursor++].amount);
    allowance = cents(allowance + (budgets.get(date) ?? 0));
    days.push({
      date,
      scheduled,
      budget: cents(scheduled - allowance),
      historical:
        dailyRate === null
          ? null
          : cents(scheduled - Math.round(dailyRate * (i + 1))),
    });
  }
  return {
    days,
    events,
    dailyAverage: dailyRate === null ? null : Math.round(dailyRate),
  };
}

function planCategories(
  data: Data,
  current: Period,
  day: string,
  lastDay: string,
  windows: Map<string, Window>,
  planning: boolean,
  held?: Map<string, number>,
) {
  let outsideSpent = 0,
    envelopeSpent = 0;
  const rows: CategoryBalance[] = [];
  const budgets = new Map<string, number>();
  const rules = planning
    ? [...data.targets].sort((a, b) => a.from.localeCompare(b.from))
    : [];
  const exceptions = new Map(
    (planning ? data.overrides : []).map((o) => [
      o.period + ":" + o.categoryId,
      o.amount,
    ]),
  );
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const names = new Map((data.budgets ?? []).map((b) => [b.id, b.name]));
  for (const [id, name] of names)
    if (!categories.has(id)) categories.set(id, { id, name, archived: true });
  categories.set("", { id: "", name: "Uncategorized" });
  categories.set("$outside", {
    id: "$outside",
    name: "Outside selected accounts",
  });
  const active = new Map<string, Target>();
  let carry = new Map<string, number>();
  let reserves = new Map<string, number>();
  const assignment = purchaseAssignment(data);
  let ruleIndex = 0;
  for (const {
    period,
    count,
    spent,
    installments,
    committed,
  } of windows.values()) {
    for (const [id, t] of active)
      if (t.once && t.from !== period.start) active.delete(id);
    while (ruleIndex < rules.length && rules[ruleIndex].from < period.end) {
      const rule = rules[ruleIndex++];
      if (rule.inactive || (rule.once && rule.from !== period.start))
        active.delete(rule.categoryId);
      else active.set(rule.categoryId, rule);
    }
    const nextCarry = new Map<string, number>();
    const nextReserves = new Map<string, number>();
    const projecting = period.start >= current.start;
    let discretionary = 0;
    const owners = displayCoverage(
      data.categories,
      active,
      period.start,
      planning ? data.overrides : [],
    );
    // A migrated owner can keep its ID even after its old category has
    // been reassigned. Only transfers between limits address that ID directly.
    const own = (id: string) =>
      owners.get(id) ?? (active.has(id) ? "$outside" : id);
    const moveOwner = (id: string) => (active.has(id) ? id : own(id));
    const grouped = new Map<string, number>();
    const direct = new Map<string, number>();
    // Subcategory balances are a breakdown for display, never rows in the
    // household totals or new allowances in the cash forecast.
    const nested = new Map<string, LimitBalance[]>();
    if (period.start === current.start) {
      for (const [id, rule] of active)
        if (rule.limits?.length)
          nested.set(
            id,
            rule.limits.map((limit) => ({
              ...limit,
              name: categories.get(limit.categoryId)?.name ?? limit.categoryId,
              carry: 0,
              spent: 0,
              remaining: 0,
            })),
          );
    }
    const limitsFor = nested.size
      ? limitLookup(data.categories, period.start, [...nested.values()].flat())
      : undefined;
    const selected = planAccounts(data, period.start);
    for (const t of spent) {
      if (selected && !selected.includes(t.accountId)) continue;
      for (const [index, s] of allocations(t).entries()) {
        const { id: category, envelope } = assignment(t, s.categoryId, index);
        const id =
          envelope && owners.has(category) ? "$outside" : own(category);
        const accounts = active.get(id)?.accounts;
        const filtered = accounts && !accounts.includes(t.accountId);
        if (
          period.start === current.start &&
          (envelope || filtered || !owners.has(category))
        ) {
          if (planning && envelope)
            envelopeSpent = cents(envelopeSpent - s.amount);
          else outsideSpent = cents(outsideSpent - s.amount);
        }
        if (filtered) {
          addAmount(grouped, "$outside", -s.amount);
        } else {
          addAmount(direct, category, -s.amount);
          addAmount(grouped, id, -s.amount);
          if (limitsFor && !envelope && nested.has(id))
            for (const limit of limitsFor(category))
              limit.spent = cents(limit.spent - s.amount);
        }
      }
    }
    const eligible = (owner: string, accountId: string) => {
      const accounts = active.get(owner)?.accounts;
      return (
        (!selected || selected.includes(accountId)) &&
        (!accounts || accounts.includes(accountId))
      );
    };
    const heldByTarget = new Map<string, Installment[]>();
    for (const [id, list] of installments) {
      const owner = own(id);
      heldByTarget.set(owner, [
        ...(heldByTarget.get(owner) ?? []),
        ...list.filter((part) => eligible(owner, part.accountId)),
      ]);
    }
    const upcoming = new Map<string, number>();
    for (const payment of committed) {
      const owner = own(payment.categoryId);
      if (eligible(owner, payment.accountId))
        addAmount(upcoming, owner, payment.amount);
    }
    const changes = planning
      ? (data.plans?.filter((p) => p.period === period.start) ?? [])
      : [];
    // Only discretionary carry changes hands. Installments follow the
    // occurrence, including across a category move or a split.
    const inherited = new Map<string, number>();
    for (const p of changes) {
      if (p.type === "split") {
        const shares = splitCarry(
          carry.get(p.categoryId) ?? 0,
          p.lines.map((l) => l.weight),
        );
        carry.delete(p.categoryId);
        p.lines.forEach((line, i) =>
          addAmount(carry, line.categoryId, shares[i]),
        );
      } else if (p.type === "merge") {
        for (const line of p.lines) {
          addAmount(carry, p.categoryId, carry.get(line.categoryId) ?? 0);
          carry.delete(line.categoryId);
        }
      } else if (p.type === "nest" && active.has(p.categoryId)) {
        // Keep this opening amount even if the new parent won't roll over
        // next period. Bills already follow their own occurrence above.
        for (const line of p.lines) {
          const amount = line.rollover ? (carry.get(line.categoryId) ?? 0) : 0;
          carry.delete(line.categoryId);
          addAmount(inherited, p.categoryId, amount);
          if (limitsFor && owners.get(line.root) === p.categoryId)
            for (const limit of limitsFor(line.root))
              limit.carry = cents(limit.carry + amount);
        }
      }
    }
    const computed = new Map<string, CategoryBalance>();
    const savings = new Map<string, Map<string, number>>();
    for (const { id, name } of categories.values()) {
      const rule = active.get(id);
      const parts = heldByTarget.get(id) ?? [];
      const rollover = !!rule?.rollover || parts.some((p) => p.spread);
      const saved = parts.reduce(
        (n, p) => n + (reserves.get(p.occurrence) ?? 0),
        0,
      );
      const opening = cents(
        (rule?.rollover ? (carry.get(id) ?? 0) : 0) +
          (inherited.get(id) ?? 0) +
          saved,
      );
      let bills = 0;
      const allocation = new Map<string, number>();
      for (const part of parts) {
        const previous = reserves.get(part.occurrence) ?? 0;
        // Leave rounding cents for the final due period.
        const base = Math.floor(part.amount / part.count);
        const expected = base * (part.count - part.periodsLeft);
        const unfunded = part.amount - previous;
        const contribution =
          part.periodsLeft === count
            ? unfunded
            : count *
              (previous === expected
                ? base
                : Math.floor(unfunded / part.periodsLeft));
        bills = cents(bills + contribution);
        if (part.periodsLeft > count)
          allocation.set(part.occurrence, previous + contribution);
      }
      const override = exceptions.get(period.start + ":" + id);
      let amount = rule
        ? rule.amount *
          (rule.schedule ? occurrences(rule.schedule, period) : count)
        : 0;
      if (rule?.strategy === "refill")
        amount = Math.max(0, rule.amount - opening + saved);
      if (rule?.strategy === "balance" && rule.by) {
        const n = periodCount(data, period.start, rule.by);
        const left = Math.max(0, rule.amount - opening + saved);
        amount = n > 0 ? (count >= n ? left : Math.floor(left / n) * count) : 0;
      }
      if (rule?.snooze && period.start < rule.snooze) amount = 0;
      const target = cents(override ?? amount + bills);
      const available = cents(target + opening);
      const spending = grouped.get(id) ?? 0;
      const remaining = cents(available - spending);
      const planned = !!rule || override !== undefined;
      const coveredBy = !planned && own(id) !== id ? own(id) : undefined;
      const roots = rule?.branches ?? [id, ...(rule?.include ?? [])];
      computed.set(id, {
        categoryId: id,
        name: planned ? (names.get(id) ?? name) : name,
        budgetId: planned ? id : undefined,
        reportCategory: planned
          ? roots.length === 1
            ? roots[0]
            : null
          : undefined,
        target,
        carry: opening,
        available,
        spent: spending,
        remaining,
        rollover,
        override: override !== undefined,
        bills,
        coveredBy,
        directSpent: direct.get(id) ?? 0,
        unplanned:
          !coveredBy && !rule && !parts.length && override === undefined,
        committed: upcoming.get(id) ?? 0,
        reserved: [...allocation.values()].reduce((s, x) => s + x, 0),
      });
      savings.set(id, allocation);
    }
    function move(from: string, to: string, requested: number) {
      const src = computed.get(moveOwner(from)),
        dest = computed.get(moveOwner(to));
      if (!src || !dest || src === dest) return;
      const value = Math.min(
        requested,
        Math.max(0, src.remaining - (src.reserved ?? 0)),
      );
      for (const [row, change] of [
        [src, -value],
        [dest, value],
      ] as const) {
        row.available = cents(row.available + change);
        row.remaining = cents(row.remaining + change);
        row.moved = cents((row.moved ?? 0) + change);
      }
    }
    for (const p of changes)
      if (p.type === "move") move(p.source, p.destination, p.amount);
    const ordered = [...active.values()]
      .filter((t) => t.coverFrom)
      .sort(
        (a, b) =>
          (a.priority ?? 0) - (b.priority ?? 0) ||
          a.categoryId.localeCompare(b.categoryId),
      );
    for (const rule of ordered) {
      const deficit = computed.get(rule.categoryId)?.remaining ?? 0;
      if (deficit < 0) move(rule.coverFrom!, rule.categoryId, -deficit);
    }
    for (const [id, row] of computed) {
      const { remaining, available, spent: spending } = row;
      const limits = nested.get(id);
      if (limitsFor && limits) {
        row.limits = limits;
        for (const limit of limits) {
          // An exhausted parent removes spending room. Only the category
          // that exceeded its own limit should show a negative balance.
          const own = cents(limit.amount + limit.carry - limit.spent);
          let room = remaining;
          for (const parent of limitsFor(limit.categoryId)) {
            if (parent === limit) continue;
            room = Math.min(
              room,
              cents(parent.amount + parent.carry - parent.spent),
            );
          }
          limit.remaining = Math.min(own, Math.max(0, room));
        }
      }
      const rule = active.get(id);
      const allocation = savings.get(id)!;
      const visible = id && id !== "$outside" && !categories.get(id)?.archived;
      if (
        period.start === current.start &&
        (row.budgetId ||
          visible ||
          spending ||
          available ||
          row.bills ||
          row.directSpent)
      )
        rows.push(row);
      let free = Math.max(
        0,
        remaining - (projecting ? (row.committed ?? 0) : 0),
      );
      let reserved = 0;
      for (const [occurrence, wanted] of allocation) {
        const held = Math.min(wanted, free);
        free -= held;
        reserved += held;
        nextReserves.set(occurrence, held);
      }
      // Future windows assume everyday allowance is spent. Only reserved bill
      // funds roll into those projections; actuals always use real spending.
      row.reserved = reserved;
      if (rule?.rollover && !projecting) {
        const balance = remaining - reserved;
        nextCarry.set(id, rule.deficit ? balance : Math.max(0, balance));
      }
      if (projecting) discretionary = cents(discretionary + free);
    }
    if (projecting && discretionary) {
      const begin = period.start < day ? day : period.start;
      const duration = daysBetween(begin, period.end);
      const whole = Math.floor(discretionary / duration);
      const count = Math.min(duration, daysBetween(begin, lastDay) + 1);
      for (let i = 0; i < count; i++) {
        budgets.set(
          addDays(begin, i),
          whole + (i < discretionary % duration ? 1 : 0),
        );
      }
    }
    if (held && period.start === current.start)
      for (const [occurrence, amount] of nextReserves)
        held.set(occurrence, amount);
    carry = nextCarry;
    reserves = nextReserves;
  }
  return { rows, budgets, outsideSpent, envelopeSpent };
}

// Use the same occurrence balances as the plan. A bill already matched to
// posted cash must never be subtracted a second time from envelope funding.
export function billReserves(data: Data, day: string) {
  const held = new Map<string, number>();
  if (data.plans?.some((p) => p.type === "trash")) return held;
  const accounts = data.accounts.filter(
    (a) => !a.excluded && a.currency === data.settings.currency,
  );
  const ids = new Set(accounts.map((a) => a.id));
  const posted = data.transactions.filter(
    (t) => !t.pending && !t.excluded && t.date <= day && ids.has(t.accountId),
  );
  const bills = data.bills.filter((b) => ids.has(b.accountId));
  const period = periodAt(data, day);
  const { windows } = makeWindows(
    data,
    day,
    period,
    day,
    posted,
    bills,
    ids,
    true,
  );
  planCategories(data, period, day, day, windows, true, held);
  return held;
}

export function calculate(
  data: Data,
  date: string,
  filters: Filters = {},
): Result {
  const period = periodAt(data, date);
  const currency = filters.currency || data.settings.currency;
  const accounts = data.accounts.filter(
    (a) => !a.excluded && a.currency === currency,
  );
  const accountIds = new Set(accounts.map((a) => a.id));
  const posted = data.transactions.filter(
    (t) => !t.pending && !t.excluded && accountIds.has(t.accountId),
  );
  const cashAccounts = accounts.filter(
    (a) =>
      !a.archived &&
      a.kind === "cash" &&
      (!filters.accountId || a.id === filters.accountId),
  );
  const cashIds = new Set(cashAccounts.map((a) => a.id));
  const bills = data.bills.filter((b) => accountIds.has(b.accountId));
  const planning =
    currency === data.settings.currency &&
    !data.plans?.some((p) => p.type === "trash");
  const horizon = filters.horizon ?? 30;
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 366)
    throw new RangeError("Choose 1 to 366 forecast days");
  const lastDay = addDays(date, horizon - 1);
  const { windows, events } = makeWindows(
    data,
    date,
    period,
    lastDay,
    posted,
    bills,
    cashIds,
    planning,
  );
  const { rows, budgets, outsideSpent, envelopeSpent } = planCategories(
    data,
    period,
    date,
    lastDay,
    windows,
    planning,
  );
  const reportEntries = posted.map((row) => {
    const t = budgetPortion(row);
    if (t.type !== "expense") return t;
    const principal = principalOnly(data, t.id);
    if (!principal) return t;
    const amount = t.amount + principal;
    return {
      ...t,
      amount,
      splits: undefined,
      type: amount === 0 ? ("transfer" as const) : t.type,
    };
  });
  const result = reports(data, date, period, reportEntries, accounts, filters);
  const dailyRate = historicalRate(
    data,
    posted.map(budgetPortion),
    cashAccounts,
    period,
  );
  const sum = (key: "target" | "carry" | "available" | "spent" | "remaining") =>
    cents(rows.reduce((n, r) => n + r[key], 0));
  const planned = { target: 0, carry: 0, available: 0, spent: 0, remaining: 0 };
  for (const r of rows)
    if (r.budgetId) {
      for (const k of [
        "target",
        "carry",
        "available",
        "spent",
        "remaining",
      ] as const)
        planned[k] = cents(planned[k] + r[k]);
    }
  return {
    period,
    currency,
    rows,
    planned,
    outsideSpent,
    envelopeSpent,
    target: sum("target"),
    carry: sum("carry"),
    available: sum("available"),
    spent: sum("spent"),
    remaining: sum("remaining"),
    ...result,
    forecast: forecast(date, horizon, result.cash, dailyRate, events, budgets),
  };
}
