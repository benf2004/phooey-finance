import { applyEnvelope, validateEnvelopes } from "./envelopes";
import { calendarLocked, namedBudget, migrateBudgets } from "./named";
import {
  activeTargets,
  applyPlanning,
  descendants,
  scheduleConflict,
  validateTargets,
} from "./planning";
import { applyWealth, validateWealth } from "./wealth";
import { autoMatchTransfers } from "./transfers";
import { matchScheduled } from "./planned-postings";
import { z } from "zod";
import type { Action, Data, EditBatch, Target } from "./model";
import { dateInZone, periodAt, validateSchedule } from "./engine-calendar";
import { accountFor, applyLedger, day, key, minor } from "./server/ledger";

const planningCurrencies = new Set(Intl.supportedValuesOf("currency"));
export const schedule = z
  .object({
    anchor: day,
    unit: z.enum(["day", "week", "month", "year", "twice-monthly"]),
    interval: z.number().int().min(1).max(366),
  })
  .refine(validateSchedule);
export const settings = z.object({
  activated: day.optional(),
  name: z.string().trim().min(1).max(70),
  currency: z
    .string()
    .refine(
      (code) => planningCurrencies.has(code),
      "Choose a supported planning currency.",
    ),
  timeZone: z.string().min(1).max(80),
  schedule,
});
export const bill = z.object({
  id: key,
  name: z.string().trim().min(1).max(120),
  accountId: key,
  toAccountId: key.optional(),
  categoryId: key.optional(),
  amount: minor.refine((x) => x !== 0),
  due: day,
  repeat: schedule.optional(),
  autoPost: z.boolean().optional(),
  autoStart: day.optional(),
  reminderDays: z.number().int().min(0).max(365).optional(),
  skipped: z.array(day).max(5000).optional(),
  reverted: z.array(day).max(5000).optional(),
  paused: z.boolean().optional(),
  pausedFrom: day.optional(),
  pauses: z
    .array(z.object({ start: day, end: day }))
    .max(1000)
    .optional(),
  versions: z
    .array(z.object({ from: day, amount: minor.refine((x) => x !== 0) }))
    .max(5000)
    .optional(),
  changed: z
    .array(z.object({ date: day, amount: minor.refine((x) => x !== 0) }))
    .max(5000)
    .optional(),
  ends: day.optional(),
  from: day,
  mode: z.enum(["due", "spread", "scheduled"]),
});
export const target = z.object({
  once: z.boolean().optional(),
  branches: z.array(key).min(1).max(5000).optional(),
  limits: z
    .array(z.object({ categoryId: key, amount: minor.nonnegative() }))
    .max(5000)
    .optional(),
  categoryId: key,
  from: day,
  amount: minor.nonnegative(),
  rollover: z.boolean(),
  schedule: schedule.optional(),
  inactive: z.boolean().optional(),
  deficit: z.boolean().optional(),
  priority: z.number().int().nonnegative().optional(),
  accounts: z.array(key).max(5000).optional(),
  include: z.array(key).max(5000).optional(),
  coverFrom: key.optional(),
  strategy: z.enum(["fixed", "refill", "balance"]).optional(),
  by: day.optional(),
  snooze: day.optional(),
});
function requireCategory(data: Data, id: string) {
  if (!data.categories.some((c) => c.id === id && !c.archived))
    throw Error("Choose an active category.");
}
function requireOwner(data: Data, id: string) {
  if (!data.budgets?.some((b) => b.id === id)) requireCategory(data, id);
}
function writeTarget(data: Data, t: z.infer<typeof target>) {
  requireOwner(data, t.categoryId);
  for (const id of t.branches ?? []) requireCategory(data, id);
  for (const limit of t.limits ?? []) requireCategory(data, limit.categoryId);
  if (t.once && t.schedule)
    throw Error("Choose one period or a recurring schedule.");
  if (t.strategy === "balance" && (!t.by || t.by < t.from))
    throw Error("Choose a deadline on or after the start.");
  if (t.strategy && t.strategy !== "fixed" && !t.rollover)
    throw Error("Balance and refill targets require rollover.");
  if (
    t.accounts?.some(
      (id) =>
        !data.accounts.some(
          (a) => a.id === id && a.currency === data.settings.currency,
        ),
    )
  )
    throw Error("Choose accounts in the planning currency.");
  if (periodAt(data, t.from).start !== t.from)
    throw Error("Choose the first day of a period.");
  if (
    !t.inactive &&
    !t.rollover &&
    data.bills.some(
      (b) =>
        b.categoryId === t.categoryId &&
        b.mode === "spread" &&
        (b.repeat || b.due >= t.from),
    )
  )
    throw Error("Spreading this bill requires rollover.");
  data.targets = data.targets.filter(
    (v) => v.categoryId !== t.categoryId || v.from !== t.from,
  );
  data.targets.push(t);
  data.overrides = data.overrides.filter(
    (v) => v.categoryId !== t.categoryId || v.period !== t.from,
  );
}

