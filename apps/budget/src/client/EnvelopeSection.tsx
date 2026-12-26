import { useMemo, useState, useEffect } from "react";
import {
  Archive,
  ArrowRight,
  ChevronRight,
  CircleHelp,
  Landmark,
  MailOpen,
  Plus,
  ShieldCheck,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import type { Action, Category, Schedule } from "../model";
import {
  envelopeSummary,
  type Allocation,
  type Envelope,
  type FundingReview,
} from "../envelopes";
import {
  budgetOwnerIds,
  budgetOwners,
  planQuery,
  spendingPlan,
} from "../named";
import { amountFor, calendarDate, frequency, inputFor, money } from "./format";
import { PlanCategoryPicker } from "./PlanFields";
import {
  FundingFields,
  PeriodAccounts,
  useFundingDraft,
} from "./PeriodAccounts";
import { PlanPanel } from "./PlanPanel";
import { Dialog, ScheduleFields } from "./shared";
import { useBudget } from "./workspace";
import "./envelopes.css";

type Summary = ReturnType<typeof envelopeSummary>;
type Row = Summary["rows"][number];
type Tracker = Summary["trackers"][number];
function moneyOrNull(amount: string, currency: string) {
  try {
    return amountFor(amount, currency, true);
  } catch {
    return null;
  }
}
function useCash() {
  const { data, today } = useBudget();
  const summary = useMemo(() => envelopeSummary(data, today), [data, today]);
  const currency = data.settings.currency;
  return {
    summary,
    currency,
    fmt: (amount: number | null) => money(amount, currency),
  };
}

function EnvelopeHelp() {
  const [dismissed, setDismissed] = useState(false);
  return (
    <a
      className="env-help"
      href="https://docs.phooey.foo/budget/savings-envelopes/"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="How savings envelopes work (opens in a new tab)"
      onPointerEnter={() => setDismissed(false)}
      onFocus={() => setDismissed(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setDismissed(true);
      }}
    >
      <CircleHelp aria-hidden />
      {!dismissed && <span role="tooltip">How savings envelopes work ↗</span>}
    </a>
  );
}

function CashDetails({ summary }: { summary: Summary }) {
  const { data } = useBudget();
  const fmt = (v: number) => money(v, data.settings.currency);
  return (
    <details className="env-cash">
      <summary>
        <ShieldCheck aria-hidden />
        Available to fund <strong>{fmt(summary.available)}</strong>
      </summary>
      <dl className="pp-totals">
        <div>
          <dt>Cash today</dt>
          <dd>{fmt(summary.cash)}</dd>
        </div>
        <div>
          <dt>Held in envelopes</dt>
          <dd>{fmt(-summary.held)}</dd>
        </div>
        <div>
          <dt>Payments &amp; reserves</dt>
          <dd>{fmt(-summary.bills)}</dd>
        </div>
        <div>
          <dt>Card commitments</dt>
          <dd>{fmt(-summary.cards)}</dd>
        </div>
      </dl>
      <small>Protected through {calendarDate(summary.through, true)}</small>
      {summary.payments.map((p, i) => (
        <div key={i} className="env-pair">
          <span>
            {p.name} · {calendarDate(p.date)}
          </span>
          <strong>{fmt(p.amount)}</strong>
        </div>
      ))}
      {!!summary.shortfall && (
        <p className="negative">{fmt(summary.shortfall)} short</p>
      )}
    </details>
  );
}

function EnvelopeForm({
  record,
  goal,
  after,
}: {
  record?: Envelope;
  goal?: Tracker;
  after: (id: string) => void;
}) {
  const { data, today, close, save, notice } = useBudget();
  const { currency, summary, fmt } = useCash();
  const [id] = useState(() => record?.id ?? crypto.randomUUID());
  const start = record?.from ?? today;
  const [name, setName] = useState(record?.name ?? goal?.name ?? "");
  const [target, setTarget] = useState(
    record || goal ? inputFor((record ?? goal)!.target, currency) : "",
  );
  const [due, setDue] = useState(
    record?.due ?? (goal?.due && goal.due >= today ? goal.due : ""),
  );
  const [opening, setOpening] = useState("");
  const [automatic, setAutomatic] = useState(!!record?.schedule);
  const [contribution, setContribution] = useState(() =>
    record?.contribution || goal?.contribution
      ? inputFor((record?.contribution ?? goal?.contribution)!, currency)
      : "",
  );
  const [schedule, setSchedule] = useState<Schedule>(
    record?.schedule ?? { unit: "month", interval: 1, anchor: today },
  );
  const [categories, choose] = useState(record?.categories ?? []);
  const [extra, setExtra] = useState<Category[]>([]);
  const draft = useFundingDraft();
  const configure = !data.funding?.[0]?.accounts.length;
  const [step, setStep] = useState<"accounts" | "envelope" | "archive">(
    configure ? "accounts" : "envelope",
  );
  const taken = useMemo(() => {
    const mapping = budgetOwners(data, today);
    for (const [category, owner] of budgetOwnerIds(data, today))
      if (owner === id) mapping.delete(category);
    return mapping;
  }, [data, today, id]);
  const preview = useMemo(
    () =>
      configure &&
      draft.value.accounts.length &&
      Number.isInteger(draft.value.days) &&
      draft.value.days > 0 &&
      draft.value.days <= 366
        ? envelopeSummary({ ...data, funding: [draft.value] }, today)
        : summary,
    [configure, draft.value.accounts, draft.value.days, summary, data, today],
  );
  if (step === "archive" && record)
    return (
      <Dialog
        title={"Archive " + name + "?"}
        close={close}
        action="Archive envelope"
        danger
        onSave={async () => {
          await save({
            kind: "envelope",
            value: { ...record, archived: true },
          });
          after("");
          notice("Envelope archived.");
        }}
      >
        <p>
          Future contributions will stop. The funding history will stay
          available.
        </p>
        <button
          type="button"
          className="quiet"
          onClick={() => setStep("envelope")}
        >
          Back to editing
        </button>
      </Dialog>
    );
  const accounts = step === "accounts";
  const openingValue = moneyOrNull(opening || "0", currency);
  return (
    <Dialog
      title={
        accounts
          ? "Choose funding accounts"
          : record
            ? "Edit envelope"
            : goal
              ? "Review " + goal.name
              : "Add envelope"
      }
      step={step}
      close={close}
      wide={!accounts}
      action={
        accounts
          ? "Continue"
          : record
            ? "Save envelope"
            : goal
              ? "Convert to envelope"
              : "Create envelope"
      }
      saveDisabled={accounts ? !draft.value.accounts.length : false}
      secondaryActions={
        !accounts && configure ? (
          <button
            type="button"
            className="quiet"
            onClick={() => setStep("accounts")}
          >
            Funding accounts
          </button>
        ) : record ? (
          <button
            type="button"
            className="quiet"
            onClick={() => setStep("archive")}
          >
            <Archive aria-hidden />
            Archive
          </button>
        ) : undefined
      }
      onSave={async () => {
        if (accounts) {
          setStep("envelope");
          return false;
        }
        if (!categories.length)
          throw Error("Choose at least one category for purchases.");
        if (openingValue === null || openingValue > preview.available)
          throw Error(
            "Choose an opening amount up to " + fmt(preview.available) + ".",
          );
        const actions: Action[] = [];
        if (configure) actions.push({ kind: "funding", value: draft.value });
        for (const value of extra) actions.push({ kind: "category", value });
        actions.push({
          kind: "envelope",
          value: {
            id,
            name,
            from: start,
            due: due || undefined,
            target: amountFor(target, currency),
            categories,
            goalId: record?.goalId ?? goal?.id,
            contribution: automatic
              ? amountFor(contribution, currency)
              : undefined,
            schedule: automatic ? schedule : undefined,
          },
          opening: openingValue,
        });
        await save(actions);
        after(id);
        notice(record ? "Envelope updated." : "Envelope created.");
      }}
    >
      {accounts ? (
        <FundingFields draft={draft} />
      ) : (
        <>
          {goal && (
            <div className="env-projection">
              <span>Previous progress {fmt(goal.progress)}</span>
              <small>Only your opening amount will be reserved.</small>
            </div>
          )}
          <div className="env-editor">
            <div className="stack">
              <label>
                Name
                <input
                  data-focus
                  required
                  maxLength={100}
                  value={name}
                  placeholder="Summer trip"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <div className="pair">
                <label>
                  Goal ({currency})
                  <input
                    required
                    inputMode="decimal"
                    placeholder="0"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                </label>
                <label>
                  Deadline (optional)
                  <input
                    type="date"
                    min={start}
                    value={due}
                    onChange={(e) => setDue(e.target.value)}
                  />
                </label>
              </div>
              {!record && (
                <label>
                  Set aside now
                  <input
                    placeholder="0"
                    inputMode="decimal"
                    value={opening}
                    onChange={(e) => setOpening(e.target.value)}
                  />
                  <small
                    className={
                      (openingValue ?? 0) > preview.available ? "negative" : ""
                    }
                  >
                    {fmt(preview.available)} available
                  </small>
                </label>
              )}
              <div
                className="env-tabs"
                role="group"
                aria-label="Funding method"
              >
                <button
                  type="button"
                  aria-pressed={!automatic}
                  onClick={() => setAutomatic(false)}
                >
                  Manual
                </button>
                <button
                  type="button"
                  aria-pressed={automatic}
                  onClick={() => setAutomatic(true)}
                >
                  Automatic
                </button>
              </div>
              {automatic && (
                <div className="pair target-fields">
                  <label>
                    Contribution
                    <input
                      required
                      inputMode="decimal"
                      value={contribution}
                      onChange={(e) => setContribution(e.target.value)}
                    />
                  </label>
                  <ScheduleFields
                    value={schedule}
                    min={record?.schedule?.anchor ?? today}
                    onChange={setSchedule}
                  />
                </div>
              )}
            </div>
            <div className="stack">
              <PlanCategoryPicker
                day={today}
                value={categories}
                categories={[
                  ...data.categories,
                  ...extra.filter(
                    (c) => !data.categories.some((a) => a.id === c.id),
                  ),
                ]}
                onChange={choose}
                taken={taken}
                onCreate={(name) => {
                  const id = crypto.randomUUID();
                  setExtra([
                    ...extra,
                    { id, name, icon: "savings", color: "#128568" },
                  ]);
                  choose([...categories, id]);
                }}
              />
              <small>
                Purchases from {calendarDate(start, true)} reduce this envelope.
              </small>
              {automatic && schedule.anchor >= today && (
                <small>
                  First contribution {calendarDate(schedule.anchor, true)}
                </small>
              )}
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}

function Review({ reviewId }: { reviewId: string }) {
  const { data, close, save, notice, edit } = useBudget();
  const { summary, currency, fmt } = useCash();
  const review = summary.reviews.find((r) => r.id === reviewId);
  const [revision, setRevision] = useState(data.revision);
  const [edits, set] = useState<Record<string, string>>({});
  const stale = revision !== data.revision;
  if (!review)
    return (
      <Dialog title="Funding reviewed" close={close}>
        This request has already been resolved.
      </Dialog>
    );
  const get = (item: FundingReview["items"][number]) =>
    edits[item.occurrence] ?? inputFor(item.suggested, currency);
  const items = review.items.map((i) => ({
    envelopeId: i.envelopeId,
    amount: moneyOrNull(get(i), currency) ?? -1,
  }));
  const total = items.reduce((n, i) => n + Math.max(0, i.amount), 0);
  const requested = review.items.reduce((n, i) => n + i.requested, 0);
  const left = summary.available - total;
  const invalid =
    left < 0 ||
    items.some(
      (i, index) => i.amount < 0 || i.amount > review.items[index].requested,
    );
  return (
    <Dialog
      title="Review funding"
      close={close}
      wide
      action={total ? "Confirm funding" : "Skip this round"}
      saveDisabled={invalid || stale}
      onSave={
        edit
          ? async () => {
              await save({ kind: "reviewFunding", id: reviewId, items });
              notice("Funding review complete.");
            }
          : undefined
      }
    >
      <CashDetails summary={summary} />
      <div className="env-pair">
        <span>Requested {fmt(requested)}</span>
        <strong>{fmt(Math.max(0, requested - summary.available))} short</strong>
      </div>
      {review.reason && <small>{review.reason}</small>}
      {stale && (
        <div role="alert" className="env-prompt">
          The household changed. Review the updated amounts.
          <button
            type="button"
            className="secondary"
            onClick={() => {
              set({});
              setRevision(data.revision);
            }}
          >
            Use latest suggestions
          </button>
        </div>
      )}
      <div className="env-review">
        <div className="env-review-row">
          <span>Envelope</span>
          <span>Requested</span>
          <span>Suggested</span>
          <span>Fund now</span>
        </div>
        {review.items.map((i) => {
          const row = summary.rows.find((r) => r.id === i.envelopeId)!;
          return (
            <div key={i.occurrence} className="env-review-row">
              <strong>
                {row.name}
                <small>
                  {row.due ? calendarDate(row.due, true) : "No deadline"}
                </small>
              </strong>
              <span>{fmt(i.requested)}</span>
              <span>{fmt(i.suggested)}</span>
              <div>
                <input
                  aria-label={"Fund " + row.name}
                  disabled={!edit}
                  value={get(i)}
                  inputMode="decimal"
                  onChange={(e) =>
                    set({ ...edits, [i.occurrence]: e.target.value })
                  }
                />
                {edit && (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => set({ ...edits, [i.occurrence]: "0" })}
                    aria-label={"Skip " + row.name}
                  >
                    Skip
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <strong role="status" className={invalid ? "negative" : "pp-blue"}>
        {left < 0
          ? fmt(-left) + " over available cash"
          : invalid
            ? "Enter amounts from zero up to the requested amounts."
            : fmt(left) + " left after funding"}
      </strong>
    </Dialog>
  );
}

function Contribute({ row, original }: { row: Row; original?: Allocation }) {
  const { close, save, notice } = useBudget();
  const { summary, fmt, currency } = useCash();
  const [id] = useState(() => crypto.randomUUID());
  const [value, set] = useState("");
  const [release, setRelease] = useState(!!original);
  const amount = moneyOrNull(value, currency);
  return (
    <Dialog
      title={(original ? "Adjust funding · " : "Fund ") + row.name}
      close={close}
      action={release ? "Release funds" : "Set aside"}
      saveDisabled={
        !amount ||
        amount >
          (release ? row.balance : Math.min(row.needed, summary.available))
      }
      onSave={async () => {
        const n = amountFor(value, currency);
        await save({
          kind: "allocate",
          id,
          envelopeId: row.id,
          amount: release ? -n : n,
          adjusts: original?.id,
        });
        notice(release ? "Funds released." : "Funds set aside.");
      }}
    >
      {original && (
        <>
          <p>
            {fmt(original.amount)} · {calendarDate(original.date, true)}
          </p>
          <div className="env-tabs">
            <button
              type="button"
              aria-pressed={release}
              onClick={() => setRelease(true)}
            >
              Release
            </button>
            <button
              type="button"
              aria-pressed={!release}
              onClick={() => setRelease(false)}
            >
              Add
            </button>
          </div>
        </>
      )}
      <CashDetails summary={summary} />
      <label>
        Amount ({currency})
        <input
          data-focus
          required
          value={value}
          inputMode="decimal"
          placeholder="0"
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <div className="env-pair">
        <small>
          {release ? "In envelope" : "Still needed"}{" "}
          {fmt(release ? row.balance : row.needed)}
        </small>
        {amount !== null && (
          <strong aria-live="polite">
            After{" "}
            {fmt(row.balance - row.uncovered + (release ? -amount : amount))}
          </strong>
        )}
      </div>
      {amount !== null &&
        amount >
          (release ? row.balance : Math.min(row.needed, summary.available)) && (
          <small className="negative">
            Enter up to{" "}
            {fmt(
              release ? row.balance : Math.min(row.needed, summary.available),
            )}
            .
          </small>
        )}
    </Dialog>
  );
}

function SkipGoal({ goal }: { goal: Tracker }) {
  const { close, save } = useBudget();
  return (
    <Dialog
      title={"Skip " + goal.name + "?"}
      close={close}
      action="Keep as history"
      onSave={() => save({ kind: "skipGoal", id: goal.id })}
    >
      <p>
        The previous goal will stay in history, read-only. No money will be set
        aside.
      </p>
    </Dialog>
  );
}
export function EnvelopeSection({ categoryId }: { categoryId?: string }) {
  const { data, today, result, go, edit, open } = useBudget();
  const { summary, fmt } = useCash();
  const [id, select] = useState("");
  const active = summary.rows.filter((e) => !e.archived);
  const archived = summary.rows.filter((e) => e.archived);
  const skipped = summary.trackers.filter((g) => g.skipped);
  const [history, setHistory] = useState(false);
  const row = summary.rows.find((e) => e.id === id);
  const owner = categoryId
    ? budgetOwnerIds(data, today).get(categoryId)
    : undefined;
  useEffect(() => {
    if (owner) select(owner);
  }, [owner, categoryId]);
  const contributions = (data.allocations ?? [])
    .filter((a) => a.envelopeId === id)
    .sort((a, b) => b.date.localeCompare(a.date));
  const spending = useMemo(
    () =>
      id
        ? spendingPlan(data, result).envelopes.find((e) => e.envelopeId === id)
        : undefined,
    [id, data, result],
  );
  const funded = !!data.funding?.[0]?.accounts.length;
  const rows = history ? archived : active;
  const configure = () => open(<PeriodAccounts initial="funding" />);
  return (
    <div className="pp-layout env-layout" data-open={!!row}>
      <section className="pp-sheet env-sheet" aria-labelledby="env-title">
        <div className="pp-heading">
          <div className="env-heading">
            <h2 id="env-title">Savings envelopes</h2>
            <EnvelopeHelp />
          </div>
          <div className="pp-actions">
            {edit && funded && (
              <button
                className="quiet"
                aria-label="Change funding accounts"
                title="Funding accounts"
                onClick={configure}
              >
                <Landmark aria-hidden />
              </button>
            )}
            {edit && (
              <button
                className="secondary"
                onClick={() =>
                  open(
                    <EnvelopeForm
                      after={(newId) => {
                        setHistory(false);
                        select(newId);
                      }}
                    />,
                  )
                }
              >
                <Plus aria-hidden />
                Add envelope
              </button>
            )}
          </div>
        </div>
        {funded && (
          <div className="env-availability">
            <CashDetails summary={summary} />
            {!!summary.shortfall && (
              <p className="negative">
                {fmt(summary.shortfall)} short after protected payments
              </p>
            )}
            {summary.issues.map((issue) => (
              <div className="env-issue" key={issue}>
                <TriangleAlert aria-hidden />
                {issue}
              </div>
            ))}
          </div>
        )}
        {summary.reviews.map((r) => (
          <div key={r.id} className="env-prompt">
            <div>
              <strong>
                {fmt(r.items.reduce((sum, i) => sum + i.requested, 0))}{" "}
                requested
              </strong>
              <small>{calendarDate(r.date, true)} · Nothing reserved yet</small>
            </div>
            <button
              className="primary"
              onClick={() => open(<Review reviewId={r.id} />)}
            >
              Review funding
              <ArrowRight aria-hidden />
            </button>
          </div>
        ))}
        {summary.trackers
          .filter((g) => !g.skipped)
          .map((goal) => (
            <div className="env-prompt" key={goal.id}>
              <div>
                <strong>{goal.name}</strong>
                <small>
                  Previous goal · {fmt(goal.progress)} of {fmt(goal.target)}
                </small>
              </div>
              {edit && (
                <div className="pp-actions">
                  <button
                    className="quiet"
                    onClick={() => open(<SkipGoal goal={goal} />)}
                  >
                    Skip
                  </button>
                  <button
                    className="secondary"
                    onClick={() =>
                      open(
                        <EnvelopeForm
                          goal={goal}
                          after={(newId) => {
                            setHistory(false);
                            select(newId);
                          }}
                        />,
                      )
                    }
                  >
                    Review goal
                  </button>
                </div>
              )}
            </div>
          ))}
        {!rows.length && !history && (
          <p className="pp-placeholder">
            {edit
              ? "Choose a goal, then set aside cash manually or on a schedule."
              : "No funded envelopes yet."}
          </p>
        )}
        {rows.map((e) => (
          <button
            key={e.id}
            className="env-row"
            aria-expanded={id === e.id}
            onClick={() => select(id === e.id ? "" : e.id)}
          >
            <span className="env-icon">
              <MailOpen aria-hidden />
            </span>
            <span className="env-name">
              <strong>{e.name}</strong>
              <small>
                {e.archived
                  ? "Archived"
                  : e.next
                    ? "Next " + calendarDate(e.next, true)
                    : e.schedule
                      ? frequency(e.schedule)
                      : "Manual"}
                {e.due ? " · Due " + calendarDate(e.due, true) : ""}
              </small>
            </span>
            <span
              className="env-meter"
              role="meter"
              aria-label={"Progress for " + e.name}
              aria-valuenow={Math.min(e.balance, e.target)}
              aria-valuemin={0}
              aria-valuemax={e.target}
            >
              <span
                style={{
                  width: Math.min(100, (100 * e.balance) / e.target) + "%",
                }}
              />
            </span>
            <span className="env-value">
              <strong>{fmt(e.balance)}</strong>
              <small className={e.uncovered ? "negative" : ""}>
                {e.uncovered
                  ? fmt(e.uncovered) + " uncovered"
                  : "of " + fmt(e.target)}
              </small>
            </span>
            <ChevronRight aria-hidden />
          </button>
        ))}
        {history &&
          skipped.map((g) => (
            <div key={g.id} className="env-prompt">
              <strong>{g.name}</strong>
              <small>
                Skipped · {fmt(g.progress)} of {fmt(g.target)}
              </small>
            </div>
          ))}
        {!!(archived.length + skipped.length) && (
          <button
            className="quiet env-history"
            onClick={() => {
              setHistory(!history);
              select("");
            }}
          >
            {history ? "Active envelopes" : "Archived & skipped"}
          </button>
        )}
      </section>
      {row && (
        <PlanPanel title={row.name} onClose={() => select("")}>
          <small>
            As of {calendarDate(today, true)}
            {row.due ? " · Due " + calendarDate(row.due, true) : ""}
          </small>
          <dl className="pp-totals">
            <div>
              <dt>Funded</dt>
              <dd>{fmt(row.funded)}</dd>
            </div>
            <div>
              <dt>Spent since {calendarDate(row.from, true)}</dt>
              <dd>{fmt(row.spent)}</dd>
            </div>
            <div>
              <dt>In envelope</dt>
              <dd className="env-value">{fmt(row.balance)}</dd>
            </div>
            <div>
              <dt>Goal</dt>
              <dd>{fmt(row.target)}</dd>
            </div>
          </dl>
          {!!row.uncovered && (
            <p className="negative">{fmt(row.uncovered)} uncovered</p>
          )}
          {row.next && (
            <small>
              Next contribution · {fmt(row.contribution ?? 0)} on{" "}
              {calendarDate(row.next, true)}
            </small>
          )}
          <div className="pp-actions">
            {edit && !row.archived && (
              <>
                <button
                  className="primary"
                  disabled={!row.needed}
                  onClick={() => open(<Contribute row={row} />)}
                >
                  <Plus aria-hidden />
                  Fund envelope
                </button>
                <button
                  className="secondary"
                  onClick={() =>
                    open(<EnvelopeForm record={row} after={select} />)
                  }
                >
                  Edit envelope
                </button>
              </>
            )}
          </div>
          <CashDetails summary={summary} />
          <div>
            <strong>Categories</strong>
            <small>
              {row.categories
                .map((id) => data.categories.find((c) => c.id === id)?.name)
                .join(", ")}
            </small>
          </div>
          {spending && (
            <button
              className="quiet"
              onClick={() =>
                go("transactions", planQuery(data, result, spending))
              }
            >
              This period · {fmt(spending.spent)}
              <ArrowRight aria-hidden />
            </button>
          )}
          <strong>Funding history</strong>
          {row.goalId && (
            <small>
              Converted from a savings goal · prior progress{" "}
              {fmt(row.priorProgress ?? null)}
            </small>
          )}
          {!contributions.length && <small>No contributions yet.</small>}
          {contributions.map((entry) => (
            <div className="env-entry" key={entry.id}>
              <div>
                {calendarDate(entry.date, true)}
                <small>{entry.source}</small>
              </div>
              <strong>{fmt(entry.amount)}</strong>
              {edit && !row.archived && entry.source !== "adjustment" && (
                <button
                  className="quiet"
                  aria-label={"Adjust " + fmt(entry.amount) + " contribution"}
                  title="Adjust contribution"
                  onClick={() =>
                    open(<Contribute row={row} original={entry} />)
                  }
                >
                  <Undo2 aria-hidden />
                </button>
              )}
            </div>
          ))}
        </PlanPanel>
      )}
    </div>
  );
}
