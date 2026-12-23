import { useEffect, useMemo, useRef } from "react";
import {
  Chart,
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
} from "chart.js";
import { ChartLine, ChartColumn, Table2 } from "lucide-react";
import {
  flowNames,
  dateSpan,
  type Flow,
  type Selection,
} from "../report-selection";
import { formatMoney } from "../../shared/money";

Chart.register(
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
);
type Totals = {
  income: number;
  expenses: number;
  hasIncome?: boolean;
  hasExpenses?: boolean;
};
type ChartPeriod = Totals & { label: string; from: string; to: string };
export type FlowView = "Line" | "Bars" | "Table";
export type FlowPeriod = "Monthly" | "Quarterly";

export function flowDetails(
  months: Record<string, Totals>,
  from: string,
  to: string,
  period: FlowPeriod,
) {
  const grouped = new Map<string, ChartPeriod>();
  const entries = { ...months };
  const start = new Date(from.slice(0, 7) + "-01T00:00:00Z");
  const end = new Date(to.slice(0, 7) + "-01T00:00:00Z");
  if (end.getUTCFullYear() - start.getUTCFullYear() <= 20) {
    for (let d = start; d <= end; d.setUTCMonth(d.getUTCMonth() + 1))
      entries[d.toISOString().slice(0, 7)] ??= { income: 0, expenses: 0 };
  }
  for (const [month, value] of Object.entries(entries).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const date = new Date(month + "-01T00:00:00Z");
    const label =
      period === "Quarterly"
        ? `Q${Math.ceil((date.getUTCMonth() + 1) / 3)} ${date.getUTCFullYear()}`
        : date.toLocaleDateString("en-US", {
            month: "short",
            year: "2-digit",
            timeZone: "UTC",
          });
    const size = period === "Quarterly" ? 3 : 1;
    const bounds = dateSpan(
      date.getUTCFullYear(),
      Math.floor(date.getUTCMonth() / size) * size + 1,
      size,
    );
    const row: ChartPeriod = grouped.get(label) ?? {
      label,
      income: 0,
      expenses: 0,
      from: bounds.from < from ? from : bounds.from,
      to: bounds.to > to ? to : bounds.to,
    };
    row.hasIncome ||= value.hasIncome || value.income !== 0;
    row.hasExpenses ||= value.hasExpenses || value.expenses !== 0;
    row.income += value.income;
    row.expenses += value.expenses;
    grouped.set(label, row);
  }
  return Array.from(grouped.values());
}

export function flowRows(...args: Parameters<typeof flowDetails>) {
  return flowDetails(...args).map(({ label, income, expenses }) => ({
    label,
    income,
    expenses,
  }));
}

function supports(row: ChartPeriod, flow: Flow) {
  return flow === "income"
    ? row.hasIncome
    : flow === "expense"
      ? row.hasExpenses
      : row.hasIncome || row.hasExpenses;
}

