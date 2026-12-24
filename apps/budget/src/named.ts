import { budgetPortion } from "./transfers";
import { z } from "zod";
import { addDays, periodAt } from "./engine-calendar";
import { allocations, cents } from "./engine-reports";
import { envelopeFor } from "./envelope-schema";
import {
  activeTargets,
  displayCoverage,
  parentAt,
  planAccounts,
  validateTargets,
} from "./planning";
import { principalOnly } from "./wealth";
import type {
  CategoryBalance,
  Data,
  LimitBalance,
  Result,
  Target,
  Transaction,
} from "./model";
import type { RegisterQuery } from "./client/format";

const key = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
export const namedBudget = z.object({
  id: key,
  name: z.string().trim().min(1).max(100),
  legacyCategoryId: key.optional(),
  version: z.literal(1).optional(),
});
export type NamedBudget = z.infer<typeof namedBudget>;
export type BudgetAction =
  | {
      kind: "budget";
      value: Pick<NamedBudget, "id" | "name"> &
        Omit<Target, "categoryId" | "branches" | "include" | "inactive"> & {
          categories: string[];
          absorb?: string[];
          once?: boolean;
        };
    }
  | { kind: "endBudget"; id: string; from: string };

export function hasPlan(d: Data) {
  return !!(
    d.settings.activated ||
    d.targets.some((t) => !t.inactive) ||
    d.overrides.length ||
    d.envelopes?.length
  );
}
export function calendarLocked(d: Data) {
  return !!(
    hasPlan(d) ||
    d.plans?.length ||
    d.settings.history?.length ||
    d.categories.some((c) => c.moves?.length) ||
    d.bills.length
  );
}

export function budgetConflicts(d: Data): string[] {
  const seen = new Set<string>();
  const conflicts: string[] = [];
  for (const b of d.budgets ?? []) {
    if (
      seen.has(b.id) ||
      !namedBudget.safeParse(b).success ||
      (b.legacyCategoryId && b.legacyCategoryId !== b.id)
    )
      conflicts.push("Check the budget identity for " + b.name + ".");
    seen.add(b.id);
  }
  const categories = new Set(d.categories.map((c) => c.id));
  const versions = new Set<string>();
  for (const r of [...d.targets, ...d.overrides]) {
    const date = "from" in r ? r.from : r.period;
    const id =
      ("from" in r ? "rule:" : "override:") + date + ":" + r.categoryId;
    if (
      versions.has(id) ||
      (!categories.has(r.categoryId) && !seen.has(r.categoryId))
    )
      conflicts.push(
        date + " — check the assignment for " + r.categoryId + ".",
      );
    versions.add(id);
  }
  try {
    validateTargets(d);
  } catch (error) {
    conflicts.push(
      error instanceof Error ? error.message : "Review the plan assignments.",
    );
  }
  return conflicts;
}

// Keep the original keys for every dated version, move and exception. Only
// names are materialized, so the source of historical amounts never changes.
export function migrateBudgets(d: Data): string[] {
  const names = new Map(d.categories.map((c) => [c.id, c.name]));
  const records = new Map((d.budgets ?? []).map((b) => [b.id, b]));
  const ids = new Set(
    [...d.targets.filter((t) => !t.inactive), ...d.overrides].map(
      (t) => t.categoryId,
    ),
  );
  const add: NamedBudget[] = [];
  for (const id of ids) {
    const name = names.get(id);
    if (!records.has(id) && name)
      add.push({ id, name, legacyCategoryId: id, version: 1 });
  }
  const proposed = add.length
    ? { ...d, budgets: [...(d.budgets ?? []), ...add] }
    : d;
  const conflicts = budgetConflicts(proposed);
  if (!conflicts.length && add.length) d.budgets = proposed.budgets;
  return conflicts;
}

export function budgetOwnerIds(d: Data, day: string) {
  const start = periodAt(d, day).start;
  const owners = displayCoverage(
    d.categories,
    activeTargets(d, start),
    start,
    d.overrides,
  );
  for (const c of d.categories) {
    const env = envelopeFor(d, c.id, day);
    if (env) owners.set(c.id, env.id);
  }
  return owners;
}
export function budgetOwners(d: Data, day: string) {
  const names = new Map(
    [...d.categories, ...(d.budgets ?? []), ...(d.envelopes ?? [])].map((c) => [
      c.id,
      c.name,
    ]),
  );
  return new Map(
    [...budgetOwnerIds(d, day)].map(([id, owner]) => [
      id,
      names.get(owner) ?? owner,
    ]),
  );
}

type Portion = {
  name: string;
  spent: number;
  transactionIds: string[];
  allowed: Record<string, string[]>;
};
export type BudgetRow = Omit<CategoryBalance, "limits"> &
  Portion & {
    budgetId: string;
    categories: string[];
    limits?: (LimitBalance & Portion)[];
  };
type OutsideRow = Portion & { categoryId: string };
type EnvelopeRow = Portion & { envelopeId: string };
function empty(): Pick<Portion, "allowed" | "transactionIds"> {
  return { transactionIds: [], allowed: Object.create(null) };
}
function include(row: Portion, tx: string, category: string) {
  if (!row.allowed[tx]) {
    row.transactionIds.push(tx);
    row.allowed[tx] = [];
  }
  row.allowed[tx].push(category);
}

