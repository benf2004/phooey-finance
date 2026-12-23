import type { Action, Data, Target } from "../model";
import { activeTargets, coverage, descendants } from "../planning";
import { calculate } from "../engine";
import { applyDemo } from "../api";

// Resolve each disputed branch once per pair of limit versions.
export function collisions(d: Data) {
  const days = new Set([
    ...d.targets.map((t) => t.from),
    ...d.overrides.map((o) => o.period),
    ...d.categories.flatMap((c) => c.moves?.map((m) => m.from) ?? []),
  ]);
  const rows = new Map<string, { day: string; id: string; owners: string[] }>();
  for (const day of [...days].sort()) {
    const active = activeTargets(d, day);
    coverage(d.categories, active, day, d.overrides, (id, a, b) => {
      // Coverage also visits every descendant of an overlapping branch.
      // Only the branch root needs a decision.
      function isRoot(owner: string) {
        const rule = active.get(owner);
        return (
          rule?.branches?.includes(id) ??
          (owner === id || rule?.include?.includes(id))
        );
      }
      if (a === b || (!isRoot(a) && !isRoot(b))) return;
      const owners = [a, b].sort();
      const key = [
        id,
        ...owners.flatMap((owner) => [owner, active.get(owner)?.from ?? day]),
      ].join(":");
      if (!rows.has(key)) rows.set(key, { day, id, owners });
    });
  }
  return [...rows.values()];
}
export function compareAssignments(
  d: Data,
  rows: ReturnType<typeof collisions>,
  choices: string[],
) {
  // A dated limit can lose several branches. Resolve them in one write so
  // that a later choice cannot put an earlier branch back.
  const removals = new Map<
    string,
    { day: string; other: string; ids: Set<string> }
  >();
  for (const [index, { day, id, owners }] of rows.entries()) {
    const keep = choices[index];
    if (!owners.includes(keep))
      throw Error("Choose which limit keeps each category.");
    const other = owners.find((o) => o !== keep)!;
    const key = day + ":" + other;
    if (!removals.has(key)) removals.set(key, { day, other, ids: new Set() });
    removals.get(key)!.ids.add(id);
  }
  const actions: Action[] = [];
  // Collisions arrive in date order. Carry removals forward until a new
  // scheduled version explicitly replaces this rule.
  const remaining = new Map<Target, string[]>();
  for (const { day, other, ids } of removals.values()) {
    const prev = activeTargets(d, day).get(other);
    if (!prev) {
      actions.push({ kind: "clearOverride", period: day, categoryId: other });
      continue;
    }
    const current = remaining.get(prev) ??
      prev.branches ?? [other, ...(prev.include ?? [])];
    const roots = current.filter(
      (root) => !descendants(d.categories, root, day).some((id) => ids.has(id)),
    );
    if (roots.length === current.length) continue;
    remaining.set(prev, roots);
    if (roots.length) {
      actions.push({
        kind: "target",
        value: { ...prev, from: day, branches: roots, include: undefined },
      });
      const override = d.overrides.find(
        (o) => o.period === day && o.categoryId === other,
      );
      if (override) actions.push({ kind: "override", value: override });
    } else actions.push({ kind: "endBudget", id: other, from: day });
  }
  const proposed = applyDemo(d, actions);
  const changes = [...new Set(rows.map((r) => r.day))].map((day) => {
    const before = calculate(d, day, { horizon: 1 }).planned!;
    const after = calculate(proposed, day, { horizon: 1 }).planned!;
    return { day, before, after };
  });
  return { actions, changes };
}
