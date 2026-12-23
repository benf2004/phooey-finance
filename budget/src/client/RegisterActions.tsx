import { useMemo, useState } from "react";
import type { Data, Transaction } from "../model";
import { transferCandidates } from "../transfers";
import { Dialog } from "./shared";
import { TagField, tone } from "./LedgerFields";
import { money, calendarDate, describeError } from "./format";
import { cleanList, parseTags } from "../server/categorization";
import { CategoryPicker, PayeePicker } from "./Pickers";
import { useBudget } from "./workspace";
import { TransactionForm } from "./TransactionForm";

export function BatchEdit({
  rows,
  reset,
  remove = false,
}: {
  rows: Transaction[];
  reset: () => void;
  remove?: boolean;
}) {
  const { close, save } = useBudget();
  const [category, setCategory] = useState("");
  const [group, setGroup] = useState("");
  const [clear, unlink] = useState(false);
  const [tags, setTags] = useState("");
  const [mode, setMode] = useState("");
  const [payee, setPayee] = useState("");
  return (
    <Dialog
      close={close}
      title={(remove ? "Delete " : "Edit ") + rows.length + " selected"}
      danger={remove}
      action={remove ? "Move to trash" : "Apply changes"}
      onSave={async () => {
        if (remove)
          await save({ kind: "trashRows", ids: rows.map((r) => r.id) });
        else {
          if (
            !group.trim() &&
            !clear &&
            !payee.trim() &&
            !parseTags(tags).length &&
            !category &&
            !mode
          )
            throw Error("Enter a change to apply.");
          const next = rows.map((t) => ({
            ...t,
            ...((clear || group.trim()) && {
              groupId: clear ? undefined : group.trim(),
            }),
            ...(category && { categoryId: category }),
            ...(payee.trim() && { payee: payee.trim() }),
            ...(mode && { excluded: mode === "exclude" }),
            ...(tags && {
              tags: cleanList([...(t.tags ?? []), ...parseTags(tags)]),
            }),
          }));
          await save({ kind: "editRows", label: "Bulk edit", rows: next });
        }
        reset();
      }}
    >
      {remove ? (
        <p>
          Move {rows.length} selected transactions to trash? Both sides of a
          transfer and all funding accounts for a purchase move together.
        </p>
      ) : (
        <div className="pair edit-selected">
          <label>
            Group
            <input
              disabled={clear}
              value={group}
              onChange={(e) => setGroup(e.target.value)}
              placeholder="Unchanged"
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={clear}
              onChange={(e) => unlink(e.target.checked)}
            />
            Remove from groups
          </label>
          <label>
            Payee
            <PayeePicker
              label="Payee"
              maxLength={500}
              empty="Unchanged"
              value={payee}
              onChange={setPayee}
            />
          </label>
          <label>
            Category
            <CategoryPicker
              label="Category"
              empty="Unchanged"
              value={category}
              disabled={rows.some(
                (t) => t.splits?.length || t.refundOf || t.type === "transfer",
              )}
              onChange={setCategory}
            />
          </label>
          <TagField label="Add tags" value={tags} onChange={setTags} />
          <label>
            Budget
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="">Unchanged</option>
              <option value="include">Include</option>
              <option value="exclude">Exclude</option>
            </select>
          </label>
        </div>
      )}
    </Dialog>
  );
}
function description(data: Data, t: Transaction) {
  const account = data.accounts.find((a) => a.id === t.accountId)!;
  return (
    <span>
      {t.payee} · {account.name} · {calendarDate(t.date, true)} ·{" "}
      <strong className={tone(t)}>{money(t.amount, account.currency)}</strong>
    </span>
  );
}
export function Trash() {
  const { data, open, close, save, notice } = useBudget();
  return (
    <section className="stack tight">
      <h2>Transaction trash</h2>
      {!data.trash?.length && <p className="muted">Trash is empty.</p>}
      {data.trash
        ?.slice()
        .reverse()
        .map((entry) => (
          <div key={entry.id} className="line">
            <details>
              <summary>
                {entry.rows[0].payee} · {entry.rows.length}{" "}
                {entry.rows.length === 1 ? "entry" : "entries"} ·{" "}
                {calendarDate(entry.date.slice(0, 10), true)}
              </summary>
              {entry.rows.map((t) => (
                <p key={t.id}>{description(data, t)}</p>
              ))}
            </details>
            <div className="row">
              <button
                className="secondary"
                onClick={() =>
                  save({ kind: "restoreRows", id: entry.id }).catch((e) =>
                    notice(describeError(e)),
                  )
                }
              >
                Restore
              </button>
              <button
                className="quiet negative"
                onClick={() =>
                  open(
                    <Dialog
                      danger
                      title="Delete permanently"
                      close={close}
                      action="Delete permanently"
                      onSave={() => save({ kind: "purgeRows", id: entry.id })}
                    >
                      Permanently remove these {entry.rows.length} entries? You
                      cannot restore them from trash.
                    </Dialog>,
                  )
                }
              >
                Delete permanently
              </button>
            </div>
          </div>
        ))}
    </section>
  );
}
export function Templates() {
  const { data, open, save, notice } = useBudget();
  return (
    <section className="stack tight">
      <h2>Templates</h2>
      {!data.templates?.length && (
        <p className="muted">
          Choose “Save as template” when adding or editing a transaction.
        </p>
      )}
      {data.templates?.map((t) => (
        <div className="line" key={t.id}>
          <button
            className="link"
            onClick={() => open(<TransactionForm prefill={t.entry} />)}
          >
            {t.name}
          </button>
          {description(data, t.entry)}
          <button
            className="quiet negative"
            onClick={() =>
              save({ kind: "removeTemplate", id: t.id }).catch((e) =>
                notice(describeError(e)),
              )
            }
          >
            Remove
          </button>
        </div>
      ))}
    </section>
  );
}