// Converting existing limits records the source identities, not a snapshot of
// their balances. A correction to an earlier purchase must replay the transfer.
function nestLimits(data: Data, parent: Target, sources: string[]) {
  const from = parent.from;
  if (parent.once)
    throw Error("Choose a repeating parent limit to keep the existing limits.");
  const taking = new Set(sources);
  if (
    taking.size !== sources.length ||
    taking.has(parent.categoryId) ||
    parent.branches?.length !== 1
  )
    throw Error("Choose one parent and each existing limit only once.");
  const active = activeTargets(data, from);
  const children = new Set(
    descendants(data.categories, parent.branches[0], from).slice(1),
  );
  const selected = new Set(parent.limits?.map((l) => l.categoryId));
  if (data.overrides.some((o) => o.period >= from && taking.has(o.categoryId)))
    throw Error(
      "Restore the regular subcategory limit before adding its parent.",
    );
  if (data.targets.some((t) => t.from > from && taking.has(t.categoryId)))
    throw Error(
      "Resolve future subcategory limit changes before adding the parent.",
    );
  if (
    [
      parent,
      ...active.values(),
      ...data.targets.filter((t) => t.from > from),
    ].some((t) => t.coverFrom && taking.has(t.coverFrom))
  )
    throw Error(
      "Change the rule that covers overspending from this subcategory first.",
    );
  const affected = new Set([...sources, parent.categoryId]);
  // If the user just combined a grandchild under this child in this same
  // period, move the original sources forward together in one event.
  const previous = (data.plans ?? []).filter(
    (p) => p.period === from && p.type === "nest" && affected.has(p.categoryId),
  );
  if (
    data.plans?.some((p) => {
      if (p.period < from || previous.includes(p)) return false;
      if (p.type === "move")
        return taking.has(p.source) || taking.has(p.destination);
      return (
        (p.type === "split" || p.type === "merge" || p.type === "nest") &&
        (affected.has(p.categoryId) ||
          p.lines.some((l) => affected.has(l.categoryId)))
      );
    })
  )
    throw Error(
      "Review scheduled moves and changes to these limits before combining them.",
    );
  const lines = sources.map((id) => {
    const old = active.get(id);
    if (!old)
      throw Error(
        "A subcategory limit has changed. Refresh the budget and try again.",
      );
    const roots = old.branches ?? [id, ...(old.include ?? [])];
    if (roots.length !== 1)
      throw Error(
        "Edit the shared limit before including its categories under this parent.",
      );
    const [root] = roots;
    if (
      !children.has(root) ||
      !selected.has(root) ||
      old.limits?.some((l) => !selected.has(l.categoryId))
    )
      throw Error(
        "Keep every existing subcategory limit under the selected parent.",
      );
    if (
      old.once ||
      old.schedule ||
      old.coverFrom ||
      (old.snooze && old.snooze > from) ||
      (old.strategy && old.strategy !== "fixed")
    )
      throw Error(
        "Change the existing subcategory to a fixed limit for each period before combining.",
      );
    if (
      JSON.stringify(old.accounts?.slice().sort()) !==
      JSON.stringify(parent.accounts?.slice().sort())
    )
      throw Error(
        "Choose the same accounts for the parent and subcategory limits.",
      );
    return { categoryId: id, root, rollover: old.rollover };
  });
  for (const p of previous) if (p.type === "nest") lines.push(...p.lines);
  // Retire only the versions being replaced, in one pass even for a large
  // category tree. Earlier rules still drive the opening balances.
  data.targets = [
    ...data.targets.filter((t) => t.from !== from || !taking.has(t.categoryId)),
    ...sources.map((categoryId) => ({
      categoryId,
      from,
      amount: 0,
      rollover: false,
      inactive: true,
    })),
  ];
  data.plans = [
    ...(data.plans ?? []).filter((p) => !previous.includes(p)),
    {
      id: crypto.randomUUID(),
      type: "nest",
      categoryId: parent.categoryId,
      period: from,
      lines,
    },
  ];
}

