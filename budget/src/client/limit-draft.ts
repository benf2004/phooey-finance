import type { Category, Data, Target } from "../model";
import { budgetOwners, type BudgetAction } from "../named";
import { activeTargets, parentAt, descendants } from "../planning";
import { amountFor, inputFor } from "./format";

type Group = {
  root: string;
  children: string[];
  absorb: string[];
  rule?: Target;
};

// Only explicit picks live in React state. Derive inherited selections every
// time so that deselecting a parent restores the user's previous draft.
export function limitSelection(
  data: Data,
  catalog: Category[],
  start: string,
  picked: string[],
  editing?: string,
) {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const ancestors = new Map<string, string[]>();
  for (const c of catalog) {
    const branch: string[] = [];
    let parent = parentAt(c, start);
    while (parent && branch.length < 3) {
      branch.push(parent);
      const next = byId.get(parent);
      parent = next && parentAt(next, start);
    }
    ancestors.set(c.id, branch);
  }
  const existing = new Map<string, Target>();
  const defaults = new Map<string, string>();
  const currency = data.settings.currency;
  for (const [id, rule] of activeTargets(data, start)) {
    const roots = rule.branches ?? [id, ...(rule.include ?? [])];
    if (roots.length !== 1) continue;
    existing.set(roots[0], rule);
    defaults.set(roots[0], inputFor(rule.amount, currency));
    for (const cap of rule.limits ?? [])
      defaults.set(cap.categoryId, inputFor(cap.amount, currency));
  }
  const selected = new Set(picked);
  if (!editing) {
    // New caps within an existing limit reuse that limit. Selecting a new
    // parent instead pulls each existing child (including its caps) under it.
    for (const id of picked)
      for (const ancestor of ancestors.get(id) ?? [])
        if (existing.has(ancestor)) selected.add(ancestor);
    for (const [root, rule] of existing) {
      if (
        !selected.has(root) &&
        !ancestors.get(root)?.some((id) => selected.has(id))
      )
        continue;
      selected.add(root);
      for (const cap of rule.limits ?? []) selected.add(cap.categoryId);
    }
  }
  const unselected = new Map<string, string[]>();
  for (const [key, branch] of ancestors) {
    if (selected.has(key) || byId.get(key)?.archived) continue;
    for (const parent of branch) {
      if (!selected.has(parent)) continue;
      if (!unselected.has(parent)) unselected.set(parent, []);
      unselected.get(parent)!.push(key);
    }
  }
  const groups = new Map<string, Group>();
  const within = new Map<string, string>();
  for (const id of selected) {
    const parents = ancestors.get(id)?.filter((p) => selected.has(p)) ?? [];
    const root = parents.at(-1) ?? id;
    let group = groups.get(root);
    if (!group) {
      group = { root, children: [], absorb: [], rule: existing.get(root) };
      groups.set(root, group);
    }
    if (id !== root) {
      within.set(id, parents[0]);
      group.children.push(id);
      const source = existing.get(id);
      if (source) group.absorb.push(source.categoryId);
    }
  }
  return {
    byId,
    defaults,
    existing,
    selected,
    within,
    unselected,
    groups: [...groups.values()],
  };
}

export type Selection = ReturnType<typeof limitSelection>;

type Rule = Omit<
  Extract<BudgetAction, { kind: "budget" }>["value"],
  "id" | "categories" | "amount" | "name" | "limits" | "absorb"
>;

export function limitActions(
  data: Data,
  selection: Selection,
  inputs: ReadonlyMap<string, string>,
  id: string,
  settings: Rule,
  editName?: string,
): Extract<BudgetAction, { kind: "budget" }>[] {
  const { groups, defaults, byId } = selection;
  function amount(key: string) {
    try {
      return amountFor(
        inputs.get(key) ?? defaults.get(key) ?? "",
        data.settings.currency,
        true,
      );
    } catch (e) {
      throw Error(
        byId.get(key)?.name +
          " · " +
          (e instanceof Error ? e.message : "Enter a limit."),
      );
    }
  }
  return groups.map(({ root, children, rule, absorb }, index) => {
    const keep = editName === undefined ? rule : undefined;
    if (
      keep &&
      data.overrides.some(
        (o) => o.categoryId === keep.categoryId && o.period === settings.from,
      )
    )
      throw Error(
        "Review the temporary limit for " +
          byId.get(root)?.name +
          " before changing it.",
      );
    const name =
      editName ??
      (keep && data.budgets?.find((b) => b.id === keep.categoryId)?.name) ??
      byId.get(root)?.name;
    if (!name) throw Error("Select an active category.");
    // Only copy the rule's settings. The save operation supplies the current
    // period, owning limit, and branches, preserving all earlier versions.
    return {
      kind: "budget",
      value: {
        ...(keep || settings),
        from: settings.from,
        id: keep ? keep.categoryId : index ? id + "." + index : id,
        name,
        amount: amount(root),
        categories: [root],
        limits: children.length
          ? children.map((categoryId) => ({
              categoryId,
              amount: amount(categoryId),
            }))
          : undefined,
        absorb: absorb.length ? absorb : undefined,
      },
    };
  });
}

export function limitOwners(
  data: Data,
  start: string,
  end: string,
  today: string,
  row?: { categories: string[] },
) {
  const shared = !!row && row.categories.length > 1;
  const taken = new Map(
    budgetOwners(data, start <= today && today < end ? today : start),
  );
  if (!shared) {
    // Single limits can be edited in place or automatically nested. Shared
    // groups and cash envelopes still own their whole category branch.
    for (const [id, t] of activeTargets(data, start)) {
      const roots = t.branches ?? [id, ...(t.include ?? [])];
      if (roots.length === 1)
        for (const child of descendants(data.categories, roots[0], start))
          taken.delete(child);
    }
  }
  for (const env of data.envelopes ?? []) {
    if (env.from >= end || (env.until ? env.until <= start : env.archived))
      continue;
    for (const root of env.categories)
      for (const child of descendants(data.categories, root, start))
        taken.set(child, env.name);
  }
  for (const id of row?.categories ?? [])
    for (const child of descendants(data.categories, id, start))
      taken.delete(child);
  return taken;
}
