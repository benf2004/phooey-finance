import {
  destination,
  clearDestination,
  type Destination,
} from "./plan-navigation";
import { ReviewAssignments, collisions } from "./ReviewAssignments";
import { lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowRightLeft,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Landmark,
  ListFilter,
  Plus,
  RotateCcw,
  Settings2,
  Wallet,
} from "lucide-react";
import type { Data } from "../model";
import { activeTargets, descendants, parentAt, pathAt } from "../planning";
import {
  budgetConflicts,
  budgetOwnerIds,
  budgetOwners,
  hasPlan,
  planQuery,
  spendingPlan,
} from "../named";
import {
  active,
  calendarDate,
  frequency,
  money,
  range,
  registerRows,
  selectedParts,
} from "./format";
import { CategoryIcon, categoryAppearance } from "./CategoryIcon";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import { PlanPanel, PlanPanels } from "./PlanPanel";
import { LimitEdit, PlanEditor, type BudgetRow } from "./PlanEditor";
import {
  PlanSettings,
  MoneyMove,
  BranchTarget,
  childCategories,
} from "./Targets";
import { EnvelopeSection } from "./EnvelopeSection";
import { Bank } from "./Imports";
import { PeriodAccounts } from "./PeriodAccounts";
import "./planning.css";
import "./plan.css";

const AccountForm = lazy(async () => ({
  default: (await import("./Accounts")).AccountForm,
}));

type Selection = {
  budgetId?: string;
  categoryId?: string;
  outside?: boolean;
  envelope?: boolean;
};
type PlanData = ReturnType<typeof spendingPlan>;
type Outside = PlanData["outside"][number];

export function resolvePlanLink(
  data: Data,
  day: string,
  plan: PlanData,
  link: Destination,
): Selection {
  const { categoryId, section } = link;
  if (section === "envelopes") return { categoryId, envelope: true };
  if (categoryId === undefined) return {};
  const owner = plan.budgets.find((budget) =>
    budget.categories.some((root) =>
      descendants(data.categories, root, day).includes(categoryId),
    ),
  );
  if (owner) return { budgetId: owner.budgetId, categoryId };
  if (budgetOwnerIds(data, day).has(categoryId))
    return { categoryId, envelope: true };
  return { outside: true, categoryId };
}

