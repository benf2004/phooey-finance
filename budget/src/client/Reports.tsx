import { DonutChart, donutSlices, Pivot, Watch } from "./Insights";
import { valuation, principalOnly } from "../wealth";
import { useMemo, useState } from "react";
import { avatarColor, categoryAppearance, CategoryIcon } from "./CategoryIcon";
import { PayeeIcon } from "./LedgerIcons";
import {
  Download,
  SlidersHorizontal,
  Donut,
  Waypoints,
  TableProperties,
  Eye,
  Table2,
  Wallet,
  TrendingUp,
  ArrowLeftRight,
  ChartSpline,
} from "lucide-react";
import { calculate, addDays, daysBetween } from "../engine";
import type { Filters, Result, Transaction } from "../model";
import {
  CurrencyPicker,
  AccountPicker,
  CategoryPicker,
  PayeePicker,
} from "./Pickers";
import { useBudget } from "./workspace";
import { calendarDate, downloadCSV, money, range } from "./format";
import {
  breakdown,
  dailyChanges,
  matchingPurchases,
  reportCSV,
  reportLimits,
  ribbons,
} from "./reports-data";
import type {
  CashLine,
  ReportPage,
  Ribbon,
  SpendingGroup,
} from "./reports-data";
import { ReportChart, type Series } from "./ReportChart";
import "./reports.css";

type Drill = (rows: Transaction[], categoryId?: string | string[]) => void;

function trendLabels(trend: Result["trend"]) {
  const values = trend.map((p) => calendarDate(p.start));
  return new Set(values).size < values.length
    ? trend.map((p) => calendarDate(p.start, true))
    : values;
}
const rate = (value: number | null) =>
  value === null ? "—" : value.toFixed(1) + "%";
const pageOptions: ReportPage[] = [
  "Spending",
  "Cash flow",
  "Net worth",
  "Forecast",
];
const scenarios: CashLine[] = ["scheduled", "budget", "historical"];
const lineName = {
  scheduled: "Scheduled",
  budget: "Budget",
  historical: "Historical",
};
const asOf = (period: Result["period"], today: string) =>
  period.start > today
    ? period.start
    : period.end <= today
      ? addDays(period.end, -1)
      : today;

function Metrics({
  items,
}: {
  items: { label: string; text: string; click?: () => void }[];
}) {
  return (
    <div className="metrics rp-metrics">
      {items.map(({ label, text, click }) => (
        <div key={label}>
          {label}
          <strong>
            {click ? (
              <button
                className={
                  "rp-total " +
                  (label === "Income"
                    ? "credit"
                    : label === "Expenses"
                      ? "debit"
                      : "")
                }
                aria-label={label + " " + text + ", view transactions"}
                onClick={click}
              >
                {text}
              </button>
            ) : (
              text
            )}
          </strong>
        </div>
      ))}
    </div>
  );
}

