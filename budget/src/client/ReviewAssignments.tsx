import { useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { Action, Data } from "../model";
import { activeTargets, coverage, descendants } from "../planning";
import { calculate } from "../engine";
import { applyDemo } from "../api";
import { describeError, money, calendarDate } from "./format";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";

// Older imports can contain both a parent target and a target for one
// of its children. Resolve the first occurrence of each conflicting pair.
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
      const owners = [a, b].sort();
      const key =
        owners.join(":") +
        ":" +
        active.get(a)?.from +
        ":" +
        active.get(b)?.from;
      if (a !== b && !rows.has(key)) rows.set(key, { day, id, owners });
    });
  }
  return [...rows.values()];
}
export function compareAssignments(
  d: Data,
  rows: ReturnType<typeof collisions>,
  choices: string[],
) {
  const actions: Action[] = [];
  for (const [index, { day, id, owners }] of rows.entries()) {
    const keep = choices[index];
    if (!owners.includes(keep))
      throw Error("Choose which budget keeps each category.");
    const other = owners.find((o) => o !== keep)!;
    const prev = activeTargets(d, day).get(other);
    if (!prev) {
      actions.push({ kind: "clearOverride", period: day, categoryId: other });
      continue;
    }
    const roots = (prev.branches ?? [other, ...(prev.include ?? [])]).filter(
      (root) => !descendants(d.categories, root, day).includes(id),
    );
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
export function ReviewAssignments() {
  const { data, close, save, notice } = useBudget();
  const [revision] = useState(data.revision);
  const [choices, choose] = useState<string[]>([]);
  const rows = useMemo(() => collisions(data), [data]);
  const preview = useMemo(() => {
    if (revision !== data.revision)
      return {
        error:
          "The household changed. Reopen this review to compare the latest assignments.",
      };
    if (!rows.length || rows.some((_, i) => !choices[i])) return {};
    try {
      return compareAssignments(data, rows, choices);
    } catch (error) {
      return { error: describeError(error) };
    }
  }, [data, revision, choices, rows]);
  const fmt = (n: number) => money(n, data.settings.currency);
  const label = (id: string) =>
    data.budgets?.find((b) => b.id === id)?.name ??
    data.categories.find((c) => c.id === id)?.name ??
    id;
  return (
    <Dialog
      title="Review overlapping budgets"
      close={close}
      action="Confirm assignments"
      saveDisabled={!("actions" in preview)}
      onSave={async () => {
        if (!("actions" in preview) || !preview.actions) return false;
        await save(preview.actions);
        notice("Budget assignments confirmed.");
      }}
    >
      <p>
        Choose where each purchase belongs. The other budget loses the
        overlapping branch from that date and ends if it has no categories left.
      </p>
      {rows.map((r, i) => (
        <label key={i}>
          {data.categories.find((c) => c.id === r.id)?.name} ·{" "}
          {calendarDate(r.day, true)}
          <select
            required
            value={choices[i] ?? ""}
            onChange={(e) => {
              const next = [...choices];
              next[i] = e.target.value;
              choose(next);
            }}
          >
            <option value="">Choose a budget</option>
            {r.owners.map((owner) => (
              <option key={owner} value={owner}>
                {label(owner)}
              </option>
            ))}
          </select>
        </label>
      ))}
      {"changes" in preview &&
        preview.changes?.map((r) => (
          <div key={r.day}>
            <strong>{calendarDate(r.day, true)}</strong>
            <dl className="pp-totals">
              {(["target", "carry", "spent", "remaining"] as const).map((k) => (
                <div key={k}>
                  <dt>{k[0].toUpperCase() + k.slice(1)}</dt>
                  <dd>
                    {fmt(r.before[k])}{" "}
                    <ArrowRight size={13} aria-label="becomes" />{" "}
                    {fmt(r.after[k])}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      {"error" in preview && <p role="alert">{preview.error}</p>}
    </Dialog>
  );
}
