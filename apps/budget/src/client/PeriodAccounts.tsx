import { useMemo, useState } from "react";
import { CalendarDays, Landmark, ShieldCheck } from "lucide-react";
import { planAccounts, scheduleConflict } from "../planning";
import { envelopeSummary, type FundingSettings } from "../envelopes";
import { range, money, calendarDate, frequency } from "./format";
import { PlanAccountList } from "./PlanFields";
import { calendarLocked } from "../named";
import type { Action, Schedule } from "../model";
import { periodAt, periodFor } from "../engine-calendar";
import { schedulePreview } from "./edits";
import { Dialog, ScheduleFields } from "./shared";
import { useBudget } from "./workspace";
import "./envelopes.css";

export function useFundingDraft() {
  const { data } = useBudget();
  const current = data.funding?.[0];
  const accounts = data.accounts.filter(
    (a) =>
      a.kind === "cash" &&
      !a.archived &&
      !a.excluded &&
      a.currency === data.settings.currency,
  );
  const [ids, select] = useState(() =>
    accounts.filter((a) => current?.accounts.includes(a.id)).map((a) => a.id),
  );
  const [days, setDays] = useState(String(current?.days ?? 30));
  const value: FundingSettings = {
    id: "household",
    accounts: ids,
    confirmed: accounts
      .filter((a) => ids.includes(a.id))
      .map((a) => ({ accountId: a.id, providerId: a.providerId })),
    days: Number(days),
  };
  return { accounts, value, select, days, setDays };
}
export function FundingFields({
  draft,
}: {
  draft: ReturnType<typeof useFundingDraft>;
}) {
  const { data, today } = useBudget();
  const { value, accounts, select, days, setDays } = draft;
  const valid =
    Number.isInteger(value.days) && value.days >= 1 && value.days <= 366;
  const snapshot = useMemo(
    () =>
      valid && value.accounts.length
        ? envelopeSummary({ ...data, funding: [value] }, today)
        : null,
    [data, today, valid, value.days, value.accounts],
  );
  const fmt = (n: number) => money(n, data.settings.currency);
  return (
    <div className="stack">
      {accounts.length ? (
        <PlanAccountList
          accounts={accounts}
          selected={value.accounts}
          onChange={select}
        />
      ) : (
        <p role="status">
          Add a cash account in {data.settings.currency} to fund envelopes.
        </p>
      )}
      <label className="env-days">
        Protect upcoming payments for
        <input
          aria-label="Payment protection days"
          type="number"
          value={days}
          onChange={(e) => setDays(e.target.value)}
          min={1}
          max={366}
          required
        />{" "}
        days
      </label>
      {snapshot && (
        <div className="env-projection" aria-live="polite">
          <span>
            <ShieldCheck aria-hidden />
            Through {calendarDate(snapshot.through, true)}
          </span>
          {snapshot.shortfall ? (
            <strong className="negative">
              {fmt(snapshot.shortfall)} short
            </strong>
          ) : (
            <strong>{fmt(snapshot.available)} available</strong>
          )}
        </div>
      )}
    </div>
  );
}

export function PeriodAccounts({
  initial = "period",
}: {
  initial?: "period" | "funding";
}) {
  const { data, result, today, close, save, notice } = useBudget();
  const { period } = result;
  const [tab, setTab] = useState<"period" | "funding" | "calendar">(initial);
  const draft = useFundingDraft();
  const existing = planAccounts(data, period.start);
  const accounts = data.accounts.filter(
    (a) => !a.archived && !a.excluded && a.currency === data.settings.currency,
  );
  const [all, setAll] = useState(!existing);
  const [ids, select] = useState(() =>
    accounts
      .filter((a) => !existing || existing.includes(a.id))
      .map((a) => a.id),
  );
  if (tab === "calendar")
    return <CalendarDialog close={() => setTab("period")} />;
  const funding = tab === "funding";
  return (
    <Dialog
      title="Period & accounts"
      close={close}
      step={tab}
      action={funding ? "Save funding accounts" : "Save spending accounts"}
      onSave={async () => {
        if (funding) {
          if (!draft.value.accounts.length)
            throw Error("Select at least one cash account.");
          await save({ kind: "funding", value: draft.value });
        } else {
          if (!all && !ids.length) throw Error("Choose a spending account.");
          await save({
            kind: "plan",
            value: {
              id: crypto.randomUUID(),
              type: "accounts",
              period: period.start,
              accounts: all ? [] : ids,
              all,
            },
          });
        }
        notice(
          funding ? "Funding accounts updated." : "Spending accounts updated.",
        );
      }}
    >
      <div className="env-tabs">
        <button
          type="button"
          aria-pressed={!funding}
          onClick={() => setTab("period")}
        >
          <CalendarDays aria-hidden />
          Spending
        </button>
        <button
          type="button"
          aria-pressed={funding}
          onClick={() => setTab("funding")}
        >
          <Landmark aria-hidden />
          Envelope funding
        </button>
      </div>
      {funding ? (
        <>
          <small>Cash available today · {calendarDate(today, true)}</small>
          <FundingFields draft={draft} />
        </>
      ) : (
        <>
          <div className="env-projection">
            <div>
              <strong>{range(period)}</strong>
              <small>
                {frequency(data.settings.schedule)} · Resets{" "}
                {calendarDate(period.end, true)}
              </small>
            </div>
            <button
              className="secondary"
              type="button"
              onClick={() => setTab("calendar")}
            >
              Change schedule
            </button>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />
            All eligible accounts, including future accounts
          </label>
          {!all && (
            <PlanAccountList
              accounts={accounts}
              selected={ids}
              onChange={select}
            />
          )}
          <small>
            Applies from {calendarDate(period.start, true)} until the next
            account change.
          </small>
        </>
      )}
    </Dialog>
  );
}

