import { useMemo, useState } from "react";
import type { Action, Transaction } from "../model";
import {
  allocationCandidates,
  budgetPortion,
  canLinkTransfer,
} from "../transfers";
import {
  money,
  inputFor,
  amountFor,
  ledgerDate,
  transactionLabel,
} from "./format";
import { ledgerIndex } from "./ledger-amount";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import "./split-transfer.css";

export function SplitTransfer({
  source,
  initial = [],
  back,
  added,
  done,
}: {
  source: Transaction;
  initial?: Transaction[];
  back: () => void;
  added?: Action[];
  done?: () => void;
}) {
  const { data, close, save } = useBudget();
  const [revision] = useState(data.revision);
  const { accounts } = ledgerIndex(data);
  const currency =
    accounts.get(source.accountId)?.currency ?? data.settings.currency;
  const fmt = (v: number) => money(v, currency);
  const total = Math.abs(source.amount);
  const [query, search] = useState("");
  const [account, filter] = useState("");
  const [limit, show] = useState(40);
  const [keep, setKeep] = useState(false);
  const [values, setValues] = useState(
    () =>
      new Map(
        initial.map((t) => [t.id, inputFor(Math.abs(t.amount), currency)]),
      ),
  );
  const candidates = useMemo(
    () => allocationCandidates(data, source),
    [data, source],
  );
  const eligible = useMemo(
    () => !!added || canLinkTransfer(data, source.id),
    [added, data, source.id],
  );
  const stale = !eligible || revision !== data.revision;
  const term = query.trim().toLowerCase();
  const selected = candidates.filter((t) => values.has(t.id));
  const available = candidates.filter(
    (t) =>
      !values.has(t.id) &&
      (!account || t.accountId === account) &&
      (!term ||
        [
          t.payee,
          t.note,
          t.rawPayee,
          t.date,
          t.reference,
          accounts.get(t.accountId)?.name,
          transactionLabel(t, data.categories),
          inputFor(t.amount, currency),
        ]
          .join(" ")
          .toLowerCase()
          .includes(term)),
  );
  const parts = selected.map((t) => {
    let amount = 0;
    try {
      amount = amountFor(values.get(t.id)!, currency);
    } catch {
      /* Incomplete amount */
    }
    return {
      id: t.id,
      amount: Math.sign(t.amount) * amount,
      invalid: !amount || amount > Math.abs(t.amount),
    };
  });
  const sum = parts.reduce((s, p) => s + Math.abs(p.amount), 0);
  const remaining = total - sum;
  const invalid =
    parts.some((p) => p.invalid) ||
    values.size !== parts.length ||
    parts.length > 30;
  function update(id: string, value?: string) {
    const next = new Map(values);
    if (value === undefined) next.delete(id);
    else next.set(id, value);
    setValues(next);
    setKeep(false);
  }
  const linked = Math.sign(source.amount) * sum;
  const remainder = budgetPortion({
    ...source,
    type: "transfer",
    transferOrigin: {
      type: source.type,
      categoryId: source.categoryId,
      allocated: linked,
      automatic: false,
    },
  });
  const label = (t: Transaction) => (
    <span className="allocation-label">
      <strong>{t.payee}</strong>
      <small>
        {accounts.get(t.accountId)?.name} · {ledgerDate(t.date)}
      </small>
    </span>
  );
  function option(t: Transaction, index: number) {
    const chosen = values.has(t.id);
    const amount = Math.abs(t.amount);
    const part = chosen ? parts[index] : undefined;
    return (
      <div key={t.id} className="allocation-item">
        <label>
          <input
            type="checkbox"
            aria-label={"Link " + t.payee}
            checked={chosen}
            disabled={!chosen && values.size >= 30}
            onChange={() =>
              update(
                t.id,
                chosen
                  ? undefined
                  : inputFor(
                      remaining > 0 ? Math.min(amount, remaining) : amount,
                      currency,
                    ),
              )
            }
          />
          {label(t)}
          <span>{fmt(t.amount)}</span>
        </label>
        {chosen && (
          <div className="allocation-value">
            <label>
              Link ({currency})
              <input
                inputMode="decimal"
                aria-label={"Amount to link for " + t.payee}
                value={values.get(t.id)}
                aria-invalid={part?.invalid}
                onChange={(e) => update(t.id, e.target.value)}
              />
            </label>
            {part?.invalid ? (
              <small className="negative">Enter up to {fmt(amount)}.</small>
            ) : (
              part &&
              Math.abs(part.amount) < amount && (
                <small>
                  {fmt(amount - Math.abs(part.amount))} stays as{" "}
                  {t.type === "expense" || t.amount < 0
                    ? "an expense"
                    : "income"}
                  .
                </small>
              )
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <Dialog
      title="Split and link transfer"
      wide
      close={back}
      action={"Link " + fmt(sum)}
      saveDisabled={
        stale || invalid || !sum || remaining < 0 || (remaining > 0 && !keep)
      }
      onSave={async () => {
        await save([
          ...(added ?? []),
          {
            kind: "splitTransfer",
            id: source.id,
            amount: linked,
            parts: parts.map(({ id, amount }) => ({ id, amount })),
          },
        ]);
        done?.();
        close();
        return false;
      }}
    >
      <div className="allocation-summary">
        <div>
          {label(source)}
          <strong>{fmt(source.amount)}</strong>
        </div>
        <div role="status">
          <span>
            {fmt(sum)} of {fmt(total)} linked
          </span>
          <strong className={remaining < 0 ? "negative" : ""}>
            {remaining < 0
              ? fmt(-remaining) + " over"
              : remaining === 0
                ? "Balanced"
                : fmt(remaining) + " left"}
          </strong>
        </div>
        {remaining > 0 && sum > 0 && !invalid && (
          <label>
            <input
              type="checkbox"
              checked={keep}
              onChange={(e) => setKeep(e.target.checked)}
            />
            Keep {fmt(remaining)} as{" "}
            {remainder.type === "expense" ? "an expense" : "income"}
          </label>
        )}
      </div>
      {stale ? (
        <p role="alert">
          Reopen this transaction to review the latest amounts.
        </p>
      ) : (
        <>
          {!!selected.length && <div>{selected.map(option)}</div>}
          <div>
            Choose up to 30 posted{" "}
            {source.amount < 0 ? "deposits" : "withdrawals"} in {currency}. Only
            the linked portions count as transfers.
          </div>
          <div className="allocation-search">
            <input
              data-focus
              type="search"
              placeholder="Search by payee, date or amount"
              aria-label="Search transactions to link"
              value={query}
              onChange={(e) => {
                search(e.target.value);
                show(40);
              }}
            />
            <select
              aria-label="Filter by account"
              value={account}
              onChange={(e) => {
                filter(e.target.value);
                show(40);
              }}
            >
              <option value="">All accounts</option>
              {data.accounts
                .filter((a) => !a.archived && a.currency === currency)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            {available.slice(0, limit).map(option)}
            {!available.length && (
              <p className="muted">No more matching transactions.</p>
            )}
            {available.length > limit && (
              <button type="button" onClick={() => show(limit + 40)}>
                Show more
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

export function SplitDetails({
  entry,
  stale,
}: {
  entry: Transaction;
  stale: boolean;
}) {
  const { data, edit, save, close } = useBudget();
  const [confirm, setConfirm] = useState(false);
  const { accounts } = ledgerIndex(data);
  const rows = data.transactions.filter(
    (t) => t.transferId === entry.transferId,
  );
  return (
    <Dialog
      title={confirm ? "Unlink all transactions?" : "Split transfer"}
      close={confirm ? () => setConfirm(false) : close}
      step={String(confirm)}
      action="Unlink all"
      danger={confirm}
      saveDisabled={stale}
      onSave={
        edit
          ? async () => {
              if (!confirm) {
                setConfirm(true);
                return false;
              }
              await save({
                kind: "unlinkGroup",
                transferId: entry.transferId!,
              });
              close();
              return false;
            }
          : undefined
      }
    >
      <p>
        {stale
          ? "Reopen this transfer to see the latest details."
          : confirm
            ? "All linked amounts will return to their original transactions and categories."
            : "Only the linked amounts are excluded from income and spending."}
      </p>
      {rows.map((t) => {
        const a = accounts.get(t.accountId)!;
        const linked = t.transferOrigin!.allocated!;
        return (
          <div className="allocation-detail" key={t.id}>
            <span className="allocation-label">
              <strong>{t.payee}</strong>
              <small>
                {a.name} · {ledgerDate(t.date)} · {money(t.amount, a.currency)}
              </small>
              {linked !== t.amount && (
                <small>
                  {money(t.amount - linked, a.currency)} ·{" "}
                  {transactionLabel(budgetPortion(t), data.categories)}
                </small>
              )}
              {t.note && <small>{t.note}</small>}
            </span>
            <strong>{money(linked, a.currency)} linked</strong>
          </div>
        );
      })}
    </Dialog>
  );
}
