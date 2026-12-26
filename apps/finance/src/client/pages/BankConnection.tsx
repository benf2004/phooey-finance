import {
  SyncDates,
  SyncDateRange,
  type SyncRange,
} from "../../../../../packages/shared/SyncDates";
import "./bank-sync.css";
import { managedSyncNotice } from "../../../../../packages/shared/managed-sync";
import { isPreview, privateLink, requestSignIn } from "../preview";
import { DeleteAccountButton } from "./DeleteAccount";
import { BankHistoryCheck } from "./BankHistoryCheck";
import type { HistoryCheck } from "../../shared/sync-history";
import type { Account } from "../../shared/models";
import { useEffect, useState } from "react";
import { ChevronDown, ExternalLink, History, RefreshCw } from "lucide-react";
import { useWorkspace } from "../context";
import { post } from "../api";
import { Button, ErrorNotice, Field, Panel } from "../ui";
export type BankConnectionState = {
  status: string;
  last_success: string | null;
  initial_sync_start: string | null;
  last_error: string | null;
  generation: string;
  selectionReady: boolean;
  importedAccounts: Account[];
  selectedAccounts: string[];
  accounts: {
    id: string;
    name: string;
    institution: string;
    currency: string;
  }[];
};
export function BankConnection({
  connection,
  syncing = false,
}: {
  connection: BankConnectionState | null | undefined;
  syncing?: boolean;
}) {
  const { refresh, notify, hosted } = useWorkspace();
  const imported = connection?.importedAccounts ?? [];
  const [token, setToken] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [removeUnselected, setRemoveUnselected] = useState(false);
  const [start, setStart] = useState("");
  const today = new Date().toISOString().slice(0, 10);
  const defaultRange = {
    start:
      connection?.initial_sync_start ??
      connection?.last_success?.slice(0, 10) ??
      "",
    end: today,
  };
  const [selectionRange, setSelectionRange] = useState(defaultRange);
  const [managing, setManaging] = useState(false);
  const [historyCheck, setHistoryCheck] = useState<HistoryCheck | null>(null);

  const needsStart =
    !!connection && !connection.initial_sync_start && !connection.last_success;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSelected(connection?.selectedAccounts ?? []);
    setRemoveUnselected(false);
    setSelectionRange(defaultRange);
    setManaging(false);
    setHistoryCheck(null);
  }, [connection?.generation]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const removed = imported.filter(
    (a) => a.source === "simplefin" && !selected.includes(a.provider_id ?? ""),
  );
  const choices = [
    ...(connection?.accounts ?? []),
    ...imported
      .filter(
        (a) =>
          a.source === "simplefin" &&
          a.provider_id &&
          !connection?.accounts.some((c) => c.id === a.provider_id),
      )
      .map((a) => ({
        id: a.provider_id!,
        name: a.name,
        institution: a.institution,
        currency: a.currency,
      })),
  ];
  const dirty =
    JSON.stringify([...selected].sort()) !==
    JSON.stringify([...(connection?.selectedAccounts ?? [])].sort());
  const setup = !connection?.selectionReady || needsStart;
  const manage = managing || setup;
  const canSync =
    !syncing && !busy && !dirty && !!connection?.selectedAccounts.length;
  const sync = (dates?: SyncRange) =>
    void run(async () => {
      await post("/sync", dates ?? {});
      notify("Sync queued");
    });
  const tokenForm = (
    <form
      className="form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await post("/sync/connect", { token });
          setToken("");
          notify("Choose accounts to import");
        });
      }}
    >
      <p>SimpleFIN bills you separately ($1.50/month).</p>
      {hosted && <p className="muted">{managedSyncNotice}</p>}
      <Field label="SimpleFIN setup token">
        <input
          type="password"
          autoComplete="off"
          disabled={isPreview}
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={
            isPreview ? "Sign in to connect a bank" : "Paste setup token"
          }
        />
      </Field>
      <div className="actions">
        <Button
          busy={busy}
          disabled={!isPreview && !token}
          type={isPreview ? "button" : "submit"}
          onClick={requestSignIn}
        >
          Connect SimpleFIN
        </Button>
        <a
          className="text-link"
          {...privateLink("https://bridge.simplefin.org/simplefin/create")}
          target="_blank"
          rel="noreferrer"
        >
          Get a setup token <ExternalLink size={13} />
        </a>
      </div>
    </form>
  );
  return (
    <Panel title="Bank connection">
      <div className="panel-body bank-connection">
        <ErrorNotice error={error ?? connection?.last_error ?? null} />
        {!connection ? (
          tokenForm
        ) : (
          <>
            {!setup && (
              <div className="bank-overview">
                <div>
                  <strong>
                    SimpleFIN ·{" "}
                    {connection.selectedAccounts.length === 1
                      ? "1 account"
                      : connection.selectedAccounts.length + " accounts"}
                  </strong>
                  <small className="muted">
                    {syncing
                      ? "Sync in progress"
                      : !connection.selectedAccounts.length
                        ? "Sync paused"
                        : connection.last_success
                          ? "Last synced " +
                            new Date(connection.last_success).toLocaleString(
                              undefined,
                              { dateStyle: "medium", timeStyle: "short" },
                            )
                          : "Syncs twice daily"}
                  </small>
                </div>
                {!manage && (
                  <div className="actions">
                    {!!connection.selectedAccounts.length && (
                      <Button
                        variant="secondary"
                        disabled={!canSync}
                        onClick={() => sync()}
                      >
                        <RefreshCw size={14} /> Sync now
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setError(null);
                        setSelectionRange(defaultRange);
                        setManaging(true);
                      }}
                    >
                      Manage accounts
                    </Button>
                  </div>
                )}
              </div>
            )}
            {manage && (
              <>
                <form
                  className="form-stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (
                      removeUnselected &&
                      removed.length &&
                      !confirm(
                        `Remove these accounts and all their transactions?\n\n${removed.map((a) => a.name).join("\n")}\n\nManual edits and account-specific rules will be deleted. Recorded tax payments will be kept.`,
                      )
                    )
                      return;
                    void run(async () => {
                      await post("/sync/accounts", {
                        generation: connection.generation,
                        accountIds: selected,
                        removeUnselected,
                      });
                      if (selected.length) {
                        await post("/sync", selectionRange);
                        notify("Selected accounts queued for import");
                      } else notify("Bank sync paused");
                    });
                  }}
                >
                  <div className="bank-account-heading">
                    <h3>Accounts to import</h3>
                    <Button
                      type="button"
                      variant="ghost"
                      busy={busy}
                      onClick={() =>
                        void run(async () => {
                          await post("/sync/discover", {});
                        })
                      }
                    >
                      <RefreshCw size={14} />
                      Refresh list
                    </Button>
                  </div>
                  <fieldset
                    className="bank-account-list"
                    disabled={busy || syncing}
                    aria-label="Accounts to import"
                  >
                    {choices.map((account) => {
                      const available = connection.accounts.some(
                        (a) => a.id === account.id,
                      );
                      return (
                        <div className="bank-account-choice" key={account.id}>
                          <label className="bank-account-label">
                            <input
                              type="checkbox"
                              checked={selected.includes(account.id)}
                              disabled={
                                !available && !selected.includes(account.id)
                              }
                              onChange={(e) =>
                                setSelected((current) =>
                                  e.target.checked
                                    ? [...current, account.id]
                                    : current.filter((id) => id !== account.id),
                                )
                              }
                            />
                            <span>
                              <strong>{account.name}</strong>
                              <small>
                                {account.institution || account.currency}
                                {!available && " · Unavailable"}
                              </small>
                            </span>
                            <small>{account.currency}</small>
                          </label>
                          {imported.find(
                            (a) => a.provider_id === account.id,
                          ) && (
                            <DeleteAccountButton
                              account={imported.find(
                                (a) => a.provider_id === account.id,
                              )!}
                              disabled={busy}
                            />
                          )}
                        </div>
                      );
                    })}
                    {!choices.length && (
                      <p className="muted">
                        No accounts found. Refresh the list to try again.
                      </p>
                    )}
                  </fieldset>
                  {removed.length > 0 && (
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={removeUnselected}
                        onChange={(e) => setRemoveUnselected(e.target.checked)}
                        disabled={busy}
                      />
                      Remove {removed.length} previously imported, unselected{" "}
                      {removed.length === 1 ? "account" : "accounts"} and their
                      transactions
                    </label>
                  )}
                  {selected.length > 0 && (
                    <>
                      <SyncDates
                        range={selectionRange}
                        onChange={setSelectionRange}
                        min="1970-01-01"
                        today={today}
                        disabled={busy || syncing}
                      />
                      <small className="muted">
                        Available history varies by bank. Import a CSV for older
                        transactions.
                      </small>
                    </>
                  )}
                  <div className="actions">
                    <Button busy={busy} disabled={!choices.length || syncing}>
                      {selected.length
                        ? connection.selectionReady
                          ? "Save & sync"
                          : "Import selected"
                        : "Pause syncing"}
                    </Button>
                    {!setup && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setManaging(false);
                          setSelected(connection.selectedAccounts);
                          setRemoveUnselected(false);
                          setError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    )}
                    <span className="muted">{selected.length} selected</span>
                  </div>
                </form>
                <details>
                  <summary>Replace connection</summary>
                  {tokenForm}
                </details>
                <div className="actions">
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Disconnect SimpleFIN? Existing transactions stay in your ledger.",
                        )
                      )
                        void run(async () => {
                          await post("/sync", {}, "DELETE");
                          notify("Bank disconnected");
                        });
                    }}
                  >
                    Disconnect
                  </Button>
                </div>
              </>
            )}
            {!manage && connection.selectedAccounts.length > 0 && (
              <>
                <SyncDateRange
                  key={connection.generation}
                  today={today}
                  min="1970-01-01"
                  disabled={!canSync}
                  submit={sync}
                >
                  <Button disabled={!canSync}>Sync range</Button>
                </SyncDateRange>
                <details className="bank-history-check">
                  <summary>
                    <History size={17} aria-hidden />
                    Check available history
                    <ChevronDown size={16} aria-hidden />
                  </summary>
                  <div className="field-row">
                    <Field label="From">
                      <input
                        type="date"
                        min="1970-01-01"
                        max={today}
                        value={start}
                        onChange={(e) => {
                          setStart(e.target.value);
                          setHistoryCheck(null);
                        }}
                      />
                    </Field>
                    <Button
                      variant="secondary"
                      busy={busy}
                      disabled={
                        !canSync ||
                        !start ||
                        start < "1970-01-01" ||
                        start > today
                      }
                      onClick={() =>
                        void run(async () => {
                          setHistoryCheck(null);
                          setHistoryCheck(
                            await post<HistoryCheck>("/sync/check-history", {
                              start,
                            }),
                          );
                        })
                      }
                    >
                      Check history
                    </Button>
                  </div>
                  <p className="inline-note">
                    Choose a date over 90 days ago. Two bank requests compare up
                    to 45 days from that date with the latest 45 days. No
                    transactions are imported.
                  </p>
                  {historyCheck && <BankHistoryCheck check={historyCheck} />}
                </details>
              </>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
