import { skipped } from "../planned-postings";
import type {
  Action,
  Category,
  Data,
  Period,
  Schedule,
  Target,
  Transaction,
} from "../model";
import {
  addDays,
  occurrenceDate,
  periodAt,
  validateSchedule,
} from "../engine-calendar";
import { amount, amountFor } from "./format";
import { parseTags } from "../server/categorization";

export function currentTarget(data: Data, categoryId: string, start: string) {
  return data.targets.reduce<Target | undefined>(
    (latest, target) =>
      target.categoryId === categoryId &&
      target.from <= start &&
      (!latest || target.from > latest.from)
        ? target
        : latest,
    undefined,
  );
}

export type TargetEdit = {
  category?: Category;
  name: string;
  period: Period;
  value: string;
  temporary: boolean;
  rollover: boolean;
  schedule?: Schedule;
  id: string;
};
export function targetActions(edit: TargetEdit): Action[] {
  const categoryId = edit.category?.id ?? edit.id;
  const start = edit.period.start;
  const actions: Action[] = [];
  const name = edit.name.trim();
  if (!name) throw new Error("Give this category a name.");
  if (edit.category?.name !== name)
    actions.push({ kind: "category", value: { id: categoryId, name } });
  const cents = amount(edit.value, true);
  actions.push(
    edit.temporary
      ? {
          kind: "override",
          value: { categoryId, period: start, amount: cents },
        }
      : {
          kind: "target",
          value: {
            categoryId,
            from: start,
            amount: cents,
            rollover: edit.rollover,
            schedule: edit.schedule,
          },
        },
  );
  return actions;
}

export function schedulePreview(s: Schedule) {
  if (!validateSchedule(s)) return [];
  try {
    return [0, 1, 2].map((i) => ({
      start: occurrenceDate(s, i),
      end: occurrenceDate(s, i + 1),
    }));
  } catch {
    return [];
  }
}
export function paymentMatches(
  data: Data,
  account: string,
  day: string,
  selected?: string,
) {
  // Recent unpaid and upcoming dates remain selectable for payments made off-schedule.
  const matched = new Set(
    data.transactions.map((t) => t.occurrence).filter(Boolean),
  );
  const close = (date: string) =>
    day && date >= addDays(day, -45) && date <= addDays(day, 90);
  return data.bills
    .filter((b) => b.accountId === account)
    .flatMap((bill) => {
      const dates = new Set([bill.due]);
      if (selected?.startsWith(bill.id + ":"))
        dates.add(selected.slice(bill.id.length + 1));
      if (bill.repeat && day) {
        // Locate the previous occurrence without cycling through every historical period.
        const schedule = { ...bill.repeat, anchor: bill.due };
        const stub = { settings: { ...data.settings, schedule, history: [] } };
        let date = periodAt(stub, addDays(day, -45)).start;
        while (date <= addDays(day, 90)) {
          if (date >= bill.due) dates.add(date);
          date = periodAt(stub, date).end;
        }
      }
      return [...dates].flatMap((date) => {
        const occurrence = bill.id + ":" + date;
        return selected === occurrence ||
          (!matched.has(occurrence) &&
            !skipped(bill, date) &&
            (date === bill.due || close(date)))
          ? [{ bill, occurrence, date }]
          : [];
      });
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
export type Draft = {
  id: string;
  current?: Transaction;
  type: "income" | "expense" | "refund" | "transfer";
  accountId: string;
  to: string;
  date: string;
  payee: string;
  value: string;
  note: string;
  pending: boolean;
  categoryId: string;
  currency?: string;
  parts: { categoryId: string; value: string; tags?: string; note?: string }[];
  occurrence?: string;
};
// Compute in currency minor units, using the same parser as the saved transaction.
export function splitBalance(
  draft: Pick<Draft, "value" | "parts">,
  currency: string,
) {
  try {
    const total = amountFor(draft.value, currency);
    const assigned = draft.parts.reduce(
      (sum, part) =>
        sum + (part.value.trim() ? amountFor(part.value, currency) : 0),
      0,
    );
    const empty = draft.parts.findIndex((part) => !part.value.trim());
    const remaining = total - assigned;
    return {
      remaining,
      empty,
      valid:
        remaining === 0 &&
        empty < 0 &&
        draft.parts.length >= 2 &&
        draft.parts.every((p) => p.categoryId),
    };
  } catch {
    return { remaining: null, empty: -1, valid: false };
  }
}
export function transactionAction(draft: Draft): Action {
  const {
    accountId,
    date,
    type,
    payee,
    note,
    pending,
    occurrence,
    categoryId,
    current,
  } = draft;
  const parse = (v: string) =>
    draft.currency ? amountFor(v, draft.currency) : amount(v);
  const total = parse(draft.value);
  if (type === "transfer" && !current) {
    if (!draft.to || draft.to === accountId)
      throw new Error("Choose a different destination account.");
    return {
      kind: "transfer",
      amount: total,
      date,
      from: accountId,
      to: draft.to,
      occurrence: occurrence || undefined,
    };
  }
  const sign =
    type === "expense" || (type === "transfer" && (current?.amount ?? 0) < 0)
      ? -1
      : 1;
  const splits = draft.parts.length
    ? draft.parts.map((part) => ({
        categoryId: part.categoryId,
        amount: sign * parse(part.value),
        ...(part.note?.trim() && { note: part.note.trim() }),
        ...(part.tags?.trim() && { tags: parseTags(part.tags) }),
      }))
    : undefined;
  if (
    splits &&
    (splits.length < 2 ||
      splits.reduce((n, s) => s.amount + n, 0) !== sign * total)
  )
    throw new Error(
      "Split this purchase between at least two categories and match the amount above.",
    );
  if (!payee.trim()) throw new Error("Enter the name on the transaction.");
  return {
    kind: "transaction",
    value: {
      id: current?.id ?? draft.id,
      accountId,
      date,
      payee: payee.trim(),
      note: note.trim(),
      pending,
      type: type === "refund" ? "expense" : type,
      amount: sign * total,
      categoryId: splits ? undefined : categoryId || undefined,
      splits,
      occurrence: occurrence || undefined,
    },
  };
}
