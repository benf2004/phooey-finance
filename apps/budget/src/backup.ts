// Shared, deterministic restore preview. Only ledger records cross this
// boundary. Membership, credentials, queued work and revision history never do.
import { validateAllocation, validTransferAccounts } from "./transfers";
import { z } from "zod";
import { settings, schedule, target, bill } from "./actions";
import { migrateBudgets, namedBudget } from "./named";
import {
  envelope,
  allocation,
  fundingReview,
  fundingSettings,
  validateEnvelopes,
} from "./envelopes";
import { category, goal, project, event, validatePlanning } from "./planning";
import { asset, price, view, rate, validateWealth } from "./wealth";
import { dateInZone, periodAt } from "./engine-calendar";
import { inputFor, supportedCurrency } from "./currency";
import {
  key,
  minor,
  day,
  entrySchema,
  ruleSchema,
  payeeSchema,
  tagSchema,
  templateSchema,
  validateRefund,
} from "./server/ledger";
import type { Data, Transaction } from "./model";

const account = z
  .object({
    id: key,
    name: z.string().trim().min(1).max(100),
    currency: z.string().regex(/^[A-Z]{3}$/),
    kind: z.enum(["cash", "credit", "asset", "loan"]),
    balance: minor,
    date: day,
    archived: z.boolean().optional(),
    providerId: z.string().max(512).optional(),
    groupId: z.string().trim().min(1).max(120).optional(),
    logo: z.string().max(8).optional(),
    creditLimit: minor.nonnegative().optional(),
    includeCredit: z.boolean().optional(),
    excluded: z.boolean().optional(),
    precision: z.number().int().min(0).max(4).optional(),
  })
  .refine((a) => supportedCurrency(a.currency, a.precision));