export function applyActions(
  data: Data,
  actions: Action | Action[],
  allowMatching = true,
) {
  const list = Array.isArray(actions) ? actions : [actions];
  if (!list.length || list.length > 250)
    throw Error("Send between 1 and 250 edits.");
  // Limit creation may include setup, new categories and several independent
  // limits. Only publish those edits once all dated assignments are valid.
  if (list.some((a) => a?.kind === "budget")) {
    // The editor only replaces category, target and override arrays. Mixed
    // requests can include in-place ledger edits and need a complete copy.
    const setupOnly = list.every(
      (a) =>
        a?.kind === "budget" ||
        a?.kind === "settings" ||
        a?.kind === "category" ||
        (a?.kind === "plan" && a.value?.type === "accounts"),
    );
    const next = setupOnly
      ? { ...data, settings: { ...data.settings }, plans: data.plans?.slice() }
      : structuredClone(data);
    applyList(next, list, allowMatching);
    return Object.assign(data, next);
  }
  return applyList(data, list, allowMatching);
}
function applyList(data: Data, list: Action[], allowMatching: boolean) {
  const scan = list.some((a) => a?.kind === "matchTransfers");
  const previous =
    allowMatching &&
    !scan &&
    list.some((a) =>
      [
        "transaction",
        "editRows",
        "resolvePending",
        "restoreRows",
        "account",
      ].includes(a?.kind),
    )
      ? new Map(data.transactions.map((t) => [t.id, t]))
      : undefined;
  const archived = new Set(
    data.accounts.filter((a) => a.archived).map((a) => a.id),
  );
  // Undo and redo replay an exact snapshot. Only extend batches actually
  // created by this request when the matching pass links one of their rows.
  const batches = new Set<EditBatch>();
  for (const a of list) {
    if (!a || typeof a !== "object") throw Error("Invalid edit.");
    if (a.kind === "matchTransfers") {
      if (!allowMatching)
        throw Error(
          "Finish the current import or bank sync before matching transfers.",
        );
      continue;
    }
    if (applyLedger(data, a)) {
      if (a.kind === "editRows") batches.add(data.edits!.at(-1)!);
      continue;
    }
    if (applyWealth(data, a)) continue;
    if (applyPlanning(data, a)) continue;
    if (applyEnvelope(data, a)) continue;
    switch (a.kind) {
      case "settings": {
        const next = settings.parse(a.value);
        const today = dateInZone(next.timeZone);
        const previous = data.settings;
        if (
          previous.currency !== next.currency &&
          (data.targets.length ||
            data.overrides.length ||
            data.bills.length ||
            data.goals?.length ||
            data.funding?.length ||
            data.envelopes?.length ||
            data.projects?.length)
        )
          throw Error(
            "Existing targets use " +
              previous.currency +
              ". Keep the planning currency unchanged.",
          );
        let history = previous.history ?? [];
        const old = previous.schedule;
        if (
          calendarLocked(data) &&
          (old.anchor !== next.schedule.anchor ||
            old.unit !== next.schedule.unit ||
            old.interval !== next.schedule.interval)
        ) {
          const boundary = periodAt(data, today).end;
          if (next.schedule.anchor !== boundary)
            throw Error(
              "Begin the new schedule on " +
                boundary +
                " to preserve previous periods.",
            );
          if (old.anchor < boundary) history = [...history, old];
          const conflict = scheduleConflict(data, next.schedule);
          if (conflict)
            throw Error(
              "Choose a schedule that keeps " +
                conflict +
                " as a period start for the planned change.",
            );
          if (
            data.targets.some(
              (x) =>
                x.from >= boundary &&
                periodAt({ settings: next }, x.from).start !== x.from,
            )
          )
            throw Error(
              "Remove future target changes that fall between the new start dates first.",
            );
          if (
            data.overrides.some(
              (x) =>
                x.period >= boundary &&
                periodAt({ settings: next }, x.period).start !== x.period,
            )
          )
            throw Error(
              "Clear future exceptions that fall between the new start dates first.",
            );
        }
        data.settings = { ...next, history, activated: previous.activated };
        break;
      }
      case "budget": {
        const { id, name } = namedBudget.parse(a.value);
        if (
          a.value.strategy === "balance" &&
          !day.safeParse(a.value.by).success
        )
          throw Error("Choose a valid deadline on or after the start.");
        const existing = data.budgets?.find((b) => b.id === id);
        if (
          !existing &&
          data.categories.some((c) => c.id === id) &&
          !data.targets.some((t) => t.categoryId === id) &&
          !data.overrides.some((o) => o.categoryId === id)
        )
          throw Error("Use a new ID for this limit.");
        const roots = z.array(key).min(1).max(5000).parse(a.value.categories);
        const rule = target.parse({
          ...a.value,
          categoryId: id,
          branches: roots,
          include: undefined,
          inactive: false,
        });
        const sources = z.array(key).max(5000).optional().parse(a.value.absorb);
        if (sources?.length) nestLimits(data, rule, sources);
        data.budgets = [
          ...(data.budgets ?? []).filter((b) => b.id !== id),
          {
            ...existing,
            id,
            name,
            version: 1,
            legacyCategoryId: data.categories.some((c) => c.id === id)
              ? id
              : undefined,
          },
        ];
        writeTarget(data, rule);
        data.settings.activated ??= rule.from;
        break;
      }
      case "endBudget": {
        const { id, from } = z.object({ id: key, from: day }).parse(a);
        if (
          !data.targets.some((t) => t.categoryId === id) &&
          !data.overrides.some((o) => o.categoryId === id)
        )
          throw Error("Choose a limit to end.");
        writeTarget(data, {
          categoryId: id,
          from,
          amount: 0,
          inactive: true,
          rollover: false,
        });
        break;
      }
      case "target": {
        writeTarget(data, target.parse(a.value));
        break;
      }
      case "clearTarget": {
        const { categoryId, from } = z
          .object({ categoryId: key, from: day })
          .parse(a);
        requireOwner(data, categoryId);
        const boundary = periodAt(data, dateInZone(data.settings.timeZone)).end;
        if (from < boundary)
          throw Error("Only future recurring changes can be removed.");
        if (periodAt(data, from).start !== from)
          throw Error("Choose the first day of a period.");
        if (
          data.plans?.some(
            (p) =>
              (p.type === "split" || p.type === "merge" || p.type === "nest") &&
              p.period === from &&
              (p.categoryId === categoryId ||
                p.lines.some((l) => l.categoryId === categoryId)),
          )
        )
          throw Error(
            "Linked limits must stay together. Change the limits in another period.",
          );
        const index = data.targets.findIndex(
          (t) => t.categoryId === categoryId && t.from === from,
        );
        if (index < 0)
          throw Error("No recurring change starts in this period.");
        // Removing this version restores the preceding rule. A one-time exception
        // on the same date remains an independent choice.
        data.targets.splice(index, 1);
        break;
      }
      case "override":
      case "clearOverride": {
        const o = z
          .object({ categoryId: key, period: day })
          .parse(a.kind === "override" ? a.value : a);
        requireOwner(data, o.categoryId);
        if (periodAt(data, o.period).start !== o.period)
          throw Error("Choose a period start.");
        data.overrides = data.overrides.filter(
          (v) => v.categoryId !== o.categoryId || v.period !== o.period,
        );
        if (a.kind === "override")
          data.overrides.push({
            ...o,
            amount: minor.nonnegative().parse(a.value.amount),
          });
        break;
      }
      case "bill": {
        const b = bill.parse(a.value);
        const account = accountFor(data, b.accountId);
        if (b.categoryId) requireCategory(data, b.categoryId);
        if (b.from > b.due)
          throw Error("Choose a start on or before the due date.");
        if (
          b.mode !== "scheduled" &&
          (!b.categoryId ||
            b.amount >= 0 ||
            account.currency !== data.settings.currency ||
            b.toAccountId)
        )
          throw Error("Choose an expense category in your planning currency.");
        if (
          b.toAccountId &&
          (b.toAccountId === b.accountId ||
            accountFor(data, b.toAccountId).currency !== account.currency ||
            b.amount >= 0)
        )
          throw Error(
            "Choose two different accounts with matching currencies.",
          );
        if (
          [...(b.changed ?? []), ...(b.versions ?? [])].some(
            (e) => Math.sign(e.amount) !== Math.sign(b.amount),
          )
        )
          throw Error("Each occurrence must keep its payment direction.");
        if (b.repeat) b.repeat.anchor = b.due;
        if (b.autoPost && !b.autoStart)
          b.autoStart = dateInZone(data.settings.timeZone);
        data.bills = data.bills.filter((v) => v.id !== b.id);
        data.bills.push(b);
        break;
      }
      case "delete":
        if (a.entity !== "bill") throw Error("Unknown record.");
        data.bills = data.bills.filter((b) => b.id !== a.id);
        break;
      default:
        throw Error("Unknown budget edit.");
    }
  }
  if (
    list.some((a) =>
      [
        "target",
        "budget",
        "endBudget",
        "category",
        "envelope",
        "clearOverride",
        "override",
        "plan",
        "clearTarget",
        "removeCategory",
        "settings",
      ].includes(a.kind),
    )
  ) {
    validateTargets(data);
    const issues = migrateBudgets(data);
    if (issues.length) throw Error(issues[0]);
  }
  if (list.some((a) => a.kind === "transaction" || a.kind === "bill"))
    matchScheduled(data);
  // Resolve the whole batch before matching. A later row can introduce an
  // equally plausible partner for an earlier payment or consume its refund.
  const edits = batches.size
    ? data.edits?.filter((e) => batches.has(e) && !e.undone)
    : undefined;
  if (scan) autoMatchTransfers(data, undefined, edits);
  else if (previous) {
    const candidates = new Set<string>();
    for (const row of data.transactions) {
      const old = previous.get(row.id);
      if (
        !old ||
        old.accountId !== row.accountId ||
        old.date !== row.date ||
        old.amount !== row.amount ||
        old.pending !== row.pending ||
        (old.splits?.length && !row.splits?.length) ||
        archived.has(row.accountId)
      )
        candidates.add(row.id);
    }
    autoMatchTransfers(data, candidates, edits);
  }
  if (data.envelopes?.length || data.funding?.length) validateEnvelopes(data);
  if (data.assets?.length) validateWealth(data);
  return data;
}