const shortDate = (date: string) => calendarDate(date, true);
export function CalendarDialog({ close }: { close: () => void }) {
  const { data, save, notice, today } = useBudget();
  const { settings } = data;
  const next = periodAt(data, today).end;
  const locked = calendarLocked(data);
  const [schedule, set] = useState<Schedule>({
    ...settings.schedule,
    anchor: locked ? next : settings.schedule.anchor,
  });
  const preview = schedulePreview(schedule);
  const [clear, setClear] = useState(false);
  const edits = [
    ...data.targets.map((t) => ({
      day: t.from,
      kind: "target",
      category: t.categoryId,
      amount: t.amount,
    })),
    ...data.overrides.map((o) => ({
      day: o.period,
      kind: "exception",
      category: o.categoryId,
      amount: o.amount,
    })),
  ]
    .filter((t) => t.day >= next)
    .sort((a, b) => a.day.localeCompare(b.day));
  const blocked = preview.length ? scheduleConflict(data, schedule) : undefined;
  const conflicts = preview.length
    ? edits.filter((t) => periodFor(schedule, t.day).start !== t.day)
    : [];
  const detail = (e: (typeof edits)[number]) =>
    (data.budgets?.find((b) => b.id === e.category)?.name ??
      data.categories.find((c) => e.category === c.id)?.name ??
      "Archived category") +
    " · " +
    shortDate(e.day) +
    " · " +
    money(e.amount, settings.currency) +
    " " +
    e.kind;
  return (
    <Dialog
      title="Change budget periods"
      close={close}
      action="Save schedule"
      saveDisabled={!!blocked}
      onSave={async () => {
        if (!preview.length)
          throw Error("Enter a valid start date and interval.");
        if (conflicts.length && !clear)
          throw Error("Review the affected changes before saving.");
        const remove: Action[] = conflicts.map((c) =>
          c.kind === "target"
            ? { kind: "clearTarget", categoryId: c.category, from: c.day }
            : { kind: "clearOverride", categoryId: c.category, period: c.day },
        );
        await save([
          ...remove,
          { kind: "settings", value: { ...settings, schedule } },
        ]);
        notice(
          "Schedule saved. " +
            frequency(schedule) +
            " periods start " +
            shortDate(schedule.anchor) +
            ".",
        );
      }}
    >
      {locked && (
        <p>
          Changes start on {shortDate(next)}. This period and earlier periods
          keep their dates.
        </p>
      )}
      <ScheduleFields
        value={schedule}
        lockAnchor={locked}
        onChange={(s) => {
          setClear(false);
          set(locked ? { ...s, anchor: next } : s);
        }}
      />
      <div className="preview-periods">
        <strong>First three periods</strong>
        {preview.map((p) => (
          <div key={p.start}>{range(p)}</div>
        ))}
      </div>
      {blocked ? (
        <p className="error" role="status">
          A planned change on {shortDate(blocked)} needs a period start on that
          date. Choose a schedule that keeps it, or change periods after it
          takes effect.
        </p>
      ) : conflicts.length > 0 ? (
        <>
          <p className="error">
            These changes fall between the new start dates.
          </p>
          <ul>
            {conflicts.map((c, i) => (
              <li key={i}>{detail(c)}</li>
            ))}
          </ul>
          <label className="check">
            <input
              type="checkbox"
              checked={clear}
              onChange={(e) => setClear(e.target.checked)}
            />
            Remove these changes when saving the schedule.
          </label>
        </>
      ) : null}
      {edits.length > conflicts.length && preview.length > 0 && (
        <details>
          <summary>
            Future changes that keep their dates (
            {edits.length - conflicts.length})
          </summary>
          <ul>
            {edits
              .filter((t) => !conflicts.includes(t))
              .map((c, i) => (
                <li key={i}>{detail(c)}</li>
              ))}
          </ul>
        </details>
      )}
    </Dialog>
  );
}
