import { useMemo, useState } from "react";
import { z } from "zod";
import { LimitPicker } from "./LimitPicker";
import { limitActions, limitSelection } from "./limit-draft";
import { Archive, CalendarDays, ChevronLeft, Layers, Plus } from "lucide-react";
import type {
  Action,
  Category,
  Data,
  Period,
  Schedule,
  Target,
} from "../model";
import { periodAt, periodFor, validateSchedule } from "../engine-calendar";
import { calculate } from "../engine";
import { applyDemo } from "../api";
import { starterCategories } from "../initial";
import { budgetOwners, calendarLocked, hasPlan, spendingPlan } from "../named";
import { activeTargets, descendants, planAccounts } from "../planning";
import {
  active,
  amountFor,
  calendarDate,
  describeError,
  frequency,
  inputFor,
  money,
  range,
} from "./format";
import { Dialog, ScheduleFields } from "./shared";
import { useBudget } from "./workspace";
import { PlanAccountList, PlanCategoryPicker } from "./PlanFields";

export type BudgetRow = ReturnType<typeof spendingPlan>["budgets"][number];

const intervals = [
  { label: "Weekly", unit: "week", interval: 1 },
  { label: "Every two weeks", unit: "week", interval: 2 },
  { label: "Twice a month", unit: "twice-monthly", interval: 1 },
  { label: "Monthly", unit: "month", interval: 1 },
  { label: "Quarterly", unit: "month", interval: 3 },
  { label: "Yearly", unit: "year", interval: 1 },
] as const;
function pattern(s: Schedule) {
  return (
    intervals.find((o) => o.unit === s.unit && o.interval === s.interval)
      ?.label ?? "Custom"
  );
}

function Recurrence({
  calendar,
  value,
  label,
  rule,
  anchor,
  set,
  change,
}: {
  calendar?: boolean;
  value: Schedule;
  label: string;
  rule: string;
  anchor: string;
  set: (value: Schedule) => void;
  change: (value: string) => void;
}) {
  const date = calendar || !["Once", "Each budget period"].includes(rule);
  return (
    <>
      <div className={date ? "pair target-fields" : undefined}>
        <label>
          {label}
          <select
            value={rule}
            onChange={(event) => {
              const next = event.target.value;
              change(next);
              const preset = intervals.find((o) => o.label === next);
              if (preset) {
                const nextSchedule = {
                  unit: preset.unit,
                  interval: preset.interval,
                  anchor: date && value.anchor ? value.anchor : anchor,
                };
                // Preserve the chosen weekday or day of month when switching
                // to a shorter interval while keeping setup in the present.
                if (calendar && validateSchedule(nextSchedule))
                  nextSchedule.anchor = periodFor(nextSchedule, anchor).start;
                set(nextSchedule);
              } else if (next === "Custom" && !date) set({ ...value, anchor });
            }}
          >
            {!calendar && (
              <>
                <option>Each budget period</option>
                <option>Once</option>
              </>
            )}
            {intervals.map(({ label }) => (
              <option key={label}>{label}</option>
            ))}
            <option>Custom</option>
          </select>
        </label>
        {date && (
          <label>
            {calendar ? "Start date" : "First occurrence"}
            <input
              type="date"
              required
              value={value.anchor}
              max={calendar ? anchor : undefined}
              onChange={(e) => set({ ...value, anchor: e.target.value })}
            />
          </label>
        )}
      </div>
      {rule === "Custom" && (
        <ScheduleFields hideAnchor value={value} onChange={set} />
      )}
    </>
  );
}

export function currentCycle(schedule: Schedule, today: string) {
  if (
    !validateSchedule(schedule) ||
    schedule.interval > 366 ||
    schedule.anchor > today
  )
    return;
  const period = periodFor(schedule, today);
  return period.start === schedule.anchor ? period : undefined;
}

// Use the exact budget actions on an isolated snapshot, so carry, refunds,
// split entries and non-monthly limits preview the same way they will save.
export function previewRows(data: Data, actions: Action[], period: Period) {
  const draft = applyDemo(data, actions);
  const result = calculate(draft, period.start, { horizon: 1 });
  return spendingPlan(draft, result).budgets;
}
export function previewBudget(
  data: Data,
  actions: Action[],
  period: Period,
  id: string,
) {
  return previewRows(data, actions, period).find((r) => r.budgetId === id);
}