function MoneyFlow({ result, drill }: { result: Result; drill: Drill }) {
  const { report, currency } = result;
  const { incoming, outgoing, height, total } = ribbons(report);
  function follow(part: Ribbon) {
    if (part.ids.length) {
      const ids = new Set(part.ids);
      const matches = report.transactions.filter(
        (t) =>
          t.type === "expense" &&
          (t.splits?.length
            ? t.splits.some((s) => ids.has(s.categoryId))
            : ids.has(t.categoryId ?? "")),
      );
      drill(matches, part.ids.length === 1 ? part.ids[0] : part.ids);
    } else if (part.kind === "income" || part.kind === "expense")
      drill(report.transactions.filter((t) => t.type === "income"));
    else drill(report.transactions.filter((t) => t.type !== "transfer"));
  }
  function names(parts: Ribbon[]) {
    return (
      <div className="rp-nodes">
        {parts.map((p, i) => (
          <button
            key={i}
            className={"rp-node rp-" + p.kind}
            onClick={() => follow(p)}
            style={{ top: p.center }}
          >
            <span title={p.label}>{p.label}</span>
            <b>{money(p.amount, currency)}</b>
          </button>
        ))}
      </div>
    );
  }
  function links(parts: Ribbon[], left: boolean) {
    const x = left ? 2 : 98;
    const c = left ? 26 : 74;
    return parts.map((part, i) => {
      const lo = part.center - part.width / 2,
        hi = part.center + part.width / 2;
      const start = part.hub - part.width / 2,
        end = part.hub + part.width / 2;
      const d =
        "M" +
        x +
        " " +
        lo +
        " C" +
        c +
        " " +
        lo +
        " " +
        c +
        " " +
        start +
        " 50 " +
        start +
        " V" +
        end +
        " C" +
        c +
        " " +
        end +
        " " +
        c +
        " " +
        hi +
        " " +
        x +
        " " +
        hi +
        " Z";
      return (
        <g className={"rp-" + part.kind} key={i}>
          <path d={d} fill="currentColor" opacity=".24" />
          <rect
            x={left ? 0 : 98}
            y={lo}
            width="2"
            height={Math.max(1, part.width)}
            fill="currentColor"
          />
        </g>
      );
    });
  }
  if (!total)
    return (
      <p className="rp-note">
        Add a posted purchase or deposit to see where money goes. Transfers stay
        out of spending.
      </p>
    );
  return (
    <>
      <div
        className="rp-flow"
        role="group"
        aria-label="Money flow from sources to destinations"
        style={{ height }}
      >
        {names(incoming)}
        <svg
          aria-hidden="true"
          viewBox={"0 0 100 " + height}
          preserveAspectRatio="none"
        >
          {links(incoming, true)}
          {links(outgoing, false)}
        </svg>
        {names(outgoing)}
      </div>
      <details className="rp-details">
        <summary>Money flow table</summary>
        <div
          className="rp-scroll"
          tabIndex={0}
          role="region"
          aria-label="Money flow"
        >
          <table aria-label="Money entering and leaving the budget">
            <thead>
              <tr>
                <th>Source or use</th>
                <th>In</th>
                <th>Out</th>
              </tr>
            </thead>
            <tbody>
              {[incoming, outgoing].map((parts, n) =>
                parts.map((p, i) => (
                  <tr key={n + "-" + i}>
                    <th scope="row">
                      <button className="rp-link" onClick={() => follow(p)}>
                        {p.label}
                      </button>
                    </th>
                    <td>{n === 0 ? money(p.amount, currency) : "—"}</td>
                    <td>{n === 1 ? money(p.amount, currency) : "—"}</td>
                  </tr>
                )),
              )}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                <td>{money(total, currency)}</td>
                <td>{money(total, currency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>
    </>
  );
}

const visuals = [
  ["Money flow", Waypoints],
  ["Donut chart", Donut],
  ["Pivot", TableProperties],
  ["Watchlist", Eye],
  ["Table only", Table2],
] as const;
const reportIcons = {
  Spending: Wallet,
  "Cash flow": ArrowLeftRight,
  "Net worth": TrendingUp,
  Forecast: ChartSpline,
};
function Spending({
  filters,
  update,
  result,
  compare,
  drill,
}: {
  result: Result;
  filters: Filters;
  update: (patch: Filters) => void;
  compare: boolean;
  drill: Drill;
}) {
  const { household, session, data, go } = useBudget();
  const key = "budget-chart:" + household?.id + ":" + session?.userId;
  const [chart, choose] = useState(() => {
    const saved = typeof window !== "undefined" && localStorage.getItem(key);
    if (saved === "Pie chart") return "Donut chart";
    return visuals.find(([name]) => name === saved)?.[0] ?? "Money flow";
  });
  const [group, setGroup] = useState<SpendingGroup>("category");
  // Scrolling a focused row under a stationary pointer can fire pointerenter
  // on another row. Follow the keyboard until blur or an actual pointer move.
  const [hovered, highlight] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const active = focused ?? hovered;
  const { report, currency } = result;
  const showPlan = group === "category" && compare;
  const plan = useMemo(
    () => (showPlan ? reportLimits(result) : undefined),
    [result, showPlan],
  );
  const rows = useMemo(
    () => breakdown(result, group, showPlan, plan),
    [result, group, showPlan, plan],
  );
  const categories = useMemo(
    () => new Map(data.categories.map((c) => [c.id, c])),
    [data],
  );
  const donut = chart === "Donut chart";
  const slices = useMemo(
    () =>
      donut
        ? donutSlices(
            rows.map((r) => {
              const category = group === "category" && categories.get(r.id);
              const color = category
                ? categoryAppearance({
                    category,
                    categories: data.categories,
                    day: report.end,
                  }).color
                : avatarColor(r.name);
              return { ...r, color };
            }),
          )
        : [],
    [donut, rows, categories, data, report.end, group],
  );
  const shares = new Map(slices.map((s) => [s.id, s]));
  const totals = result.planned ?? result;
  const purchased = new Set(report.categories.map((row) => row.id));
  function planSummary(target: number, carry: number) {
    return (
      <small className="rp-compact">
        Limit {money(target, currency)}
        <br />
        Rollover {money(carry, currency)}
      </small>
    );
  }
  return (
    <div
      className="rp-spending"
      onPointerMove={
        focused !== undefined
          ? (e) => {
              if (e.movementX || e.movementY) setFocused(undefined);
            }
          : undefined
      }
    >
      <section>
        <div className="heading">
          <h2>{chart}</h2>
          <div
            className="tools-tabs chart-choice"
            role="group"
            aria-label="Spending visualization"
          >
            {visuals.map(([name, Icon]) => (
              <button
                key={name}
                title={name}
                aria-label={name}
                aria-pressed={chart === name}
                onClick={() => {
                  choose(name);
                  highlight(undefined);
                  setFocused(undefined);
                  localStorage.setItem(key, name);
                }}
              >
                <Icon aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
        {chart === "Money flow" && <MoneyFlow result={result} drill={drill} />}
        {donut && (
          <DonutChart
            result={result}
            drill={drill}
            group={group}
            slices={slices}
            active={active}
            highlight={highlight}
          />
        )}
        {chart === "Pivot" && (
          <Pivot
            result={result}
            drill={drill}
            filters={filters}
            update={update}
          />
        )}
        {chart === "Watchlist" && <Watch result={result} />}
      </section>
      <section>
        <div className="heading">
          <h2>Spending by {group}</h2>
          <select
            aria-label="Group spending by"
            value={group}
            onChange={(e) => {
              setGroup(e.target.value as SpendingGroup);
              highlight(undefined);
              setFocused(undefined);
            }}
          >
            <option value="category">Category</option>
            <option value="payee">Payee</option>
          </select>
        </div>
        {rows.length ? (
          <div
            className="rp-scroll"
            tabIndex={0}
            role="region"
            aria-label="Spending breakdown"
          >
            <table
              className={showPlan ? "rp-plan" : undefined}
              aria-label={"Spending by " + group}
            >
              <thead>
                <tr>
                  <th>{group === "category" ? "Category" : "Payee"}</th>
                  {showPlan && (
                    <>
                      <th>Limit</th>
                      <th>Rollover</th>
                    </>
                  )}
                  <th>Spent</th>
                  {showPlan && <th>Remaining</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const text = money(r.amount, currency);
                  const row = plan?.get(r.id);
                  const slice = shares.get(r.id);
                  const category = categories.get(r.id);
                  const focus = slice ? () => highlight(r.id) : undefined;
                  const clear = slice ? () => highlight(undefined) : undefined;
                  return (
                    <tr
                      key={r.id}
                      className={
                        slice && active === r.id ? "active-slice" : undefined
                      }
                      onPointerEnter={focus}
                      onPointerLeave={clear}
                      onFocus={slice ? () => setFocused(r.id) : undefined}
                      onBlur={() => setFocused(undefined)}
                    >
                      <th scope="row">
                        <div className="spending-label">
                          {group === "payee" ? (
                            <PayeeIcon data={data} name={r.name} />
                          ) : (
                            <CategoryIcon
                              category={
                                category ?? {
                                  id: r.id,
                                  name: r.name,
                                  color: slice?.color,
                                }
                              }
                              categories={data.categories}
                              day={report.end}
                            />
                          )}
                          <span>{r.name}</span>
                          {slice && (
                            <small>{(slice.portion * 100).toFixed(1)}%</small>
                          )}
                        </div>
                        {row?.parent && <small>Within {row.parent}</small>}
                        {showPlan && row && planSummary(row.target, row.carry)}
                      </th>
                      {showPlan && (
                        <>
                          <td>{row ? money(row.target, currency) : "—"}</td>
                          <td>{row ? money(row.carry, currency) : "—"}</td>
                        </>
                      )}
                      <td>
                        {group === "payee" || purchased.has(r.id) ? (
                          <button
                            className={
                              "rp-link " +
                              (r.amount > 0
                                ? "debit"
                                : r.amount < 0
                                  ? "credit"
                                  : "")
                            }
                            aria-label={
                              r.name + " " + text + ", view purchases"
                            }
                            onClick={() =>
                              drill(
                                matchingPurchases(report, group, r.id),
                                group === "category" ? r.id : undefined,
                              )
                            }
                          >
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </td>
                      {showPlan && (
                        <td>{row ? money(row.remaining, currency) : "—"}</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th>
                    Total{showPlan && planSummary(totals.target, totals.carry)}
                  </th>
                  {showPlan && (
                    <>
                      <td>{money(totals.target, currency)}</td>
                      <td>{money(totals.carry, currency)}</td>
                    </>
                  )}
                  <td>
                    <button
                      className="rp-link"
                      onClick={() =>
                        drill(
                          report.transactions.filter(
                            (t) => t.type === "expense",
                          ),
                        )
                      }
                    >
                      {money(report.expenses, currency)}
                    </button>
                  </td>
                  {showPlan && <td>{money(totals.remaining, currency)}</td>}
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="rp-note">No posted expenses match these filters.</p>
        )}
        {showPlan && (
          <p className="rp-note">
            Spending includes all categories. Remaining counts only spending
            against limits, including rollover. Each shared limit counts once.
            Subcategory limits are included in their parents.{" "}
            <button className="rp-link" onClick={() => go("plan")}>
              View budget
            </button>
          </p>
        )}
      </section>
    </div>
  );
}

function Trend({
  result,
  filters,
  drill,
}: {
  result: Result;
  filters: Filters;
  drill: Drill;
}) {
  const { data, day } = useBudget();
  const { trend, currency } = result;
  const [metric, setMetric] = useState("both");
  const series: Series[] =
    metric === "both"
      ? [
          {
            name: "Income",
            token: "--positive",
            points: trend.map((p) => p.income),
          },
          {
            name: "Expenses",
            token: "--blue",
            points: trend.map((p) => p.expenses),
          },
        ]
      : [
          {
            name: metric === "net" ? "Net cash flow" : "Savings rate",
            token: "--blue",
            points: trend.map((p) =>
              metric === "net" ? p.net : p.savingsRate,
            ),
          },
        ];
  function open(p: (typeof trend)[number], type?: Transaction["type"] | "net") {
    const period = calculate(data, day, {
      ...filters,
      start: p.start,
      end: addDays(p.end, -1),
      horizon: 1,
    });
    const rows = period.report.transactions;
    drill(
      !type
        ? rows
        : rows.filter((t) =>
            type === "net" ? t.type !== "transfer" : t.type === type,
          ),
      filters.categoryId,
    );
  }
  return (
    <section>
      <div className="heading">
        <h2>Period comparison</h2>
        <select
          aria-label="Compare"
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
        >
          <option value="both">Income and expenses</option>
          <option value="net">Net cash flow</option>
          <option value="rate">Savings rate</option>
        </select>
      </div>
      <div className="rp-legend">
        {series.map((s) => (
          <span key={s.name}>
            <i style={{ background: "var(" + s.token + ")" }} />
            {s.name}
          </span>
        ))}
      </div>
      <ReportChart
        label="Cash flow by period, exact amounts below"
        series={series}
        labels={trendLabels(trend)}
        currency={currency}
        bar={metric === "both"}
        percent={metric === "rate"}
      />
      <div
        className="rp-scroll"
        tabIndex={0}
        role="region"
        aria-label="Period comparison"
      >
        <table
          className="rp-comparison"
          aria-label="Cash flow and savings by period"
        >
          <thead>
            <tr>
              <th>Period</th>
              <th>Income</th>
              <th>Expenses</th>
              <th>
                Net cash flow<small className="rp-compact">Savings rate</small>
              </th>
              <th>Savings rate</th>
            </tr>
          </thead>
          <tbody>
            {trend
              .slice()
              .reverse()
              .map((p) => (
                <tr key={p.start}>
                  <th scope="row">
                    <button className="rp-link" onClick={() => open(p)}>
                      {range(p)}
                    </button>
                  </th>
                  <td>
                    <button
                      className="rp-link"
                      onClick={() => open(p, "income")}
                    >
                      {money(p.income, currency)}
                    </button>
                  </td>
                  <td>
                    <button
                      className="rp-link"
                      onClick={() => open(p, "expense")}
                    >
                      {money(p.expenses, currency)}
                    </button>
                  </td>
                  <td>
                    <button className="rp-link" onClick={() => open(p, "net")}>
                      <span>
                        {money(p.net, currency)}
                        <small className="rp-compact">
                          {rate(p.savingsRate)}
                        </small>
                      </span>
                    </button>
                  </td>
                  <td>{rate(p.savingsRate)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <p className="rp-note">
        The table shows up to six periods ending on{" "}
        {calendarDate(result.report.end, true)}. Savings rate is net cash flow
        divided by positive income.
      </p>
    </section>
  );
}

function accountRows(
  data: ReturnType<typeof useBudget>["data"],
  result: Result,
) {
  const names = new Map(
    data.accounts.filter((a) => !a.archived).map((a) => [a.id, a]),
  );
  return result.balances.flatMap((row) => {
    const account = names.get(row.accountId);
    return account ? [{ ...row, name: account.name, kind: account.kind }] : [];
  });
}

function NetWorth({
  result,
  day,
  accountId,
}: {
  result: Result;
  day: string;
  accountId?: string;
}) {
  const { data, go } = useBudget();
  const { currency, trend, netWorth } = result;
  const assets = (data.assets ?? []).filter(
    (a) =>
      a.kind !== "watch" &&
      a.currency === currency &&
      a.date <= day &&
      (!accountId || a.accountId === accountId) &&
      (!a.accountId ||
        data.accounts.some(
          (ac) => ac.id === a.accountId && !ac.archived && !ac.excluded,
        )),
  );
  const linked = new Set(assets.map((a) => a.accountId));
  const accounts = [
    ...accountRows(data, result)
      .filter((a) => !linked.has(a.accountId))
      .map((a) => ({ ...a, asset: false })),
    ...assets.map((a) => {
      const v = valuation(data, a, day);
      return {
        name: a.name,
        accountId: a.id,
        balance: v.value,
        asset: true,
        date: a.kind === "loan" ? a.date : v.price?.date,
      };
    }),
  ];
  if (!accounts.length)
    return (
      <p className="rp-note">
        Add an account to track net worth.{" "}
        <button className="rp-link" onClick={() => go("accounts")}>
          View accounts
        </button>
      </p>
    );
  const positive = accounts.reduce(
    (n, r) => n + Math.max(0, r.balance ?? 0),
    0,
  );
  const negative = accounts.reduce(
    (n, r) => n - Math.min(0, r.balance ?? 0),
    0,
  );
  const values = trend.map((t) => t.netWorth);
  return (
    <>
      <Metrics
        items={[
          {
            label: "Assets",
            text: money(netWorth === null ? null : positive, currency),
          },
          {
            label: "Debts",
            text: money(netWorth === null ? null : negative, currency),
          },
          { label: "Net worth", text: money(netWorth, currency) },
        ]}
      />
      <section>
        <div className="heading">
          <h2>Net worth through {calendarDate(day, true)}</h2>
        </div>
        <ReportChart
          label="Net worth by period, exact amounts in the following table"
          labels={trendLabels(trend)}
          currency={currency}
          series={[{ name: "Net worth", token: "--blue", points: values }]}
        />
        <details className="rp-details">
          <summary>Net worth by period</summary>
          <table aria-label="Net worth by period">
            <thead>
              <tr>
                <th>Period</th>
                <th>Net worth</th>
              </tr>
            </thead>
            <tbody>
              {trend
                .slice()
                .reverse()
                .map((p) => (
                  <tr key={p.start}>
                    <th scope="row">{range(p)}</th>
                    <td>{money(p.netWorth, currency)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </details>
        {values.some((v) => v === null) && (
          <p className="rp-note">
            Gaps mean at least one account lacks a balance for that date.
          </p>
        )}
      </section>
      <section>
        <div className="heading">
          <h2>Balances</h2>
        </div>
        <div
          className="rp-scroll"
          tabIndex={0}
          role="region"
          aria-label="Account balances"
        >
          <table aria-label="Balances by account">
            <thead>
              <tr>
                <th>Account</th>
                <th>Last observation</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={(a.asset ? "asset:" : "account:") + a.accountId}>
                  <th scope="row">
                    <button
                      className="rp-link"
                      onClick={() =>
                        a.asset
                          ? go("wealth")
                          : go("transactions", {
                              account: a.accountId,
                              end: day,
                              status: "posted",
                            })
                      }
                    >
                      {a.name}
                    </button>
                  </th>
                  <td>
                    {a.date ? calendarDate(a.date, true) : "Unknown"}
                    {a.date && daysBetween(a.date, day) > 30 && (
                      <small>Over 30 days old</small>
                    )}
                  </td>
                  <td>{money(a.balance, currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>Net worth</th>
                <td>{money(netWorth, currency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="rp-note">
          Balances include posted activity since each opening balance, bank
          update or reconciliation. Archived accounts are excluded.
        </p>
      </section>
    </>
  );
}

function Forecast({
  result,
  horizon,
  change,
  missing,
}: {
  result: Result;
  horizon: number;
  change: (n: number) => void;
  missing: boolean;
}) {
  const { data, go } = useBudget();
  const { currency, forecast, cash } = result;
  const { events, days, dailyAverage } = forecast;
  const [hidden, setHidden] = useState<CashLine[]>([]);
  const last = days[days.length - 1];
  const styles: Record<CashLine, Pick<Series, "token" | "dash">> = {
    scheduled: { token: "--blue" },
    budget: { token: "--positive", dash: [8, 4] },
    historical: { token: "--ink", dash: [3, 4] },
  };
  const available = scenarios.filter(
    (k) => k !== "historical" || dailyAverage !== null,
  );
  const visible = available.some((k) => !hidden.includes(k))
    ? available.filter((k) => !hidden.includes(k))
    : available;
  function toggle(key: CashLine) {
    setHidden(
      visible.includes(key)
        ? available.filter((k) => !visible.includes(k) || k === key)
        : hidden.filter((k) => k !== key),
    );
  }
  if (missing)
    return (
      <p className="rp-note">
        Forecasts need a cash balance for every selected account on{" "}
        {calendarDate(days[0].date, true)}. Choose another date or{" "}
        <button className="rp-link" onClick={() => go("accounts")}>
          view accounts
        </button>
        .
      </p>
    );
  return (
    <>
      <Metrics
        items={[
          { label: "Starting cash", text: money(cash, currency) },
          ...scenarios.map((key) => ({
            label: lineName[key],
            text: money(last[key], currency),
          })),
        ]}
      />
      <section>
        <div className="heading">
          <h2>
            Projected cash through{" "}
            <time dateTime={last.date}>{calendarDate(last.date, true)}</time>
          </h2>
          <select
            aria-label="Forecast length"
            value={horizon}
            onChange={(e) => change(Number(e.target.value))}
          >
            {[14, 30, 60, 90, 180, 365].map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
          </select>
        </div>
        <div role="group" aria-label="Show scenarios" className="rp-legend">
          {available.map((k) => (
            <button
              key={k}
              aria-pressed={visible.includes(k)}
              disabled={visible.length === 1 && visible.includes(k)}
              onClick={() => toggle(k)}
            >
              <i
                className={"rp-line-" + k}
                style={{ borderColor: "var(" + styles[k].token + ")" }}
              />
              {lineName[k]}
            </button>
          ))}
        </div>
        <ReportChart
          label="Cash flow forecasts, exact amounts in the daily balances table"
          currency={currency}
          labels={days.map((p) => calendarDate(p.date))}
          series={visible.map((k) => ({
            name: lineName[k],
            ...styles[k],
            points: days.map((p) => p[k]),
          }))}
        />
        <details className="rp-details">
          <summary>Daily balances</summary>
          <p className="rp-explain">
            Below each balance, Scheduled shows the day’s scheduled cash change.
            Budget and Historical show additional estimated spending.
          </p>
          <div
            className="rp-scroll"
            tabIndex={0}
            role="region"
            aria-label="Projected balances"
          >
            <table aria-label="Daily projected cash by scenario">
              <thead>
                <tr>
                  <th>Date</th>
                  {scenarios.map((k) => (
                    <th key={k}>{lineName[k]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {days.map((p, i) => {
                  const changes = dailyChanges(result, i);
                  return (
                    <tr key={p.date}>
                      <th scope="row">{calendarDate(p.date, true)}</th>
                      {scenarios.map((k) => (
                        <td key={k}>
                          {money(p[k], currency)}
                          <small>{money(changes[k], currency)}</small>
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
        <dl className="rp-method">
          <dt>Scheduled</dt>
          <dd>
            Cash on {calendarDate(days[0].date, true)} plus scheduled deposits,
            payments and transfers affecting the selected cash accounts.
          </dd>
          <dt>Budget</dt>
          <dd>
            {data.settings.currency === currency
              ? "Spends the remaining household allowance evenly each period. Scheduled payments and future bill reserves are set aside first."
              : "Matches scheduled cash. The household budget is in " +
                data.settings.currency +
                "."}
          </dd>
          <dt>Historical</dt>
          <dd>
            {dailyAverage === null
              ? "Available once each selected cash account has three complete periods of history."
              : "Subtracts " +
                money(Math.round(dailyAverage), currency) +
                " a day in additional spending, based on the last three periods. Payments matched to scheduled items are excluded."}
          </dd>
        </dl>
      </section>
      <section>
        <div className="heading">
          <h2>Scheduled cash changes</h2>
          <button className="rp-link" onClick={() => go("scheduled")}>
            View schedule
          </button>
        </div>
        {events.length ? (
          <div
            className="rp-scroll"
            tabIndex={0}
            role="region"
            aria-label="Scheduled cash changes"
          >
            <table aria-label="Scheduled deposits and payments">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Date</th>
                  <th>Cash change</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.occurrence}>
                    <th scope="row">{e.name}</th>
                    <td>{calendarDate(e.date, true)}</td>
                    <td>{money(e.amount, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rp-note">
            No scheduled items affect these accounts during the forecast.
          </p>
        )}
      </section>
    </>
  );
}

function ReportFilters({
  filters,
  view,
  update,
}: {
  filters: Filters;
  view: ReportPage;
  update: (next: Filters) => void;
}) {
  const { data, result } = useBudget();
  const analytical = view === "Spending" || view === "Cash flow";
  const currency = filters.currency ?? data.settings.currency;
  const currencies = [
    ...new Set([
      data.settings.currency,
      ...data.accounts.map((a) => a.currency),
    ]),
  ];
  const accounts = data.accounts.filter(
    (a) =>
      a.currency === currency &&
      (analytical || !a.archived) &&
      (view !== "Forecast" || a.kind === "cash"),
  );
  return (
    <div className="rp-filters" role="group" aria-label="Report filters">
      {analytical && (
        <>
          <label>
            From
            <input
              type="date"
              value={filters.start ?? result.period.start}
              onChange={(e) => update({ start: e.target.value || undefined })}
            />
          </label>
          <label>
            Through
            <input
              type="date"
              value={filters.end ?? addDays(result.period.end, -1)}
              onChange={(e) => update({ end: e.target.value || undefined })}
            />
          </label>
        </>
      )}
      {currencies.length > 1 && (
        <label>
          Currency
          <CurrencyPicker
            label="Currency"
            required
            value={currency}
            choices={currencies}
            onChange={(currency) => update({ currency, accountId: undefined })}
          />
        </label>
      )}
      <label>
        Account
        <AccountPicker
          label="Account"
          empty={view === "Forecast" ? "All cash accounts" : "All accounts"}
          accounts={accounts}
          value={filters.accountId ?? ""}
          onChange={(accountId) =>
            update({ accountId: accountId || undefined })
          }
        />
      </label>
      {analytical && (
        <>
          <label>
            Category
            <CategoryPicker
              label="Category"
              empty="All categories"
              categories={data.categories}
              extra={[{ value: "uncategorized", label: "Uncategorized" }]}
              value={filters.categoryId ?? ""}
              onChange={(categoryId) =>
                update({ categoryId: categoryId || undefined })
              }
            />
          </label>
          <label>
            Type
            <select
              value={filters.type ?? ""}
              onChange={(e) =>
                update({
                  type: (e.target.value || undefined) as Filters["type"],
                })
              }
            >
              <option value="">All types</option>
              <option value="income">Income</option>
              <option value="expense">Expense</option>
              <option value="transfer">Transfer</option>
            </select>
          </label>
          <label>
            Payee
            <PayeePicker
              label="Payee"
              empty="Any payee"
              value={filters.payee ?? ""}
              onChange={(payee) => update({ payee })}
            />
          </label>
        </>
      )}
    </div>
  );
}

export function Reports() {
  const { data, result: base, today, day, go } = useBudget();
  const [view, setView] = useState<ReportPage>("Spending");
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<{
    period: string;
    filters: Filters;
  }>({ period: base.period.start, filters: {} });
  const [horizon, setHorizon] = useState(30);
  const analytical = view === "Spending" || view === "Cash flow";
  const date = asOf(base.period, today);
  const filters = useMemo(() => {
    const f = { ...selection.filters };
    if (selection.period !== base.period.start) {
      delete f.start;
      delete f.end;
    }
    return f;
  }, [selection, base.period.start]);
  const active = Object.values(filters).filter(Boolean).length;
  function reset() {
    setSelection({ period: base.period.start, filters: {} });
  }
  function update(patch: Filters) {
    setSelection({
      period: base.period.start,
      filters: { ...filters, ...patch },
    });
  }
  function choose(page: ReportPage) {
    if (page === view) return;
    if (!analytical || page === "Net worth" || page === "Forecast") {
      reset();
      setOpen(false);
    }
    setView(page);
  }
  const computed = useMemo(() => {
    try {
      if (
        !active &&
        date === day &&
        (view !== "Forecast" || base.forecast.days.length === horizon)
      )
        return { result: base };
      return {
        result: calculate(data, date, {
          ...filters,
          horizon: view === "Forecast" ? horizon : 1,
        }),
      };
    } catch (err) {
      return {
        error:
          err instanceof Error
            ? err.message
            : "Check the report dates and filters.",
      };
    }
  }, [data, base, date, day, filters, active, view, horizon]);
  const { result } = computed;
  const report = result?.report;
  const drill: Drill = (rows, categoryId = filters.categoryId) =>
    go("transactions", {
      sourceIds: rows.map((t) => t.id),
      currency: result?.currency,
      principal: Object.fromEntries(
        rows.map((t) => [t.id, principalOnly(data, t.id)]),
      ),
      category: Array.isArray(categoryId)
        ? undefined
        : categoryId === ""
          ? "uncategorized"
          : categoryId,
      categoryIds: Array.isArray(categoryId) ? categoryId : undefined,
      status: "posted",
    });
  const cash =
    result && view === "Forecast"
      ? accountRows(data, result).filter((a) => a.kind === "cash")
      : [];
  const missing =
    view === "Forecast" &&
    (!cash.length || cash.some((a) => a.balance === null));
  function save() {
    if (!result || missing) return;
    const file =
      "phooey-" +
      view.toLowerCase().replace(" ", "-") +
      "-" +
      (analytical ? result.report.start : date) +
      ".csv";
    downloadCSV(file, reportCSV(view, data, result));
  }
  return (
    <div className="reports">
      <div className="rp-toolbar">
        <div role="group" aria-label="Report" className="rp-tabs">
          {pageOptions.map((p) => {
            const Icon = reportIcons[p];
            return (
              <button
                key={p}
                aria-pressed={view === p}
                onClick={() => choose(p)}
              >
                <Icon aria-hidden="true" />
                {p}
              </button>
            );
          })}
        </div>
        <div className="rp-actions">
          <button onClick={() => setOpen(!open)} aria-expanded={open}>
            <SlidersHorizontal aria-hidden="true" />
            Filters{active ? " (" + active + ")" : ""}
          </button>
          <button onClick={save} disabled={!result || missing}>
            <Download aria-hidden="true" />
            Export CSV
          </button>
        </div>
      </div>
      {open && <ReportFilters filters={filters} view={view} update={update} />}
      {active > 0 && (
        <div className="rp-filtered">
          <span aria-live="polite">
            {result && analytical
              ? range({
                  start: result.report.start,
                  end: addDays(result.report.end, 1),
                }) + " · "
              : ""}
            {filters.currency ?? data.settings.currency} · {active}{" "}
            {active === 1 ? "filter" : "filters"} applied
          </span>
          <button className="rp-link" onClick={reset}>
            Clear filters
          </button>
        </div>
      )}
      {!result && (
        <p role="alert" className="rp-note">
          {computed.error}
        </p>
      )}
      {result && report && analytical && (
        <>
          <Metrics
            items={[
              {
                label: "Income",
                text: money(report.income, result.currency),
                click: () =>
                  drill(report.transactions.filter((t) => t.type === "income")),
              },
              {
                label: "Expenses",
                text: money(report.expenses, result.currency),
                click: () =>
                  drill(
                    report.transactions.filter((t) => t.type === "expense"),
                  ),
              },
              {
                label: "Net cash flow",
                text: money(report.net, result.currency),
                click: () =>
                  drill(
                    report.transactions.filter((t) => t.type !== "transfer"),
                  ),
              },
              {
                label: "Savings rate",
                text: rate(report.savingsRate),
                click:
                  report.savingsRate === null
                    ? undefined
                    : () =>
                        drill(
                          report.transactions.filter(
                            (t) => t.type !== "transfer",
                          ),
                        ),
              },
            ]}
          />
          {view === "Spending" ? (
            <Spending
              filters={filters}
              update={update}
              result={result}
              drill={drill}
              compare={!active}
            />
          ) : (
            <Trend result={result} filters={filters} drill={drill} />
          )}
          <div className="rp-ledger">
            <span>
              Income and expenses exclude transfers and pending entries.
            </span>
            <button
              className="rp-link"
              onClick={() => drill(report.transactions)}
            >
              View {report.transactions.length} posted{" "}
              {report.transactions.length === 1
                ? "transaction"
                : "transactions"}
            </button>
          </div>
        </>
      )}
      {result && view === "Net worth" && (
        <NetWorth accountId={filters.accountId} result={result} day={date} />
      )}
      {result && view === "Forecast" && (
        <Forecast
          result={result}
          horizon={horizon}
          change={setHorizon}
          missing={missing}
        />
      )}
    </div>
  );
}
export default Reports;
