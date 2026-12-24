import { TagPills } from "../../../../packages/shared/TagInput";
import { memo, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ArrowRight,
  Shapes,
  CircleAlert,
  Clock3,
  Ellipsis,
  EyeOff,
  Link2,
  SquareArrowOutUpRight,
} from "lucide-react";
import type { Data, Transaction } from "../model";
import { transferCandidates } from "../transfers";
import {
  registerPayee,
  ledgerDate,
  money,
  selectedParts,
  transactionLabel,
  type RegisterQuery,
} from "./format";
import { ledgerIndex, baseValue, quickCategory } from "./ledger-amount";
import { PayeeIcon, AccountIcon, TransactionIcon } from "./LedgerIcons";
import { defaults, headings, type SheetSettings, typeName } from "./sheet";
import { tone } from "./LedgerFields";
import { TransactionForm } from "./TransactionForm";
import { CategoryPicker } from "./Pickers";
import { useBudget } from "./workspace";
import "./register.css";
import "./transfer-cell.css";

export function visibleAmount(t: Transaction, query: RegisterQuery) {
  if (!t.splits?.length && !query.principal && !t.transferOrigin?.allocated)
    return t.amount;
  return selectedParts(t, query).reduce((sum, part) => sum + part.amount, 0);
}

// Share the editor's eligibility rules without scanning the ledger per row.
export function useLinkableTransfers(rows: Transaction[]) {
  const { data, edit } = useBudget();
  const check =
    edit && rows.some((t) => t.type === "transfer" && !t.transferId);
  return useMemo(
    () => (check ? new Set(transferCandidates(data)) : undefined),
    [check, data],
  );
}

export function TransferCell({
  transaction: t,
  linkable,
  grid = false,
  disabled,
}: {
  transaction: Transaction;
  linkable?: boolean;
  grid?: boolean;
  disabled?: boolean;
}) {
  const { open } = useBudget();
  const action = t.transferOrigin?.allocated
    ? "Split"
    : t.transferId
      ? "Linked"
      : linkable
        ? "Link"
        : "";
  const label = action ? action + " transfer" : "Transfer";
  const Icon = action ? Link2 : ArrowLeftRight;
  return (
    <button
      className="transfer-cell link"
      type="button"
      title={label}
      aria-label={label + " for " + (t.payee || typeName(t))}
      tabIndex={grid ? -1 : undefined}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        if (grid && event.shiftKey) return;
        open(<TransactionForm transaction={t} />);
      }}
    >
      <Icon aria-hidden />
      {action ? (
        <bdi>
          {action}
          <span> transfer</span>
        </bdi>
      ) : (
        <span>Transfer</span>
      )}
    </button>
  );
}

function Accounts({ data, t }: { data: Data; t: Transaction }) {
  const { accounts, pairs } = ledgerIndex(data);
  const pair = pairs.get(t.id);
  const account = accounts.get(t.accountId)!;
  const other = pair && accounts.get(pair.accountId);
  const [from, to] =
    other && t.amount > 0 ? [other, account] : [account, other];
  return (
    <div
      className="cell-content"
      title={to ? from.name + " → " + to.name : from.name}
    >
      <AccountIcon account={from} />
      <span>{from.name}</span>
      {to && (
        <>
          <ArrowRight className="transfer-arrow" aria-label="to" />
          <AccountIcon account={to} />
          <span>{to.name}</span>
        </>
      )}
    </div>
  );
}

function Status({ t }: { t: Transaction }) {
  const status = [
    t.review && "Needs review",
    t.pending && "Pending",
    t.excluded && "Excluded",
    t.occurrence && "Matched",
    t.groupId,
    t.refundOf && "Linked refund",
    t.paymentId && "Multiple accounts",
  ]
    .filter(Boolean)
    .join(" · ");
  if (!status) return null;
  const Icon = t.review
    ? CircleAlert
    : t.pending
      ? Clock3
      : t.excluded
        ? EyeOff
        : t.paymentId || t.refundOf || t.occurrence
          ? Link2
          : Ellipsis;
  return (
    <span
      className={t.review || t.pending ? "row-status attention" : "row-status"}
      title={status}
      aria-label={status}
      role="img"
    >
      <Icon />
    </span>
  );
}

