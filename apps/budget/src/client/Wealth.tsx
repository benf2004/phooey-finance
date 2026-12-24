import { useState, useMemo } from "react";
import {
  SlidersHorizontal,
  ArrowRight,
  ArrowUpRight,
  ArrowDownRight,
  Plus,
  Landmark,
  ChartNoAxesCombined,
  Wallet,
  House,
  Car,
  Gem,
  CreditCard,
  Eye,
  ChartLine,
  Coins,
  ChevronRight,
  TriangleAlert,
} from "lucide-react";
import "./payee-dialog.css";
import { Dialog } from "./shared";
import { CurrencyPicker, RecordPicker, AccountPicker } from "./Pickers";
import { useBudget } from "./workspace";
import { inputFor, parseCurrency } from "../currency";
import { AccountForm } from "./Accounts";
import { addDays, periodAt } from "../engine-calendar";
import {
  observation,
  valuation,
  repayment,
  valueChange,
  paymentSchedule,
  type Asset,
} from "../wealth";
import { money, describeError, calendarDate, transactionLabel } from "./format";
import { request } from "../api";
import { ReportChart } from "./ReportChart";
import { IconBadge } from "./CategoryIcon";
import { AccountIcon, PayeeIcon } from "./LedgerIcons";
import {
  wealthHistory,
  previewPrices,
  projectionSeries,
  type Snapshot,
  type WealthRow,
  type PricePreview,
} from "./wealth-view";
import "./wealth.css";
const types = {
  holding: "Investment",
  property: "Property",
  vehicle: "Vehicle",
  valuable: "Valuable",
  loan: "Loan",
  venture: "Venture",
  watch: "Watchlist",
};
const uid = () => crypto.randomUUID();
function AssetForm({
  item,
  debt = false,
  asOf,
}: {
  item?: Asset;
  debt?: boolean;
  asOf?: string;
}) {
  const { data, save, close, today } = useBudget();
  const [a, set] = useState<Asset>(
    item ?? {
      id: uid(),
      name: "",
      date: asOf ?? today,
      kind: debt ? "loan" : "holding",
      cost: 0,
      currency: data.settings.currency,
    },
  );
  const change = (values: Partial<Asset>) => set({ ...a, ...values });
  const [cost, edit] = useState(inputFor(a.cost, a.currency)),
    [alert, warn] = useState(
      a.alert === undefined ? "" : inputFor(a.alert, a.currency),
    ),
    [quote, price] = useState("");
  const loan = a.kind === "loan",
    holding = ["holding", "watch"].includes(a.kind);
  const linkedAccount = (
    <label>
      Replace account balance in net worth
      <AccountPicker
        label="Replace account balance in net worth"
        empty="Separate from accounts"
        accounts={data.accounts.filter(
          (x) =>
            x.currency === a.currency &&
            ((!x.excluded && !x.archived) || x.id === a.accountId),
        )}
        value={a.accountId ?? ""}
        onChange={(accountId) => change({ accountId: accountId || undefined })}
      />
      <small>
        {a.accountId
          ? "This item replaces the linked account balance in net worth from " +
            (a.date || "its start date") +
            ". The account stays in your ledger."
          : "Link an account only if its balance already includes this item."}
      </small>
    </label>
  );
  return (
    <Dialog
      panel
      title={item ? "Edit " + item.name : loan ? "Add debt" : "Add asset"}
      action={item ? "Save changes" : loan ? "Add debt" : "Add asset"}
      close={close}
      onSave={async () => {
        await save([
          {
            kind: "asset",
            value: {
              ...a,
              cost: parseCurrency(cost, a.currency),
              alert: alert ? parseCurrency(alert, a.currency) : undefined,
            },
          },
          ...(!loan && quote
            ? [
                {
                  kind: "price" as const,
                  value: {
                    id: uid(),
                    assetId: a.id,
                    date: a.date,
                    amount: parseCurrency(quote, a.currency),
                    source: "manual" as const,
                  },
                },
              ]
            : []),
        ]);
      }}
    >
      <div className="pair compact-fields">
        <label>
          Name
          <input
            data-focus
            required
            maxLength={120}
            value={a.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        {!loan && (
          <label>
            Type
            <select
              disabled={!!item}
              value={a.kind}
              onChange={(e) =>
                change({
                  kind: e.target.value as Asset["kind"],
                  units: undefined,
                  symbol: undefined,
                  loanId: undefined,
                  accountId: undefined,
                  platform: undefined,
                  status: undefined,
                })
              }
            >
              {Object.entries(types)
                .filter(([k]) => k !== "loan")
                .map(([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label>
          Start date
          <input
            type="date"
            value={a.date}
            required
            onChange={(e) => change({ date: e.target.value })}
          />
        </label>
        <label>
          Currency
          <CurrencyPicker
            label="Currency"
            value={a.currency}
            disabled={!!item}
            required
            onChange={(currency) => change({ currency, accountId: undefined })}
          />
        </label>
        {a.kind !== "watch" && (
          <label>
            {loan ? "Principal" : "Total cost"}
            <input
              required
              inputMode="decimal"
              value={cost}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
        )}
        {!loan && !item && (
          <label>
            Opening {holding ? "unit price" : "value"}
            <input
              inputMode="decimal"
              value={quote}
              onChange={(e) => price(e.target.value)}
            />
          </label>
        )}
        {holding && (
          <>
            <label>
              Symbol
              <input
                value={a.symbol ?? ""}
                onChange={(e) =>
                  change({ symbol: e.target.value || undefined })
                }
              />
            </label>
            <label>
              Units
              <input
                required
                inputMode="decimal"
                value={a.units ?? "1"}
                onChange={(e) => change({ units: e.target.value })}
              />
            </label>
          </>
        )}
        {loan && (
          <>
            <label>
              Term in months
              <input
                type="number"
                min={1}
                max={1200}
                value={a.months ?? ""}
                onChange={(e) =>
                  change({ months: Number(e.target.value) || undefined })
                }
              />
            </label>
            <label>
              Annual interest (%)
              <input
                type="number"
                step="any"
                min={0}
                max={100}
                value={a.annualRate ?? ""}
                onChange={(e) => change({ annualRate: Number(e.target.value) })}
              />
            </label>
          </>
        )}
      </div>
      {loan ? (
        linkedAccount
      ) : (
        <details className="dialog-fold">
          <summary>
            <SlidersHorizontal aria-hidden="true" />
            {a.kind === "venture"
              ? "Venture details, alerts & financing"
              : a.kind === "watch"
                ? "Price alerts"
                : "Alerts, financing & accounts"}
          </summary>
          <div className="stack">
            <div className="pair">
              {a.kind === "venture" && (
                <>
                  <label>
                    Platform
                    <input
                      value={a.platform ?? ""}
                      onChange={(e) =>
                        change({ platform: e.target.value || undefined })
                      }
                    />
                  </label>
                  <label>
                    Deal status
                    <input
                      value={a.status ?? ""}
                      onChange={(e) =>
                        change({ status: e.target.value || undefined })
                      }
                    />
                  </label>
                </>
              )}
              <label>
                Alert when {holding ? "price" : "value"} reaches
                <input
                  inputMode="decimal"
                  value={alert}
                  onChange={(e) => warn(e.target.value)}
                />
              </label>
              {a.kind !== "watch" && (
                <label>
                  Financing
                  <select
                    value={a.loanId ?? ""}
                    onChange={(e) =>
                      change({ loanId: e.target.value || undefined })
                    }
                  >
                    <option value="">No loan</option>
                    {data.assets
                      ?.filter((x) => x.kind === "loan")
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            {a.kind !== "watch" && linkedAccount}
          </div>
        </details>
      )}
    </Dialog>
  );
}
function Activity({
  a,
  asOf,
  activity = false,
}: {
  a: Asset;
  asOf: string;
  activity?: boolean;
}) {
  const { data, close, save } = useBudget();
  const [date, day] = useState(asOf < a.date ? a.date : asOf),
    [kind, set] = useState(
      a.kind === "loan" ? "repayment" : activity ? "buy" : "price",
    ),
    [amount, value] = useState(""),
    [units, count] = useState(""),
    [interest, fee] = useState("0"),
    [link, match] = useState("");
  const used = new Set(
    data.assets?.flatMap((x) => (x.activity ?? []).map((e) => e.transactionId)),
  );
  const rows = data.transactions
    .filter(
      (t) =>
        t.date >= a.date &&
        !used.has(t.id) &&
        !t.pending &&
        data.accounts.some(
          (ac) => ac.id === t.accountId && ac.currency === a.currency,
        ) &&
        ((!t.splits?.length && t.type === "expense" && t.amount < 0) ||
          kind !== "repayment"),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    <Dialog
      panel
      title={a.name + " · " + a.currency}
      action={
        kind === "price"
          ? "Save price"
          : kind === "repayment"
            ? "Record payment"
            : "Save activity"
      }
      close={close}
      onSave={async () => {
        const total = parseCurrency(amount, a.currency);
        if (kind === "price")
          return save({
            kind: "price",
            value: {
              id: uid(),
              date,
              assetId: a.id,
              amount: total,
              source: "manual",
            },
          });
        const entry = {
          id: uid(),
          kind: kind as NonNullable<Asset["activity"]>[number]["kind"],
          amount: total,
          date,
          transactionId: link || undefined,
          units: units || undefined,
          interest:
            kind === "repayment"
              ? parseCurrency(interest, a.currency)
              : undefined,
        };
        await save({
          kind: "asset",
          value: { ...a, activity: [...(a.activity ?? []), entry] },
        });
      }}
    >
      {a.kind !== "loan" && a.kind !== "watch" && (
        <label>
          Activity
          <select
            value={kind}
            onChange={(e) => {
              set(e.target.value);
              match("");
              count("");
            }}
          >
            {[
              "price",
              "buy",
              "sale",
              "distribution",
              "contribution",
              "expense",
            ].map((k) => (
              <option key={k} value={k}>
                {k === "price"
                  ? "Manual price or value"
                  : k[0].toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind !== "price" && (
        <label>
          Match ledger entry
          <RecordPicker
            label="Match ledger entry"
            empty="Record separately"
            value={link}
            onChange={(id) => {
              match(id);
              const t = rows.find((t) => t.id === id);
              if (t) {
                value(inputFor(Math.abs(t.amount), a.currency));
                day(t.date);
              }
            }}
            options={rows.map((t) => ({
              value: t.id,
              label: t.payee,
              detail: money(t.amount, a.currency),
              subtitle: [
                calendarDate(t.date, true),
                transactionLabel(t, data.categories),
                data.accounts.find((x) => x.id === t.accountId)?.name,
              ].join(" · "),
              keywords: t.date + " " + inputFor(Math.abs(t.amount), a.currency),
              icon: (
                <PayeeIcon name={t.payee} data={data} payeeId={t.payeeId} />
              ),
            }))}
          />
        </label>
      )}
      <div className="pair">
        <label>
          Date
          <input
            required
            disabled={!!link}
            type="date"
            min={a.date}
            value={date}
            onChange={(e) => day(e.target.value)}
          />
        </label>
        <label>
          {kind === "price"
            ? a.kind === "holding" || a.kind === "watch"
              ? "Price per unit"
              : "Value"
            : "Amount"}
          <input
            required
            inputMode="decimal"
            disabled={!!link}
            value={amount}
            onChange={(e) => value(e.target.value)}
          />
        </label>
      </div>
      {kind === "repayment" && (
        <label>
          Interest included
          <input
            required
            inputMode="decimal"
            value={interest}
            onChange={(e) => fee(e.target.value)}
          />
        </label>
      )}
      {["buy", "sale"].includes(kind) && a.kind === "holding" && (
        <label>
          Units
          <input
            required
            inputMode="decimal"
            value={units}
            onChange={(e) => count(e.target.value)}
          />
        </label>
      )}
    </Dialog>
  );
}
function Rates({ currency, asOf }: { currency?: string; asOf: string }) {
  const { data, close, save } = useBudget();
  const [from, set] = useState(
      currency ?? (data.settings.currency === "EUR" ? "USD" : "EUR"),
    ),
    [to, target] = useState(data.settings.currency),
    [date, day] = useState(asOf),
    [rate, value] = useState("");
  return (
    <Dialog
      panel
      title="Exchange rate"
      close={close}
      onSave={() =>
        save({
          kind: "rate",
          value: { id: uid(), date, from, to, value: rate, source: "manual" },
        })
      }
    >
      <div className="pair compact-fields">
        <label>
          From
          <CurrencyPicker label="From" value={from} required onChange={set} />
        </label>
        <label>
          To
          <CurrencyPicker label="To" value={to} required onChange={target} />
        </label>
      </div>
      <div className="pair">
        <label>
          1 {from} in {to}
          <input
            inputMode="decimal"
            value={rate}
            onChange={(e) => value(e.target.value)}
            required
          />
        </label>
        <label>
          Effective date
          <input
            type="date"
            required
            value={date}
            onChange={(e) => day(e.target.value)}
          />
        </label>
      </div>
      <small>
        Manual rates take priority over reference rates from the effective date
        until removed.
      </small>
    </Dialog>
  );
}

const groups = {
  accounts: ["Accounts", Landmark, "#2661d7"],
  holding: ["Investments", ChartNoAxesCombined, "#0b836a"],
  property: ["Property", House, "#7647c2"],
  vehicle: ["Vehicles", Car, "#277ea6"],
  other: ["Other assets", Gem, "#aa4e14"],
  loan: ["Debts", CreditCard, "#bc4d34"],
} as const;
type Group = keyof typeof groups;
function groupOf(row: WealthRow): Group {
  if (row.debt) return "loan";
  if (row.account) return "accounts";
  const kind = row.asset.kind;
  return kind === "holding" || kind === "property" || kind === "vehicle"
    ? kind
    : "other";
}
function rowLabel(row: WealthRow) {
  if (row.value === null)
    return row.account ? "Missing balance" : "Missing price";
  if (row.amount === null) return "Missing rate";
  return "";
}
const displayDate = (d: string) => calendarDate(d, true);
const signed = (value: number | null, c: string) =>
  (value !== null && value > 0 ? "+" : "") + money(value, c);

function Breakdown({
  snapshot,
  previous,
  mode,
}: {
  snapshot: Snapshot;
  previous?: Snapshot;
  mode: "Net worth" | "Assets" | "Debts" | "Change";
}) {
  const { data, close, open } = useBudget();
  const c = data.settings.currency;
  const rows = snapshot.rows.filter((r) =>
    mode === "Assets" ? !r.debt : mode === "Debts" ? r.debt : true,
  );
  const total =
    mode === "Assets"
      ? snapshot.assets
      : mode === "Debts"
        ? snapshot.debts
        : snapshot.total;
  function key(row: WealthRow) {
    return row.asset ? "asset-" + row.asset.id : "account-" + row.account.id;
  }
  const prior = new Map(previous?.rows.map((row) => [key(row), row]));
  const delta = !!previous;
  const all = delta
    ? [
        ...rows,
        ...[...prior.values()].filter(
          (r) => !rows.some((x) => key(r) === key(x)),
        ),
      ]
    : rows;
  return (
    <Dialog
      panel
      title={mode + " · " + displayDate(snapshot.day)}
      close={close}
    >
      {previous && (
        <p>
          From {money(previous.total, c)} on {displayDate(previous.day)} to{" "}
          {money(total, c)} on {displayDate(snapshot.day)}.
        </p>
      )}
      <div className="worth-items">
        {all.map((row) => {
          const before = prior.get(key(row));
          const from = before ? before.amount : 0;
          const to = rows.includes(row) ? row.amount : 0;
          const amount = delta
            ? from === null || to === null
              ? null
              : to - from
            : to;
          return (
            <button
              key={key(row)}
              onClick={() =>
                open(
                  <ItemDetails
                    row={row}
                    day={rows.includes(row) ? snapshot.day : previous!.day}
                  />,
                )
              }
            >
              <span>
                {row.name}
                <small>{rowLabel(row) || groups[groupOf(row)][0]}</small>
              </span>
              <strong>{delta ? signed(amount, c) : money(amount, c)}</strong>
              <ChevronRight aria-hidden />
            </button>
          );
        })}
        {!all.length && <p>No items on this date.</p>}
      </div>
      <div className="worth-total">
        <b>{mode}</b>
        <strong>
          {previous
            ? signed(
                previous.total === null || total === null
                  ? null
                  : total - previous.total,
                c,
              )
            : money(total, c)}
        </strong>
      </div>
      <small>
        Net worth is the value of your assets less any outstanding debt. Linked
        holdings replace their account balance.
      </small>
    </Dialog>
  );
}

function ItemDetails({ row, day }: { row: WealthRow; day: string }) {
  const { data, close, save, edit, notice, open, go } = useBudget();
  const c = data.settings.currency;
  const a = row.asset && data.assets?.find((x) => x.id === row.asset.id);
  const account = row.account;
  const v = a && valuation(data, a, day);
  const linked = data.accounts.find((x) => x.id === a?.accountId);
  const fmt = (n: number | null) => money(n, row.currency);
  const prior = row.account && row.reconstructedFrom;
  const source =
    prior ??
    (account
      ? data.observations
          .filter((o) => o.accountId === account.id && o.date <= day)
          .sort((a, b) => b.date.localeCompare(a.date))[0]
      : undefined);
  const opening = prior?.opening ?? (!source && !account?.providerId);
  const breakdown =
    a && a.kind !== "watch"
      ? valueChange(data, a, addDays(periodAt(data, day).start, -1), day, c)
      : null;
  const fail = (e: unknown) => notice(describeError(e));
  const loan = a?.kind === "loan";
  const watch = a?.kind === "watch";
  const prices =
    data.prices
      ?.filter((p) => p.assetId === a?.id)
      .sort((a, b) => b.date.localeCompare(a.date)) ?? [];
  return (
    <Dialog panel title={row.name} close={close}>
      <div className="worth-total">
        <span>
          {displayDate(day)} · {row.currency}
        </span>
        <strong>{fmt(row.value)}</strong>
      </div>
      {row.currency !== c && !watch && (
        <small>Household value · {money(row.amount, c)}</small>
      )}
      {rowLabel(row) && !watch && (
        <div className="worth-problem">
          {rowLabel(row)}
          {edit && row.value !== null && (
            <button
              className="quiet"
              onClick={() => open(<Rates currency={row.currency} asOf={day} />)}
            >
              Add rate
            </button>
          )}
        </div>
      )}
      {account && (
        <>
          <p>
            {opening ? "Opening balance on " : "Balance recorded on "}
            {displayDate(source?.date ?? account.date)} ·{" "}
            {fmt(source?.balance ?? account.balance)}
          </p>
          <small>
            {prior
              ? "Estimated by working backward from this balance using posted transactions."
              : "Includes posted transactions through " +
                displayDate(day) +
                "."}
          </small>
          <div className="row">
            <button
              className="secondary"
              onClick={() =>
                go("transactions", {
                  account: account.id,
                  end: day,
                  status: "posted",
                })
              }
            >
              View transactions <ArrowRight />
            </button>
            {edit && (
              <button
                className="quiet"
                onClick={() => open(<AccountForm account={account} />)}
              >
                Edit account
              </button>
            )}
          </div>
        </>
      )}
      {a && v && (
        <>
          {linked && (
            <small>
              Replaces the {linked.name} account balance in net worth.
            </small>
          )}
          {a.loanId && (
            <small>
              Financing · {data.assets?.find((x) => x.id === a.loanId)?.name}
            </small>
          )}
          {a.platform && (
            <small>
              {a.platform} · {a.status}
            </small>
          )}
          {loan ? (
            <p>
              Principal remaining <b>{fmt(v.basis)}</b>
              {!!a.months &&
                " · Monthly payment " +
                  fmt(repayment(a.cost, a.annualRate ?? 0, a.months))}
            </p>
          ) : (
            <>
              <p>
                {a.symbol && a.symbol + " · "}
                {a.kind === "holding" || watch ? v.units + " units · " : ""}
                {v.price
                  ? fmt(v.price.amount) + " on " + displayDate(v.price.date)
                  : "No price available"}
                {v.stale && " · Stale price"}
                {v.alert && " · Target reached"}
              </p>
              {!watch && (
                <small>
                  Cost {fmt(v.basis)} · Contributions {fmt(v.contributions)} ·
                  Realized {fmt(v.realized)} · Unrealized {fmt(v.unrealized)}
                </small>
              )}
            </>
          )}
          {edit && (
            <div className="row">
              <button
                className="primary"
                onClick={() => open(<Activity a={a} asOf={day} />)}
              >
                {loan ? "Record payment" : "Update price"}
              </button>
              {!loan && !watch && (
                <button
                  className="secondary"
                  onClick={() => open(<Activity a={a} asOf={day} activity />)}
                >
                  Add activity
                </button>
              )}
              <button
                className="quiet"
                onClick={() => open(<AssetForm item={a} />)}
              >
                Edit details
              </button>
            </div>
          )}
          {breakdown && (
            <div>
              <h3>Change this period</h3>
              <p>
                {loan
                  ? "Debt " + money(breakdown.debt, c)
                  : "Cost basis " +
                    money(breakdown.capital, c) +
                    " · Market " +
                    money(breakdown.market, c)}{" "}
                · Currency {money(breakdown.fx, c)} · Total{" "}
                {signed(breakdown.change, c)}
              </p>
            </div>
          )}
          {loan && !!a.months && (
            <details className="dialog-fold">
              <summary>Original repayment schedule</summary>
              <div className="scroll">
                <table className="valuation-table">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Principal</th>
                      <th>Interest</th>
                      <th>Remaining</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paymentSchedule(a).map((r) => (
                      <tr key={r.number}>
                        <td>{r.number}</td>
                        <td>{fmt(r.principal)}</td>
                        <td>{fmt(r.interest)}</td>
                        <td>{fmt(r.remaining)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          {!watch && (
            <div className="worth-items">
              <h3>{loan ? "Payment history" : "Activity"}</h3>
              {!a.activity?.length && <small>No activity recorded.</small>}
              {a.activity
                ?.slice()
                .sort((a, b) => b.date.localeCompare(a.date))
                .map((e) => (
                  <div key={e.id}>
                    <span>
                      {displayDate(e.date)} · {e.kind}
                      {e.date > day ? " (later)" : ""}
                      {e.kind === "repayment" && (
                        <small>
                          Principal {fmt(e.amount - (e.interest ?? 0))} ·
                          Interest {fmt(e.interest ?? 0)}
                        </small>
                      )}
                      {e.units && <small>{e.units} units</small>}
                      {e.transactionId && (
                        <small>
                          Linked to{" "}
                          {
                            data.transactions.find(
                              (t) => t.id === e.transactionId,
                            )?.payee
                          }
                        </small>
                      )}
                    </span>
                    <strong>{fmt(e.amount)}</strong>
                    {edit && (
                      <button
                        className="quiet"
                        onClick={async () => {
                          try {
                            await save({
                              kind: "asset",
                              value: {
                                ...a,
                                activity: a.activity?.filter(
                                  (x) => x.id !== e.id,
                                ),
                              },
                            });
                            close();
                          } catch (e) {
                            fail(e);
                          }
                        }}
                      >
                        Undo
                      </button>
                    )}
                  </div>
                ))}
            </div>
          )}
          {!loan && (
            <div className="worth-items">
              <h3>Valuation history</h3>
              {!prices.length && <small>No prices recorded.</small>}
              {prices.map((p) => (
                <div key={p.id}>
                  <span>
                    {displayDate(p.date)}
                    <small>
                      {p.source}
                      {p.id === v.price?.id
                        ? " · In use"
                        : p.date > day
                          ? " · Later"
                          : v.price?.source === "manual"
                            ? " · Overridden by manual price"
                            : ""}
                    </small>
                  </span>
                  <strong>{fmt(p.amount)}</strong>
                  {edit && (
                    <button
                      className="quiet"
                      onClick={async () => {
                        try {
                          await save({
                            kind: "removeValue",
                            collection: "prices",
                            id: p.id,
                          });
                          close();
                        } catch (e) {
                          fail(e);
                        }
                      }}
                    >
                      Remove price
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {edit && (
            <button
              className="negative"
              onClick={() =>
                open(
                  <Dialog
                    danger
                    title={"Remove " + a.name + "?"}
                    action="Remove"
                    close={close}
                    onSave={() =>
                      save({
                        kind: "removeValue",
                        collection: "assets",
                        id: a.id,
                      })
                    }
                  >
                    <p>
                      This removes all activity and valuation history for{" "}
                      {a.name}. Ledger transactions stay in place.
                    </p>
                  </Dialog>,
                )
              }
            >
              Remove {a.name}
            </button>
          )}
        </>
      )}
    </Dialog>
  );
}

function Repair({ snapshot }: { snapshot: Snapshot }) {
  const { edit, open } = useBudget();
  const rows = snapshot.rows.filter((r) => rowLabel(r));
  if (!rows.length) return null;
  return (
    <div className="worth-problem">
      <strong>
        <TriangleAlert aria-hidden />
        Incomplete net worth
      </strong>
      {rows.map((row) => (
        <div key={row.asset?.id ?? row.account?.id}>
          <span>
            {rowLabel(row)} · {row.name} ({row.currency})
          </span>
          {edit && (
            <button
              className="quiet"
              onClick={() =>
                open(
                  row.value !== null ? (
                    <Rates asOf={snapshot.day} currency={row.currency} />
                  ) : row.asset ? (
                    <Activity a={row.asset} asOf={snapshot.day} />
                  ) : (
                    <AccountForm account={row.account} />
                  ),
                )
              }
            >
              {row.value !== null
                ? "Add rate"
                : row.asset
                  ? "Add price"
                  : "Check account"}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Overview({ history }: { history: Snapshot[] }) {
  const { data, edit, open } = useBudget();
  const current = history.at(-1)!,
    previous = history.at(-2)!;
  const { total, assets, debts, day } = current;
  const c = data.settings.currency;
  const diff =
    total === null || previous.total === null ? null : total - previous.total;
  const inspect = (s: Snapshot) =>
    open(<Breakdown mode="Net worth" snapshot={s} />);
  const watch =
    data.assets?.filter((a) => a.kind === "watch" && a.date <= day) ?? [];
  const inactive =
    data.assets?.filter(
      (a) =>
        a.kind !== "watch" &&
        !current.rows.some((row) => row.asset?.id === a.id),
    ) ?? [];
  return (
    <>
      <div className="worth-metrics">
        {(
          [
            ["Net worth", total, Wallet],
            [
              "Change",
              diff,
              diff === null || diff >= 0 ? ArrowUpRight : ArrowDownRight,
            ],
            ["Assets", assets, Landmark],
            ["Debts", debts, CreditCard],
          ] as const
        ).map(([name, value, Icon]) => (
          <button
            key={name}
            onClick={() =>
              open(
                <Breakdown
                  mode={name}
                  snapshot={current}
                  previous={name === "Change" ? previous : undefined}
                />,
              )
            }
          >
            <span>
              <Icon aria-hidden />
              {name}
            </span>
            <strong
              className={
                name === "Change" && diff !== null
                  ? diff < 0
                    ? "negative"
                    : "positive"
                  : ""
              }
            >
              {name === "Change" ? signed(value, c) : money(value, c)}
            </strong>
            <small>
              {name === "Change"
                ? "Since " + displayDate(previous.day)
                : name === "Net worth"
                  ? "Assets less debts"
                  : name === "Assets"
                    ? "Positive balances"
                    : "Outstanding balances"}
            </small>
          </button>
        ))}
      </div>
      <Repair snapshot={current} />
      {!current.rows.length ? (
        <div className="pp-empty">
          <h2>What do you own and owe?</h2>
          <p>
            Start with a checking account, investment, property or loan to see
            your net worth.
          </p>
          {edit && (
            <button className="secondary" onClick={() => open(<AccountForm />)}>
              <Plus /> Add account
            </button>
          )}
        </div>
      ) : (
        <div className="worth-grid">
          <section className="worth-graph">
            <h2>Net worth over time</h2>
            <small>
              Period-end balances in {c}, through {displayDate(day)}.
            </small>
            <ReportChart
              label="Net worth history"
              currency={c}
              labels={history.map((s) => calendarDate(s.day))}
              series={[
                {
                  name: "Net worth",
                  token: "--blue",
                  points: history.map((s) => s.total),
                },
              ]}
              onSelect={(i) => inspect(history[i])}
            />
            <details>
              <summary>Balances by date</summary>
              <div className="worth-items">
                {history.map((s) => (
                  <button key={s.day} onClick={() => inspect(s)}>
                    <span>{displayDate(s.day)}</span>
                    <strong>
                      {s.total === null ? "Incomplete" : money(s.total, c)}
                    </strong>
                    <ChevronRight aria-hidden />
                  </button>
                ))}
              </div>
            </details>
          </section>
          <section className="worth-groups">
            <h2>Balance breakdown</h2>
            {(Object.keys(groups) as Group[]).map((group) => {
              const [label, Icon, color] = groups[group];
              const items = current.rows.filter(
                (row) => groupOf(row) === group,
              );
              if (!items.length) return null;
              return (
                <div key={group} className="worth-items">
                  <h3>{label}</h3>
                  {items.map((row) => {
                    const v = current.items.find((x) => x.id === row.asset?.id);
                    const date = v?.price?.date ?? day;
                    return (
                      <button
                        key={row.asset?.id ?? row.account?.id}
                        onClick={() =>
                          open(<ItemDetails row={row} day={day} />)
                        }
                      >
                        {row.account ? (
                          <AccountIcon account={row.account} />
                        ) : (
                          <IconBadge color={color}>
                            <Icon />
                          </IconBadge>
                        )}
                        <span>
                          {row.name}
                          <small>
                            {rowLabel(row) || displayDate(date)}
                            {v?.stale && " · Stale price"}
                            {row.currency !== c &&
                              " · " + money(row.value, row.currency)}
                            {v?.alert && " · Target reached"}
                          </small>
                        </span>
                        <strong>{money(row.amount, c)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </section>
        </div>
      )}
      {!!watch.length && (
        <section className="worth-items">
          <h2>Watchlist</h2>
          <small>Tracked separately from net worth.</small>
          {watch.map((asset) => {
            const v = valuation(data, asset, day);
            return (
              <button
                key={asset.id}
                onClick={() =>
                  open(
                    <ItemDetails
                      day={day}
                      row={{
                        asset,
                        account: undefined,
                        debt: false,
                        name: asset.name,
                        currency: asset.currency,
                        value: v.value,
                        amount: v.value,
                      }}
                    />,
                  )
                }
              >
                <Eye />
                <span>
                  {asset.name}
                  <small>
                    {v.price ? displayDate(v.price.date) : "Missing price"}
                    {v.stale && " · Stale price"}
                    {v.alert && " · Target reached"}
                  </small>
                </span>
                <strong>
                  {money(v.price?.amount ?? null, asset.currency)}
                </strong>
                <ChevronRight />
              </button>
            );
          })}
        </section>
      )}
      {!!inactive.length && (
        <details>
          <summary>Other tracked items ({inactive.length})</summary>
          {inactive.map((a) => (
            <div key={a.id} className="pref-line">
              <span>
                {a.name} ·{" "}
                {a.date > day
                  ? "Starts " + displayDate(a.date)
                  : "Linked account excluded"}
              </span>
              {edit && (
                <button
                  className="quiet"
                  onClick={() => open(<AssetForm item={a} />)}
                >
                  Edit details
                </button>
              )}
            </div>
          ))}
        </details>
      )}
    </>
  );
}

function Prices({ day }: { day: string }) {
  const { data, edit, open, save, household, refresh, demo, notice } =
    useBudget();
  const [preview, show] = useState<PricePreview[]>([]);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [selected, choose] = useState("");
  const records = data.assets?.filter((a) => a.kind !== "loan") ?? [];
  async function quotes(file?: File) {
    show([]);
    fail("");
    if (!file) return;
    wait(true);
    try {
      if (file.size > 500000) throw Error("Choose a smaller price file.");
      show(previewPrices(data, await file.text()));
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  }
  const savePrices = async () => {
    if (!preview.length || preview.some((p) => !p.value)) return;
    wait(true);
    try {
      await save(preview.map((p) => ({ kind: "price", value: p.value! })));
      notice(preview.length + " prices saved.");
      show([]);
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  };
  const rates = data.rates ?? [];
  const pairs = new Map<string, typeof rates>();
  for (const rate of rates) {
    const key = [rate.from, rate.to].sort().join("-");
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key)!.push(rate);
  }
  return (
    <>
      <section className="worth-items">
        <h2>Prices and valuations</h2>
        <p>
          Manual prices take priority over file and provider prices from their
          effective date.
        </p>
        {edit && records.length > 0 && (
          <div className="row">
            <select
              aria-label="Select holding"
              value={selected}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose an item</option>
              {records.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.currency}
                </option>
              ))}
            </select>
            <button
              disabled={!records.some((x) => x.id === selected)}
              className="secondary"
              onClick={() =>
                open(
                  <Activity
                    asOf={day}
                    a={records.find((x) => x.id === selected)!}
                  />,
                )
              }
            >
              Add price
            </button>
          </div>
        )}
        {records.map((asset) => {
          const v = valuation(data, asset, day);
          const p = v.price;
          return (
            <button
              key={asset.id}
              onClick={() =>
                open(
                  <ItemDetails
                    row={{
                      name: asset.name,
                      asset,
                      account: undefined,
                      value: v.value,
                      currency: asset.currency,
                      amount: v.value,
                      debt: false,
                    }}
                    day={day}
                  />,
                )
              }
            >
              <span>
                {asset.name}
                {asset.symbol && " · " + asset.symbol}
                <small>
                  {p
                    ? displayDate(p.date) + " · " + p.source
                    : asset.date > day
                      ? "Starts " + displayDate(asset.date)
                      : "Missing price"}
                  {v.stale ? " · Stale price" : ""}
                </small>
              </span>
              <strong>
                {money(p?.amount ?? null, asset.currency)} {asset.currency}
              </strong>
              <ChevronRight />
            </button>
          );
        })}
        {!records.length && <small>Add an asset to record prices.</small>}
        {edit && (
          <div className="price-preview">
            <label>
              Import prices · CSV with Symbol, Date, Price, Currency
              <input
                type="file"
                disabled={busy}
                accept=".csv"
                onChange={(e) => {
                  void quotes(e.currentTarget.files?.[0]);
                  e.currentTarget.value = "";
                }}
              />
            </label>
            {!!preview.length && (
              <>
                <h3>Review {preview.length} prices</h3>
                {preview.map((p) => (
                  <p key={p.line} className={p.error ? "negative" : ""}>
                    Row {p.line} · {p.label} {p.error && "— " + p.error}
                    {p.override &&
                      " · Overridden by manual price from " +
                        displayDate(p.override)}
                  </p>
                ))}
                <div className="row">
                  <button
                    disabled={busy || preview.some((p) => !p.value)}
                    className="primary"
                    onClick={savePrices}
                  >
                    Save prices
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      show([]);
                      fail("");
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </section>
      <section className="worth-items">
        <h2>Exchange rates</h2>
        <p>
          Manual rates override{" "}
          <a href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html">
            ECB reference rates
          </a>{" "}
          from their effective date.
        </p>
        {edit && (
          <div className="row">
            <button
              className="secondary"
              onClick={() => open(<Rates asOf={day} />)}
            >
              Add rate
            </button>
            {!demo && (
              <button
                className="quiet"
                onClick={async () => {
                  try {
                    await request(household.id, "/rates", {});
                    await refresh();
                    notice("Reference rates updated.");
                  } catch (e) {
                    fail(describeError(e));
                  }
                }}
              >
                Refresh ECB rates
              </button>
            )}
          </div>
        )}
        {!pairs.size && <small>No rates recorded.</small>}
        {[...pairs].map(([key, list]) => {
          const effective = observation(list, day);
          return (
            <details key={key}>
              <summary>
                {key} ·{" "}
                {effective
                  ? "1 " +
                    effective.from +
                    " = " +
                    effective.value +
                    " " +
                    effective.to +
                    " · " +
                    effective.source +
                    " · " +
                    displayDate(effective.date)
                  : "No rate on this date"}
              </summary>
              {list
                .slice()
                .sort((a, b) => b.date.localeCompare(a.date))
                .map((r) => (
                  <div className="pref-line" key={r.id}>
                    <span>
                      1 {r.from} = {r.value} {r.to}
                      <small>
                        {displayDate(r.date)} · {r.source}
                        {r.id === effective?.id
                          ? " · In use"
                          : r.date > day
                            ? " · Later"
                            : effective?.source === "manual"
                              ? " · Overridden by manual rate"
                              : ""}
                      </small>
                    </span>
                    {edit && (
                      <button
                        className="quiet"
                        onClick={() =>
                          save({
                            kind: "removeValue",
                            collection: "rates",
                            id: r.id,
                          }).catch((e) => fail(describeError(e)))
                        }
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
            </details>
          );
        })}
      </section>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

function Growth({ snapshot }: { snapshot: Snapshot }) {
  const { data } = useBudget();
  const c = data.settings.currency;
  const [growth, setGrowth] = useState("5"),
    [years, setYears] = useState("10"),
    [deposit, contribute] = useState("0"),
    [annual, spend] = useState("");
  function parse(input: string) {
    try {
      return parseCurrency(input, c);
    } catch {
      return null;
    }
  }
  const cash = parse(deposit),
    living = parse(annual);
  const start = snapshot.total,
    year = Number(snapshot.day.slice(0, 4));
  const points =
    start !== null && cash !== null && growth !== ""
      ? projectionSeries(start, cash, Number(years), Number(growth))
      : null;
  const target = living !== null && living > 0 ? living * 25 : null;
  return (
    <div className="growth-grid">
      <section className="growth-fields">
        <h2>Assumptions</h2>
        <small>
          Start with your recorded net worth of {money(start, c)} on{" "}
          {displayDate(snapshot.day)}. This scenario won’t change your accounts.
        </small>
        <label>
          Annual contribution ({c})
          <input
            inputMode="decimal"
            value={deposit}
            onChange={(e) => contribute(e.target.value)}
          />
        </label>
        <div className="pair">
          <label>
            Annual growth (%)
            <input
              type="number"
              step="any"
              min={-100}
              max={100}
              value={growth}
              onChange={(e) => setGrowth(e.target.value)}
            />
          </label>
          <label>
            Years
            <input
              type="number"
              min={1}
              max={100}
              value={years}
              onChange={(e) => setYears(e.target.value)}
            />
          </label>
        </div>
        <label>
          Annual spending in retirement
          <input
            inputMode="decimal"
            value={annual}
            placeholder="Optional"
            onChange={(e) => spend(e.target.value)}
          />
        </label>
        {annual !== "" && (living === null || living < 0) && (
          <small role="alert">Enter a nonnegative amount.</small>
        )}
        {!!target && (
          <div className="worth-total">
            <span>Retirement target</span>
            <b>{money(target, c)}</b>
          </div>
        )}
        <small>
          A 4% annual withdrawal assumes a target of 25 times your yearly
          spending. Spending only changes this illustrative target.
        </small>
      </section>
      <section className="worth-graph">
        <h2>Projected net worth</h2>
        {start === null ? (
          <Repair snapshot={snapshot} />
        ) : !points ? (
          <p role="alert">
            Check the contribution, growth between −100% and 100%, and 1–100
            whole years. Very large projections may exceed the supported range.
          </p>
        ) : (
          <>
            <div className="worth-total" aria-live="polite">
              <strong>{money(points.at(-1)!, c)}</strong>
              <span>in {year + points.length - 1}</span>
            </div>
            <ReportChart
              label="Projected net worth by year"
              currency={c}
              labels={points.map((_, i) => String(year + i))}
              series={[
                { name: "Projected net worth", points, token: "--blue" },
              ]}
            />
            <p>
              Contributions arrive at year end. Growth stays constant. Taxes and
              inflation are excluded.
            </p>
            <div className="worth-years">
              <table>
                <thead>
                  <tr>
                    <th>Year</th>
                    <th>Projected net worth · {c}</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((value, i) => (
                    <tr key={i}>
                      <td>{year + i}</td>
                      <td>{money(value, c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

const sections = [
  ["Overview", Wallet],
  ["Prices & rates", Coins],
  ["Growth & retirement", ChartLine],
] as const;
export function Wealth() {
  const { data, today, edit, open } = useBudget();
  const [date, change] = useState(today);
  const day =
    date && date >= "0005-01-01" && date <= "9997-12-31" ? date : today;
  const [tab, select] = useState<string>("Overview");
  const history = useMemo(() => wealthHistory(data, day), [data, day]);
  return (
    <div className="wealth-root">
      <div
        className="worth-tabs"
        role="group"
        aria-label="Assets and debt sections"
      >
        {sections.map(([name, Icon]) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => select(name)}
          >
            <Icon aria-hidden />
            {name}
          </button>
        ))}
      </div>
      <div className="worth-toolbar">
        <label>
          As of
          <input
            aria-label="Value as of"
            required
            type="date"
            min="0005-01-01"
            max="9997-12-31"
            value={date}
            onChange={(e) => change(e.target.value)}
            onBlur={() => change(day)}
          />
        </label>
        {day !== today && (
          <button className="quiet" onClick={() => change(today)}>
            Today
          </button>
        )}
        <small>{data.settings.currency}</small>
        {edit && tab === "Overview" && (
          <div className="row">
            <button
              className="secondary"
              onClick={() => open(<AssetForm asOf={day} debt />)}
            >
              <Plus aria-hidden />
              Add debt
            </button>
            <button
              className="primary"
              onClick={() => open(<AssetForm asOf={day} />)}
            >
              <Plus aria-hidden />
              Add asset
            </button>
          </div>
        )}
      </div>
      {tab === "Overview" && <Overview history={history} />}
      {tab === "Prices & rates" && <Prices day={day} />}
      <div hidden={tab !== "Growth & retirement"}>
        <Growth snapshot={history.at(-1)!} />
      </div>
    </div>
  );
}
