import {
  plannedAmount,
  repeatSuggestions,
  skipped,
  dueDates,
} from "../planned-postings";
import { PlanningPanels } from "./PlanningPanels";
import { ChevronDown, History, Trash2 } from "lucide-react";
import { useState } from "react";
import { addDays, periodFor, periodCount } from "../engine-calendar";
import type { Bill, Schedule } from "../model";
import {
  active,
  amountFor,
  inputFor,
  calendarDate,
  frequency,
  money,
} from "./format";
import { schedulePreview } from "./edits";
import { Dialog, ScheduleFields } from "./shared";
import { TransactionForm } from "./TransactionForm";
import { PayeeIcon, TransactionIcon } from "./LedgerIcons";
import { AccountPicker, CategoryPicker, PayeePicker } from "./Pickers";
import { useBudget } from "./workspace";
import "./accounts-dialog.css";

export function BillForm({ bill }: { bill?: Bill }) {
  const { data, today, close, save } = useBudget();
  const [name, setName] = useState(bill?.name ?? "");
  const [type, setType] = useState(
    bill?.toAccountId
      ? "transfer"
      : bill && bill.amount > 0
        ? "income"
        : "expense",
  );
  const [account, setAccount] = useState(
    bill?.accountId ?? active(data.accounts)[0]?.id ?? "",
  );
  const [to, setTo] = useState(bill?.toAccountId ?? "");
  const [category, setCategory] = useState(bill?.categoryId ?? "");
  const [value, setValue] = useState(
    bill
      ? inputFor(
          Math.abs(bill.amount),
          data.accounts.find((a) => a.id === bill.accountId)?.currency ??
            data.settings.currency,
        )
      : "",
  );
  const [due, setDue] = useState(bill?.due ?? today);
  const [from, setFrom] = useState(bill?.from ?? today);
  const [repeats, setRepeats] = useState(!!bill?.repeat);
  const [repeat, setRepeat] = useState<Schedule>(
    bill?.repeat ?? { unit: "month", interval: 1, anchor: due },
  );
  const [mode, setMode] = useState<Bill["mode"]>(bill?.mode ?? "scheduled");
  const [deleting, setDeleting] = useState(false);
  const [auto, setAuto] = useState(!!bill?.autoPost);
  const [reminder, setReminder] = useState(String(bill?.reminderDays ?? ""));
  const currency =
    data.accounts.find((a) => a.id === account)?.currency ??
    data.settings.currency;
  const canPlan = type === "expense" && currency === data.settings.currency;
  const planning = canPlan ? mode : "scheduled";
  const spreading = planning === "spread";
  const count =
    spreading && from && due && due >= from ? periodCount(data, from, due) : 0;
  if (deleting && bill)
    return (
      <Dialog
        title="Delete scheduled item"
        action="Delete item"
        danger
        close={close}
        onSave={() => save({ kind: "delete", entity: "bill", id: bill.id })}
      >
        <p>
          Remove {bill.name} and recalculate its targets? Recorded transactions
          stay in the ledger.
        </p>
      </Dialog>
    );
  return (
    <Dialog
      title={bill?.id ? "Edit scheduled item" : "Add scheduled item"}
      action={bill?.id ? "Save item" : "Add item"}
      close={close}
      onSave={async () =>
        save({
          kind: "bill",
          value: {
            ...bill,
            id: bill?.id || crypto.randomUUID(),
            autoPost: auto,
            autoStart: auto ? (bill?.autoStart ?? today) : undefined,
            reminderDays: reminder !== "" ? Number(reminder) : undefined,
            name: name.trim(),
            accountId: account,
            toAccountId: type === "transfer" ? to : undefined,
            categoryId: type === "expense" && category ? category : undefined,
            amount: amountFor(value, currency) * (type === "income" ? 1 : -1),
            from: spreading ? from : due,
            due,
            mode: planning,
            repeat: repeats ? { ...repeat, anchor: due } : undefined,
          },
        })
      }
    >
      <label>
        Name
        <PayeePicker
          label="Name"
          required
          data-focus
          maxLength={120}
          value={name}
          onChange={setName}
        />
      </label>
      <div className="pair">
        <label>
          Type
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="transfer">Transfer</option>
          </select>
        </label>
        <label>
          Amount ({currency})
          <input
            required
            inputMode="decimal"
            placeholder="0.00"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      </div>
      <div className={type === "income" ? "stack" : "pair bill-accounts"}>
        <label>
          {type === "transfer" ? "From account" : "Account"}
          <AccountPicker
            label={type === "transfer" ? "From account" : "Account"}
            required
            include={account}
            value={account}
            onChange={(id) => {
              setAccount(id);
              setTo("");
            }}
          />
        </label>
        {type === "transfer" && (
          <label>
            To account
            <AccountPicker
              label="To account"
              required
              empty="Choose account"
              except={account}
              value={to}
              onChange={setTo}
            />
          </label>
        )}
        {type === "expense" && (
          <label>
            Category
            <CategoryPicker
              label="Category"
              required={planning !== "scheduled"}
              empty="Uncategorized"
              include={category}
              value={category}
              onChange={setCategory}
            />
          </label>
        )}
      </div>
      <div className={canPlan ? "pair" : "stack"}>
        <label>
          {repeats ? "First due date" : "Due date"}
          <input
            required
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
        {canPlan && (
          <label>
            How to budget
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as Bill["mode"])}
            >
              <option value="scheduled">Forecast only</option>
              <option value="due">Full amount due</option>
              <option value="spread">Save over time</option>
            </select>
          </label>
        )}
      </div>
      {spreading && (
        <div className="pair savings-start">
          <label>
            Start saving
            <input
              required
              type="date"
              value={from}
              max={due}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <small>
            {count || "…"} {count === 1 ? "period" : "periods"} to save. Unused
            funds roll over.
          </small>
        </div>
      )}
      {planning !== "scheduled" && (
        <small>
          Adds to your category target. Record or match the payment to update
          the forecast.
        </small>
      )}
      <div className="row schedule-repeat">
        <label className="check">
          <input
            type="checkbox"
            checked={repeats}
            onChange={(e) => setRepeats(e.target.checked)}
          />
          Repeat this item
        </label>
        {bill?.id && (
          <button
            className="quiet negative"
            type="button"
            aria-label="Delete scheduled item"
            title="Delete scheduled item"
            onClick={() => setDeleting(true)}
          >
            <Trash2 aria-hidden="true" />
            Delete
          </button>
        )}
      </div>
      {repeats && (
        <>
          <ScheduleFields
            hideAnchor
            value={{ ...repeat, anchor: due }}
            onChange={setRepeat}
          />
          <small>
            Due dates{" "}
            {schedulePreview({ ...repeat, anchor: due })
              .map((p) => calendarDate(p.start, true))
              .join(" · ")}
          </small>
        </>
      )}
      <details className="dialog-fold">
        <summary>
          Reminders and posting
          {reminder !== "" && " · Reminder on"}
          {auto && " · Automatic"}
        </summary>
        <div className="stack">
          <label>
            Remind me before payment
            <select
              value={reminder}
              onChange={(e) => setReminder(e.target.value)}
            >
              <option value="">No reminder</option>
              {[0, 1, 2, 3, 7, 14, 30].map((n) => (
                <option key={n} value={String(n)}>
                  {n === 0
                    ? "On the due date"
                    : n === 1
                      ? "1 day"
                      : n + " days"}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
            />
            Post automatically on the due date
          </label>
          {auto && (
            <small>
              Budget records the transaction during scheduled processing. You
              still need to send the payment.
            </small>
          )}
        </div>
      </details>
    </Dialog>
  );
}

function nextDate(bill: Bill, today: string, paid: Set<string>) {
  if (!bill.repeat) return bill.due;
  const schedule = { ...bill.repeat, anchor: bill.due };
  const current = periodFor(schedule, today);
  let date =
    today <= bill.due
      ? bill.due
      : current.start === today
        ? today
        : current.end;
  if (bill.paused) return date;
  while (
    (!bill.ends || date < bill.ends) &&
    (paid.has(bill.id + ":" + date) || skipped(bill, date))
  )
    date = periodFor(schedule, date).end;
  return date;
}

function Occurrences({ bill, date }: { bill: Bill; date: string }) {
  const { close, save, data, today, open, edit } = useBudget();
  const account = data.accounts.find((a) => a.id === bill.accountId);
  const currency = account?.currency ?? data.settings.currency;
  const [day, setDay] = useState(date);
  const [change, setChange] = useState<
    "once" | "future" | "skip" | "pause" | "revert" | "restore"
  >();
  const [value, setValue] = useState(
    inputFor(Math.abs(plannedAmount(bill, date)), currency),
  );
  const occurrences = [
    ...new Set([
      ...data.transactions
        .filter((t) => t.occurrence?.startsWith(bill.id + ":"))
        .map((t) => t.occurrence!.slice(bill.id.length + 1)),
      ...(bill.skipped ?? []),
      ...(bill.reverted ?? []),
      date,
      ...dueDates(bill, addDays(today, -90), addDays(today, 91)),
    ]),
  ].sort();
  const payment = (when: string) =>
    data.transactions.find((t) => t.occurrence === bill.id + ":" + when);
  const text =
    change &&
    {
      once: "Change this amount",
      future: "Change future amounts",
      skip: "Skip payment",
      pause: bill.paused ? "Resume schedule" : "Pause schedule",
      revert: "Reverse match",
      restore: "Restore payment",
    }[change];
  if (change)
    return (
      <Dialog
        title={text!}
        action={text}
        close={close}
        onSave={async () => {
          const next = { ...bill };
          if (change === "revert")
            return save({
              kind: "revertOccurrence",
              billId: bill.id,
              date: day,
            });
          if (change === "skip") next.skipped = [...(bill.skipped ?? []), day];
          if (change === "restore") {
            next.skipped = bill.skipped?.filter((x) => x !== day);
            next.reverted = bill.reverted?.filter((x) => x !== day);
          }
          if (change === "pause") {
            next.paused = !bill.paused;
            if (bill.paused && bill.pausedFrom && bill.pausedFrom < today)
              next.pauses = [
                ...(bill.pauses ?? []),
                { start: bill.pausedFrom, end: today },
              ];
            next.pausedFrom = next.paused ? today : undefined;
          }
          if (change === "once" || change === "future") {
            const amount = Math.sign(bill.amount) * amountFor(value, currency);
            next.changed = bill.changed?.filter((x) => x.date !== day);
            if (change === "once")
              next.changed = [...(next.changed ?? []), { date: day, amount }];
            else
              next.versions = [
                ...(bill.versions ?? []).filter((x) => x.from < day),
                { from: day, amount },
              ];
          }
          await save({ kind: "bill", value: next });
        }}
      >
        <p>
          {bill.name} · {calendarDate(change === "pause" ? today : day, true)}
        </p>
        {(change === "once" || change === "future") && (
          <label>
            Amount ({currency})
            <input
              data-focus
              required
              value={value}
              inputMode="decimal"
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        {change === "pause" && (
          <p>
            Previous payments stay in place. Paused dates won’t be posted when
            you resume.
          </p>
        )}
        {change === "revert" && (
          <p>
            Remove an untouched automatic entry, or unlink a recorded payment
            and keep it in Transactions. Automatic posting stays off for this
            occurrence.
          </p>
        )}
        <button
          className="quiet"
          type="button"
          onClick={() => setChange(undefined)}
        >
          Back to history
        </button>
      </Dialog>
    );
  return (
    <Dialog title={bill.name} close={close}>
      {edit && (
        <div className="plan-inline">
          <button
            className="quiet"
            type="button"
            onClick={() => open(<BillForm bill={bill} />)}
          >
            Edit schedule
          </button>
          <button
            className="quiet"
            type="button"
            onClick={() => setChange("pause")}
          >
            {bill.paused ? "Resume" : "Pause"}
          </button>
        </div>
      )}
      <h3>Payments</h3>
      <div className="occurrence-list">
        {occurrences.map((when) => {
          const t = payment(when);
          const off = skipped(bill, when),
            reverted = bill.reverted?.includes(when);
          const selected = when === day;
          const state = t
            ? t.pending
              ? "Pending"
              : "Posted"
            : off
              ? "Skipped"
              : reverted
                ? "Reverted"
                : "Expected";
          return (
            <div className="occurrence-item" key={when}>
              <button
                type="button"
                className="line"
                onClick={() => {
                  setDay(when);
                  setValue(
                    inputFor(Math.abs(plannedAmount(bill, when)), currency),
                  );
                }}
                aria-expanded={selected}
              >
                <strong>
                  {calendarDate(when, true)}
                  <small>{state}</small>
                </strong>
                <span>
                  {money(t?.amount ?? plannedAmount(bill, when), currency)}
                </span>
                <ChevronDown />
              </button>
              {selected && edit && (
                <div className="plan-inline">
                  {t ? (
                    <button
                      className="quiet"
                      type="button"
                      onClick={() => setChange("revert")}
                    >
                      Reverse match
                    </button>
                  ) : off || reverted ? (
                    <button
                      className="quiet"
                      type="button"
                      onClick={() => setChange("restore")}
                    >
                      Restore
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => setChange("once")}
                      >
                        Change amount
                      </button>
                      {bill.repeat && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => setChange("future")}
                        >
                          This and future
                        </button>
                      )}
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => setChange("skip")}
                      >
                        Skip
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <small>
        Showing 90 days on either side of today, plus matches and exceptions.
      </small>
    </Dialog>
  );
}

export function Scheduled() {
  const { edit, open, data, today } = useBudget();
  const paid = new Set(
    data.transactions.flatMap((t) =>
      t.occurrence && !t.pending ? [t.occurrence] : [],
    ),
  );
  const candidates = repeatSuggestions(data);
  const rows = data.bills
    .map((bill) => ({ bill, date: nextDate(bill, today, paid) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return (
    <div className="stack">
      {!rows.length ? (
        <p className="empty">
          No scheduled items yet.{" "}
          {edit && !active(data.accounts).length && "Add an account first."}
        </p>
      ) : (
        <table className="schedule-table" aria-label="Scheduled payments">
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col" className="schedule-due">
                Due
              </th>
              <th scope="col">Amount</th>
              <th scope="col">Payment</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ bill, date }) => {
              const account = data.accounts.find(
                (a) => a.id === bill.accountId,
              );
              const occurrence = bill.id + ":" + date;
              const posted = paid.has(occurrence);
              const amount = plannedAmount(bill, date);
              const state = bill.paused
                ? "Paused"
                : bill.ends && date >= bill.ends
                  ? "Ended"
                  : skipped(bill, date)
                    ? "Skipped"
                    : posted
                      ? "Posted"
                      : undefined;
              const pastDue = date < today && !state && (
                <small className="negative">Past due</small>
              );
              return (
                <tr key={bill.id}>
                  <td>
                    <div className="schedule-item">
                      <TransactionIcon
                        data={data}
                        transaction={{
                          type: bill.toAccountId
                            ? "transfer"
                            : amount < 0
                              ? "expense"
                              : "income",
                          categoryId: bill.categoryId,
                          date,
                        }}
                      />
                      {edit ? (
                        <button
                          className="link"
                          onClick={() => open(<BillForm bill={bill} />)}
                        >
                          {bill.name}
                        </button>
                      ) : (
                        bill.name
                      )}
                      <small>
                        {account?.name} ·{" "}
                        {bill.repeat ? frequency(bill.repeat) : "Once"}
                      </small>
                      {bill.autoPost && <small>Automatic</small>}
                    </div>
                  </td>
                  <td className="schedule-due">
                    {state ?? (
                      <time dateTime={date}>{calendarDate(date, true)}</time>
                    )}
                    {pastDue}
                  </td>
                  <td
                    className={
                      bill.toAccountId
                        ? ""
                        : amount < 0
                          ? "expense-value"
                          : "positive-value"
                    }
                  >
                    <span className="schedule-amount">
                      {money(
                        amount,
                        account?.currency ?? data.settings.currency,
                      )}
                    </span>
                    <small className="schedule-inline-due">
                      {state ?? (
                        <time dateTime={date} title={calendarDate(date, true)}>
                          Due{" "}
                          {calendarDate(
                            date,
                            date.slice(0, 4) !== today.slice(0, 4),
                          )}
                        </time>
                      )}
                      {pastDue}
                    </small>
                  </td>
                  <td>
                    <div className="schedule-controls">
                      {edit && !state && (
                        <button
                          className="quiet"
                          onClick={() =>
                            open(
                              <TransactionForm
                                scheduled={{
                                  bill: { ...bill, amount },
                                  date,
                                  occurrence,
                                }}
                              />,
                            )
                          }
                        >
                          Record
                        </button>
                      )}
                      <button
                        className="quiet"
                        title="Payment history and controls"
                        aria-label={bill.name + " payment history and controls"}
                        onClick={() =>
                          open(<Occurrences bill={bill} date={date} />)
                        }
                      >
                        <History aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {edit && !!candidates.length && (
        <details className="plan-options">
          <summary>Possible recurring payments ({candidates.length})</summary>
          {candidates.map((bill, i) => (
            <button
              key={i}
              className="line"
              onClick={() => open(<BillForm bill={bill} />)}
            >
              <PayeeIcon lookup={false} data={data} name={bill.name} />
              <strong>
                {bill.name}
                <small>{frequency(bill.repeat)}</small>
              </strong>
              {money(
                bill.amount,
                data.accounts.find((a) => a.id === bill.accountId)?.currency ??
                  data.settings.currency,
              )}
            </button>
          ))}
        </details>
      )}
      <PlanningPanels />
    </div>
  );
}