// A split or merge writes a coordinated group of target versions. Clearing
// only one would detach the rule from the recorded rollover weights.
export function canCancelBudgetChange(
  data: Data,
  id: string,
  start: string,
  today: string,
) {
  return (
    start > today &&
    data.targets.some((t) => t.from === start && t.categoryId === id) &&
    !data.plans?.some(
      (event) =>
        event.period === start &&
        (event.type === "split" || event.type === "merge") &&
        (event.categoryId === id ||
          event.lines.some((line) => line.categoryId === id)),
    )
  );
}
function BudgetDetails({
  row,
  canMove,
  highlight,
  onView,
  onClose,
}: {
  row: BudgetRow;
  canMove: boolean;
  highlight?: string;
  onView: (row: BudgetRow, category?: string) => void;
  onClose: () => void;
}) {
  const { data, result, edit, open, close, save, today } = useBudget();
  const { currency, period } = result;
  const rule = activeTargets(data, period.start).get(row.budgetId);
  const fmt = (value: number) => money(value, currency);
  const categories = useMemo(() => {
    const query = planQuery(data, result, row);
    const amounts = new Map<string, number>();
    for (const t of registerRows(data, query)) {
      for (const part of selectedParts(t, query)) {
        amounts.set(
          part.categoryId,
          (amounts.get(part.categoryId) ?? 0) - part.amount,
        );
      }
    }
    return [
      ...new Set(
        row.categories.flatMap((id) =>
          descendants(data.categories, id, period.start),
        ),
      ),
    ].map((id) => ({
      category: data.categories.find((c) => c.id === id),
      spent: amounts.get(id) ?? 0,
      root: row.categories.includes(id),
    }));
  }, [data, result, row, period.start]);
  const [root] = row.categories;
  const branch = data.categories.find((c) => c.id === root);
  const parent =
    branch &&
    data.categories.find((c) => c.id === parentAt(branch, period.end));
  const siblings = parent
    ? childCategories(data, parent.id, period.end).filter((c) => !c.archived)
    : [];
  const assignments = parent ? spendingPlan(data, result).budgets : [];
  const allowCombine =
    edit &&
    parent &&
    row.categories.length === 1 &&
    siblings.length > 1 &&
    siblings.every((c) =>
      assignments.some(
        (r) => r.categories.length === 1 && r.categories[0] === c.id,
      ),
    );
  const allowSplit =
    edit &&
    !!rule &&
    row.categories.length === 1 &&
    branch &&
    data.categories.some(
      (c) => !c.archived && parentAt(c, period.end) === root,
    );
  return (
    <PlanPanel title={row.name} onClose={onClose}>
      <div className="pp-caption">
        {range(period)} ·{" "}
        {rule?.schedule
          ? frequency(rule.schedule)
          : !rule || rule.once
            ? "Once"
            : "Each period"}
      </div>
      <dl className="pp-totals">
        <div>
          <dt>Limit</dt>
          <dd>{fmt(row.target)}</dd>
        </div>
        {!!row.carry && (
          <div>
            <dt>Rollover</dt>
            <dd>{fmt(row.carry)}</dd>
          </div>
        )}
        {!!row.moved && (
          <div>
            <dt>Moved {row.moved > 0 ? "in" : "out"}</dt>
            <dd>{fmt(row.moved)}</dd>
          </div>
        )}
        <div>
          <dt>{row.spent < 0 ? "Net refunds" : "Spent"}</dt>
          <dd
            className={
              row.spent > 0
                ? "expense-value"
                : row.spent < 0
                  ? "positive-value"
                  : ""
            }
          >
            {fmt(-row.spent)}
          </dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd className={row.remaining < 0 ? "negative" : "pp-blue"}>
            {fmt(row.remaining)}
          </dd>
        </div>
      </dl>
      {!!rule?.accounts && (
        <small>
          Accounts ·{" "}
          {rule.accounts
            .map((id) => data.accounts.find((a) => a.id === id)?.name)
            .filter(Boolean)
            .join(", ")}
        </small>
      )}
      {!!row.reserved && <small>{fmt(row.reserved)} reserved for bills</small>}
      {!!row.committed && (
        <small>{fmt(row.committed)} in upcoming payments</small>
      )}
      <div className="pp-actions">
        {edit && (
          <button
            className="primary"
            onClick={() => open(<PlanEditor row={row} />)}
          >
            <Settings2 aria-hidden />
            Edit budget
          </button>
        )}
        <button className="secondary" onClick={() => onView(row)}>
          Transactions <ArrowRight aria-hidden />
        </button>
      </div>
      <div>
        <h3>Spending by category</h3>
        {categories.map(
          ({ category: c, spent, root }) =>
            c && (
              <button
                key={c.id}
                className="pp-part"
                data-child={!root}
                data-active={highlight === c.id}
                aria-label={"View " + c.name + " spending, " + fmt(spent)}
                onClick={() => onView(row, c.id)}
              >
                <CategoryIcon
                  category={c}
                  categories={data.categories}
                  day={period.start}
                />
                <span>{c.name}</span>
                <strong>{fmt(spent)}</strong>
                <ChevronRight aria-hidden />
              </button>
            ),
        )}
      </div>
      {edit && (
        <div className="pp-actions">
          {canMove && (
            <button
              className="quiet"
              onClick={() =>
                open(
                  <MoneyMove
                    {...(row.remaining <= (row.reserved ?? 0)
                      ? { to: row.budgetId }
                      : { from: row.budgetId })}
                  />,
                )
              }
            >
              <ArrowRightLeft aria-hidden />
              Move limit
            </button>
          )}
          {allowCombine && (
            <button
              className="quiet"
              onClick={() => open(<BranchTarget category={parent} />)}
            >
              Combine budgets
            </button>
          )}
          {allowSplit && (
            <button
              className="quiet"
              onClick={() =>
                open(<BranchTarget category={branch} budgetId={row.budgetId} />)
              }
            >
              Split budget
            </button>
          )}
          {canCancelBudgetChange(data, row.budgetId, period.start, today) && (
            <button
              className="quiet negative"
              onClick={() =>
                open(
                  <Dialog
                    title="Cancel scheduled change?"
                    action="Cancel change"
                    close={close}
                    onSave={() =>
                      save({
                        kind: "clearTarget",
                        categoryId: row.budgetId,
                        from: period.start,
                      })
                    }
                  >
                    <p>
                      Keep the earlier limit for {row.name} from{" "}
                      {calendarDate(period.start, true)}.
                    </p>
                  </Dialog>,
                )
              }
            >
              Cancel scheduled change
            </button>
          )}
        </div>
      )}
    </PlanPanel>
  );
}