export const transferOriginSchema = z.object({
  type: z.enum(["expense", "income", "transfer"]),
  categoryId: key.optional(),
  edited: z.boolean().optional(),
  automatic: z.boolean(),
  allocated: minor.optional(),
});
const entry = entrySchema.extend({
  id: key,
  source: z.enum(["manual", "simplefin", "csv"]).optional(),
  providerId: z.string().min(1).max(512).optional(),
  transferId: key.optional(),
  dismissed: z.array(key).optional(),
  transferOrigin: transferOriginSchema.optional(),
  paymentId: key.optional(),
  payeeId: key.optional(),
  ruleId: key.optional(),
  rawPayee: z.string().max(500).optional(),
  edited: z.boolean().optional(),
  review: z.boolean().optional(),
});
const schema = z.object({
  settings: settings.extend({ history: z.array(schedule).optional() }),
  accounts: z.array(account),
  categories: z.array(category.extend({ id: key })),
  transactions: z.array(entry),
  rules: z.array(ruleSchema.extend({ id: key })),
  bills: z.array(bill),
  observations: z.array(
    z.object({ accountId: key, date: day, balance: minor }),
  ),
  targets: z.array(target),
  overrides: z.array(
    z.object({ categoryId: key, period: day, amount: minor.nonnegative() }),
  ),
  payees: z.array(payeeSchema.extend({ id: key })).default([]),
  tags: z.array(tagSchema.extend({ id: key })).default([]),
  templates: z
    .array(
      templateSchema.extend({
        id: key,
        entry: entrySchema.extend({ id: key }),
      }),
    )
    .default([]),
  goals: z.array(goal).default([]),
  budgets: z.array(namedBudget).default([]),
  envelopes: z.array(envelope).default([]),
  funding: z.array(fundingSettings).max(1).default([]),
  allocations: z.array(allocation).default([]),
  reviews: z.array(fundingReview).default([]),
  projects: z.array(project).default([]),
  plans: z.array(event).default([]),
  assets: z.array(asset).default([]),
  prices: z.array(price).default([]),
  rates: z.array(rate).default([]),
  views: z.array(view).default([]),
});
type Contents = z.output<typeof schema>;
const collections = (Object.keys(schema.shape) as (keyof Contents)[]).filter(
  (k) => k !== "settings",
);
function identity(row: Contents[(typeof collections)[number]][number]) {
  if ("id" in row) return row.id;
  if ("accountId" in row) return JSON.stringify([row.accountId, row.date]);
  return JSON.stringify([
    row.categoryId,
    "period" in row ? row.period : row.from,
  ]);
}
function unique(ids: string[], label: string) {
  if (new Set(ids).size !== ids.length)
    throw Error("Duplicate " + label + " in backup.");
}
export function checkLinks(d: Data) {
  const accounts = new Map(d.accounts.map((a) => [a.id, a]));
  const cats = new Set(d.categories.map((c) => c.id));
  const requireAccount = (id?: string) => {
    if (id && !accounts.has(id))
      throw Error("A record references a missing account.");
  };
  const requirePlanAccount = (id?: string) => {
    requireAccount(id);
    if (id && accounts.get(id)?.currency !== d.settings.currency)
      throw Error("A linked planning account uses a different currency.");
  };
  const requireCategory = (id?: string) => {
    if (id && !cats.has(id))
      throw Error("A record references a missing category.");
  };
  const pairs = new Map<string, Transaction[]>();
  const providers: string[] = [];
  unique(
    d.transactions.map((t) => t.id),
    "transaction ID",
  );
  for (const t of d.transactions) {
    requireAccount(t.accountId);
    requireCategory(t.categoryId);
    if (t.providerId)
      providers.push(JSON.stringify([t.accountId, t.providerId]));
    if (t.splits?.length) {
      if (
        t.categoryId ||
        t.splits.some((s) => Math.sign(s.amount) !== Math.sign(t.amount)) ||
        t.splits.reduce((a, b) => a + b.amount, 0) !== t.amount
      )
        throw Error("Split amounts must match their transaction.");
      for (const s of t.splits) requireCategory(s.categoryId);
    }
    if (t.transferOrigin) {
      requireCategory(t.transferOrigin.categoryId);
      if (!t.transferId || (t.transferOrigin.type === "income" && t.amount < 0))
        throw Error("Invalid original transfer details.");
    }
    if (t.transferId) {
      if (t.type !== "transfer" || t.categoryId || t.splits?.length)
        throw Error("Invalid transfer.");
      pairs.set(t.transferId, [...(pairs.get(t.transferId) ?? []), t]);
    }
    if (t.refundOf) validateRefund(d, t);
    if (t.refundSplit !== undefined && !t.refundOf)
      throw Error("A refund is missing its purchase.");
    if (!!t.originalCurrency !== (t.originalAmount !== undefined))
      throw Error("Missing original currency or amount.");
  }
  unique(providers, "bank transaction");
  for (const pair of pairs.values()) {
    if (pair.some((t) => t.transferOrigin?.allocated !== undefined)) {
      validateAllocation(pair, accounts);
      continue;
    }
    const [a, b] = pair;
    if (
      pair.length !== 2 ||
      a.transferOrigin?.automatic !== b.transferOrigin?.automatic ||
      !validTransferAccounts(a, b) ||
      a.amount * b.amount >= 0 ||
      (accounts.get(a.accountId)?.currency ===
        accounts.get(b.accountId)?.currency &&
        a.amount + b.amount !== 0)
    )
      throw Error("Include both matching sides of each transfer.");
  }
  for (const t of d.templates ?? []) {
    requireAccount(t.entry.accountId);
    requireCategory(t.entry.categoryId);
    t.entry.splits?.forEach((s) => requireCategory(s.categoryId));
  }
  for (const o of d.observations) requireAccount(o.accountId);
  const budgetIds = new Set(d.budgets?.map((b) => b.id));
  for (const b of d.budgets ?? []) {
    if (b.legacyCategoryId && (b.legacyCategoryId !== b.id || !cats.has(b.id)))
      throw Error("Check the original category for " + b.name + ".");
    if (!b.legacyCategoryId && cats.has(b.id))
      throw Error("A budget ID conflicts with a category.");
  }
  for (const o of d.overrides) {
    if (!budgetIds.has(o.categoryId)) requireCategory(o.categoryId);
  }
  for (const p of d.plans ?? [])
    if (p.type === "accounts") p.accounts.forEach(requireAccount);
  for (const f of d.funding ?? []) f.accounts.forEach(requireAccount);
  for (const e of d.envelopes ?? []) e.categories.forEach(requireCategory);
  for (const p of d.payees ?? []) requireCategory(p.categoryId);
  for (const b of d.bills) {
    if (b.mode === "scheduled") requireAccount(b.accountId);
    else requirePlanAccount(b.accountId);
    requireAccount(b.toAccountId);
    if (
      b.toAccountId &&
      accounts.get(b.toAccountId)?.currency !==
        accounts.get(b.accountId)?.currency
    )
      throw Error("A scheduled transfer needs matching currencies.");
    requireCategory(b.categoryId);
  }
  for (const r of d.rules) {
    requireCategory(r.categoryId);
    requireAccount(r.accountId);
  }
  for (const goal of d.goals ?? []) requirePlanAccount(goal.accountId);
  for (const p of d.projects ?? [])
    for (const line of p.lines) requireCategory(line.categoryId);
  for (const t of d.targets) {
    t.accounts?.forEach(requirePlanAccount);
    t.branches?.forEach(requireCategory);
    t.limits?.forEach((l) => requireCategory(l.categoryId));
  }
}
function validate(contents: Contents): Data {
  const d: Data = { ...contents, revision: 0, trash: [], edits: [] };
  dateInZone(d.settings.timeZone);
  for (const name of collections) unique(contents[name].map(identity), name);
  checkLinks(d);
  for (const rule of [...d.targets, ...d.overrides]) {
    const date = "from" in rule ? rule.from : rule.period;
    if (periodAt(d, date).start !== date)
      throw Error("Check budget period boundaries before restoring this plan.");
  }
  validatePlanning(d);
  validateEnvelopes(d);
  validateWealth(d);
  return d;
}
// Use the same stable identities as the D1 reader. Version one and unwrapped
// exports have no display names of their own, so merging cannot overwrite a
// household's renamed budget with an inferred category name.
function preparePlan(contents: Contents, current?: Contents) {
  const d: Data = { ...contents, revision: 0 };
  const original = new Set(contents.budgets.map((b) => b.id));
  migrateBudgets(d);
  const retained = new Map(current?.budgets.map((b) => [b.id, b]));
  contents.budgets = (d.budgets ?? []).map((budget) =>
    original.has(budget.id) ? budget : (retained.get(budget.id) ?? budget),
  );
}
export function backupEnvelope(data: Data) {
  const contents = schema.parse(data);
  preparePlan(contents);
  validate(contents);
  return {
    format: "phooey-budget",
    version: 2,
    created: new Date().toISOString(),
    data: contents,
  };
}
export type RestoreMode = "replace" | "merge";
export type Resolution = Record<string, "current" | "backup">;
// A nested limit, the retired child versions and their rollover event must
// travel together. A second conversion in the same period can replace the
// event ID and include more children, so follow links from both snapshots.
function* nestedConflicts(base: Contents, incoming: Contents) {
  const links = new Map<string, string[]>();
  const index = (data: Contents) => {
    const rows = new Map<
      string,
      Contents["targets"][number] | Contents["plans"][number]
    >();
    for (const p of data.plans) {
      if (p.type !== "nest") continue;
      const event = "plans:" + p.id;
      rows.set(event, p);
      for (const { categoryId } of [p, ...p.lines]) {
        const key = "targets:" + JSON.stringify([categoryId, p.period]);
        if (!links.has(event)) links.set(event, []);
        if (!links.has(key)) links.set(key, []);
        links.get(event)!.push(key);
        links.get(key)!.push(event);
      }
    }
    for (const t of data.targets) rows.set("targets:" + identity(t), t);
    return rows;
  };
  const current = index(base);
  const backup = index(incoming);
  for (const first of links.keys()) {
    const group = new Set([first]);
    for (const key of group) {
      for (const next of links.get(key) ?? []) group.add(next);
      links.delete(key);
    }
    const keys = [...group];
    if (!keys.some((k) => current.has(k)) || !keys.some((k) => backup.has(k)))
      continue;
    const changed = keys.filter(
      (k) => JSON.stringify(current.get(k)) !== JSON.stringify(backup.get(k)),
    );
    if (!changed.length) continue;
    const active = (rows: typeof current) =>
      keys.flatMap((k) => {
        const row = rows.get(k);
        return row && "from" in row && !row.inactive ? [row] : [];
      });
    yield {
      key: changed.find((k) => current.has(k) && backup.has(k)) ?? first,
      keys,
      current: active(current),
      backup: active(backup),
    };
  }
}