export const Register = memo(function Register({
  rows,
  compact,
  query,
  prefs,
  change,
  selected,
  check,
  correct,
  saving,
}: {
  correct: (id: string, category: string, revision: number) => void;
  saving: boolean;
  rows: Transaction[];
  compact: boolean;
  query: RegisterQuery;
  prefs: SheetSettings;
  change: (patch: Partial<SheetSettings>) => void;
  selected: string[];
  check: (ids: string[]) => void;
}) {
  const { data, edit, open } = useBudget();
  const linkable = useLinkableTransfers(rows);
  const [editing, setEditing] = useState<{ id: string; revision: number }>();
  const checked = new Set(selected);
  const all = rows.length === checked.size;
  const currency = data.settings.currency;
  const { accounts } = ledgerIndex(data);
  return (
    <div className="register-scroll">
      <table className="transaction-list" aria-label="Transactions">
        <thead>
          <tr>
            {edit && (
              <th className="pick">
                <input
                  aria-label="Select page"
                  type="checkbox"
                  checked={all}
                  ref={(input) => {
                    if (input) input.indeterminate = !!checked.size && !all;
                  }}
                  onChange={(e) =>
                    check(e.target.checked ? rows.map((t) => t.id) : [])
                  }
                />
              </th>
            )}
            {defaults.columns.map((key) => {
              const active = prefs.sort === key;
              const Arrow = prefs.reverse ? ArrowDown : ArrowUp;
              return (
                <th
                  key={key}
                  className={key}
                  scope="col"
                  aria-sort={
                    active
                      ? prefs.reverse
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  <button
                    title={
                      key === "baseAmount"
                        ? "Base amount (" + currency + ")"
                        : headings[key]
                    }
                    onClick={() =>
                      change({
                        sort: key,
                        reverse: active ? !prefs.reverse : key === "date",
                      })
                    }
                  >
                    {key === "categoryId" && !active && (
                      <Shapes className="small-category" aria-hidden="true" />
                    )}
                    {headings[key]}
                    {active && <Arrow aria-hidden="true" />}
                  </button>
                </th>
              );
            })}
            <th className="open-row" aria-label="Details" />
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const account = accounts.get(t.accountId)!;
            const subtotal = visibleAmount(t, query);
            const base = baseValue(data, t, subtotal);
            const label = transactionLabel(t, data.categories);
            const date = ledgerDate(t.date);
            const amount = money(subtotal, account.currency);
            const baseText = money(base, currency);
            const tags = [
              ...new Set([
                ...(t.tags ?? []),
                ...(t.splits ?? []).flatMap((s) => s.tags ?? []),
              ]),
            ];
            const { payee, note } = registerPayee(data, t);
            const name = payee || typeName(t);
            const detail = () => open(<TransactionForm transaction={t} />);
            const partial = subtotal !== t.amount;
            const active = checked.has(t.id);
            return (
              <tr
                key={t.id}
                data-checked={active || undefined}
                onClick={detail}
              >
                {edit && (
                  <td className="pick" onClick={(e) => e.stopPropagation()}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={"Select " + name}
                        checked={active}
                        onChange={(e) =>
                          check(
                            e.target.checked
                              ? [...selected, t.id]
                              : selected.filter((id) => id !== t.id),
                          )
                        }
                      />
                    </label>
                  </td>
                )}
                <td className="date">
                  <time dateTime={t.date} title={date}>
                    {compact ? ledgerDate(t.date, true) : date}
                  </time>
                </td>
                <td className="categoryId" title={label}>
                  {t.type === "transfer" ? (
                    <TransferCell
                      transaction={t}
                      linkable={linkable?.has(t.id)}
                    />
                  ) : edit && quickCategory(data, t) ? (
                    editing?.id === t.id ? (
                      <div
                        className="quick-picker"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDownCapture={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditing(undefined);
                            const cell = e.currentTarget.closest("td");
                            requestAnimationFrame(() =>
                              cell?.querySelector("button")?.focus(),
                            );
                          }
                        }}
                      >
                        <CategoryPicker
                          autoFocus
                          required
                          label={"Category for " + name}
                          day={t.date}
                          value={t.categoryId ?? ""}
                          onBlur={() => setEditing(undefined)}
                          onChange={(category) => {
                            setEditing(undefined);
                            if (category !== t.categoryId)
                              correct(t.id, category, editing.revision);
                          }}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="cell-content quick-category"
                        disabled={saving}
                        aria-label={
                          "Change category for " + name + ", " + label
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          setEditing({ id: t.id, revision: data.revision });
                        }}
                      >
                        <TransactionIcon data={data} transaction={t} />
                        <span>{label}</span>
                      </button>
                    )
                  ) : (
                    <div className="cell-content">
                      <TransactionIcon data={data} transaction={t} />
                      <span>{label}</span>
                    </div>
                  )}
                </td>
                <td
                  className={"amount " + tone(t)}
                  title={
                    typeName(t) +
                    " · " +
                    amount +
                    " " +
                    account.currency +
                    (partial ? " of " + money(t.amount, account.currency) : "")
                  }
                >
                  {partial && <span aria-label="Partial amount">∗ </span>}
                  {amount}
                </td>
                <td
                  className={"baseAmount " + (base === null ? "" : tone(t))}
                  title={
                    base === null
                      ? "No exchange rate on " + date
                      : baseText + " " + currency
                  }
                >
                  {baseText}
                </td>
                <td className="accountId">
                  <Accounts data={data} t={t} />
                </td>
                <td className="payee">
                  <div className="cell-content">
                    <button
                      className="cell-content"
                      title={name}
                      aria-label={name}
                    >
                      <PayeeIcon data={data} payeeId={t.payeeId} name={name} />
                      <span className="payee-name">{name}</span>
                    </button>
                    <Status t={t} />
                  </div>
                </td>
                <td className="note" title={note}>
                  {note}
                </td>
                <td className="tags" title={tags.join(", ")}>
                  <TagPills value={tags} compact />
                </td>
                <td className="open-row">
                  <button
                    aria-label={"Open " + name + " details"}
                    title="Open transaction"
                  >
                    <SquareArrowOutUpRight />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
