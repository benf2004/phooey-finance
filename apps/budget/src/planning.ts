import { z } from "zod";
import { addDays, dateInZone, periodAt, periodFor } from "./engine-calendar";
import type { Action, Category, Data, Schedule, Target } from "./model";

const key = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const date = z.iso.date();
const money = z.number().int().min(0).max(1e12);
const name = z.string().trim().min(1).max(100);
const ids = z.array(key).max(5000);
const base = z.object({ id: key, period: date });
const line = z.object({ categoryId: key, amount: money, weight: money });
export const event = z.discriminatedUnion("type", [
  base.extend({
    type: z.literal("split"),
    categoryId: key,
    lines: z.array(line).min(1).max(200),
  }),
  base.extend({
    type: z.literal("merge"),
    categoryId: key,
    lines: z.array(line).min(1).max(200),
    amount: money,
  }),
  base.extend({
    type: z.literal("nest"),
    categoryId: key,
    lines: z
      .array(z.object({ categoryId: key, root: key, rollover: z.boolean() }))
      .min(1)
      .max(5000),
  }),
  base.extend({
    type: z.literal("move"),
    source: key,
    destination: key,
    amount: money.positive(),
  }),
  base.extend({
    type: z.literal("accounts"),
    accounts: ids,
    all: z.boolean().optional(),
  }),
  base.extend({ type: z.literal("trash") }),
]);
export const goal = z.object({
  id: key,
  name,
  target: money.positive(),
  entries: ids.optional(),
  balance: money,
  contribution: money,
  due: date.optional(),
  accountId: key.optional(),
});
export const project = z.object({
  id: key,
  name,
  limit: money,
  entries: ids,
  match: z.string().trim().max(200),
  start: date,
  end: date.optional(),
  lines: z.array(z.object({ categoryId: key, limit: money })).max(250),
});
export const category = z.object({
  id: key
    .or(z.literal(""))
    .optional()
    .transform((id) => id || crypto.randomUUID()),
  name,
  archived: z.boolean().optional(),
  parentId: key.optional(),
  icon: key.optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  defaultTags: z.array(z.string().trim().min(1).max(70)).max(100).optional(),
  position: z.number().int().nonnegative().optional(),
  moves: z.array(z.object({ from: date, parentId: key.optional() })).optional(),
});
export type PlanEvent = z.infer<typeof event>;
export type Goal = z.infer<typeof goal>;
export type Project = z.infer<typeof project>;
export type PlanningAction =
  | { kind: "plan"; value: PlanEvent }
  | { kind: "orderCategories"; ids: string[] }
  | { kind: "revertOccurrence"; billId: string; date: string }
  | { kind: "goal"; value: Goal }
  | { kind: "project"; value: Project }
  | {
      kind: "removePlanning";
      entity: "plans" | "goals" | "projects";
      id: string;
    }
  | { kind: "removeCategory"; id: string; replace?: string };

