import { useMemo, useState } from "react";
import { Check, Search } from "lucide-react";
import type { Transaction } from "../model";
import { transferCandidates, unlinkPair } from "../transfers";
import {
  calendarDate,
  inputFor,
  ledgerDate,
  money,
  transactionLabel,
} from "./format";
import { ledgerIndex } from "./ledger-amount";
import { matchingOptions } from "./picker-options";
import { RecordPicker } from "./Pickers";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";

export function TransferPicker({
  entry,
  partner,
  adding = false,
  back,
}: {
  entry: Transaction;
  partner?: Transaction;
  adding?: boolean;
  back: () => void;
}) {
  const { data, save, close } = useBudget();
  const [revision] = useState(data.revision);
  const [selected, select] = useState("");
  const [outgoing, setOutgoing] = useState("");
  const [query, search] = useState("");
  const [limit, setLimit] = useState(50);
  const { accounts } = ledgerIndex(data);
  const stale = data.revision !== revision;
  const rows = useMemo(
    () => new Map(data.transactions.map((t) => [t.id, t])),
    [data],
  );
  const source = rows.get(outgoing) ?? entry;
  const create = adding && !outgoing;
  const account = accounts.get(source.accountId)!;
  const { choices, withdrawals } = useMemo(() => {
    const option = (id: string) => {
      const t = rows.get(id)!;
      const a = accounts.get(t.accountId)!;
      const date = ledgerDate(t.date);
      const category = transactionLabel(t, data.categories);
      return {
        value: id,
        label: t.payee,
        subtitle: a.name + " · " + date,
        category,
        detail: (t.amount > 0 ? "+" : "") + money(t.amount, a.currency),
        keywords: [
          category,
          t.date,
          inputFor(t.amount, a.currency),
          a.currency,
          t.rawPayee,
          t.note,
          t.reference,
        ].join(" "),
      };
    };
    if (stale) return { choices: [], withdrawals: [] };
    const eligible = adding
      ? transferCandidates(data).map((id) => rows.get(id)!)
      : [];
    const withdrawals = eligible
      .filter(
        (t) =>
          t.accountId === entry.accountId &&
          t.amount < 0 &&
          (!entry.amount || t.amount === entry.amount),
      )
      .map((t) => option(t.id));
    // A blank amount may be filled from the explicitly selected deposit.
    // Never infer an exchange rate or replace an entered amount.
    if (create && !source.amount) {
      return {
        withdrawals,
        choices: eligible
          .filter((t) => t.amount > 0 && t.accountId !== source.accountId)
          .map((t) => option(t.id)),
      };
    }
    let preview = data;
    if (create)
      preview = { ...data, transactions: [...data.transactions, source] };
    if (partner) {
      const [restored] = unlinkPair(data, source, partner);
      preview = {
        ...data,
        transactions: data.transactions.map((t) =>
          t.id === source.id ? restored : t,
        ),
      };
    }
    return {
      withdrawals,
      choices: transferCandidates(preview, source.id).map(option),
    };
  }, [data, source, entry, partner, accounts, stale, create, adding, rows]);
  const results = useMemo(
    () => matchingOptions(choices, query),
    [choices, query],
  );
  const chosen = results.find((o) => o.value === selected);
  const other = chosen && rows.get(chosen.value);
  const destination = other && accounts.get(other.accountId);
  const amount =
    source.amount ||
    (other && destination?.currency === account.currency ? -other.amount : 0);
  return (
    <Dialog
      title={partner ? "Change match" : "Link the other side"}
      close={back}
      saveDisabled={!chosen || !amount}
      action={
        partner ? "Change match" : create ? "Add and link" : "Link transfer"
      }
      onSave={async () => {
        if (!other || !destination || !amount) return false;
        const link = {
          kind: "linkTransfer" as const,
          left: source.id,
          right: other.id,
        };
        if (create) {
          await save([
            {
              kind: "transaction",
              value: { ...source, amount, payee: "To " + destination.name },
            },
            link,
          ]);
        } else if (partner) {
          await save([
            { kind: "unlinkTransfer", left: source.id, right: partner.id },
            link,
          ]);
        } else await save(link);
        close();
        return false;
      }}
    >
      <p>
        {create
          ? "Add one withdrawal and use an existing deposit."
          : "Link both records and keep them in their accounts."}
      </p>
      {!!withdrawals.length && (
        <label>
          From transaction
          <RecordPicker
            label="From transaction"
            empty={"New withdrawal · " + account.name}
            value={outgoing}
            options={withdrawals}
            onChange={(id) => {
              setOutgoing(id);
              select("");
              search("");
            }}
          />
        </label>
      )}
      <p className="transfer-source">
        <strong>{create ? "New withdrawal" : source.payee}</strong> ·{" "}
        {account.name} · {calendarDate(source.date, true)}
        {!!amount && " · " + money(amount, account.currency)}
      </p>
      <label className="transfer-search">
        <Search aria-hidden="true" />
        <input
          type="search"
          aria-label="Matching transaction"
          data-focus
          placeholder="Name, account, amount or date"
          value={query}
          disabled={stale}
          onChange={(e) => {
            search(e.target.value);
            select("");
            setLimit(50);
          }}
        />
      </label>
      {stale ? (
        <p role="alert">Budget changed. Reopen this transaction.</p>
      ) : !choices.length ? (
        <p role="status">
          No matching transactions. Choose a posted{" "}
          {source.amount < 0 || create ? "deposit" : "withdrawal"} in another
          account.
          {amount !== 0 && " Amounts must match in the same currency."}
        </p>
      ) : !results.length ? (
        <p role="status">No matches</p>
      ) : (
        <div
          className="transfer-results"
          role="group"
          aria-label="Matching transactions"
        >
          {results.slice(0, limit).map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={o.value === selected}
              onClick={() => select(o.value)}
            >
              <span>
                <strong>{o.label}</strong>
                <small>
                  {o.category} · {o.subtitle}
                </small>
              </span>
              <strong>{o.detail}</strong>
              {selected === o.value && <Check aria-hidden="true" />}
            </button>
          ))}
          {results.length > limit && (
            <button type="button" onClick={() => setLimit(limit + 50)}>
              Show more
            </button>
          )}
        </div>
      )}
      {chosen && (
        <p className="transfer-source" role="status">
          {partner && <>Replaces {partner.payee}. </>}
          <strong>{chosen.label}</strong> · {chosen.subtitle} · {chosen.detail}
          {!amount && <> · Enter the withdrawal in {account.currency} first.</>}
        </p>
      )}
    </Dialog>
  );
}