function Preview({
  row,
  currency,
}: {
  row?: Pick<BudgetRow, "target" | "carry" | "spent" | "remaining">;
  currency: string;
}) {
  return (
    <div className="plan-stats pf-preview" aria-live="polite">
      <span>
        Planned<strong>{money(row?.target ?? null, currency)}</strong>
      </span>
      {!!row?.carry && (
        <span className="pf-carry-total">
          Rollover
          <strong className={row.carry < 0 ? "negative" : ""}>
            {money(row.carry, currency)}
          </strong>
        </span>
      )}
      <span>
        Already spent
        <strong className={row?.spent && row.spent > 0 ? "expense-value" : ""}>
          {money(row?.spent ?? null, currency)}
        </strong>
      </span>
      <span>
        Left this period
        <strong className={(row?.remaining ?? 0) < 0 ? "negative" : ""}>
          {money(row?.remaining ?? null, currency)}
        </strong>
      </span>
    </div>
  );
}

export function LimitEdit({ row }: { row: BudgetRow }) {
  const {
    data,
    save,
    notice,
    result: { currency, period },
    close,
  } = useBudget();
  const target = activeTargets(data, period.start).get(row.budgetId);
  const [temporary, setTemporary] = useState(true);
  const [revision] = useState(data.revision);
  const [edited, setEdited] = useState(false);
  const [reset, setReset] = useState(false);
  const [input, setInput] = useState(inputFor(row.target, currency));
  const draft = useMemo(() => {
    try {
      const amount = amountFor(input, currency, true);
      const action: Action =
        temporary || !target
          ? {
              kind: "override",
              value: { categoryId: row.budgetId, period: period.start, amount },
            }
          : {
              kind: "target",
              value: { ...target, from: period.start, amount },
            };
      return {
        action,
        preview: previewBudget(data, [action], period, row.budgetId),
      };
    } catch (e) {
      return { error: describeError(e) };
    }
  }, [target, data, input, temporary, period, currency, row.budgetId]);
  if (reset)
    return (
      <Dialog
        title="Restore regular limit?"
        action="Restore limit"
        close={close}
        onSave={() =>
          save({
            kind: "clearOverride",
            categoryId: row.budgetId,
            period: period.start,
          })
        }
      >
        <p>Remove this period’s temporary limit for {row.name}?</p>
      </Dialog>
    );
  return (
    <Dialog
      title={"Change limit · " + row.name}
      close={close}
      action="Save limit"
      onSave={async () => {
        if (revision !== data.revision)
          throw Error("The limit changed. Reopen it before saving.");
        if (!draft.action) throw Error(draft.error);
        await save(draft.action);
        notice(row.name + " limit updated.");
      }}
    >
      <div className="pair">
        <label>
          {!temporary && target?.schedule ? "Amount per occurrence" : "Limit"} (
          {currency})
          <input
            data-focus
            required
            inputMode="decimal"
            value={input}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setInput(e.target.value);
              setEdited(true);
            }}
          />
        </label>
        <label>
          Apply to
          <select
            disabled={!target || target.once}
            value={temporary ? "once" : "future"}
            onChange={(e) => {
              const once = e.target.value === "once";
              setTemporary(once);
              if (!edited)
                setInput(
                  inputFor(once ? row.target : (target?.amount ?? 0), currency),
                );
            }}
          >
            <option value="once">This period</option>
            <option value="future">This and future periods</option>
          </select>
        </label>
      </div>
      <small>
        {range(period)}
        {temporary
          ? " · Total limit including bills"
          : target?.schedule
            ? " · " + frequency(target.schedule)
            : ""}
      </small>
      <Preview row={draft.preview} currency={currency} />
      {draft.error && input && (
        <small className="negative">{draft.error}</small>
      )}
      {row.override && target && (
        <button type="button" className="quiet" onClick={() => setReset(true)}>
          Restore regular limit
        </button>
      )}
    </Dialog>
  );
}

const date = z.iso.date();
export function deadlineError(by: string, start: string) {
  if (!by) return "Choose a deadline.";
  if (!date.safeParse(by).success) return "Enter a valid deadline.";
  if (by < start)
    return "Choose a deadline on or after " + calendarDate(start, true) + ".";
}