function RestorePlan({ id }: { id: string }) {
  const { edit, open, save, close } = useBudget();
  return (
    <div className="pp-empty">
      <h2>Budget in trash</h2>
      <p>Transactions and scheduled items remain available.</p>
      {edit && (
        <button
          className="secondary"
          onClick={() =>
            open(
              <Dialog
                title="Restore budget?"
                action="Restore budget"
                close={close}
                onSave={() =>
                  save({ kind: "removePlanning", entity: "plans", id })
                }
              >
                <p>Recalculate limits using the latest transactions.</p>
              </Dialog>,
            )
          }
        >
          <RotateCcw aria-hidden />
          Restore budget
        </button>
      )}
    </div>
  );
}

function PlanScreen() {
  const { data, result, open, edit, owner, today, go, demo } = useBudget();
  const { period, currency } = result;
  const { start } = period;
  const plan = useMemo(() => spendingPlan(data, result), [data, result]);
  const totals = result.planned ?? result;
  const conflicts = useMemo(() => budgetConflicts(data), [data]);
  const { budgets, outside, outsideSpent } = plan;
  const canMove =
    budgets.length > 1 ||
    !!data.plans?.some((p) => p.type === "move" && p.period === start);
  const effective = start <= today && today < period.end ? today : start;
  const [selection, select] = useState<Selection>(() =>
    destination ? resolvePlanLink(data, effective, plan, destination) : {},
  );
  const [showBank, setBank] = useState(false);
  const [sorting, setSorting] = useState<"default" | "remaining" | "spent">(
    "default",
  );
  const envelope = useRef<HTMLDivElement>(null);
  const outsideBox = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const hasAccounts = active(data.accounts).some(
    (a) => !a.excluded && a.currency === currency,
  );
  const existing = hasPlan(data);
  const rules = useMemo(() => activeTargets(data, start), [data, start]);
  const selected = budgets.find((row) => row.budgetId === selection.budgetId);
  const highlight = selection.categoryId;
  const owners = useMemo(
    () => budgetOwners(data, effective),
    [data, effective],
  );
  const focused =
    highlight && data.categories.find((c) => c.id === highlight && !c.archived);
  const showFocus =
    selection.outside &&
    focused &&
    !outside.some((o) => o.categoryId === focused.id);
  const fmt = (v: number) => money(v, currency);
  useEffect(() => {
    if (!destination) return;
    const frame = requestAnimationFrame(() => {
      clearDestination();
      if (selection.envelope)
        envelope.current?.scrollIntoView({ block: "start" });
      else if (selection.outside)
        (
          outsideBox.current?.querySelector("[data-active=true]") ??
          outsideBox.current
        )?.scrollIntoView({ block: "nearest" });
      else if (selection.budgetId)
        root.current
          ?.querySelector(".pp-budget[data-active=true]")
          ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const priorPeriod = useRef(start);
  useEffect(() => {
    if (priorPeriod.current !== start) {
      priorPeriod.current = start;
      select((s) =>
        s.budgetId && budgets.some((b) => b.budgetId === s.budgetId) ? s : {},
      );
    }
  }, [start]);
  function view(row: BudgetRow | Outside, category?: string) {
    const query = planQuery(data, result, row);
    if (category !== undefined) {
      query.categoryIds = [category];
      query.budgetScope = pathAt(data.categories, category, start);
    }
    go("transactions", query);
  }
  function create(categoryId?: string) {
    open(
      <PlanEditor
        categoryId={categoryId}
        onSaved={(id) => select({ budgetId: id, categoryId })}
      />,
    );
  }
  const sorted =
    sorting === "default"
      ? budgets
      : [...budgets].sort((a, b) =>
          sorting === "spent" ? b.spent - a.spent : a.remaining - b.remaining,
        );
  const trashed = data.plans?.find((p) => p.type === "trash");
  if (trashed) return <RestorePlan id={trashed.id} />;
  return (
    <div ref={root} className="pp-root">
      <div className="pp-top">
        <div className="pp-actions">
          {edit && existing && (
            <button
              className="secondary"
              onClick={() => open(<PeriodAccounts />)}
            >
              <CalendarDays aria-hidden />
              Period &amp; accounts
            </button>
          )}
          {existing && <small>Resets {calendarDate(period.end, true)}</small>}
        </div>
        {edit && (
          <div className="pp-actions">
            {existing && (
              <button className="quiet" onClick={() => open(<PlanSettings />)}>
                <Settings2 aria-hidden />
                Order &amp; trash
              </button>
            )}
            {existing && hasAccounts && (
              <button className="primary" onClick={() => create()}>
                <Plus aria-hidden />
                Add budget
              </button>
            )}
          </div>
        )}
      </div>
      {!!conflicts.length && (
        <div role="alert" className="pp-issue">
          <strong>Check these budget assignments</strong>
          {conflicts.map((c) => (
            <p key={c}>{c}</p>
          ))}
          {edit && collisions(data).length > 0 && (
            <button
              type="button"
              className="secondary"
              onClick={() => open(<ReviewAssignments />)}
            >
              Review assignments <ChevronRight aria-hidden />
            </button>
          )}
          {edit && (
            <button
              type="button"
              className="quiet"
              onClick={() =>
                go("organize", {
                  category:
                    collisions(data)[0]?.id ??
                    data.categories.find((c) =>
                      conflicts.some((x) => x.includes(c.name)),
                    )?.id,
                })
              }
            >
              Review categories <ChevronRight aria-hidden />
            </button>
          )}
        </div>
      )}
      {(!existing || !hasAccounts) && (
        <div className="pp-empty">
          <span className="pp-mark">
            <Wallet aria-hidden />
          </span>
          <h2>
            {!hasAccounts
              ? edit
                ? "Add a spending account"
                : "No spending accounts yet"
              : edit
                ? "Set up your first budget"
                : "No spending budgets yet"}
          </h2>
          <p>
            {!edit
              ? "An owner or editor can set up this household’s budget."
              : !hasAccounts
                ? "Include an active account in " +
                  currency +
                  " to see purchases in your budget."
                : "Choose your period and set limits for just the categories you want."}
          </p>
          {edit && (
            <div className="pp-actions">
              {!hasAccounts ? (
                <>
                  <button
                    className="primary"
                    onClick={() => open(<AccountForm />)}
                  >
                    <Plus aria-hidden />
                    Add account
                  </button>
                  {owner && !demo && (
                    <button
                      className="secondary"
                      onClick={() => setBank(!showBank)}
                      aria-expanded={showBank}
                    >
                      <Landmark aria-hidden />
                      Connect bank
                    </button>
                  )}
                </>
              ) : (
                <button className="primary" onClick={() => create()}>
                  <Plus aria-hidden />
                  Set up budget
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {showBank && owner && !hasAccounts && <Bank />}
      {existing && (
        <dl className="pp-stats">
          <div>
            <dt>Planned</dt>
            <dd>{fmt(totals.target)}</dd>
          </div>
          <div>
            <dt>Rollover</dt>
            <dd>{fmt(totals.carry)}</dd>
          </div>
          <div>
            <dt>Spent in budgets</dt>
            <dd
              className={
                totals.spent > 0
                  ? "expense-value"
                  : totals.spent < 0
                    ? "positive-value"
                    : ""
              }
            >
              {fmt(totals.spent)}
            </dd>
          </div>
          <div>
            <dt>Left in budgets</dt>
            <dd className={totals.remaining < 0 ? "negative" : "pp-blue"}>
              {fmt(totals.remaining)}
            </dd>
          </div>
        </dl>
      )}
      <div className="pp-layout" data-open={!!selected}>
        <div className="pp-main">
          {existing && (
            <section aria-labelledby="pp-limits" className="pp-sheet">
              <div className="pp-heading">
                <h2 id="pp-limits">Spending budgets</h2>
                <div className="pp-actions">
                  {edit && canMove && (
                    <button
                      className="quiet"
                      onClick={() => open(<MoneyMove />)}
                    >
                      <ArrowRightLeft aria-hidden />
                      Move limit
                    </button>
                  )}
                  {budgets.length > 1 && (
                    <label className="pp-sort">
                      <ListFilter aria-hidden />
                      <select
                        aria-label="Sort budgets"
                        value={sorting}
                        onChange={(e) =>
                          setSorting(e.target.value as typeof sorting)
                        }
                      >
                        <option value="default">Budget order</option>
                        <option value="remaining">Least left</option>
                        <option value="spent">Most spent</option>
                      </select>
                    </label>
                  )}
                </div>
              </div>
              {budgets.length ? (
                <div
                  className="pp-table"
                  role="table"
                  aria-label="Spending budgets"
                >
                  <div role="row" className="pp-columns pp-labels">
                    <span role="columnheader">Budget</span>
                    <span role="columnheader">Limit</span>
                    <span role="columnheader">Rollover</span>
                    <span role="columnheader">Spent</span>
                    <span role="columnheader">Left</span>
                  </div>
                  {sorted.map((row) => {
                    const c = data.categories.find(
                      (c) => c.id === row.categories[0],
                    ) ?? { id: row.budgetId, name: row.name };
                    const iconProps = {
                      category: c,
                      categories: data.categories,
                      day: start,
                    };
                    const on = selected?.budgetId === row.budgetId;
                    const toggle = () =>
                      select(on ? {} : { budgetId: row.budgetId });
                    const rule = rules.get(row.budgetId);
                    const text = row.override
                      ? "This period only"
                      : rule?.schedule
                        ? frequency(rule.schedule)
                        : !rule || rule.once
                          ? "Once"
                          : "";
                    const color =
                      row.remaining < 0
                        ? "var(--red)"
                        : categoryAppearance(iconProps).color;
                    const ratio = Math.max(
                      0,
                      Math.min(
                        100,
                        row.available > 0
                          ? (row.spent / row.available) * 100
                          : row.spent > 0
                            ? 100
                            : 0,
                      ),
                    );
                    return (
                      <div
                        role="row"
                        key={row.budgetId}
                        className="pp-columns pp-budget"
                        data-active={on}
                      >
                        <div role="cell" className="pp-name">
                          <button
                            aria-expanded={on}
                            onClick={toggle}
                            aria-label={"Open " + row.name + " details"}
                          >
                            <CategoryIcon {...iconProps} />
                            <span className="pp-info">
                              <span>{row.name}</span>
                              {text && <small>{text}</small>}
                              <span className="pp-track" aria-hidden>
                                <span
                                  style={{
                                    width: ratio + "%",
                                    background: color,
                                  }}
                                />
                              </span>
                            </span>
                          </button>
                        </div>
                        <div role="cell" className="pp-limit">
                          {edit ? (
                            <button
                              aria-label={"Edit limit for " + row.name}
                              onClick={() => open(<LimitEdit row={row} />)}
                            >
                              {fmt(row.target)}
                            </button>
                          ) : (
                            fmt(row.target)
                          )}
                        </div>
                        <div role="cell" className="pp-carry">
                          {row.carry ? fmt(row.carry) : "—"}
                        </div>
                        <div role="cell" className="pp-spent">
                          <button
                            aria-label={
                              "View " +
                              row.name +
                              " spending, " +
                              fmt(row.spent)
                            }
                            className={
                              row.spent > 0
                                ? "expense-value"
                                : row.spent < 0
                                  ? "positive-value"
                                  : ""
                            }
                            onClick={() => view(row)}
                          >
                            {fmt(row.spent)}
                          </button>
                        </div>
                        <div role="cell" className="pp-left">
                          <button
                            className={row.remaining < 0 ? "negative" : ""}
                            onClick={toggle}
                            aria-expanded={on}
                            aria-label={
                              row.name +
                              " balance details, " +
                              fmt(row.remaining) +
                              " left"
                            }
                          >
                            {fmt(row.remaining)}
                            <ChevronRight aria-hidden />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="pp-placeholder">No limits for {range(period)}.</p>
              )}
            </section>
          )}
          {(!!outside.length || !!showFocus) && (
            <section className="pp-outside" ref={outsideBox}>
              <button
                className="pp-outside-toggle"
                onClick={() => select({ outside: !selection.outside })}
                aria-expanded={!!selection.outside}
              >
                <ChevronDown aria-hidden />
                <span>Outside budget</span>
                <strong>{fmt(outsideSpent)}</strong>
              </button>
              {selection.outside && (
                <div>
                  {outside.map((row) => {
                    const c = data.categories.find(
                      (c) => c.id === row.categoryId,
                    );
                    const free = c && !c.archived && !owners.has(c.id);
                    return (
                      <div
                        key={row.categoryId}
                        className="pp-line"
                        data-active={highlight === row.categoryId}
                      >
                        <button
                          className="pp-outside-name"
                          aria-label={
                            "View " + row.name + " spending, " + fmt(row.spent)
                          }
                          onClick={() => view(row)}
                        >
                          {c ? (
                            <CategoryIcon
                              category={c}
                              categories={data.categories}
                              day={start}
                            />
                          ) : (
                            <CircleHelp aria-hidden />
                          )}
                          <span>
                            {row.name || "Uncategorized"}
                            {c && owners.has(c.id) && (
                              <small>Outside {owners.get(c.id)} accounts</small>
                            )}
                          </span>
                          <strong>{fmt(row.spent)}</strong>
                          <ChevronRight aria-hidden />
                        </button>
                        {edit && free && hasAccounts && (
                          <button
                            className="quiet"
                            onClick={() => create(row.categoryId)}
                            aria-label={"Add budget for " + row.name}
                          >
                            <Plus aria-hidden />
                            Add budget
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {showFocus && focused && (
                    <div className="pp-line">
                      <span>{focused.name} · No spending</span>
                      {edit && hasAccounts && (
                        <button
                          className="quiet"
                          onClick={() => create(focused.id)}
                        >
                          <Plus aria-hidden />
                          Add budget
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
        {selected && (
          <BudgetDetails
            canMove={canMove}
            row={selected}
            highlight={highlight}
            onClose={() => select({})}
            onView={view}
          />
        )}
      </div>
      <div ref={envelope} className="pp-envelopes">
        <EnvelopeSection
          categoryId={selection.envelope ? highlight : undefined}
        />
      </div>
    </div>
  );
}

export function Plan() {
  const { household } = useBudget();
  return (
    <PlanPanels key={household.id}>
      <PlanScreen />
    </PlanPanels>
  );
}
