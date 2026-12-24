import { accountImpact } from "../wealth";
import { balancesAt } from "../engine-reports";
import { inputFor, parseCurrency, currencyDigits } from "../currency";
import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { calculate } from "../engine";
import type { Account } from "../model";
import { calendarDate, money } from "./format";
import { AccountIcon } from "./LedgerIcons";
import { CurrencyPicker } from "./Pickers";
import { Bank } from "./Imports";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import "./accounts-dialog.css";

const kinds = {
  cash: "Cash",
  credit: "Credit card",
  asset: "Other asset",
  loan: "Loan",
};

export function AccountForm({ account }: { account?: Account }) {
  const { data, save, close, today } = useBudget();
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Account["kind"]>(account?.kind ?? "cash");
  const [currency, setCurrency] = useState(
    account?.currency ?? data.settings.currency,
  );
  const [balance, setBalance] = useState(
    account ? inputFor(account.balance, currency) : "0.00",
  );
  const [date, setDate] = useState(account?.date ?? today);
  const [archived, setArchived] = useState(!!account?.archived);
  const [group, setGroup] = useState(account?.groupId ?? "");
  const [logo, setLogo] = useState(account?.logo ?? "");
  const [excluded, setExcluded] = useState(!!account?.excluded);
  const [credit, setCredit] = useState(
    account?.creditLimit != null ? inputFor(account.creditLimit, currency) : "",
  );
  const [includeCredit, setIncludeCredit] = useState(!!account?.includeCredit);
  const linked = !!account?.providerId;
  return (
    <Dialog
      title={account ? "Edit account" : "Add account"}
      action={account ? "Save account" : "Add account"}
      close={close}
      onSave={async () => {
        const precision = currencyDigits(currency);
        if (
          archived &&
          !account?.archived &&
          data.bills.some(
            (b) =>
              (b.accountId === account?.id || b.toAccountId === account?.id) &&
              (b.repeat || b.due >= today),
          )
        )
          throw new Error(
            "Move upcoming scheduled items to another account first.",
          );
        await save({
          kind: "account",
          value: {
            id: account?.id ?? crypto.randomUUID(),
            name: name.trim(),
            kind,
            currency,
            precision,
            groupId: group.trim() || undefined,
            logo: logo.trim() || undefined,
            excluded,
            includeCredit,
            creditLimit:
              kind === "credit" && credit
                ? parseCurrency(credit, currency)
                : undefined,
            balance: parseCurrency(balance, currency),
            date,
            archived,
          },
        });
      }}
    >
      <label>
        Account name
        <input
          data-focus
          required
          maxLength={100}
          value={name}
          placeholder="Everyday checking"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="pair">
        <label>
          Account type
          <span className="account-kind-field">
            <AccountIcon account={{ kind }} />
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as Account["kind"])}
            >
              {Object.entries(kinds).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label>
          Currency
          <CurrencyPicker
            label="Currency"
            disabled={!!account}
            required
            value={currency}
            onChange={setCurrency}
          />
        </label>
      </div>
      {linked ? (
        <p className="muted">Your bank updates the balance for this account.</p>
      ) : (
        <>
          <div className="pair">
            <label>
              Opening balance
              <input
                required
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
              />
            </label>
            <label>
              Opening date
              <input
                required
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          </div>
          <small>
            Use the balance before transactions on the opening date. Enter debt
            as a negative amount.
          </small>
        </>
      )}
      {kind === "credit" && (
        <div className="pair account-credit">
          <label>
            Credit limit
            <input
              inputMode="decimal"
              value={credit}
              onChange={(e) => setCredit(e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={includeCredit}
              onChange={(e) => setIncludeCredit(e.target.checked)}
            />
            Show available credit
          </label>
        </div>
      )}
      {currency !== data.settings.currency && (
        <small>
          Your budget uses {data.settings.currency}. This account appears in
          separate currency reports.
        </small>
      )}
      <details className="dialog-fold">
        <summary>
          Account options
          {excluded && " · Excluded"}
          {archived && " · Archived"}
        </summary>
        <div className="stack">
          <div className="pair">
            <label>
              Group path
              <input
                list="groups"
                placeholder="Home / Checking"
                value={group}
                maxLength={120}
                onChange={(e) => setGroup(e.target.value)}
              />
              <datalist id="groups">
                {[
                  ...new Set(
                    data.accounts.map((a) => a.groupId).filter(Boolean),
                  ),
                ].map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
            <label>
              Logo initials
              <input
                maxLength={8}
                value={logo}
                onChange={(e) => setLogo(e.target.value)}
              />
            </label>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={excluded}
              onChange={(e) => setExcluded(e.target.checked)}
            />
            Exclude from the budget and reports
          </label>
          {account && (
            <label className="check">
              <input
                type="checkbox"
                checked={archived}
                onChange={(e) => setArchived(e.target.checked)}
              />
              Archive account and keep its history
            </label>
          )}
        </div>
      </details>
    </Dialog>
  );
}

function Reconcile({ account }: { account: Account }) {
  const { today, save, close } = useBudget();
  const [date, setDate] = useState(today);
  const [balance, setBalance] = useState("");
  return (
    <Dialog
      title={"Reconcile " + account.name}
      action="Reconcile"
      close={close}
      onSave={() =>
        save({
          kind: "reconcile",
          accountId: account.id,
          balance: parseCurrency(balance, account.currency),
          date,
        })
      }
    >
      <div className="pair">
        <label>
          Statement date
          <input
            type="date"
            required
            min={account.date}
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label>
          Closing balance ({account.currency})
          <input
            required
            data-focus
            value={balance}
            placeholder="0.00"
            onChange={(e) => setBalance(e.target.value)}
          />
        </label>
      </div>
      <small>
        Budget records any difference from your statement as a transfer
        adjustment.
      </small>
    </Dialog>
  );
}

function RemoveAccount({ account }: { account: Account }) {
  const { data, save, close, demo } = useBudget(),
    [name, setName] = useState("");
  const impact = accountImpact(data, account.id),
    blocked = !!(
      impact.linked ||
      impact.bills ||
      impact.assets ||
      account.providerId
    );
  return (
    <Dialog
      title={"Delete " + account.name + "?"}
      danger
      action="Delete permanently"
      close={close}
      onSave={
        blocked
          ? undefined
          : async () => {
              await save({ kind: "deleteAccount", id: account.id, name });
            }
      }
    >
      <p>
        {impact.rows} transactions · {impact.bills} schedules · {impact.assets}{" "}
        linked assets
      </p>
      {blocked ? (
        <p>
          Archive the account to preserve linked records. Resolve its{" "}
          {!demo && "bank, "}transfer, payment, schedule, budget or asset links
          before deleting.
        </p>
      ) : (
        <>
          <p>
            This permanently removes this account, its history, rules and
            templates.
          </p>
          <label>
            Type “{account.name}” to confirm
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </>
      )}
    </Dialog>
  );
}
export function Accounts() {
  const { data, today, go, edit, open, owner, household, session, demo } =
    useBudget();
  const currencies = [...new Set(data.accounts.map((a) => a.currency))];
  return (
    <div className="stack sections">
      {!currencies.length && (
        <p className="empty">
          No accounts yet. Add a manual account
          {!demo && owner && " or connect your bank below"}.
        </p>
      )}
      {currencies.map((currency) => {
        const { cash, netWorth } = calculate(data, today, {
          currency,
          horizon: 1,
        });
        const { balances } = balancesAt(
          data,
          data.accounts.filter((a) => a.currency === currency),
          data.transactions.filter((t) => !t.pending),
          today,
          currency,
        );
        return (
          <section key={currency}>
            <div className="heading">
              <h2>{currency} accounts</h2>
              <span className="muted">{calendarDate(today, true)}</span>
            </div>
            <dl className="account-totals">
              <div>
                <dt>Cash</dt>
                <dd>{money(cash, currency)}</dd>
              </div>
              <div>
                <dt>Net worth</dt>
                <dd>{money(netWorth, currency)}</dd>
              </div>
            </dl>
            <div className="scroll">
              <table className="account-table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      Account
                    </th>
                    <th role="columnheader" scope="col">
                      Balance
                    </th>
                    {edit && (
                      <th
                        role="columnheader"
                        scope="col"
                        className="account-actions-heading"
                      >
                        Manage
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {data.accounts
                    .filter(
                      (a) =>
                        a.currency === currency &&
                        (!a.archived ||
                          localStorage.getItem(
                            "budget-archive:" +
                              household.id +
                              ":" +
                              session.userId,
                          ) !== "hide"),
                    )
                    .sort((a, b) =>
                      (a.groupId ?? "").localeCompare(b.groupId ?? ""),
                    )
                    .map((account) => {
                      const balance =
                        balances.find((b) => b.accountId === account.id)
                          ?.balance ?? null;
                      return (
                        <tr key={account.id} role="row">
                          <td role="cell">
                            <button
                              className="link"
                              onClick={() =>
                                go("transactions", { account: account.id })
                              }
                            >
                              {account.logo ? (
                                <b className="mark">{account.logo}</b>
                              ) : (
                                <AccountIcon account={account} />
                              )}
                              {account.name}
                            </button>
                            <small>
                              {account.groupId && account.groupId + " · "}
                              {account.excluded && "Excluded · "}
                              {kinds[account.kind]} ·{" "}
                              {account.providerId ? "Connected" : "Manual"}
                              {account.archived ? " · Archived" : ""}
                            </small>
                          </td>
                          <td
                            role="cell"
                            className={
                              balance != null && balance < 0
                                ? "debit"
                                : "credit"
                            }
                          >
                            {money(balance, currency)}
                            {account.creditLimit != null && (
                              <small>
                                Limit {money(account.creditLimit, currency)}{" "}
                                {account.includeCredit &&
                                  balance !== null &&
                                  " · Available " +
                                    money(
                                      account.creditLimit + balance,
                                      currency,
                                    )}
                              </small>
                            )}
                          </td>
                          {edit && (
                            <td role="cell" className="account-actions">
                              {!account.archived && !account.providerId && (
                                <button
                                  className="quiet"
                                  onClick={() =>
                                    open(<Reconcile account={account} />)
                                  }
                                >
                                  Reconcile
                                </button>
                              )}
                              <button
                                type="button"
                                className="quiet account-action-icon"
                                aria-label={"Edit " + account.name}
                                title="Edit account"
                                onClick={() =>
                                  open(<AccountForm account={account} />)
                                }
                              >
                                <Pencil aria-hidden="true" />
                              </button>
                              {owner && (
                                <button
                                  type="button"
                                  className="quiet account-action-icon danger-action"
                                  aria-label={"Delete " + account.name}
                                  title="Delete account"
                                  onClick={() =>
                                    open(<RemoveAccount account={account} />)
                                  }
                                >
                                  <Trash2 aria-hidden="true" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <Bank />
    </div>
  );
}