export function PlanEditor({
  row,
  categoryId,
  onSaved,
}: {
  row?: BudgetRow;
  categoryId?: string;
  onSaved?: (id: string) => void;
}) {
  const { data, result, today, save, close, notice, changeDay, edit } =
    useBudget();
  const { currency } = result;
  const [guided] = useState(() => !row && !hasPlan(data));
  const [step, setStep] = useState<"calendar" | "budget" | "end">(
    guided ? "calendar" : "budget",
  );
  const [id] = useState(() => row?.budgetId ?? crypto.randomUUID());
  const [accountEventId] = useState(() => crypto.randomUUID());
  const [revision] = useState(data.revision);
  const [calendar, setCalendar] = useState<Schedule>(() => ({
    ...data.settings.schedule,
    anchor: periodAt(data, today).start,
  }));
  const [cycle, setCycle] = useState<string>(() => pattern(calendar));
  const locked = calendarLocked(data);
  const current = locked
    ? periodAt(data, today)
    : currentCycle(calendar, today);
  const period = guided && current ? current : result.period;
  const { start } = period;
  const eligible = useMemo(
    () =>
      active(data.accounts).filter(
        (a) => a.currency === currency && !a.excluded,
      ),
    [data, currency],
  );
  const [included, setIncluded] = useState(() => {
    const planned = planAccounts(data, start);
    return eligible
      .filter((a) => !planned || planned.includes(a.id))
      .map((a) => a.id);
  });
  const target = row ? activeTargets(data, start).get(row.budgetId) : undefined;
  const [name, setName] = useState(
    row?.name ?? data.categories.find((c) => c.id === categoryId)?.name ?? "",
  );
  const [value, setValue] = useState(
    row ? inputFor(target?.amount ?? row.target, currency) : "",
  );
  const shared = !!row && row.categories.length > 1;
  const editing = !shared ? row?.categories[0] : undefined;
  const [categories, setCategories] = useState<string[]>(() =>
    row
      ? [...row.categories, ...(target?.limits ?? []).map((l) => l.categoryId)]
      : categoryId
        ? [categoryId]
        : [],
  );
  const [inputs, setInputs] = useState(() => {
    const initial = new Map<string, string>();
    if (editing && !target) initial.set(editing, value);
    return initial;
  });
  const [extra, setExtra] = useState<Category[]>([]);
  const catalog = useMemo(
    () => [
      ...new Map(data.categories.concat(extra).map((c) => [c.id, c])).values(),
    ],
    [data.categories, extra],
  );
  const selection = useMemo(
    () => limitSelection(data, catalog, start, categories, editing),
    [data, catalog, start, categories, editing],
  );
  const count = shared ? 1 : selection.selected.size;
  const configure = !!row || !count || selection.groups.some((g) => !g.rule);
  const hasExisting = !row && selection.groups.some((g) => !!g.rule);
  const taken = useMemo(() => {
    const taken = new Map(
      budgetOwners(data, start <= today && today < period.end ? today : start),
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
      if (
        env.from >= period.end ||
        (env.until ? env.until <= start : env.archived)
      )
        continue;
      for (const root of env.categories)
        for (const child of descendants(data.categories, root, start))
          taken.set(child, env.name);
    }
    for (const id of row?.categories ?? [])
      for (const child of descendants(data.categories, id, start))
        taken.delete(child);
    return taken;
  }, [data, start, period.end, today, row, shared]);
  const [schedule, setSchedule] = useState<Schedule>(
    target?.schedule ?? { anchor: start, unit: "month", interval: 1 },
  );
  const [rule, setRule] = useState<string>(
    target?.schedule
      ? pattern(target.schedule)
      : row && (!target || target.once)
        ? "Once"
        : "Each budget period",
  );
  const once = rule === "Once";
  const recurring = !once && rule !== "Each budget period";
  const [rollover, setRollover] = useState(!!target?.rollover);
  const [deficit, setDeficit] = useState(!!target?.deficit);
  const [strategy, setStrategy] = useState<NonNullable<Target["strategy"]>>(
    target?.strategy ?? "fixed",
  );
  const [by, setBy] = useState(target?.by ?? "");
  const [snooze, setSnooze] = useState(target?.snooze ?? "");
  const [accounts, setAccounts] = useState(target?.accounts);
  const [cover, setCover] = useState(target?.coverFrom ?? "");
  const [priority, setPriority] = useState(target?.priority ?? 0);
  const choices = useMemo(() => {
    const excluded = new Set(selection.groups.flatMap((g) => g.absorb));
    return spendingPlan(data, result).budgets.filter(
      (r) => r.budgetId !== id && !excluded.has(r.budgetId),
    );
  }, [data, result, id, selection]);
  const deadline =
    configure && !once && strategy === "balance"
      ? deadlineError(by, start)
      : undefined;
  const pauseError =
    configure &&
    !once &&
    snooze &&
    (!date.safeParse(snooze).success || snooze < start)
      ? "Choose a pause date on or after " + calendarDate(start, true) + "."
      : undefined;
  const draft = useMemo(() => {
    try {
      if (guided && !current)
        throw Error("Choose a period that includes today.");
      if (!categories.length) throw Error("Select at least one category.");
      if (row && !name.trim()) throw Error("Give this limit a name.");
      if (deadline || pauseError) throw Error(deadline || pauseError);
      if (!shared) {
        const missing = [...selection.selected].find(
          (k) => !(inputs.get(k) ?? selection.defaults.get(k))?.trim(),
        );
        if (missing)
          return {
            hint:
              "Enter a limit for " + selection.byId.get(missing)?.name + ".",
          };
      }
      if (!shared && [...selection.selected].some((k) => taken.has(k)))
        throw Error(
          "This category already belongs to a shared limit or envelope.",
        );
      if (
        configure &&
        accounts &&
        !accounts.some((id) => included.includes(id))
      )
        throw Error("Choose an included spending account.");
      if (
        configure &&
        recurring &&
        (!validateSchedule(schedule) || schedule.interval > 366)
      )
        throw Error("Check the recurrence and first date.");
      const actions: Action[] = [];
      if (guided) {
        if (!included.length) throw Error("Choose an account.");
        if (!locked)
          actions.push({
            kind: "settings",
            value: { ...data.settings, schedule: calendar },
          });
        actions.push({
          kind: "plan",
          value: {
            id: accountEventId,
            type: "accounts",
            accounts: included,
            period: start,
          },
        });
      }
      for (const c of extra)
        actions.push({ kind: "category", value: c, effective: start });
      const settings = {
        from: start,
        once,
        schedule: recurring && strategy === "fixed" ? schedule : undefined,
        rollover: !once && rollover,
        deficit: !once && rollover && deficit,
        strategy: once ? ("fixed" as const) : strategy,
        by: !once && strategy === "balance" ? by : undefined,
        snooze: (!once && snooze) || undefined,
        accounts: accounts?.filter((id) => included.includes(id)),
        coverFrom: (!once && cover) || undefined,
        priority,
      };
      const changes = shared
        ? [
            {
              kind: "budget" as const,
              value: {
                ...settings,
                id,
                name: name.trim(),
                categories,
                amount: amountFor(value, currency, true),
              },
            },
          ]
        : limitActions(
            data,
            selection,
            inputs,
            id,
            settings,
            row ? name.trim() : undefined,
          );
      actions.push(...changes);
      const ids = new Set(changes.map((a) => a.value.id));
      const rows = previewRows(data, actions, period).filter((r) =>
        ids.has(r.budgetId),
      );
      if (rows.length !== ids.size)
        throw Error("Review the selected limits before saving.");
      const preview = rows.reduce(
        (sum, r) => ({
          target: sum.target + r.target,
          carry: sum.carry + r.carry,
          spent: sum.spent + r.spent,
          remaining: sum.remaining + r.remaining,
        }),
        { target: 0, carry: 0, spent: 0, remaining: 0 },
      );
      return { actions, preview, rows, firstId: changes[0].value.id };
    } catch (e) {
      return {
        error:
          e instanceof z.ZodError
            ? "Check the amounts and dates for these limits."
            : describeError(e),
      };
    }
  }, [
    data,
    start,
    id,
    locked,
    calendar,
    guided,
    current?.start,
    included,
    accountEventId,
    selection,
    inputs,
    row,
    shared,
    configure,
    deadline,
    pauseError,
    taken,
    extra,
    value,
    currency,
    name,
    categories,
    rule,
    schedule,
    rollover,
    deficit,
    strategy,
    by,
    snooze,
    accounts,
    cover,
    priority,
  ]);
  function createCategory(text: string) {
    const item = { id: crypto.randomUUID(), name: text };
    setExtra([...extra, item]);
    setCategories([...categories, item.id]);
  }
  if (step === "end")
    return (
      <Dialog
        step="end"
        title={"End " + row?.name + "?"}
        close={close}
        action="End limit"
        danger
        onSave={async () => {
          await save({ kind: "endBudget", id, from: start });
          notice("Limit ended.");
        }}
      >
        <p>
          The limit ends from {calendarDate(start, true)}. Your categories,
          transactions and previous periods stay in place.
        </p>
        <button
          type="button"
          className="quiet"
          onClick={() => setStep("budget")}
        >
          Back to editing
        </button>
      </Dialog>
    );
  const first = step === "calendar";
  const next = guided ? current : period;
  const header = first ? "Period & accounts" : row ? "Edit limit" : "New limit";
  return (
    <Dialog
      title={header}
      wide={!first}
      saveDisabled={!first && !draft.actions}
      close={close}
      step={step}
      action={first ? "Continue" : count > 1 ? "Save limits" : "Save limit"}
      secondaryActions={
        guided && !first ? (
          <button
            type="button"
            className="quiet"
            onClick={() => setStep("calendar")}
          >
            <ChevronLeft aria-hidden />
            Back
          </button>
        ) : undefined
      }
      onSave={async () => {
        if (!edit) throw Error("You need permission to edit this household.");
        if (data.revision !== revision)
          throw Error(
            "The plan has changed. Reopen it to review the latest amounts.",
          );
        if (first) {
          if (!current)
            throw Error("Choose a start date with today in the first period.");
          if (!included.length) throw Error("Choose at least one account.");
          setStep("budget");
          return false;
        }
        if (!draft.actions) throw Error(draft.error);
        await save(draft.actions);
        if (guided) changeDay(today);
        onSaved?.(draft.firstId);
        notice(count > 1 ? count + " limits saved." : "Limit saved.");
      }}
    >
      {guided && (
        <div className="pf-progress">
          <span className="pf-active"></span>
          <span className={first ? "" : "pf-active"}></span>
          <small>Step {first ? 1 : 2} of 2</small>
        </div>
      )}
      {first ? (
        <>
          {locked ? (
            <small>
              Existing schedules use this period. Change future dates in Period
              &amp; accounts after setup.
            </small>
          ) : (
            <Recurrence
              calendar
              label="Budget period"
              rule={cycle}
              value={calendar}
              set={setCalendar}
              change={setCycle}
              anchor={today}
            />
          )}
          {next ? (
            <div className="pf-calendar">
              <CalendarDays aria-hidden />
              <strong>{range(next)}</strong>
              <small>Resets {calendarDate(next.end, true)}</small>
            </div>
          ) : (
            <small className="negative">
              Start the first period on a date that includes today.
            </small>
          )}
          <PlanAccountList
            accounts={eligible}
            selected={included}
            onChange={(ids) => {
              setIncluded(ids);
              setAccounts((prev) => prev?.filter((id) => ids.includes(id)));
            }}
          />
        </>
      ) : (
        <>
          <div className="pf-calendar">
            <CalendarDays aria-hidden />
            <strong>{range(period)}</strong>
            <small>Resets {calendarDate(period.end)}</small>
            {guided && (
              <button
                type="button"
                className="quiet"
                onClick={() => setStep("calendar")}
              >
                Edit period &amp; accounts
              </button>
            )}
          </div>
          {row && (
            <div className={shared ? "pair target-fields" : undefined}>
              <label>
                {shared ? "Shared limit name" : "Limit name"}
                <input
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              {shared && (
                <label>
                  {strategy === "fixed" ? "Shared limit" : "Target balance"} (
                  {currency})
                  <input
                    placeholder="0"
                    inputMode="decimal"
                    required
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {!catalog.length && (
            <button
              type="button"
              className="quiet"
              onClick={() => setExtra(starterCategories())}
            >
              <Plus aria-hidden />
              Use starter categories
            </button>
          )}
          {shared ? (
            <PlanCategoryPicker
              categories={catalog}
              value={categories}
              taken={taken}
              day={start}
              onChange={setCategories}
              onCreate={createCategory}
            />
          ) : (
            <LimitPicker
              day={start}
              currency={currency}
              catalog={catalog}
              taken={taken}
              picked={categories}
              onPick={setCategories}
              onCreate={createCategory}
              editing={editing}
              balance={configure && strategy !== "fixed"}
              selection={selection}
              inputs={inputs}
              onInput={(key, v) => setInputs((old) => new Map(old).set(key, v))}
              preview={draft.rows}
            />
          )}
          {hasExisting && (
            <small>
              Existing limits keep their current rules.{" "}
              {configure && "The settings below apply to new limits."}
            </small>
          )}
          {configure && (
            <div
              className={recurring ? "stack" : "pair target-fields pf-repeat"}
            >
              <Recurrence
                label="Repeats"
                rule={rule}
                value={schedule}
                set={setSchedule}
                anchor={start}
                change={(next) => {
                  setRule(next);
                  if (next !== "Each budget period") setStrategy("fixed");
                }}
              />
              {!once && (
                <div className="target-checks">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={rollover}
                      disabled={strategy !== "fixed"}
                      onChange={(e) => setRollover(e.target.checked)}
                    />
                    Roll over unused limit
                  </label>
                  {rollover && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={deficit}
                        onChange={(e) => setDeficit(e.target.checked)}
                      />
                      Carry overspending
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
          {row?.override && (
            <small>
              Saving replaces the temporary limit of{" "}
              {money(row.target, currency)} for {range(period)}.
            </small>
          )}
          <Preview row={draft.preview} currency={currency} />
          {draft.hint && <small role="status">{draft.hint}</small>}
          {draft.error && categories.length > 0 && !deadline && !pauseError && (
            <small role="status" className="negative">
              {draft.error}
            </small>
          )}
          {configure && (
            <details className="dialog-fold">
              <summary>
                <Layers aria-hidden />
                More options
                {(deadline || pauseError) && (
                  <small className="pf-check-dates">
                    {deadline || pauseError}
                  </small>
                )}
              </summary>
              <div className="stack">
                {!once && (
                  <div className="pair pf-rule">
                    <label>
                      Limit rule
                      <select
                        value={strategy}
                        onChange={(e) => {
                          setStrategy(e.target.value as typeof strategy);
                          if (e.target.value !== "fixed") {
                            setRollover(true);
                            setRule("Each budget period");
                          }
                        }}
                      >
                        <option value="fixed">Fixed amount</option>
                        <option value="refill">Refill to this limit</option>
                        <option value="balance">Reach a balance by date</option>
                      </select>
                    </label>
                    {strategy === "balance" && (
                      <div>
                        <label>
                          Deadline
                          <input
                            type="date"
                            required
                            min={start}
                            value={by}
                            aria-invalid={!!by && !!deadline}
                            aria-describedby={
                              deadline ? "pf-deadline" : undefined
                            }
                            onChange={(e) => setBy(e.target.value)}
                          />
                        </label>
                        {deadline && (
                          <small
                            role="status"
                            id="pf-deadline"
                            className={by ? "negative" : ""}
                          >
                            {deadline}
                          </small>
                        )}
                      </div>
                    )}
                    <div>
                      <label>
                        Pause until
                        <input
                          type="date"
                          min={start}
                          value={snooze}
                          aria-invalid={!!pauseError}
                          aria-describedby={pauseError ? "pf-pause" : undefined}
                          onChange={(e) => setSnooze(e.target.value)}
                        />
                      </label>
                      {pauseError && (
                        <small role="status" id="pf-pause" className="negative">
                          {pauseError}
                        </small>
                      )}
                    </div>
                  </div>
                )}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!accounts}
                    onChange={(e) =>
                      setAccounts(e.target.checked ? undefined : included)
                    }
                  />
                  All included household accounts
                </label>
                {accounts && (
                  <PlanAccountList
                    accounts={eligible.filter((a) => included.includes(a.id))}
                    selected={accounts}
                    onChange={setAccounts}
                  />
                )}
                {choices.length > 0 && !once && (
                  <div className="pair">
                    <label>
                      Cover overspending from
                      <select
                        value={cover}
                        onChange={(e) => setCover(e.target.value)}
                      >
                        <option value="">No automatic moves</option>
                        {choices.map((r) => (
                          <option key={r.budgetId} value={r.budgetId}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {cover && (
                      <label>
                        Priority, lowest first
                        <input
                          type="number"
                          min="0"
                          value={priority}
                          onChange={(e) => setPriority(Number(e.target.value))}
                        />
                      </label>
                    )}
                  </div>
                )}
                {row && (
                  <button
                    type="button"
                    className="quiet negative"
                    onClick={() => setStep("end")}
                  >
                    <Archive aria-hidden />
                    End limit
                  </button>
                )}
              </div>
            </details>
          )}
        </>
      )}
    </Dialog>
  );
}
