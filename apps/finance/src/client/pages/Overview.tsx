import { roundedTax } from "../tax-schedule";
import { useReportDetails } from "../ReportDetails";
import { CategorySymbol } from "../CategorySymbol";
import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowRightLeft,
  CalendarDays,
  Plus,
  ChevronRight,
} from "lucide-react";
import {
  DateRangeSelect,
  calendarRanges,
  type CalendarPeriod,
} from "../DateRangeSelect";
import {
  CashFlowChart,
  CashFlowControls,
  type FlowView,
  type FlowPeriod,
} from "./CashFlowChart";
import { useWorkspace } from "../context";
import { TransactionAmount } from "../TransactionAmount";
import { api } from "../api";
import { Button, Panel, Empty, ErrorNotice, TextLink, useAsync } from "../ui";
import { formatMoney, today } from "../../shared/money";
import type { Ledger } from "../../server/ledger";
import type { taxState } from "../../server/taxes";
import type { Transaction } from "../../shared/models";
type Report = Awaited<ReturnType<Ledger["report"]>>;
type TaxState = Awaited<ReturnType<typeof taxState>>;
export default function Overview() {
  const {
    accounts,
    categories: catalog,
    navigate,
    version,
    theme,
  } = useWorkspace();
  const date = today();
  const ranges = calendarRanges();
  const details = useReportDetails("Overview", {
    period: "year-to-date" as CalendarPeriod | "custom",
    customRange: ranges["year-to-date"] as { from: string; to: string },
    currency: "USD",
    view: "Line" as FlowView,
    grouping: "Monthly" as FlowPeriod,
  });
  const [period, setPeriod] = useState(details.initial.period);
  const [customRange, setCustomRange] = useState(details.initial.customRange);
  const { from, to } = period === "custom" ? customRange : ranges[period];
  const [currency, setCurrency] = useState(details.initial.currency);
  const valid = Boolean(from && to && from <= to);
  const report = useAsync(
    () =>
      valid
        ? api<Report>(`/report?from=${from}&to=${to}`)
        : Promise.resolve(null),
    [from, to, version],
  );
  const tax = useAsync(async () => {
    const year = Number(date.slice(0, 4));
    const plans = await Promise.all([
      api<TaxState>("/taxes/" + (year - 1)),
      api<TaxState>("/taxes/" + year),
    ]);
    return plans;
  }, [version, date]);
  const recent = useAsync(
    () =>
      valid
        ? api<{ items: Transaction[] }>(
            `/transactions?limit=8&from=${from}&to=${to}&currency=${currency}&pending=0`,
          )
        : Promise.resolve({ items: [] }),
    [from, to, currency, version],
  );
  const ready =
    valid &&
    !report.loading &&
    !report.error &&
    report.data?.from === from &&
    report.data?.to === to;
  const g = ready ? report.data?.groups[currency] : undefined;
  const [view, setView] = useState(details.initial.view);
  const [grouping, setGrouping] = useState(details.initial.grouping);
  const cash = accounts
    .filter(
      (a) =>
        !a.archived &&
        a.currency === currency &&
        ["checking", "savings", "cash"].includes(a.kind),
    )
    .reduce((s, a) => s + a.balance, 0);
  const plans = tax.data ?? [];
  const upcoming = plans
    .flatMap((plan) =>
      plan.estimate.federalSchedule.map((q) => ({
        ...q,
        year: plan.profile.year,
        plan,
      })),
    )
    .filter((q) => q.due >= date)
    .sort((a, b) => a.due.localeCompare(b.due));
  const next = upcoming[0];
  const selectedPlan = next?.plan ?? plans.at(-1);
  const stateNext = plans
    .flatMap((plan) => plan.estimate.stateSchedule)
    .filter((q) => q.due >= date)
    .sort((a, b) => a.due.localeCompare(b.due))[0];
  const federalTarget = roundedTax(next?.target ?? 0);
  const stateTarget = roundedTax(stateNext?.target ?? 0);
  const categories = Object.entries(g?.categories ?? {})
    .sort((a, b) => b[1].amount - a[1].amount)
    .slice(0, 8);
  const income = Object.values(g?.months ?? {}).some(
    (m) => m.hasIncome || m.income,
  );
  const expenses = Object.values(g?.months ?? {}).some(
    (m) => m.hasExpenses || m.expenses,
  );
  const selected = details.detail.selection;
  const txPath = `/transactions?from=${from}&to=${to}&pending=0&currency=${currency}`;
  return (
    <div className="finance-layout">
      <div className="explorer">
        <header className="explorer-header">
          <h1>Overview</h1>
          <Button onClick={() => navigate("/transactions?new=1")}>
            <Plus size={16} /> Add transaction
          </Button>
          <div className="explorer-filters">
            <DateRangeSelect
              ranges={ranges}
              value={period}
              onChange={(value) => {
                if (value === "all" || !details.reset()) return;
                if (value === "custom") setCustomRange({ from, to });
                setPeriod(value);
              }}
            />
            <div className="overview-dates">
              <label>
                Start
                <input
                  aria-label="Report start date"
                  type="date"
                  value={from}
                  onChange={(e) => {
                    if (!details.reset()) return;
                    setPeriod("custom");
                    setCustomRange({ from: e.target.value, to });
                  }}
                />
              </label>
              <label>
                End
                <input
                  aria-label="Report end date"
                  aria-invalid={!valid}
                  type="date"
                  value={to}
                  onChange={(e) => {
                    if (!details.reset()) return;
                    setPeriod("custom");
                    setCustomRange({ from, to: e.target.value });
                  }}
                />
              </label>
            </div>
            <select
              aria-label="Report currency"
              className="report-currency"
              value={currency}
              onChange={(e) => {
                if (details.reset()) setCurrency(e.target.value);
              }}
            >
              {[...new Set(["USD", ...accounts.map((a) => a.currency)])].map(
                (c) => (
                  <option key={c}>{c}</option>
                ),
              )}
            </select>
          </div>
        </header>
        <ErrorNotice
          error={
            !valid
              ? "Choose an end date on or after the start date."
              : report.error
          }
        />
        <section className="flow-panel" aria-label="Cash flow">
          <div className="flow-head">
            <div className="flow-metrics">
              {(
                [
                  {
                    label: "Income",
                    flow: "income",
                    icon: ArrowDownLeft,
                    value: g?.income,
                    enabled: income,
                  },
                  {
                    label: "Expenses",
                    flow: "expense",
                    icon: ArrowUpRight,
                    value: g?.expenses,
                    enabled: expenses,
                  },
                  {
                    label: "Net",
                    flow: "net",
                    icon: ArrowRightLeft,
                    value: g?.net,
                    enabled: income || expenses,
                  },
                ] as const
              ).map((m) => (
                <button
                  key={m.label}
                  className={"metric-" + m.flow}
                  disabled={!ready || !m.enabled}
                  aria-pressed={selected?.title === m.label}
                  onClick={() =>
                    details.select({
                      title: m.label,
                      flow: m.flow,
                      from,
                      to,
                      currency,
                    })
                  }
                >
                  <span>
                    <m.icon size={16} />
                    {m.label}
                    {m.enabled && <ChevronRight size={14} />}
                  </span>
                  <strong>
                    {ready ? formatMoney(m.value ?? 0, currency) : "—"}
                  </strong>
                </button>
              ))}
            </div>
            <CashFlowControls
              view={view}
              setView={setView}
              grouping={grouping}
              setGrouping={setGrouping}
            />
          </div>
          {ready && g && Object.keys(g.months).length ? (
            <CashFlowChart
              months={g.months}
              from={from}
              to={to}
              period={grouping}
              view={view}
              theme={theme}
              currency={currency}
              select={details.select}
            />
          ) : (
            <div className="flow-empty">
              {report.loading ? (
                <p role="status">Loading cash flow…</p>
              ) : ready ? (
                <Empty
                  title="No posted transactions in this period"
                  detail="Choose another period or add a transaction."
                  action={
                    <TextLink onClick={() => navigate("/accounts")}>
                      Manage accounts
                    </TextLink>
                  }
                />
              ) : (
                <p>Cash flow is unavailable for this period.</p>
              )}
            </div>
          )}
        </section>
        <div className="explorer-lower">
          <Panel
            title="Recent transactions"
            action={
              <TextLink onClick={() => navigate(txPath)}>View all</TextLink>
            }
          >
            <ErrorNotice error={recent.error} />
            {recent.loading ? (
              <p className="flow-message" role="status">
                Loading transactions…
              </p>
            ) : valid && !recent.error && recent.data?.items.length ? (
              <div className="table-scroll">
                <table className="flow-register">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Description</th>
                      <th className="hide-mobile">Category</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.data.items.map((t) => (
                      <tr
                        key={t.id}
                        data-current={
                          details.detail.transaction === t.id || undefined
                        }
                      >
                        <td>
                          {new Date(t.posted + "T12:00:00").toLocaleDateString(
                            "en-US",
                            { month: "short", day: "numeric" },
                          )}
                        </td>
                        <td>
                          <button
                            className="transaction-name"
                            onClick={() => details.openTransaction(t.id)}
                          >
                            {t.description}
                          </button>
                        </td>
                        <td className="hide-mobile">
                          {t.split_count ? (
                            "Split transaction"
                          ) : (
                            <span className="category-inline">
                              <CategorySymbol
                                name={t.category_name ?? ""}
                                {...catalog.find((c) => c.id === t.category_id)}
                              />
                              {t.category_name ?? "Uncategorized"}
                            </span>
                          )}
                        </td>
                        <td>
                          <TransactionAmount
                            amount={t.amount}
                            currency={t.currency}
                            showPositiveSign
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              !recent.error && (
                <p className="flow-message">
                  No transactions to show for this period.
                </p>
              )
            )}
          </Panel>
          <Panel
            title="Expenses by category"
            action={
              <span className="flow-total">
                {g && formatMoney(g.expenses, currency)}
              </span>
            }
          >
            {categories.length ? (
              <div className="flow-categories">
                {categories.map(([key, c]) => (
                  <button
                    key={key}
                    aria-pressed={selected?.category === key}
                    onClick={() =>
                      details.select({
                        title: c.name,
                        flow: "expense",
                        category: key,
                        from,
                        to,
                        currency,
                      })
                    }
                  >
                    <CategorySymbol
                      name={c.name}
                      {...catalog.find((item) => item.id === key)}
                    />
                    <span>{c.name}</span>
                    <i>
                      <b
                        style={{
                          width:
                            Math.max(
                              0,
                              (c.amount /
                                Math.max(1, categories[0][1].amount)) *
                                100,
                            ) + "%",
                        }}
                      />
                    </i>
                    <strong>{formatMoney(c.amount, currency)}</strong>
                  </button>
                ))}
              </div>
            ) : (
              <p className="flow-message">
                {report.loading
                  ? "Loading expenses…"
                  : ready
                    ? "No posted expenses in this period."
                    : "Category totals unavailable."}
              </p>
            )}
          </Panel>
        </div>
        <div className="explorer-details">
          <Panel
            title="Account balances"
            action={
              <TextLink onClick={() => navigate("/accounts")}>
                View accounts
              </TextLink>
            }
          >
            <div className="account-summary">
              <span>Cash on hand · {currency}</span>
              <strong>{formatMoney(cash, currency)}</strong>
            </div>
            {!!report.data?.reviewCount && (
              <div className="account-summary">
                <span>{report.data.reviewCount} transactions need review</span>
                <TextLink onClick={() => navigate("/transactions?reviewed=0")}>
                  Review
                </TextLink>
              </div>
            )}
          </Panel>
          <div>
            <ErrorNotice error={tax.error} />
            <section className="panel tax-card">
              <header className="panel-heading">
                <h2>Quarterly taxes</h2>
                <CalendarDays size={16} />
              </header>
              <div className="panel-body">
                <span className="due">
                  <CalendarDays size={13} />
                  {tax.loading
                    ? "Loading estimate…"
                    : tax.error
                      ? "Estimate unavailable"
                      : next
                        ? `Next quarterly estimate · ${new Date(next.due + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                        : "No upcoming installment"}
                </span>
                <div className="tax-amount">
                  {tax.loading || tax.error
                    ? "—"
                    : formatMoney(federalTarget + stateTarget, "USD", 0)}
                </div>
                <p style={{ fontSize: 12 }}>
                  Upcoming estimated payment targets
                </p>
                <div style={{ marginTop: 18 }}>
                  <div className="tax-split">
                    <span>Federal</span>
                    <span className="money">
                      {tax.loading || tax.error
                        ? "—"
                        : formatMoney(federalTarget, "USD", 0)}
                    </span>
                  </div>
                  <div className="tax-split">
                    <span>{selectedPlan?.profile.stateName ?? "State"}</span>
                    <span className="money">
                      {tax.loading || tax.error
                        ? "—"
                        : formatMoney(stateTarget, "USD", 0)}
                    </span>
                  </div>
                </div>
                <Button
                  onClick={() =>
                    navigate(
                      "/taxes?year=" +
                        (selectedPlan?.profile.year ?? date.slice(0, 4)),
                    )
                  }
                >
                  {selectedPlan?.revision ? "Tax planner" : "Set up taxes"}
                  <ArrowUpRight size={15} />
                </Button>
              </div>
            </section>
          </div>
        </div>
      </div>
      {details.panel({ period, customRange, currency, view, grouping })}
    </div>
  );
}
