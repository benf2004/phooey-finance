import { openPlan } from "./plan-navigation";
import { envelopeSummary } from "../envelopes";
import { useState } from "react";
import { Plus, ListChecks, ReceiptText, Trash2, Layers } from "lucide-react";
import type { Project } from "../planning";
import { projectSummary, trackerEntries } from "../trackers";
import { amountFor, calendarDate, inputFor, money } from "./format";
import { Dialog } from "./shared";
import { CategoryPicker } from "./Pickers";
import { useBudget } from "./workspace";
import "./target-dialog.css";

function EntryPicker({
  entries,
  setEntries,
  expenses,
  start,
  end,
}: {
  entries: string[];
  setEntries: (ids: string[]) => void;
  expenses?: boolean;
  start?: string;
  end?: string;
}) {
  const { data } = useBudget();
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(50);
  const choices = trackerEntries(data).filter(
    (t) =>
      (!expenses || t.type === "expense") &&
      (!start || t.date >= start) &&
      (!end || t.date <= end) &&
      (t.payee + " " + t.date).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <details className="dialog-fold">
      <summary>
        <ListChecks /> Assigned transactions ({entries.length})
      </summary>
      <div className="stack">
        <label>
          Search
          <input
            type="search"
            placeholder="Payee or date"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="plan-picks">
          {choices.slice(0, count).map((t) => (
            <label key={t.id} className="check">
              <input
                type="checkbox"
                checked={entries.includes(t.id)}
                onChange={() =>
                  setEntries(
                    entries.includes(t.id)
                      ? entries.filter((id) => id !== t.id)
                      : [...entries, t.id],
                  )
                }
              />
              {calendarDate(t.date)} · {t.payee} ·{" "}
              {money(t.amount, data.settings.currency)}
            </label>
          ))}
          {choices.length > count && (
            <button
              type="button"
              className="quiet"
              onClick={() => setCount(count + 50)}
            >
              Show more
            </button>
          )}
          {!choices.length && <small>No matching activity.</small>}
        </div>
      </div>
    </details>
  );
}
function useTrackerInputs() {
  const { data } = useBudget();
  const currency = data.settings.currency;
  const value = (n: number) => inputFor(n, currency);
  const parsed = (s: string) => amountFor(s, currency, true);
  const preview = (s: string) => {
    try {
      return parsed(s);
    } catch {
      return 0;
    }
  };
  const fmt = (n: number | null) => money(n, currency);
  return { currency, value, parsed, preview, fmt };
}
function ProjectForm({ project }: { project?: Project }) {
  const { data, result, save, close, edit } = useBudget();
  const { currency, value, preview, parsed, fmt } = useTrackerInputs();
  const [name, setName] = useState(project?.name ?? "");
  const [start, setStart] = useState(project?.start ?? result.period.start);
  const [end, setEnd] = useState(project?.end ?? "");
  const [limit, setLimit] = useState(project ? value(project.limit) : "");
  const [entries, setEntries] = useState(project?.entries ?? []);
  const [match, setMatch] = useState(project?.match ?? "");
  const [lines, setLines] = useState(
    project?.lines.map((l) => ({ ...l, limit: value(l.limit) })) ?? [],
  );
  const [deleting, setDeleting] = useState(false);
  const draft: Project = {
    id: project?.id ?? "",
    name,
    start,
    end: end || undefined,
    match,
    limit: preview(limit),
    entries,
    lines: lines.map((l) => ({ ...l, limit: preview(l.limit) })),
  };
  const summary = projectSummary(data, draft);
  if (deleting && project)
    return (
      <Dialog
        title="Remove project?"
        action="Remove project"
        danger
        close={close}
        onSave={() =>
          save({ kind: "removePlanning", entity: "projects", id: project.id })
        }
      >
        Transactions stay in place.
      </Dialog>
    );
  const budgetLines = (
    <div className="stack tight">
      <button
        type="button"
        className="quiet"
        onClick={() => setLines([...lines, { categoryId: "", limit: "" }])}
      >
        <Plus /> Add line
      </button>
      {lines.map((l, i) => (
        <div key={i}>
          <div className="pair target-fields">
            <label>
              Category
              <CategoryPicker
                label="Category"
                required
                empty="Choose category"
                include={l.categoryId}
                value={l.categoryId}
                onChange={(categoryId) =>
                  setLines(
                    lines.map((x, j) => (i === j ? { ...x, categoryId } : x)),
                  )
                }
              />
            </label>
            <label>
              Limit
              <input
                required
                inputMode="decimal"
                value={l.limit}
                onChange={(e) =>
                  setLines(
                    lines.map((x, j) =>
                      i === j ? { ...x, limit: e.target.value } : x,
                    ),
                  )
                }
              />
            </label>
          </div>
          <div className="tracker-lines">
            <small>
              {fmt(summary.lines[i].spent)} spent · {fmt(summary.lines[i].left)}{" "}
              left
            </small>
            <button
              type="button"
              className="quiet"
              onClick={() => setLines(lines.filter((_, j) => j !== i))}
            >
              <Trash2 /> Remove line
            </button>
          </div>
        </div>
      ))}
    </div>
  );
  return (
    <Dialog
      title={project ? "Project details" : "New project"}
      action="Save project"
      close={close}
      onSave={
        edit
          ? () =>
              save({
                kind: "project",
                value: {
                  ...draft,
                  id: project?.id ?? crypto.randomUUID(),
                  limit: parsed(limit),
                  lines: lines.map((l) => ({ ...l, limit: parsed(l.limit) })),
                },
              })
          : undefined
      }
    >
      <div className="pair target-fields">
        <label>
          Project
          <input
            required
            data-focus
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Budget ({currency})
          <input
            required
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <label>
          From
          <input
            required
            type="date"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            min={start}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      <label>
        Include expenses matching
        <input
          value={match}
          placeholder="Payee, note or tag"
          maxLength={200}
          onChange={(e) => setMatch(e.target.value)}
        />
      </label>
      {project?.lines.length ? (
        <details className="dialog-fold">
          <summary>
            <Layers /> Budget lines ({lines.length})
          </summary>
          {budgetLines}
        </details>
      ) : (
        budgetLines
      )}

      {(limit || summary.entries.length > 0) && (
        <div className="plan-stats">
          <span>
            Transactions<strong>{summary.entries.length}</strong>
          </span>
          <span>
            Spent<strong>{fmt(summary.spent)}</strong>
          </span>
          <span>
            Left<strong>{fmt(summary.left)}</strong>
          </span>
        </div>
      )}
      <EntryPicker
        entries={entries}
        setEntries={setEntries}
        expenses
        start={start}
        end={end}
      />
      {!!summary.entries.length && (
        <details className="dialog-fold">
          <summary>
            <ReceiptText /> Included purchases ({summary.entries.length})
          </summary>
          <div className="plan-picks">
            {summary.entries.map((t) => (
              <div key={t.id}>
                {calendarDate(t.date)} · {t.payee} · {fmt(t.amount)}
              </div>
            ))}
          </div>
        </details>
      )}
      {project && edit && (
        <button
          type="button"
          className="quiet negative"
          onClick={() => setDeleting(true)}
        >
          <Trash2 /> Remove project
        </button>
      )}
    </Dialog>
  );
}

