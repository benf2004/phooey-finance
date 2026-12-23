import { useMemo, useState } from "react";
import type { Transaction } from "../model";
import { transferCandidates, unlinkPair } from "../transfers";
import { calendarDate, inputFor, money } from "./format";
import { ledgerIndex } from "./ledger-amount";
import { RecordPicker } from "./Pickers";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";

export function TransferPicker({
  entry,
  partner,
  back,
}: {
  entry: Transaction;
  partner?: Transaction;
  back: () => void;
}) {
  const { data, save, close } = useBudget();
  const [revision] = useState(data.revision);
  const [selected, select] = useState("");
  const { accounts } = ledgerIndex(data);
  const stale = data.revision !== revision;
  const choices = useMemo(() => {
    if (stale) return [];
    // Preview replacing a match without changing the saved pair. The two
    // actions below are committed together only after confirmation.
    const restored = partner ? unlinkPair(data, entry, partner)[0] : entry;
    const preview = partner
      ? {
          ...data,
          transactions: data.transactions.map((t) =>
            t.id === entry.id ? restored : t,
          ),
        }
      : data;
    const rows = new Map(data.transactions.map((t) => [t.id, t]));
    return transferCandidates(preview, entry.id).map((id) => {
      const t = rows.get(id)!;
      const account = accounts.get(t.accountId)!;
      return {
        value: id,
        label: t.payee,
        subtitle: account.name + " · " + calendarDate(t.date, true),
        detail: money(t.amount, account.currency),
        keywords: [
          t.date,
          inputFor(t.amount, account.currency),
          account.currency,
          t.rawPayee,
          t.note,
          t.reference,
        ].join(" "),
      };
    });
  }, [data, entry, partner, accounts, stale]);
  const chosen = choices.find((o) => o.value === selected);
  const account = accounts.get(entry.accountId)!;
  return (
    <Dialog
      title={partner ? "Change match" : "Link matching transaction"}
      close={back}
      saveDisabled={!chosen}
      action={partner ? "Change match" : "Link transfer"}
      onSave={async () => {
        if (!chosen) return false;
        const link = {
          kind: "linkTransfer" as const,
          left: entry.id,
          right: chosen.value,
        };
        await save(
          partner
            ? [
                { kind: "unlinkTransfer", left: entry.id, right: partner.id },
                link,
              ]
            : link,
        );
        close();
        return false;
      }}
    >
      <p>
        <strong>{entry.payee}</strong> · {account.name} ·{" "}
        {calendarDate(entry.date, true)} ·{" "}
        {money(entry.amount, account.currency)}
      </p>
      {stale ? (
        <p role="alert">
          The budget changed. Reopen this transaction to review the latest
          matches.
        </p>
      ) : choices.length ? (
        <>
          <p className="muted">
            Closest dates first. Search all dates by account, amount, date or
            description.
          </p>
          <label>
            Matching transaction
            <RecordPicker
              label="Matching transaction"
              required
              data-focus
              autoFocus
              empty="Choose a transaction"
              value={selected}
              onChange={select}
              options={choices}
            />
          </label>
          {chosen && (
            <>
              <p>
                <strong>{chosen.label}</strong> · {chosen.subtitle} ·{" "}
                {chosen.detail}
              </p>
              {partner && (
                <p>
                  Budget will unlink {partner.payee} and restore its original
                  details.
                </p>
              )}
              <p>
                Both transactions stay in their accounts and are excluded from
                income and spending.
              </p>
            </>
          )}
        </>
      ) : (
        <p role="status">
          No matching transactions. Look for a posted{" "}
          {entry.amount < 0 ? "deposit" : "withdrawal"} in another account. The
          amounts must match for the same currency. Already linked or split
          entries are unavailable.
        </p>
      )}
    </Dialog>
  );
}