export function CashFlowChart({
  months,
  from,
  to,
  currency,
  period,
  view,
  theme,
  select,
}: {
  months: Record<string, Totals>;
  from: string;
  to: string;
  currency: string;
  period: FlowPeriod;
  view: FlowView;
  theme: string;
  select: (selection: Selection) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rows = useMemo(
    () => flowDetails(months, from, to, period),
    [months, from, to, period],
  );
  function show(row: ChartPeriod, flow: Flow) {
    if (!supports(row, flow)) return;
    select({
      title: row.label + " · " + flowNames[flow],
      currency,
      flow,
      from: row.from,
      to: row.to,
    });
  }
  const onSelect = useRef(show);
  useEffect(() => {
    onSelect.current = show;
  });
  useEffect(() => {
    if (!ref.current || view === "Table") return;
    const colors = getComputedStyle(ref.current);
    const color = (name: string) => colors.getPropertyValue(name).trim();
    const chart = new Chart(ref.current, {
      type: view === "Line" ? "line" : "bar",
      data: {
        labels: rows.map((r) => r.label),
        datasets: (["income", "expenses"] as const).map((key) => ({
          label: key === "income" ? "Income" : "Expenses",
          data: rows.map((r) => r[key] / 100),
          borderColor: color("--flow-" + key),
          backgroundColor: color("--flow-" + key),
          pointBackgroundColor: color("--surface"),
          pointRadius: rows.length > 24 ? 0 : 3,
          pointHoverRadius: 5,
          borderWidth: view === "Line" ? 2.5 : 0,
          maxBarThickness: 40,
          borderRadius: 5,
          tension: 0.2,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        onClick(event, elements, chart) {
          const index = elements[0]?.index;
          if (index === undefined) return;
          const hit =
            event.native &&
            chart.getElementsAtEventForMode(
              event.native,
              "nearest",
              { intersect: true },
              false,
            )[0];
          ref.current?.focus({ preventScroll: true });
          onSelect.current(
            rows[index],
            hit ? (hit.datasetIndex === 0 ? "income" : "expense") : "net",
          );
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#4b2948",
            padding: 12,
            callbacks: {
              label: (c) =>
                c.dataset.label +
                "  " +
                formatMoney(Math.round(Number(c.raw) * 100), currency),
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: color("--muted"),
              maxRotation: 0,
              maxTicksLimit: 12,
            },
          },
          y: {
            beginAtZero: true,
            border: { display: false },
            grid: { color: color("--line") },
            ticks: {
              color: color("--muted"),
              maxTicksLimit: 7,
              callback: (n) =>
                new Intl.NumberFormat("en-US", {
                  style: "currency",
                  currency,
                  notation: "compact",
                  maximumFractionDigits: 1,
                }).format(Number(n)),
            },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [rows, currency, view, theme]);
  if (view === "Table")
    return (
      <div className="flow-table">
        <table>
          <caption className="sr-only">
            Cash flow by period in {currency}
          </caption>
          <thead>
            <tr>
              <th>Period</th>
              <th>Income</th>
              <th>Expenses</th>
              <th>Net</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                {(["income", "expense", "net"] as const).map((flow) => {
                  const amount = formatMoney(
                    flow === "income"
                      ? r.income
                      : flow === "expense"
                        ? r.expenses
                        : r.income - r.expenses,
                    currency,
                  );
                  return (
                    <td key={flow}>
                      {supports(r, flow) ? (
                        <button
                          className="amount-link"
                          aria-label={
                            r.label + " " + flowNames[flow] + " " + amount
                          }
                          onClick={() => show(r, flow)}
                        >
                          {amount}
                        </button>
                      ) : (
                        amount
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <>
      <div className="flow-canvas">
        <canvas
          ref={ref}
          role="img"
          tabIndex={-1}
          aria-label={
            period +
            " income and expenses in " +
            currency +
            ". Select Table for exact figures."
          }
        />
      </div>
      <div className="flow-legend">
        <span>Income</span>
        <span>Expenses</span>
        <select
          aria-label="Show cash flow details by period"
          value=""
          onChange={(e) => {
            if (e.target.value !== "")
              show(rows[Number(e.target.value)], "net");
          }}
        >
          <option value="">View a period</option>
          {rows.map(
            (r, i) =>
              supports(r, "net") && (
                <option key={r.label} value={i}>
                  {r.label}
                </option>
              ),
          )}
        </select>
      </div>
    </>
  );
}

export function CashFlowControls({
  view,
  setView,
  grouping,
  setGrouping,
}: {
  view: FlowView;
  setView: (view: FlowView) => void;
  grouping: FlowPeriod;
  setGrouping: (period: FlowPeriod) => void;
}) {
  return (
    <div className="flow-controls">
      <div role="group" aria-label="Cash flow view" className="flow-switch">
        {(["Line", "Bars", "Table"] as const).map((v) => {
          const Icon = { Line: ChartLine, Bars: ChartColumn, Table: Table2 }[v];
          return (
            <button
              key={v}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              <Icon size={15} />
              {v}
            </button>
          );
        })}
      </div>
      <select
        aria-label="Group cash flow by"
        value={grouping}
        onChange={(e) => setGrouping(e.target.value as FlowPeriod)}
      >
        <option>Monthly</option>
        <option>Quarterly</option>
      </select>
    </div>
  );
}