export function candidates(
  data: Data,
  eligible = new Set(transferCandidates(data)),
) {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const purchases = new Set(
    data.transactions.map((t) => t.refundOf).filter(Boolean),
  );
  const groups = new Map<number, Transaction[]>(),
    pairs: { first: Transaction; second: Transaction; transfer: boolean }[] =
      [];
  const rows = data.transactions
    .filter(
      (t) =>
        !t.paymentId && !t.transferId && !t.refundOf && !purchases.has(t.id),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const row of rows) {
    const group = groups.get(Math.abs(row.amount)) ?? [];
    for (let i = group.length - 1; i >= 0; i--) {
      const other = group[i];
      if (Date.parse(other.date) - Date.parse(row.date) > 7 * 86400000) break;
      if (
        row.dismissed?.includes(other.id) ||
        other.dismissed?.includes(row.id)
      )
        continue;
      const transfer = other.amount === -row.amount;
      if (transfer) {
        if (
          row.accountId === other.accountId ||
          !eligible.has(row.id) ||
          !eligible.has(other.id) ||
          accounts.get(row.accountId)?.currency !==
            accounts.get(other.accountId)?.currency
        )
          continue;
      } else if (
        row.accountId !== other.accountId ||
        row.type !== other.type ||
        (row.providerId && other.providerId) ||
        (!row.review &&
          !other.review &&
          row.payee.toLowerCase() !== other.payee.toLowerCase())
      )
        continue;
      const swap = !!row.providerId || !!row.occurrence;
      pairs.push({
        first: swap ? row : other,
        second: swap ? other : row,
        transfer,
      });
      if (pairs.length >= 100) return pairs;
    }
    group.push(row);
    groups.set(Math.abs(row.amount), group);
  }
  return pairs;
}
export function MatchReview() {
  const { data, save, notice, open, close } = useBudget();
  const eligible = useMemo(() => new Set(transferCandidates(data)), [data]);
  const pairs = useMemo(() => candidates(data, eligible), [data, eligible]);
  const pending = data.transactions.filter((t) => t.pending);
  const [outgoing, setA] = useState(""),
    [incoming, setB] = useState("");
  const first = eligible.has(outgoing) ? outgoing : "";
  const partners = useMemo(
    () => (first ? new Set(transferCandidates(data, first)) : eligible),
    [data, first, eligible],
  );
  const second = partners.has(incoming) ? incoming : "";
  const error = (e: unknown) => notice(describeError(e));
  function confirm(a: Transaction, b: Transaction, transfer: boolean) {
    open(
      <Dialog
        close={close}
        title={transfer ? "Link transfer" : "Merge duplicates"}
        action={transfer ? "Link transfer" : "Merge duplicates"}
        onSave={() =>
          save(
            transfer
              ? { kind: "linkTransfer", left: a.id, right: b.id }
              : { kind: "mergeDuplicate", keep: a.id, remove: b.id },
          )
        }
      >
        <p>{description(data, a)}</p>
        <p>{description(data, b)}</p>
        <p>
          {transfer
            ? "Both bank entries stay in place. Spending and income will exclude the linked transfer."
            : "Keep the first entry and combine tags, notes and categories from the second where possible."}
        </p>
      </Dialog>,
    );
  }
  return (
    <section className="stack tight">
      <h2>Review matches</h2>
      <div className="pair">
        {(
          [
            ["Outgoing", first, setA, -1],
            ["Incoming", second, setB, 1],
          ] as const
        ).map(([name, value, change, sign]) => (
          <label key={name}>
            {name}
            <select value={value} onChange={(e) => change(e.target.value)}>
              <option value="">Select transfer leg</option>
              {data.transactions
                .filter(
                  (t) =>
                    (sign < 0 ? eligible : partners).has(t.id) &&
                    Math.sign(t.amount) === sign,
                )
                .map((t) => {
                  const a = data.accounts.find((a) => a.id === t.accountId)!;
                  return (
                    <option key={t.id} value={t.id}>
                      {t.date} · {t.payee} · {a.name} ·{" "}
                      {money(t.amount, a.currency)}
                    </option>
                  );
                })}
            </select>
          </label>
        ))}
      </div>
      <button
        className="secondary"
        disabled={!first || !second}
        onClick={() =>
          confirm(
            data.transactions.find((t) => t.id === first)!,
            data.transactions.find((t) => t.id === second)!,
            true,
          )
        }
      >
        Review transfer
      </button>
      {!pairs.length && !pending.length && (
        <p className="muted">No suggested matches or pending transactions.</p>
      )}
      {pairs.map(({ first: a, second: b, transfer }) => (
        <div className="line" key={a.id + ":" + b.id}>
          <div>
            <strong>
              {transfer ? "Possible transfer" : "Possible duplicate"}
            </strong>
            <p>{description(data, a)}</p>
            <p>{description(data, b)}</p>
          </div>
          <div className="row">
            <button
              className="secondary"
              onClick={() => confirm(a, b, transfer)}
            >
              Review
            </button>
            <button
              className="quiet"
              onClick={() =>
                save({ kind: "dismissMatch", left: a.id, right: b.id }).catch(
                  error,
                )
              }
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
      {pending.map((t) => (
        <div key={t.id} className="line">
          <div>Pending · {description(data, t)}</div>
          <button
            className="quiet"
            onClick={() =>
              open(
                <Dialog
                  title="Mark as posted"
                  close={close}
                  action="Post transaction"
                  onSave={() => save({ kind: "resolvePending", id: t.id })}
                >
                  Include {description(data, t)} in the budget?
                </Dialog>,
              )
            }
          >
            Mark posted
          </button>
        </div>
      ))}
    </section>
  );
}