// Look through linked refunds before consulting dated envelope ownership.
// The register still filters by the category on the displayed posting.
export function purchaseAssignment(data: Data) {
  const originals = new Map(data.transactions.map((t) => [t.id, t]));
  return (t: Transaction, category: string, index: number) => {
    const source = t.refundOf ? originals.get(t.refundOf) : undefined;
    const id = source
      ? (source.splits?.[t.refundSplit ?? index]?.categoryId ??
        source.categoryId ??
        "")
      : category;
    const envelope = envelopeFor(data, id, source?.date ?? t.date);
    return { id, envelope };
  };
}

// Return all caps on a portion's path, starting with the most specific.
// A cap tracks a share of its owner's spending. It never owns the purchase.
export function limitLookup<T extends { categoryId: string }>(
  categories: Data["categories"],
  day: string,
  limits: T[],
) {
  const byId = new Map(limits.map((limit) => [limit.categoryId, limit]));
  const parents = new Map(categories.map((c) => [c.id, parentAt(c, day)]));
  return (category: string) => {
    const found: T[] = [];
    let id: string | undefined = category;
    for (let depth = 0; id && depth < 3; depth++) {
      const limit = byId.get(id);
      if (limit) found.push(limit);
      id = parents.get(id);
    }
    return found;
  };
}

// Both Plan and the register refer to the original purchase. The query masks
// only the portions being totalled, leaving the editable ledger intact.
export function spendingPlan(data: Data, result: Result) {
  const { period, currency } = result;
  const rules = activeTargets(data, period.start);
  const owners = displayCoverage(
    data.categories,
    rules,
    period.start,
    data.overrides,
  );
  const budgets: BudgetRow[] = result.rows.flatMap(({ limits, ...r }) => {
    if (!r.budgetId) return [];
    const rule = rules.get(r.budgetId);
    const categories = rule?.branches ?? [r.budgetId, ...(rule?.include ?? [])];
    return [
      {
        ...r,
        budgetId: r.budgetId,
        categories,
        ...(limits && {
          limits: limits.map((limit) => ({ ...limit, ...empty() })),
        }),
        ...empty(),
      },
    ];
  });
  const caps = budgets.flatMap((row) => row.limits ?? []);
  const limitsFor =
    caps.length && limitLookup(data.categories, period.start, caps);
  const rows = new Map(budgets.map((r) => [r.budgetId, r]));
  const outside = new Map<string, OutsideRow>();
  const envelopes = new Map<string, EnvelopeRow>();
  const labels = new Map(data.categories.map((c) => [c.id, c.name]));
  const selected = planAccounts(data, period.start);
  const accounts = new Set(
    data.accounts
      .filter(
        (a) =>
          !a.excluded &&
          a.currency === currency &&
          (!selected || selected.includes(a.id)),
      )
      .map((a) => a.id),
  );
  const assignment = purchaseAssignment(data);
  for (const raw of data.transactions) {
    const t = budgetPortion(raw);
    if (
      t.type !== "expense" ||
      t.excluded ||
      t.pending ||
      !accounts.has(t.accountId) ||
      t.date < period.start ||
      t.date >= period.end
    )
      continue;
    const principal = principalOnly(data, t.id);
    if (principal && principal + t.amount === 0) continue;
    for (const [index, part] of (principal
      ? [{ categoryId: t.categoryId ?? "", amount: t.amount + principal }]
      : allocations(t)
    ).entries()) {
      const { id, envelope: env } = assignment(t, part.categoryId, index);
      const owner = owners.get(id);
      const row = owner ? rows.get(owner) : undefined;
      const filter = owner ? rules.get(owner)?.accounts : undefined;
      if (!env && row && (!filter || filter.includes(t.accountId))) {
        include(row, t.id, part.categoryId);
        if (limitsFor && row.limits)
          for (const limit of limitsFor(id))
            include(limit, t.id, part.categoryId);
        continue;
      }

      let bucket: Portion;
      if (env) {
        if (!envelopes.has(env.id))
          envelopes.set(env.id, {
            ...empty(),
            name: env.name,
            envelopeId: env.id,
            spent: 0,
          });
        bucket = envelopes.get(env.id)!;
      } else {
        if (!outside.has(id))
          outside.set(id, {
            ...empty(),
            name: labels.get(id) ?? "Uncategorized",
            categoryId: id,
            spent: 0,
          });
        bucket = outside.get(id)!;
      }
      include(bucket, t.id, part.categoryId);
      bucket.spent = cents(bucket.spent - part.amount);
    }
  }
  return {
    budgets,
    outside: [...outside.values()],
    envelopes: [...envelopes.values()],
    outsideSpent: cents([...outside.values()].reduce((n, r) => n + r.spent, 0)),
  };
}

export function planQuery(
  data: Data,
  result: Result,
  selection: Portion | Portion[],
  name?: string,
): RegisterQuery {
  const rows = Array.isArray(selection) ? selection : [selection];
  const principal: Record<string, number> = Object.create(null);
  const allowed: Record<string, string[]> = Object.create(null);
  for (const r of rows)
    for (const id of r.transactionIds) {
      const amount = principalOnly(data, id);
      if (amount) principal[id] = amount;
      allowed[id] = [...new Set([...(allowed[id] ?? []), ...r.allowed[id]])];
    }
  return {
    sourceIds: Object.keys(allowed),
    principal,
    allowed,
    budgetScope: name ?? (rows.length === 1 ? rows[0].name : "Budget spending"),
    currency: result.currency,
    type: "expense",
    status: "posted",
    start: result.period.start,
    end: addDays(result.period.end, -1),
    returnToPlan: true,
  };
}