export function previewRestore(
  current: Data,
  raw: unknown,
  mode: RestoreMode,
  choices: Resolution = {},
) {
  const parsed = z.object({
    format: z.literal("phooey-budget"),
    version: z.union([z.literal(1), z.literal(2)]),
    data: schema,
  });
  const incoming =
    raw &&
    typeof raw === "object" &&
    ("format" in raw || "version" in raw || "data" in raw)
      ? parsed.parse(raw).data
      : schema.parse(raw);
  const base = schema.parse(current);
  preparePlan(base);
  preparePlan(incoming, mode === "merge" ? base : undefined);
  validate(incoming);
  if (mode === "merge") {
    // Transactions store only an account ID and integer minor units. Neither
    // conflict choice can preserve their meaning if that ID changes currency.
    const currencies = new Map(base.accounts.map((a) => [a.id, a.currency]));
    for (const account of incoming.accounts) {
      const existing = currencies.get(account.id);
      if (existing && existing !== account.currency)
        throw Error(
          "The same account ID uses a different currency in this backup. Review " +
            account.name +
            " before restoring.",
        );
    }
  }
  if (
    mode === "merge" &&
    incoming.settings.currency !== base.settings.currency &&
    (incoming.budgets.length ||
      incoming.targets.length ||
      incoming.overrides.length ||
      incoming.envelopes.length ||
      incoming.goals.length ||
      incoming.funding.length ||
      incoming.bills.length ||
      incoming.projects.length)
  ) {
    throw Error(
      "The backup uses another planning currency. Replace the household or choose a backup in " +
        base.settings.currency +
        ".",
    );
  }
  const conflicts: {
    key: string;
    name: string;
    current: string;
    backup: string;
  }[] = [];
  let added = 0,
    removed = 0,
    updated = 0,
    unchanged = 0;
  const describe = (
    row: Contents[(typeof collections)[number]][number],
    records: Contents,
  ) => {
    const amount = (value: number, currency = records.settings.currency) =>
      currency + " " + inputFor(value, currency);
    if ("envelopeId" in row) {
      const target = records.envelopes.find((e) => e.id === row.envelopeId);
      return [
        target?.name ?? row.envelopeId,
        row.date,
        amount(row.amount),
        row.source,
      ].join(" · ");
    }
    if ("status" in row && "items" in row)
      return [row.date, row.status, row.items.length + " contributions"].join(
        " · ",
      );
    if ("days" in row && "accounts" in row)
      return [
        row.days + " days",
        ...row.accounts.map(
          (id) => records.accounts.find((a) => a.id === id)?.name ?? id,
        ),
      ].join(" · ");
    if ("categories" in row && "target" in row)
      return [row.name, amount(row.target), row.archived ? "Archived" : row.due]
        .filter(Boolean)
        .join(" · ");
    if (
      "categoryId" in row &&
      ("from" in row || "period" in row) &&
      "amount" in row &&
      !("name" in row)
    )
      return [
        records.budgets.find((b) => b.id === row.categoryId)?.name ??
          row.categoryId,
        "from" in row ? row.from : row.period,
        amount(row.amount),
        ...("limits" in row && row.limits
          ? row.limits.map(
              (l) =>
                (records.categories.find((c) => c.id === l.categoryId)?.name ??
                  l.categoryId) +
                " " +
                amount(l.amount),
            )
          : []),
      ].join(" · ");
    return "balance" in row && "currency" in row
      ? row.name + " · " + amount(row.balance, row.currency)
      : "name" in row
        ? String(row.name)
        : "payee" in row
          ? row.date +
            " · " +
            row.payee +
            " · " +
            amount(
              row.amount,
              records.accounts.find((a) => a.id === row.accountId)?.currency,
            )
          : identity(row);
  };
  const linked = new Map<string, "current" | "backup">();
  if (mode === "merge") {
    for (const group of nestedConflicts(base, incoming)) {
      conflicts.push({
        key: group.key,
        name: "Linked limits and rollover",
        current:
          group.current.map((t) => describe(t, base)).join(" / ") || "Ended",
        backup:
          group.backup.map((t) => describe(t, incoming)).join(" / ") || "Ended",
      });
      for (const key of group.keys)
        linked.set(key, choices[group.key] ?? "current");
    }
  }
  for (const name of collections) {
    const source = incoming[name];
    const prev = base[name];
    const map = new Map(prev.map((r) => [identity(r), r]));
    const incomingIds = new Set(source.map(identity));
    // Only a selected linked change may replace a version or event absent
    // from the file. Other records retain normal additive merge semantics.
    for (const id of map.keys()) {
      if (incomingIds.has(id)) continue;
      if (mode === "replace" || linked.get(name + ":" + id) === "backup") {
        map.delete(id);
        removed++;
      }
    }
    for (const row of source) {
      const id = identity(row),
        left = map.get(id),
        key = name + ":" + id;
      if (linked.get(key) === "current") continue;
      if (!left) {
        map.set(id, row);
        added++;
        continue;
      }
      if (JSON.stringify(left) === JSON.stringify(row)) {
        unchanged++;
        continue;
      }
      if (mode === "merge" && !linked.has(key)) {
        conflicts.push({
          key,
          name,
          current: describe(left, base),
          backup: describe(row, incoming),
        });
        if (choices[key] !== "backup") continue;
        if (
          "status" in left &&
          left.status === "resolved" &&
          "status" in row &&
          row.status === "pending"
        )
          throw Error(
            "Keep the current funding decision. This review was already resolved.",
          );
      }
      updated++;
      map.set(id, row);
    }
    if (mode === "merge")
      Object.assign(incoming, { [name]: [...map.values()] });
  }
  if (mode === "merge") {
    incoming.settings = {
      ...base.settings,
      activated: base.settings.activated ?? incoming.settings.activated,
    };
  }
  const summary = { added, removed, updated, unchanged, conflicts };
  try {
    const next = validate(incoming);
    next.revision = current.revision;
    return { ...summary, next };
  } catch (error) {
    // Both snapshots were parsed and the backup validated before merging.
    // A combination of choices can still conflict with a later dated rule.
    // Keep the controls available, but never return an invalid ledger.
    if (!conflicts.length) throw error;
    return { ...summary, next: undefined, error };
  }
}

export function planRestore(...args: Parameters<typeof previewRestore>) {
  const result = previewRestore(...args);
  if (!result.next) throw result.error;
  return result;
}
