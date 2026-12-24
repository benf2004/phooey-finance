import type { Bill, Data, Transaction } from "./model";
import {
  addDays,
  daysBetween,
  occurrenceDate,
  occurrences,
} from "./engine-calendar";
import { applyLedger } from "./server/ledger";

export function skipped(b: Bill, day: string) {
  return !!(
    (b.ends && day >= b.ends) ||
    (b.paused && (!b.pausedFrom || day >= b.pausedFrom)) ||
    b.pauses?.some((p) => day >= p.start && day < p.end) ||
    b.skipped?.includes(day)
  );
}
export function plannedAmount(b: Bill, day: string) {
  const revision = b.versions
    ?.filter((r) => r.from <= day)
    .sort((a, b) => b.from.localeCompare(a.from))[0];
  return (
    b.changed?.find((r) => r.date === day)?.amount ??
    revision?.amount ??
    b.amount
  );
}
export function dueDates(b: Bill, start: string, end: string) {
  if (end <= start || b.due >= end) return [];
  if (!b.repeat) return b.due >= start && !skipped(b, b.due) ? [b.due] : [];
  const schedule = { ...b.repeat, anchor: b.due };
  const offset =
    start > b.due ? occurrences(schedule, { start: b.due, end: start }) : 0;
  const count = occurrences(schedule, { start, end });
  if (count > 10000)
    throw Error("Choose a shorter period for scheduled activity.");
  return Array.from({ length: count }, (_, i) =>
    occurrenceDate(schedule, offset + i),
  ).filter((date) => !skipped(b, date));
}
const normalized = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");
const external = (t: Transaction) =>
  !!(t.importId || t.providerId || (t.source && t.source !== "manual"));

// Auto-posts are provisional. Keep the imported identity and metadata; only
// substitute an untouched automatic entry on an unambiguous exact match.
export function matchScheduled(data: Data) {
  let changes = 0;
  if (!data.bills.length) return changes;
  const byOccurrence = new Map(
    data.transactions.filter((t) => t.occurrence).map((t) => [t.occurrence, t]),
  );
  const matches = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (t.pending || t.occurrence || t.type === "transfer" || !external(t))
      continue;
    const options: string[] = [];
    for (const b of data.bills) {
      if (
        b.toAccountId ||
        b.accountId !== t.accountId ||
        normalized(b.name) !== normalized(t.payee)
      )
        continue;
      for (const day of dueDates(b, addDays(t.date, -3), addDays(t.date, 4))) {
        if (plannedAmount(b, day) !== t.amount || b.reverted?.includes(day))
          continue;
        const id = b.id + ":" + day;
        const previous = byOccurrence.get(id);
        if (
          !previous ||
          (previous.id.startsWith("auto-") && !previous.edited) ||
          (t.providerId &&
            previous.source === "csv" &&
            !previous.edited &&
            previous.date === t.date)
        )
          options.push(id);
      }
    }
    if (options.length === 1)
      matches.set(options[0], [...(matches.get(options[0]) ?? []), t]);
  }
  for (const [id, rows] of matches) {
    if (rows.length !== 1) continue;
    const t = rows[0],
      previous = byOccurrence.get(id);
    if (previous) {
      if (
        previous.transferId ||
        previous.paymentId ||
        previous.splits?.length ||
        data.transactions.some((x) => x.refundOf === previous.id)
      )
        continue;
      t.importId ??= previous.importId;
      t.note ??= previous.note;
      t.tags ??= previous.tags;
      for (const p of [...(data.projects ?? []), ...(data.goals ?? [])])
        if (p.entries)
          p.entries = p.entries.map((x) => (x === previous.id ? t.id : x));
      for (const a of data.assets ?? [])
        for (const e of a.activity ?? [])
          if (e.transactionId === previous.id) e.transactionId = t.id;
      data.transactions = data.transactions.filter((x) => x !== previous);
    }
    t.occurrence = id;
    if (!t.splits?.length)
      t.categoryId ??=
        previous?.categoryId ??
        data.bills.find((b) => id.startsWith(b.id + ":"))?.categoryId;
    changes++;
  }
  return changes;
}

export function runScheduled(data: Data, day: string) {
  let changed = matchScheduled(data);
  const matched = new Set(
    [
      ...data.transactions,
      ...(data.trash ?? []).flatMap((item) => item.rows),
    ].map((t) => t.occurrence),
  );
  for (const b of data.bills) {
    if (
      !b.autoPost ||
      b.paused ||
      !data.accounts.some((a) => a.id === b.accountId && !a.archived)
    )
      continue;
    const first = [b.autoStart ?? day, addDays(day, -366)].sort().at(-1)!;
    for (const date of dueDates(b, first, addDays(day, 1))) {
      const occurrence = b.id + ":" + date;
      if (matched.has(occurrence) || b.reverted?.includes(date)) continue;
      const amount = plannedAmount(b, date);
      if (b.toAccountId) {
        if (!data.accounts.some((a) => a.id === b.toAccountId && !a.archived))
          continue;
        applyLedger(data, {
          kind: "transfer",
          date,
          amount: Math.abs(amount),
          from: b.accountId,
          to: b.toAccountId,
          occurrence,
        });
        const auto = data.transactions.find((t) => t.occurrence === occurrence);
        if (auto) auto.id = "auto-" + auto.id;
      } else {
        const categoryId = data.categories.find(
          (c) => c.id === b.categoryId && !c.archived,
        )?.id;
        applyLedger(data, {
          kind: "transaction",
          value: {
            id: "auto-" + crypto.randomUUID(),
            date,
            payee: b.name,
            amount,
            type: amount < 0 ? "expense" : "income",
            categoryId,
            accountId: b.accountId,
            occurrence,
          },
        });
        const auto = data.transactions.find((t) => t.occurrence === occurrence);
        if (auto) auto.edited = false;
      }
      changed++;
      matched.add(occurrence);
    }
  }
  return changed;
}

export function repeatSuggestions(data: Data) {
  const groups = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (t.pending || t.occurrence || t.type === "transfer" || t.excluded)
      continue;
    const key = [t.accountId, normalized(t.payee), t.amount].join(":");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(t);
  }
  return [...groups.values()].flatMap((rows) => {
    if (rows.length < 3) return [];
    const [a, b, t] = rows
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-3);
    const d = daysBetween(a.date, b.date),
      e = daysBetween(b.date, t.date);
    if (
      data.bills.some(
        (b) =>
          b.accountId === t.accountId &&
          normalized(b.name) === normalized(t.payee),
      )
    )
      return [];
    const monthly = d >= 28 && d <= 31 && e >= 28 && e <= 31;
    if (!monthly && !(d === e && [7, 14].includes(d))) return [];
    const repeat = {
      anchor: t.date,
      unit: monthly ? ("month" as const) : ("week" as const),
      interval: monthly ? 1 : d / 7,
    };
    const due = occurrenceDate(repeat, 1);
    return [
      {
        id: "",
        name: t.payee,
        amount: t.amount,
        accountId: t.accountId,
        from: due,
        due,
        repeat: { ...repeat, anchor: due },
        mode: "scheduled" as const,
        categoryId: t.categoryId,
      },
    ];
  });
}
