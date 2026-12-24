import { useEffect, useState } from "react";
import { Link2, Search, X } from "lucide-react";
import { amountInput, formatMoney, parseMoney } from "../shared/money";
import {
  maxTransferParts,
  type TransferAllocation,
  type TransferCandidates,
  type TransferEntry,
} from "../shared/transfers";
import { api } from "./api";
import { useWorkspace } from "./context";
import { Button, ErrorNotice, useAsync } from "./ui";

type Choice = TransferEntry & { tax_payment?: boolean; dismissed?: boolean };
type Part = { row: Choice; value: string };
function readPart({ value }: Part) {
  try {
    return Math.max(0, parseMoney(value));
  } catch {
    return 0;
  }
}

export function TransferAllocationPicker({
  source,
  initial,
  remainderType,
  busy,
  disabled,
  error,
  onCancel,
  onSave,
}: {
  source: TransferEntry;
  initial: Choice[];
  remainderType: string;
  busy: boolean;
  disabled: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (allocation: TransferAllocation) => void;
}) {
  const { accounts, version } = useWorkspace();
  const [parts, setParts] = useState<Part[]>(() =>
    initial.map((row) => ({ row, value: amountInput(Math.abs(row.amount)) })),
  );
  const [anchor] = useState(source);
  const changed = anchor.revision !== source.revision;
  const total = Math.abs(anchor.amount);
  const selected = parts.reduce((sum, p) => sum + readPart(p), 0);
  const left = total - selected;
  const [keep, setKeep] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState("");
  const [page, setPage] = useState(1);
  const money = (v: number) => formatMoney(v, anchor.currency);
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [search]);
  const params = new URLSearchParams({
    mode: "allocate",
    draft_account_id: anchor.account_id,
    draft_amount: String(anchor.amount),
    draft_posted: anchor.posted,
    q: query,
    page: String(page),
    limit: "10",
  });
  if (anchor.id) params.set("exclude_id", anchor.id);
  if (account) params.set("account_id", account);
  const path = "/transfers/candidates?" + params;
  const result = useAsync(() => api<TransferCandidates>(path), [path, version]);
  function update(next: Part[]) {
    setKeep(false);
    setParts(next);
  }
  const valid = (part: Part) =>
    readPart(part) > 0 && readPart(part) <= Math.abs(part.row.amount);
  const balanced =
    selected > 0 && parts.every(valid) && (left === 0 || (keep && left > 0));
  return (
    <section className="allocation-picker" aria-label="Split transfer">
      <div className="allocation-total" role="status">
        <div>
          <strong>{anchor.description}</strong>
          <small>
            {anchor.account_name} · {anchor.posted}
          </small>
        </div>
        <div>
          <strong>
            {money(selected)} of {money(total)}
          </strong>
          <small className={left < 0 ? "negative" : ""}>
            {left === 0
              ? "Fully matched"
              : money(Math.abs(left)) +
                (left < 0
                  ? " over"
                  : keep
                    ? " kept as " + remainderType
                    : " remaining")}
          </small>
        </div>
      </div>
      <p className="muted">
        Select {anchor.amount < 0 ? "deposits" : "payments"} to match. Edit the
        amounts below to link only part of a transaction. Linked amounts are
        excluded from income and expenses.
      </p>
      <fieldset disabled={busy || disabled}>
        <div className="allocation-filters">
          <label className="search-box">
            <Search size={16} />
            <input
              autoFocus
              type="search"
              aria-label="Search transactions to link"
              placeholder="Payee, date or amount"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select
            aria-label="Filter matching accounts"
            value={account}
            onChange={(e) => {
              setAccount(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All {anchor.currency} accounts</option>
            {accounts
              .filter((a) => !a.archived && a.currency === anchor.currency)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
        </div>
        <ErrorNotice error={result.error} />
        <div className="allocation-results">
          {result.loading || search.trim() !== query ? (
            <p role="status">Searching…</p>
          ) : !result.data?.items.length ? (
            <p>
              No matching posted transactions. Pending, split and linked entries
              are excluded.
            </p>
          ) : (
            result.data.items.map((row) => {
              const checked = parts.some((p) => p.row.id === row.id);
              return (
                <label className="allocation-row" key={row.id}>
                  <input
                    type="checkbox"
                    aria-label={"Include " + row.description}
                    checked={checked}
                    disabled={!checked && parts.length >= maxTransferParts}
                    onChange={() =>
                      update(
                        checked
                          ? parts.filter((p) => p.row.id !== row.id)
                          : [
                              ...parts,
                              {
                                row,
                                value: amountInput(
                                  Math.min(
                                    Math.abs(row.amount),
                                    left > 0 ? left : Infinity,
                                  ),
                                ),
                              },
                            ],
                      )
                    }
                  />
                  <span>
                    {row.description}
                    <small>
                      {row.account_name} · {row.posted}
                      {row.category_name && " · " + row.category_name}
                      {row.dismissed && " · Previously dismissed"}
                      {row.tax_payment && " · Tax payment"}
                    </small>
                  </span>
                  <strong>{money(row.amount)}</strong>
                </label>
              );
            })
          )}
        </div>
        {(page > 1 || result.data?.more) && (
          <div className="transfer-actions">
            <Button
              type="button"
              variant="ghost"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </Button>
            <span>Page {page}</span>
            <Button
              type="button"
              variant="ghost"
              disabled={!result.data?.more}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        )}
        {!!parts.length && (
          <>
            <h3>Selected ({parts.length})</h3>
            {parts.map((part) => {
              const { row, value } = part;
              const remainder = Math.abs(row.amount) - readPart(part);
              return (
                <div className="allocation-row" key={row.id}>
                  <span>
                    {row.description}
                    <small>
                      {row.account_name} · {row.posted} ·{" "}
                      {money(Math.abs(row.amount))}
                      {row.tax_payment && " · Tax payment"}
                      {valid(part) &&
                        remainder > 0 &&
                        " · " +
                          money(remainder) +
                          " stays outside this transfer"}
                    </small>
                    {!valid(part) && (
                      <small className="negative">
                        Enter a positive amount up to{" "}
                        {money(Math.abs(row.amount))}.
                      </small>
                    )}
                  </span>
                  <input
                    inputMode="decimal"
                    value={value}
                    aria-invalid={!valid(part)}
                    aria-label={"Amount to link for " + row.description}
                    onChange={(e) =>
                      update(
                        parts.map((p) =>
                          p === part ? { ...p, value: e.target.value } : p,
                        ),
                      )
                    }
                  />
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={"Remove " + row.description}
                    onClick={() => update(parts.filter((p) => p !== part))}
                  >
                    <X size={16} />
                  </button>
                </div>
              );
            })}
            {parts.length === maxTransferParts && (
              <p>Up to {maxTransferParts} matches per transfer.</p>
            )}
            {left > 0 && parts.every(valid) && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(e) => setKeep(e.target.checked)}
                />
                Keep {money(left)} as {remainderType}
              </label>
            )}
          </>
        )}
      </fieldset>
      <ErrorNotice
        error={
          changed
            ? "This transaction changed. Go back and review it before linking."
            : error
        }
      />
      <div className="form-footer">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          Back
        </Button>
        <Button
          type="button"
          busy={busy}
          disabled={!balanced || disabled || changed}
          onClick={() =>
            onSave({
              amount: selected,
              parts: parts.map((p) => ({
                id: p.row.id,
                revision: p.row.revision,
                amount: readPart(p),
              })),
            })
          }
        >
          <Link2 size={15} /> Save and link {money(selected)}
        </Button>
      </div>
    </section>
  );
}
