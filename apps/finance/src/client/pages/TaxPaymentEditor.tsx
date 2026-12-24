import { useState } from "react";
import { Link2 } from "lucide-react";
import { api, useSubmit } from "../api";
import { useWorkspace } from "../context";
import {
  Button,
  Field,
  MoneyInput,
  Modal,
  ErrorNotice,
  Loading,
  useAsync,
} from "../ui";
import type { Payment, Transaction } from "../../shared/models";
import { formatMoney, today } from "../../shared/money";

function PaymentSearch({
  amount,
  choose,
}: {
  amount: number;
  choose: (t: Transaction) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const limit = 5;
  const { data, error, loading } = useAsync(async () => {
    const params = new URLSearchParams({
      paymentCandidate: "1",
      q: query,
      page: String(page),
      limit: String(limit),
      ...(amount > 0 && { min: String(-amount), max: String(-amount) }),
    });
    return api<{ items: Transaction[]; total: number }>(
      "/transactions?" + params,
    );
  }, [query, page, amount]);
  return (
    <div className="payment-search">
      <Field label="Find a transaction">
        <input
          type="search"
          placeholder="Search payee or description"
          maxLength={200}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
        />
      </Field>
      <small>
        Posted USD outflows{amount > 0 && " for " + formatMoney(amount)}. Linked
        payments are excluded from expenses in this calculator.
      </small>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorNotice error={error} />
      ) : (
        data && (
          <>
            {!data.items.length && (
              <p>No matches. Check the amount or search terms.</p>
            )}
            {data.items.map((t) => (
              <button key={t.id} type="button" onClick={() => choose(t)}>
                <span>
                  {t.description}
                  <small>
                    {t.posted} · {t.account_name}
                  </small>
                </span>
                <b>{formatMoney(-t.amount)}</b>
              </button>
            ))}
            {data.total > limit && (
              <div className="detail-paging">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </Button>
                {page} / {Math.ceil(data.total / limit)}
                <Button
                  type="button"
                  variant="ghost"
                  disabled={page * limit >= data.total}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )
      )}
    </div>
  );
}

function LinkedPayment({ id, unlink }: { id: string; unlink: () => void }) {
  const { data, error, loading } = useAsync(
    () => api<Transaction>("/transactions/" + encodeURIComponent(id)),
    [id],
  );
  return (
    <div className="payment-linked">
      <span>
        {loading
          ? "Loading transaction…"
          : error
            ? "Transaction unavailable"
            : data?.description}
        {data && (
          <small>
            {data.posted} · {data.account_name} · {formatMoney(-data.amount)}
          </small>
        )}
        <small>Unlink to change the payment amount.</small>
      </span>
      <Button type="button" variant="ghost" onClick={unlink}>
        Unlink
      </Button>
    </div>
  );
}

export function PaymentEditor({
  year,
  original,
  link = false,
  onClose,
}: {
  year: number;
  original?: Payment;
  link?: boolean;
  onClose: () => void;
}) {
  const submit = useSubmit();
  const { refresh, notify } = useWorkspace();
  const [data, setData] = useState<Omit<Payment, "id">>(
    original ?? {
      year,
      jurisdiction: "federal",
      paid_on: today(),
      amount: 0,
      notes: "",
      transaction_id: null,
    },
  );
  const [search, setSearch] = useState(link);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(remove = false) {
    if (busy) return;
    if (
      remove &&
      !confirm(
        "Delete this payment record? Any linked transaction will stay in your ledger.",
      )
    )
      return;
    if (!remove && data.amount <= 0)
      return setError("Enter an amount greater than zero.");
    setBusy(true);
    setError(null);
    try {
      if (original) {
        await submit(
          "/tax-payments/" + encodeURIComponent(original.id),
          remove ? {} : { original, payment: data },
          remove ? "DELETE" : "PUT",
        );
      } else await submit("/tax-payments", data);
      refresh();
      notify(
        remove
          ? "Payment deleted"
          : data.year !== year
            ? "Payment saved for " + data.year
            : original
              ? "Payment updated"
              : "Payment recorded",
      );
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={original ? "Edit tax payment" : "Record a tax payment"}
      onClose={onClose}
    >
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="field-row">
          <Field label="Jurisdiction">
            <select
              value={data.jurisdiction}
              onChange={(e) =>
                setData({
                  ...data,
                  jurisdiction: e.target.value as Payment["jurisdiction"],
                })
              }
            >
              <option value="federal">Federal</option>
              <option value="state">State</option>
            </select>
          </Field>
          <Field label="Tax year">
            <input
              type="number"
              min={2000}
              max={2100}
              required
              value={data.year || ""}
              onChange={(e) =>
                setData({ ...data, year: Number(e.target.value) })
              }
            />
          </Field>
        </div>
        <div className="field-row">
          <Field label="Payment date">
            <input
              type="date"
              value={data.paid_on}
              required
              onChange={(e) => setData({ ...data, paid_on: e.target.value })}
            />
          </Field>
          <Field label="Amount paid">
            <MoneyInput
              value={data.amount}
              required
              disabled={!!data.transaction_id}
              onChange={(amount) => {
                setData({ ...data, amount });
                setError(null);
              }}
            />
          </Field>
        </div>
        <Field label="Notes">
          <input
            value={data.notes}
            maxLength={1000}
            onChange={(e) => setData({ ...data, notes: e.target.value })}
          />
        </Field>
        {data.transaction_id ? (
          <LinkedPayment
            id={data.transaction_id}
            unlink={() => setData({ ...data, transaction_id: null })}
          />
        ) : (
          <div>
            <Button
              type="button"
              variant="ghost"
              aria-expanded={search}
              onClick={() => setSearch(!search)}
            >
              <Link2 size={16} />
              {search ? "Close search" : "Link transaction"}
            </Button>
            {search && (
              <PaymentSearch
                key={data.amount}
                amount={data.amount}
                choose={(t) => {
                  setData({
                    ...data,
                    transaction_id: t.id,
                    amount: -t.amount,
                    paid_on: original ? data.paid_on : t.posted,
                  });
                  setSearch(false);
                  setError(null);
                }}
              />
            )}
          </div>
        )}
        <ErrorNotice error={error} />
        <div className="form-footer">
          {original && (
            <Button
              type="button"
              className="payment-delete"
              variant="ghost"
              disabled={busy}
              onClick={() => void save(true)}
              aria-label="Delete payment"
            >
              Delete
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy}>
            {original ? "Save changes" : "Record payment"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
