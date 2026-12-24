import { useState } from "react";
import { useBudget } from "./workspace";
import { money, downloadCSV, describeError } from "./format";
import { inputFor } from "../currency";
import { matchingPurchases, type SpendingGroup } from "./reports-data";
import type { Data, Filters, Result, Transaction } from "../model";
import { calculate, addDays, daysBetween } from "../engine";
import { allocations } from "../engine-reports";
import { pathAt } from "../planning";
import type { View } from "../wealth";
import { Dialog } from "./shared";
type Drill = (rows: Transaction[], categoryId?: string | string[]) => void;
export type DonutSlice = {
  id: string;
  name: string;
  amount: number;
  color: string;
  start: number;
  portion: number;
};
export function donutSlices(
  rows: Pick<DonutSlice, "id" | "amount" | "name" | "color">[],
) {
  const positive = rows.reduce((sum, r) => sum + Math.max(0, r.amount), 0);
  let spent = 0;
  return rows
    .filter((row) => row.amount > 0)
    .map((row) => {
      const start = spent / positive;
      spent += row.amount;
      return { ...row, start, portion: row.amount / positive };
    });
}
export function DonutChart({
  result,
  group,
  drill,
  slices,
  active,
  highlight,
}: {
  result: Result;
  group: SpendingGroup;
  drill: Drill;
  slices: DonutSlice[];
  active?: string;
  highlight: (id?: string) => void;
}) {
  if (!slices.length)
    return <p className="rp-note">No positive spending in this period.</p>;
  const current = slices.find((s) => s.id === active);
  const amount = money(
    current?.amount ?? result.report.expenses,
    result.currency,
  );
  const refunds =
    slices.reduce((sum, s) => sum + s.amount, 0) !== result.report.expenses;
  return (
    <>
      <div className="donut-chart">
        <svg
          viewBox="-105 -105 210 210"
          role="img"
          aria-label={"Positive spending by " + group}
        >
          {slices.map((slice) => {
            const gap =
              slices.length === 1 ? 0 : Math.min(0.003, slice.portion / 6);
            const length = slice.portion - gap;
            return (
              <circle
                key={slice.id}
                r="80"
                fill="none"
                stroke={slice.color}
                strokeWidth="33"
                pathLength="1"
                strokeDasharray={length + " " + (1 - length)}
                strokeDashoffset={-slice.start - gap / 2}
                transform="rotate(-90)"
                className={
                  current
                    ? current.id === slice.id
                      ? "highlight"
                      : "dim"
                    : undefined
                }
                onPointerEnter={() => highlight(slice.id)}
                onPointerLeave={() => highlight()}
                onClick={() =>
                  drill(
                    matchingPurchases(result.report, group, slice.id),
                    group === "category" ? slice.id : undefined,
                  )
                }
              >
                <title>
                  {[
                    slice.name,
                    money(slice.amount, result.currency),
                    (slice.portion * 100).toFixed(1) + "%",
                  ].join(" · ")}
                </title>
              </circle>
            );
          })}
        </svg>
        <div className="donut-total">
          <span>{current?.name ?? "Net spending"}</span>
          <strong style={{ fontSize: Math.min(9, 83 / amount.length) + "cqi" }}>
            {amount}
          </strong>
          {current && <span>{(100 * current.portion).toFixed(1)}%</span>}
        </div>
      </div>
      {refunds && (
        <small className="donut-refunds">
          Shares exclude net refunds. The total includes them.
        </small>
      )}
    </>
  );
}
export function pivot(
  data: Data,
  result: Result,
  row: View["dimension"],
  column: View["column"],
) {
  type Cell = {
    amount: number;
    transactions: Set<Transaction>;
    categories: Set<string>;
  };
  const grid = new Map<string, Map<string, Cell>>(),
    columns = new Set<string>();
  for (const t of result.report.transactions) {
    if (t.type !== "expense") continue;
    for (const part of allocations(t)) {
      const fields = {
        category: part.categoryId
          ? pathAt(data.categories, part.categoryId, t.date)
          : "Uncategorized",
        account:
          data.accounts.find((a) => a.id === t.accountId)?.name ?? "Unknown",
        payee: t.payee,
        month: t.date.slice(0, 7),
        type: t.type,
      };
      const name = fields[row],
        col = fields[column];
      columns.add(col);
      if (!grid.has(name)) grid.set(name, new Map());
      const line = grid.get(name)!;
      if (!line.has(col))
        line.set(col, {
          amount: 0,
          transactions: new Set(),
          categories: new Set(),
        });
      const cell = line.get(col)!;
      cell.amount -= part.amount;
      cell.transactions.add(t);
      cell.categories.add(part.categoryId);
    }
  }
  return { grid, columns: [...columns].sort() };
}
function percentChange(a: number, b: number) {
  return !b
    ? a
      ? "New"
      : "—"
    : (((a - b) / Math.abs(b)) * 100).toFixed(1) + "%";
}
const dimensions = ["category", "account", "payee", "month"] as const;
export function Pivot({
  result,
  filters,
  drill,
  update,
}: {
  result: Result;
  filters: Filters;
  drill: Drill;
  update: (patch: Filters) => void;
}) {
  const { data, save, open, close, edit, notice } = useBudget(),
    r = result.report,
    c = result.currency;
  const [row, rows] = useState<View["dimension"]>("category"),
    [column, cols] = useState<View["column"]>("month"),
    [heat, toggle] = useState(true);
  const { grid, columns } = pivot(data, result, row, column);
  const days = daysBetween(r.start, r.end) + 1;
  const prior = calculate(data, addDays(r.start, -1), {
    ...filters,
    start: addDays(r.start, -days),
    end: addDays(r.start, -1),
    currency: c,
    horizon: 1,
  });
  const baseline = pivot(data, prior, row, column).grid;
  const total = (values: Map<string, { amount: number }>) =>
    [...values.values()].reduce((s, v) => s + v.amount, 0);
  const peak = Math.max(
    1,
    ...[...grid.values()].map((v) =>
      Math.max(...[...v.values()].map((i) => Math.abs(i.amount))),
    ),
  );
  function saveView() {
    let name = "";
    open(
      <Dialog
        title="Save spending pivot"
        close={close}
        onSave={() =>
          save({
            kind: "view",
            value: {
              id: crypto.randomUUID(),
              name,
              dimension: row,
              column,
              currency: c,
              heatmap: heat,
              categoryId: filters.categoryId,
              accountId: filters.accountId,
            },
          })
        }
      >
        <label>
          Name
          <input
            required
            data-focus
            onChange={(e) => (name = e.target.value)}
          />
        </label>
        <p>Share this layout, account and category with your household.</p>
      </Dialog>,
    );
  }
  return (
    <div className="stack">
      <div className="row">
        <label>
          Rows
          <select
            value={row}
            onChange={(e) => rows(e.target.value as View["dimension"])}
          >
            {dimensions.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label>
          Columns
          <select
            value={column}
            onChange={(e) => cols(e.target.value as View["column"])}
          >
            {dimensions.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={heat}
            onChange={(e) => toggle(e.target.checked)}
          />
          Heatmap
        </label>
        {edit && (
          <button className="secondary" onClick={saveView}>
            Save view
          </button>
        )}
        <button
          onClick={() =>
            downloadCSV("spending-pivot.csv", [
              [row, ...columns, "Total " + c],
              ...[...grid].map(([k, v]) => [
                k,
                ...columns.map((col) => inputFor(v.get(col)?.amount ?? 0, c)),
                inputFor(total(v), c),
              ]),
            ])
          }
        >
          Export pivot
        </button>
      </div>
      <div className="row">
        {data.views?.map((v) => (
          <span key={v.id}>
            <button
              onClick={() => {
                rows(v.dimension);
                cols(v.column);
                toggle(v.heatmap);
                update({
                  currency: v.currency,
                  accountId: v.accountId,
                  categoryId: v.categoryId,
                });
              }}
            >
              {v.name}
            </button>
            {edit && (
              <button
                aria-label={"Remove " + v.name}
                onClick={() =>
                  save({
                    kind: "removeValue",
                    collection: "views",
                    id: v.id,
                  }).catch((e) => notice(describeError(e)))
                }
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      <div className="rp-scroll">
        <table>
          <thead>
            <tr>
              <th>{row}</th>
              {columns.map((k) => (
                <th key={k}>{k}</th>
              ))}
              <th>Total</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {[...new Set([...grid.keys(), ...baseline.keys()])].map((k) => {
              const v = grid.get(k) ?? new Map();
              return (
                <tr key={k}>
                  <td>{k}</td>
                  {columns.map((col) => {
                    const cell = v.get(col);
                    return (
                      <td
                        key={col}
                        style={
                          heat && cell
                            ? {
                                background:
                                  "rgb(32 86 217 / " +
                                  (Math.abs(cell.amount) / peak) * 0.19 +
                                  ")",
                              }
                            : {}
                        }
                      >
                        {cell ? (
                          <button
                            onClick={() =>
                              drill(
                                [...cell.transactions],
                                [...cell.categories],
                              )
                            }
                          >
                            {money(cell.amount, c)}
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                    );
                  })}
                  <td>{money(total(v), c)}</td>
                  <td>
                    {percentChange(
                      total(v),
                      total(baseline.get(k) ?? new Map()),
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <small>
        Change vs. the previous {days} days. “New” means the previous total was
        zero.
      </small>
    </div>
  );
}
export function Watch({ result }: { result: Result }) {
  const { household, session, data } = useBudget();
  const key = "budget-watch:" + household.id + ":" + session.userId;
  const [prefs, change] = useState<Record<string, string>>(() =>
    JSON.parse(localStorage.getItem(key) ?? "{}"),
  );
  const save = (k: string, v: string) => {
    const next = { ...prefs, [k]: v };
    change(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  const r = result.report;
  const spent = (k: string) =>
    r.categories.find((c) => c.id === prefs[k])?.amount ?? 0;
  const income = prefs.income
    ? r.transactions
        .filter((t) => t.type === "income")
        .flatMap(allocations)
        .filter((s) => s.categoryId === prefs.income)
        .reduce((s, item) => s + item.amount, 0)
    : r.income;
  const percentage = (value: number) =>
    income > 0 ? ((value / income) * 100).toFixed(1) + "%" : "—";
  return (
    <div className="stack">
      <div className="pair">
        {["income", "tax", "savings", "watch"].map((k) => (
          <label key={k}>
            {k[0].toUpperCase() + k.slice(1)} category
            <select
              value={prefs[k] ?? ""}
              onChange={(e) => save(k, e.target.value)}
            >
              <option value="">
                {k === "income" ? "All income" : "Select"}
              </option>
              {data.categories.map((c) => (
                <option value={c.id} key={c.id}>
                  {pathAt(data.categories, c.id)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="pref-line">
        <span>Average tax rate</span>
        <strong>{prefs.tax ? percentage(spent("tax")) : "—"}</strong>
      </div>
      <div className="pref-line">
        <span>Savings rate</span>
        <strong>
          {percentage(prefs.savings ? spent("savings") : income - r.expenses)}
        </strong>
      </div>
      {prefs.watch && (
        <div className="pref-line">
          <span>{pathAt(data.categories, prefs.watch)}</span>
          <strong>{money(spent("watch"), result.currency)}</strong>
        </div>
      )}
    </div>
  );
}