export function PlanningPanels() {
  const { data, edit, open, today, go } = useBudget();
  const snapshot = envelopeSummary(data, today);
  const { fmt } = useTrackerInputs();
  return (
    <div className="tracker-panels">
      <section>
        <div className="heading">
          <h2>Savings envelopes</h2>
          <button
            className="quiet"
            onClick={() => openPlan(go, undefined, "envelopes")}
          >
            Open in Budget
          </button>
        </div>
        {snapshot.rows
          .filter((r) => !r.archived)
          .map((row) => (
            <button
              key={row.id}
              className="line"
              onClick={() => openPlan(go, row.categories[0], "envelopes")}
            >
              <strong>{row.name}</strong>
              <span>
                {fmt(row.balance)} of {fmt(row.target)}
              </span>
            </button>
          ))}
        {!snapshot.rows.length && (
          <p className="muted">
            {snapshot.trackers.some((r) => !r.skipped)
              ? "Review your previous goals in Budget."
              : "Set money aside in Budget."}
          </p>
        )}
      </section>
      <section>
        <div className="heading">
          <h2>Projects</h2>
          {edit && (
            <button className="quiet" onClick={() => open(<ProjectForm />)}>
              <Plus />
              Add project
            </button>
          )}
        </div>
        {!data.projects?.length && (
          <p className="muted">
            Track a trip, renovation or other spending across periods.
          </p>
        )}
        {data.projects?.map((p) => {
          const s = projectSummary(data, p);
          return (
            <button
              className="line"
              key={p.id}
              onClick={() => open(<ProjectForm project={p} />)}
            >
              <strong>
                {p.name}
                <small>
                  {s.entries.length} transactions · {fmt(s.spent)} spent
                </small>
              </strong>
              <span className={s.left < 0 ? "negative" : "positive-value"}>
                {fmt(s.left)} left
              </span>
            </button>
          );
        })}
      </section>
    </div>
  );
}
