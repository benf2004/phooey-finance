import { budgetPortion } from "./transfers";
import { occurrenceDate, periodAt, periodCount } from "./engine-calendar";
import { allocations, cents } from "./engine-reports";
import type { Data, Result } from "./model";
import { descendants, type Goal, type Project } from "./planning";

export function trackerEntries(data: Data) {
  const ids = new Set(
    data.accounts
      .filter((a) => !a.excluded && a.currency === data.settings.currency)
      .map((a) => a.id),
  );
  return data.transactions
    .map(budgetPortion)
    .filter((t) => !t.pending && !t.excluded && ids.has(t.accountId))
    .sort((a, b) => b.date.localeCompare(a.date));
}
export function projectSummary(data: Data, p: Project) {
  const explicit = new Set(p.entries);
  const rule = p.match.trim().toLocaleLowerCase();
  const entries = trackerEntries(data).filter(
    (t) =>
      t.type === "expense" &&
      t.date >= p.start &&
      (!p.end || t.date <= p.end) &&
      (explicit.has(t.id) ||
        (rule &&
          [t.payee, t.note, ...(t.tags ?? [])].some((field) =>
            field?.toLocaleLowerCase().includes(rule),
          ))),
  );
  const lines = p.lines.map((line) => {
    let spent = 0;
    for (const t of entries) {
      const ids = descendants(data.categories, line.categoryId, t.date);
      for (const s of allocations(t))
        if (ids.includes(s.categoryId)) spent -= s.amount;
    }
    return { ...line, spent: cents(spent), left: cents(line.limit - spent) };
  });
  const spent = cents(entries.reduce((sum, t) => sum - t.amount, 0));
  return { entries, spent, lines, left: cents(p.limit - spent) };
}

export function goalScenario(
  data: Data,
  balances: Result["balances"],
  goal: Goal,
  today: string,
) {
  const account = balances.find((a) => a.accountId === goal.accountId);
  const ids = new Set(goal.entries);
  const contributions = trackerEntries(data)
    .filter((t) => ids.has(t.id))
    .reduce((sum, t) => sum + t.amount, 0);
  const balance = goal.accountId
    ? (account?.balance ?? null)
    : cents(goal.balance + contributions);
  if (balance === null)
    return { balance, needed: null, required: null, finish: null };
  const needed = Math.max(0, cents(goal.target - balance));
  const first = periodAt(data, today);
  const periods = goal.due ? periodCount(data, first.start, goal.due) : 0;
  const required = periods ? Math.ceil(needed / periods) : null;
  const steps = goal.contribution
    ? Math.ceil(needed / goal.contribution)
    : null;
  let finish: string | null = needed ? null : today;
  if (steps && steps <= 100000) {
    const schedule = data.settings.schedule;
    try {
      const boundary = schedule.anchor;
      const prior =
        boundary > today ? periodCount(data, first.start, boundary) - 1 : 0;
      if (prior && steps <= prior) {
        let date = first.start;
        for (let n = 1; n < steps; n++) date = periodAt(data, date).end;
        finish = date < today ? today : date;
      } else {
        const anchor = prior ? boundary : first.start;
        // Retain the original anchor so a short month cannot shift a deadline.
        const offset = periodCount(data, boundary, anchor) - 1;
        const date = occurrenceDate(schedule, offset + steps - prior - 1);
        finish = date < today ? today : date;
      }
    } catch {
      /* Beyond the supported date range. */
    }
  }
  return { balance, needed, required, finish };
}