export function parentAt(c: Category, day = "9999-12-31") {
  return c.moves?.length
    ? c.moves.filter((r) => r.from <= day).at(-1)?.parentId
    : c.parentId;
}
function chain(
  categories: Category[],
  id: string,
  day?: string,
  index?: Map<string, Category>,
) {
  const path: Category[] = [];
  let current = index ? index.get(id) : categories.find((c) => c.id === id);
  while (current) {
    if (path.includes(current))
      throw Error("A category cannot be its own parent.");
    if (path.length === 3) throw Error("Use up to three category levels.");
    path.unshift(current);
    const parent = parentAt(current, day);
    if (!parent) break;
    current = index
      ? index.get(parent)
      : categories.find((c) => c.id === parent);
    if (!current) throw Error("The parent category is missing.");
  }
  return path;
}
export function pathAt(categories: Category[], id: string, day?: string) {
  return chain(categories, id, day)
    .map((c) => c.name)
    .join(" › ");
}
export function descendants(
  categories: Category[],
  id: string,
  day?: string,
): string[] {
  if (!id) return [""];
  const found = new Set([id]);
  for (let i = 0; i < 2; i++)
    for (const c of categories)
      if (found.has(parentAt(c, day) ?? "")) found.add(c.id);
  return [...found];
}
export function activeTargets(d: Pick<Data, "targets">, start: string) {
  const map = new Map<string, Target>();
  for (const t of d.targets)
    if (
      t.from <= start &&
      (!map.has(t.categoryId) || map.get(t.categoryId)!.from < t.from)
    )
      map.set(t.categoryId, t);
  for (const [id, t] of map)
    if (t.inactive || (t.once && t.from !== start)) map.delete(id);
  return map;
}
export function coverage(
  categories: Category[],
  active: Map<string, Target>,
  start: string,
  overrides: Data["overrides"] = [],
  onConflict?: (id: string, first: string, next: string) => void,
) {
  const result = new Map<string, string>();
  // A purchase can contribute to only one target, even when a custom group
  // includes a whole branch.
  const children = new Map<string, string[]>();
  for (const c of categories) {
    const parent = parentAt(c, start);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), c.id]);
  }
  function visit(id: string, owner: string, depth = 1) {
    if (depth > 3) throw Error("Use up to three category levels.");
    if (result.has(id) && onConflict) {
      onConflict(id, result.get(id)!, owner);
      for (const child of children.get(id) ?? [])
        visit(child, owner, depth + 1);
      return;
    }
    if (result.has(id))
      throw Error(
        start +
          " — " +
          (categories.find((c) => c.id === id)?.name ?? id) +
          ": These limits overlap. Edit the existing limit or remove the overlapping category first.",
      );
    result.set(id, owner);
    for (const child of children.get(id) ?? []) visit(child, owner, depth + 1);
  }
  for (const [id, t] of active)
    if (!t.inactive) {
      for (const root of t.branches ?? [id, ...(t.include ?? [])])
        visit(root, id);
    }
  // A single-period target on an otherwise unfunded branch covers its
  // children for that period without adding a recurring rule.
  for (const o of overrides)
    if (o.period === start && !active.has(o.categoryId))
      visit(o.categoryId, o.categoryId);
  return result;
}
// An overlapping legacy record must still open for review. Quarantine only
// the disputed portions. All writes and restores use strict coverage above.
export function displayCoverage(
  categories: Category[],
  active: Map<string, Target>,
  start: string,
  overrides: Data["overrides"],
) {
  const disputed = new Set<string>();
  const owners = coverage(categories, active, start, overrides, (id) =>
    disputed.add(id),
  );
  for (const id of disputed) owners.delete(id);
  return owners;
}
export function categoryChange(
  data: Data,
  action: Extract<Action, { kind: "category" }>,
) {
  const c = category.parse(action.value);
  const all = data.categories;
  const prev = all.find((x) => x.id === c.id);
  if (
    !prev &&
    (data.budgets?.some((b) => b.id === c.id) ||
      data.envelopes?.some((e) => e.id === c.id))
  )
    throw Error("This ID is already in use.");
  if (
    c.archived &&
    !prev?.archived &&
    data.envelopes?.some((e) => !e.archived && e.categories.includes(c.id))
  )
    throw Error("Remove this category from its envelope first.");
  const effective = action.effective
    ? date.parse(action.effective)
    : periodAt(data, dateInZone(data.settings.timeZone)).start;
  if (action.effective && periodAt(data, effective).start !== effective)
    throw Error("Move at the start of a period.");
  if (
    c.archived &&
    !prev?.archived &&
    [
      ...activeTargets(data, effective).values(),
      ...data.targets.filter((t) => t.from > effective),
    ].some((t) => t.limits?.some((l) => l.categoryId === c.id))
  )
    throw Error("Remove the subcategory limit before archiving this category.");
  if (
    all.some(
      (x) => x.id !== c.id && x.name.toLowerCase() === c.name.toLowerCase(),
    )
  )
    throw Error("Choose a unique category name");
  if (
    c.parentId &&
    (!all.some((x) => x.id === c.parentId && !x.archived) ||
      c.parentId === c.id)
  )
    throw Error("Choose another active parent.");
  if (
    c.archived &&
    !prev?.archived &&
    all.some((x) => !x.archived && parentAt(x, effective) === c.id)
  )
    throw Error("Move subcategories first.");
  // A client can request a move but cannot rewrite the saved parent history.
  c.moves = prev?.moves;
  if (prev && parentAt(prev, effective) !== c.parentId) {
    const history = prev.moves ?? [
      { from: "0001-01-01", parentId: prev.parentId },
    ];
    c.moves = [
      ...history.filter((a) => a.from !== effective),
      { from: effective, parentId: c.parentId },
    ].sort((a, b) => a.from.localeCompare(b.from));
    c.parentId = c.moves.at(-1)?.parentId;
  }
  const next = prev ? all.map((v) => (v === prev ? c : v)) : [...all, c];
  validateTargets({ ...data, categories: next });
  data.categories = next;
}
export function validateTargets(d: Data) {
  const dates = new Set([
    "0001-01-01",
    ...d.categories.flatMap((c) => c.moves?.map((m) => m.from) ?? []),
    ...d.targets.map((t) => t.from),
    ...(d.envelopes ?? []).flatMap((e) =>
      e.until ? [e.from, e.until] : [e.from],
    ),
    ...d.overrides.map((o) => o.period),
  ]);
  const ids = new Map(d.categories.map((c) => [c.id, c]));
  const transfers = d.plans?.filter((p) => p.type === "nest");
  if (transfers?.length) {
    // Keep the dated transfer and all the versions it connects together,
    // including when a later edit or backup merge touches only one of them.
    const versions = new Map(
      d.targets.map((t) => [t.from + ":" + t.categoryId, t]),
    );
    const used = new Set<string>();
    for (const p of transfers) {
      const prefix = p.period + ":";
      if (
        !versions.has(prefix + p.categoryId) ||
        new Set(p.lines.map((line) => line.root)).size !== p.lines.length
      )
        throw Error("Check the original limits for this rollover.");
      for (const line of p.lines) {
        const key = prefix + line.categoryId;
        if (
          used.has(key) ||
          !versions.get(key)?.inactive ||
          !ids.has(line.root)
        )
          throw Error("Check the original limits for this rollover.");
        used.add(key);
      }
    }
  }
  const named = new Set(d.budgets?.map((b) => b.id));
  if (named.size !== (d.budgets?.length ?? 0)) throw Error("Duplicate budget.");
  if (d.envelopes?.some((e) => named.has(e.id) || ids.has(e.id)))
    throw Error("An envelope needs a unique ID.");
  for (const o of d.overrides)
    if (!ids.has(o.categoryId) && !activeTargets(d, o.period).has(o.categoryId))
      throw Error(o.period + " — no active budget for this exception.");
  if (ids.size !== d.categories.length) throw Error("Duplicate category.");
  for (const t of d.targets) {
    if (t.limits?.length) {
      if (
        t.inactive ||
        t.include?.length ||
        (t.branches && t.branches.length !== 1)
      )
        throw Error("Choose one parent category for subcategory limits.");
      const seen = new Set<string>();
      for (const limit of t.limits) {
        if (seen.has(limit.categoryId))
          throw Error("Choose each subcategory only once.");
        seen.add(limit.categoryId);
      }
    }
    if (t.strategy === "balance" && (!t.by || t.by < t.from))
      throw Error("A balance target needs a valid deadline.");
    if (t.strategy && t.strategy !== "fixed" && !t.rollover)
      throw Error("Balance targets need rollover.");
    if (
      (!ids.has(t.categoryId) &&
        (!named.has(t.categoryId) || (!t.inactive && !t.branches?.length))) ||
      (t.branches &&
        (!t.branches.length ||
          !!t.include?.length ||
          t.branches.some((i) => !ids.has(i)))) ||
      t.include?.some((i) => !ids.has(i)) ||
      (t.coverFrom && !ids.has(t.coverFrom) && !named.has(t.coverFrom))
    )
      throw Error("Unknown target category.");
  }
  for (const start of dates) {
    for (const c of d.categories) chain(d.categories, c.id, start, ids);
    const boundary = start === "0001-01-01" ? start : periodAt(d, start).start;
    const active = activeTargets(d, boundary);
    const owners = coverage(d.categories, active, boundary, d.overrides);
    for (const [id, t] of active) {
      const root = t.branches?.[0] ?? id;
      for (const limit of t.limits ?? [])
        if (limit.categoryId === root || owners.get(limit.categoryId) !== id)
          throw Error(
            boundary +
              " — " +
              (ids.get(limit.categoryId)?.name ?? "The selected category") +
              " must be a subcategory of " +
              (ids.get(root)?.name ?? "the parent") +
              ". Change its limit before moving it.",
          );
    }
    // Envelope activations can fall in the middle of a household period.
    for (const env of d.envelopes ?? []) {
      if (start < env.from || (env.until ? start >= env.until : env.archived))
        continue;
      for (const root of env.categories)
        for (const id of descendants(d.categories, root, start)) {
          if (owners.has(id))
            throw Error(
              start +
                " — " +
                (ids.get(id)?.name ?? id) +
                " overlaps another limit or envelope. Choose an unassigned category.",
            );
          owners.set(id, env.id);
        }
    }
    const done = new Set<string>();
    for (const [id] of active) {
      const path = new Set<string>();
      let current: string | undefined = id;
      while (current && !done.has(current)) {
        if (path.has(current))
          throw Error("Overspending rules cannot form a loop.");
        path.add(current);
        const next: string | undefined = active.get(current)?.coverFrom;
        current = next
          ? active.has(next)
            ? next
            : (owners.get(next) ?? next)
          : undefined;
      }
      for (const seen of path) done.add(seen);
    }
  }
}
export function validatePlanning(d: Data) {
  const categoryIds = new Set(
    [...d.categories, ...(d.budgets ?? [])].map((c) => c.id),
  );
  for (const c of d.categories) {
    category.parse(c);
    if (c.moves?.some((m, i) => i > 0 && m.from <= c.moves![i - 1].from))
      throw Error("Parent history must be in date order.");
  }
  const budgets = new Set<string>();
  for (const p of d.plans ?? []) {
    event.parse(p);
    if (periodAt(d, p.period).start !== p.period)
      throw Error("Plan dates must be period boundaries.");
    if (
      p.type === "move" &&
      (p.source === p.destination ||
        !categoryIds.has(p.source) ||
        !categoryIds.has(p.destination))
    )
      throw Error("Invalid budget move.");
    if (p.type === "split" || p.type === "merge" || p.type === "nest") {
      const ids = [p.categoryId, ...p.lines.map((l) => l.categoryId)];
      const key = p.categoryId + ":" + p.period;
      if (
        budgets.has(key) ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !categoryIds.has(id))
      )
        throw Error("Invalid category allocation.");
      if (p.type === "split" && !p.lines.some((l) => l.weight > 0))
        throw Error("Assign rollover weights.");
      budgets.add(key);
    }
  }
  for (const b of d.bills) {
    if (
      b.due < b.from ||
      (b.mode !== "scheduled" &&
        (b.amount >= 0 || b.toAccountId || !b.categoryId))
    )
      throw Error("Invalid scheduled payment.");
    if (
      [...(b.versions ?? []), ...(b.changed ?? [])].some(
        (r) => Math.sign(r.amount) !== Math.sign(b.amount),
      )
    )
      throw Error("A scheduled payment changes direction.");
  }
  for (const p of d.projects ?? []) project.parse(p);
  for (const g of d.goals ?? []) goal.parse(g);
  validateTargets(d);
}
export function splitCarry(total: number, weights: number[]) {
  if (
    !Number.isSafeInteger(total) ||
    !weights.length ||
    weights.some((w) => !Number.isSafeInteger(w) || w < 0)
  )
    throw Error("Invalid rollover amounts.");
  const sum = weights.reduce((s, w) => s + BigInt(w), 0n);
  if (!sum) throw Error("Choose how to divide the rollover.");
  // Largest remainder in stable input order, including negative balances.
  const shares = weights.map((w, i) => {
    const n = BigInt(Math.abs(total)) * BigInt(w);
    return { i, q: Number(n / sum), r: n % sum };
  });
  const extra = Math.abs(total) - shares.reduce((s, p) => s + p.q, 0);
  const order = [...shares].sort((a, b) => Number(b.r - a.r));
  for (let i = 0; i < extra; i++) order[i].q++;
  return shares.map((p) => (p.q ? (total < 0 ? -p.q : p.q) : 0));
}
// These dates belong to coordinated changes and can't be removed by
// clearing individual limits in the calendar dialog.
export function scheduleConflict(d: Data, schedule: Schedule) {
  return [
    ...(d.plans ?? []).map((p) => p.period),
    ...d.categories.flatMap((c) => c.moves?.map((m) => m.from) ?? []),
  ].find(
    (day) => day >= schedule.anchor && periodFor(schedule, day).start !== day,
  );
}
export function planAccounts(d: Data, day: string) {
  const policy = d.plans
    ?.filter(
      (p): p is Extract<PlanEvent, { type: "accounts" }> =>
        p.type === "accounts" && p.period <= day,
    )
    .sort((a, b) => b.period.localeCompare(a.period))[0];
  return policy?.all ? undefined : policy?.accounts;
}
function changeMode(
  d: Data,
  e: Extract<PlanEvent, { type: "split" | "merge" }>,
) {
  const split = e.type === "split";
  const ids = e.lines.map((l) => l.categoryId);
  const children = d.categories
    .filter((c) => !c.archived && parentAt(c, e.period) === e.categoryId)
    .map((c) => c.id);
  if (
    !children.length ||
    children.length !== ids.length ||
    children.some((id) => !ids.includes(id))
  )
    throw Error("Include every immediate subcategory once.");
  if (split && !e.lines.some((l) => l.weight))
    throw Error("Assign rollover weights.");
  // One-time rules are active only when queried by their period start.
  const previousStart = periodAt(d, addDays(e.period, -1)).start;
  const old = activeTargets(d, previousStart);
  // The editor supplies category roots. Resolve them once to permanent
  // budget IDs so subsequent category edits cannot reroute saved carry.
  const owners = coverage(d.categories, old, previousStart);
  const roots = [e.categoryId, ...ids];
  const group = roots.map((root, index) => {
    if (split === (index === 0)) {
      const owner = owners.get(root);
      if (!owner) return root;
      const target = old.get(owner)!;
      if (
        (target.branches ?? [owner, ...(target.include ?? [])]).length !== 1 ||
        (target.branches?.[0] ?? owner) !== root
      )
        throw Error("Choose a limit covering only this branch.");
      return owner;
    }
    const previous = d.targets
      .filter(
        (t) =>
          t.from < e.period &&
          !t.inactive &&
          t.branches?.length === 1 &&
          t.branches[0] === root,
      )
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    return previous && !old.has(previous.categoryId)
      ? previous.categoryId
      : root;
  });
  if (new Set(group).size !== group.length)
    throw Error("Choose separate limits for each branch.");
  e.categoryId = group[0];
  e.lines.forEach((line, i) => (line.categoryId = group[i + 1]));
  if (
    d.targets.some((t) => group.includes(t.categoryId) && t.from >= e.period) ||
    d.overrides.some(
      (o) => group.includes(o.categoryId) && o.period === e.period,
    )
  )
    throw Error("Review scheduled limit changes before switching.");
  if (
    d.plans?.some(
      (p) =>
        (p.type === "split" || p.type === "merge" || p.type === "nest") &&
        p.period === e.period &&
        p.categoryId === e.categoryId,
    )
  )
    throw Error("This group already changed in this period.");
  const rules = (split ? [e.categoryId] : group.slice(1))
    .map((i) => old.get(i))
    .filter((t) => !!t);
  if (rules.some((t) => t.limits?.length))
    throw Error(
      "Remove subcategory limits before splitting or combining limits.",
    );
  if (rules.some((t) => t.include?.length))
    throw Error(
      "Remove additional categories from this target before switching.",
    );
  if (
    !split &&
    rules.some(
      (t) =>
        JSON.stringify(t.accounts?.slice().sort()) !==
        JSON.stringify(rules[0].accounts?.slice().sort()),
    )
  )
    throw Error(
      "Choose the same accounts for all child targets before combining.",
    );
  const flags = {
    rollover: rules.some((t) => t.rollover),
    deficit: rules.some((t) => t.deficit),
    accounts: rules[0]?.accounts,
  };
  d.targets.push({
    categoryId: e.categoryId,
    branches: e.categoryId === roots[0] ? undefined : [roots[0]],
    from: e.period,
    amount: split ? 0 : e.amount,
    ...flags,
    inactive: split,
  });
  for (const [i, line] of e.lines.entries())
    d.targets.push({
      categoryId: line.categoryId,
      branches: line.categoryId === roots[i + 1] ? undefined : [roots[i + 1]],
      from: e.period,
      amount: split ? line.amount : 0,
      ...flags,
      inactive: !split,
    });
}
export function applyPlanning(d: Data, a: Action) {
  if (
    a.kind === "goal" ||
    (a.kind === "removePlanning" && a.entity === "goals")
  ) {
    const id = a.kind === "goal" ? a.value.id : a.id;
    if (
      d.envelopes?.some((e) => e.goalId === id) ||
      d.funding?.[0]?.skipped?.includes(id)
    )
      throw Error("Reviewed goals are read-only.");
  }
  switch (a.kind) {
    case "plan": {
      const p = event.parse(a.value);
      if (p.type === "nest")
        throw Error(
          "Select the parent and subcategories together to combine limits.",
        );
      if (periodAt(d, p.period).start !== p.period)
        throw Error("Choose a period start.");
      d.plans ??= [];
      if (d.plans.some((x) => x.id === p.id))
        throw Error("This plan change already exists.");
      if (p.type === "split" || p.type === "merge") changeMode(d, p);
      if (
        p.type === "move" &&
        (p.source === p.destination ||
          [p.source, p.destination].some(
            (id) =>
              !d.categories.some((c) => !c.archived && c.id === id) &&
              !d.budgets?.some((b) => b.id === id),
          ))
      )
        throw Error("Choose two different categories.");
      if (p.type === "accounts") {
        if (p.accounts.some((id) => !d.accounts.some((acc) => acc.id === id)))
          throw Error("Unknown account.");
        d.plans = d.plans.filter(
          (x) => x.type !== "accounts" || x.period !== p.period,
        );
      }
      if (p.type === "trash" && d.plans.some((e) => e.type === "trash"))
        throw Error("The plan is already in trash.");
      d.plans.push(p);
      return true;
    }
    case "removePlanning": {
      const collection = z.enum(["projects", "goals", "plans"]).parse(a.entity);
      const values = d[collection] ?? [];
      const i = values.findIndex((p) => p.id === a.id);
      if (i < 0) throw Error("Item no longer exists.");
      const item = values[i];
      if (
        "type" in item &&
        (item.type === "split" || item.type === "merge" || item.type === "nest")
      )
        throw Error("Change targets at the start of another period.");
      values.splice(i, 1);
      return true;
    }
    case "revertOccurrence": {
      const b = d.bills.find((x) => x.id === a.billId);
      const when = date.parse(a.date);
      const t = d.transactions.find(
        (x) => x.occurrence === a.billId + ":" + when,
      );
      if (!b || !t) throw Error("Choose a matched payment.");
      b.reverted = [...(b.reverted ?? []).filter((v) => v !== when), when];
      if (
        t.id.startsWith("auto-") &&
        !t.edited &&
        !t.providerId &&
        !t.importId &&
        !d.transactions.some((x) => x.refundOf === t.id)
      ) {
        if (
          d.assets?.some((a) =>
            a.activity?.some((e) => e.transactionId === t.id),
          )
        )
          throw Error("Unlink the asset activity first.");
        const removed = d.transactions.filter(
          (x) =>
            x.id === t.id || (t.transferId && x.transferId === t.transferId),
        );
        d.transactions = d.transactions.filter((x) => !removed.includes(x));
        for (const p of [...(d.projects ?? []), ...(d.goals ?? [])])
          if (p.entries)
            p.entries = p.entries.filter(
              (id) => !removed.some((t) => t.id === id),
            );
      } else delete t.occurrence;
      return true;
    }
    case "orderCategories": {
      const order = ids.parse(a.ids);
      if (
        order.length !== d.categories.length ||
        d.categories.some((c) => !order.includes(c.id))
      )
        throw Error("Choose every category once.");
      for (const c of d.categories) c.position = order.indexOf(c.id);
      return true;
    }
    case "goal": {
      const g = goal.parse(a.value);
      if (g.entries?.some((id) => !d.transactions.some((t) => t.id === id)))
        throw Error("Choose existing transactions.");
      if (
        g.accountId &&
        !d.accounts.some(
          (acc) =>
            acc.id === g.accountId && acc.currency === d.settings.currency,
        )
      )
        throw Error("Choose an account in your budget currency.");
      d.goals = [...(d.goals ?? []).filter((q) => q.id !== g.id), g];
      return true;
    }
    case "project": {
      const p = project.parse(a.value);
      if (p.end && p.end < p.start) throw Error("Check project dates.");
      if (new Set(p.lines.map((l) => l.categoryId)).size !== p.lines.length)
        throw Error("Choose each project category once.");
      if (
        p.entries.some((id) => !d.transactions.some((t) => t.id === id)) ||
        p.lines.some((l) => !d.categories.some((c) => c.id === l.categoryId))
      )
        throw Error("Unknown project transaction or category.");
      d.projects = [...(d.projects ?? []).filter((q) => q.id !== p.id), p];
      return true;
    }
    case "removeCategory": {
      const c = d.categories.find((x) => x.id === a.id);
      if (!c) throw Error("Choose a category.");
      if (descendants(d.categories, c.id).length > 1)
        throw Error("Move subcategories before removing this category.");
      const dest = d.categories.find(
        (x) => x.id === a.replace && !x.archived && x.id !== c.id,
      );
      if (!dest) throw Error("Choose a replacement category.");
      if (
        d.envelopes?.some((e) => !e.archived && e.categories.includes(c.id)) ||
        d.targets.some(
          (t) =>
            t.branches?.includes(c.id) ||
            t.include?.includes(c.id) ||
            t.limits?.some((l) => l.categoryId === c.id),
        )
      )
        throw Error(
          "Archive this category to preserve its plan history, or change the assignment first.",
        );
      for (const t of d.transactions) {
        if (t.categoryId === c.id) t.categoryId = dest.id;
        if (t.transferOrigin?.categoryId === c.id)
          t.transferOrigin.categoryId = dest.id;
        for (const s of t.splits ?? [])
          if (s.categoryId === c.id) s.categoryId = dest.id;
      }
      for (const row of [
        ...d.rules,
        ...d.bills,
        ...(d.payees ?? []),
        ...(d.templates ?? []).map((t) => t.entry),
        ...(d.projects ?? []).flatMap((p) => p.lines),
      ])
        if (row.categoryId === c.id) row.categoryId = dest.id;
      for (const t of d.templates ?? [])
        for (const s of t.entry.splits ?? [])
          if (s.categoryId === c.id) s.categoryId = dest.id;
      // Keep an archived category for historical references in target versions.
      c.archived = true;
      const from = periodAt(d, dateInZone(d.settings.timeZone)).start;
      d.targets = d.targets.filter(
        (t) => t.categoryId !== c.id || t.from < from,
      );
      d.targets.push({
        categoryId: c.id,
        from,
        amount: 0,
        rollover: false,
        inactive: true,
      });
      d.overrides = d.overrides.filter(
        (o) => o.categoryId !== c.id || o.period < from,
      );
      return true;
    }
    default:
      return false;
  }
}
