import { useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { collisions, compareAssignments } from "./limit-review";
export { collisions, compareAssignments } from "./limit-review";
import { describeError, money, calendarDate } from "./format";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";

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
      title="Review overlapping limits"
      close={close}
      action="Confirm assignments"
      saveDisabled={!("actions" in preview)}
      onSave={async () => {
        if (!("actions" in preview) || !preview.actions) return false;
        await save(preview.actions);
        notice("Limit assignments confirmed.");
      }}
    >
      <p>
        Choose where each purchase belongs. The other limit loses the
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
            <option value="">Choose a limit</option>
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
