import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import { DonutChart, donutSlices } from "../src/client/Insights";
import { Reports } from "../src/client/Reports";
import { reportDates, reportDay } from "../src/client/report-range";
import { Context, type Workspace } from "../src/client/workspace";
import {
  breakdown,
  matchingPurchases,
  reportCSV,
  ribbons,
} from "../src/client/reports-data";
import { toCSV } from "../src/client/format";

const date = "2026-12-13";
function household() {
  const data = initial(date);
  data.accounts = [
    {
      id: "card",
      name: "Everyday",
      date: "2026-12-01",
      currency: "USD",
      balance: 10000,
      kind: "cash",
    },
  ];
  data.categories = [
    { id: "garden", name: "Garden" },
    { id: "house", name: "House" },
    { id: "water", name: "Water" },
  ];
  data.targets = [
    { categoryId: "water", from: "2026-12-01", amount: 2750, rollover: true },
  ];
  data.transactions = [
    {
      id: "a",
      accountId: "card",
      date,
      payee: "Home",
      type: "expense",
      amount: -5020,
      splits: [
        { categoryId: "garden", amount: -4000 },
        { categoryId: "house", amount: -1020 },
      ],
    },
    {
      id: "b",
      accountId: "card",
      date,
      payee: "Home",
      type: "expense",
      amount: 5000,
      categoryId: "garden",
    },
    {
      id: "c",
      accountId: "card",
      date,
      payee: "=foo",
      type: "income",
      amount: 2000,
    },
    {
      id: "d",
      accountId: "card",
      date,
      payee: "Pending",
      type: "expense",
      amount: -9999,
      pending: true,
    },
    {
      id: "e",
      accountId: "card",
      date,
      payee: "Cash",
      type: "transfer",
      amount: -500,
    },
  ];
  return data;
}

describe("Report views", () => {
  it("keeps a full drill-down for a split and includes unused categories in the plan", () => {
    const result = calculate(household(), date);
    expect(breakdown(result, "category", true)).toEqual([
      { name: "House", amount: 1020, available: 0, id: "house" },
      { name: "Garden", amount: -1000, available: 0, id: "garden" },
      { name: "Water", amount: 0, available: 2750, id: "water" },
    ]);
    expect(breakdown(result, "payee", false)).toEqual([
      { name: "Home", amount: 20, available: null, id: "Home" },
    ]);
    expect(
      matchingPurchases(result.report, "category", "house").map((t) => t.id),
    ).toEqual(["a"]);
    expect(
      matchingPurchases(result.report, "payee", "Home").map((t) => t.id),
    ).toEqual(["a", "b"]);
  });
  it("shows nested limits without counting child purchases twice", () => {
    const data = household();
    data.categories[1].parentId = "water";
    data.targets[0].limits = [{ categoryId: "house", amount: 1500 }];
    const result = calculate(data, date);
    const rows = breakdown(result, "category", true);
    expect(rows).toContainEqual({
      name: "Water › House",
      amount: 1020,
      available: 1500,
      id: "house",
    });
    expect(rows).toContainEqual({
      name: "Water",
      amount: 0,
      available: 2750,
      id: "water",
    });
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(
      result.report.expenses,
    );
    expect(result.planned).toMatchObject({
      target: 2750,
      spent: 1020,
      remaining: 1730,
    });
    const workspace = { data, day: date, today: date, result } as Workspace;
    const html = renderToStaticMarkup(
      <Context.Provider value={workspace}>
        <Reports />
      </Context.Provider>,
    );
    expect(html).toContain("Within Water");
    expect(html).toMatch(/Within Water.*\$15\.00.*\$4\.80/);
    expect(html).toMatch(/<tfoot>.*\$27\.50.*\$17\.30/);
  });
  it("balances ribbons with refunds and cash surplus", () => {
    const { incoming, outgoing, total } = ribbons(
      calculate(household(), date).report,
    );
    expect(incoming.map((r) => [r.kind, r.amount])).toEqual([
      ["income", 2000],
      ["refund", 1000],
    ]);
    expect(outgoing.map((r) => [r.kind, r.amount])).toEqual([
      ["expense", 1020],
      ["surplus", 1980],
    ]);
    expect(total).toEqual(3000);
    for (const side of [incoming, outgoing]) {
      expect(side.reduce((n, row) => n + row.width, 0)).toBeCloseTo(120);
      expect(side[1].center - side[0].center).toBeGreaterThanOrEqual(48);
    }
  });
  it("preserves all category IDs, even for small ribbons or a shortfall", () => {
    const data = household();
    data.transactions = Array.from({ length: 12 }, (_, i) => ({
      ...data.transactions[1],
      id: String(i),
      categoryId: "c" + i,
      amount: -i - 1,
    }));
    const { incoming, outgoing, total } = ribbons(calculate(data, date).report);
    expect(incoming[0].kind).toEqual("shortfall");
    expect(outgoing).toHaveLength(7);
    expect(outgoing.at(-1)?.amount).toBe(21);
    expect(outgoing.flatMap((r) => r.ids).sort()).toEqual(
      data.transactions.map((t) => t.categoryId).sort(),
    );
    expect(outgoing.reduce((n, row) => n + row.amount, 0)).toEqual(total);
  });
  it("exports only matching allocations, signed values, and safely escapes spreadsheet input", () => {
    const data = household();
    const subset = calculate(data, date, { categoryId: "house" });
    expect(reportCSV("Spending", data, subset).slice(1)).toEqual([
      [date, "Everyday", "Home", "House", "expense", "USD", -10.2],
    ]);
    const all = toCSV(reportCSV("Spending", data, calculate(data, date)));
    expect(all).toContain('"\'=foo"');
    expect(all).toContain('"-10.2"');
    expect(all).not.toContain("Pending");
  });
  it("exports period boundaries inclusively, leaving unknown net worth and historical daily balances blank", () => {
    const data = household();
    const result = calculate(data, date, { horizon: 14 });
    expect(reportCSV("Cash flow", data, result).at(-1)).toEqual([
      "2026-12-01",
      "2026-12-31",
      "USD",
      20,
      0.2,
      19.8,
      99,
    ]);
    const balances = reportCSV("Net worth", data, result);
    expect(balances.at(-2)?.slice(-2)).toEqual(["", ""]);
    expect(balances.at(-1)?.slice(-2)).toEqual([114.8, 114.8]);
    const rows = reportCSV("Forecast", data, result);
    expect(rows).toHaveLength(15);
    // The $27.50 plan and $10 net refund leave $37.50 across 19 days.
    expect(rows[1]).toEqual([date, "USD", 114.8, 112.82, "", 0, -1.98, ""]);
  });
  it("separates scheduled cash and the two spending estimates in daily exports", () => {
    const data = household();
    data.accounts[0].date = "2026-08-01";
    data.bills.push({
      id: "rent",
      name: "Rent",
      accountId: "card",
      due: "2026-12-14",
      amount: -1020,
      mode: "scheduled",
      from: date,
    });
    const result = calculate(data, date, { horizon: 2 });
    const rows = reportCSV("Forecast", data, result);
    expect(rows[2].slice(5)).toEqual([-10.2, -1.98, 0]);
  });
  it("renders the chart as labelled buttons and an equivalent money flow table", () => {
    const data = household();
    const workspace = {
      data,
      day: date,
      today: date,
      result: calculate(data, date),
    } as Workspace;
    const html = renderToStaticMarkup(
      <Context.Provider value={workspace}>
        <Reports />
      </Context.Provider>,
    );
    expect(html).toContain(
      'aria-label="Money entering and leaving the budget"',
    );
    expect(html).toContain('aria-label="Spending by category"');
    expect(html).toContain('aria-label="House $10.20, view purchases"');
    expect(html).toContain("Garden refund");
  });
});

describe("Spending donut", () => {
  it("scales arcs to positive spending and keeps refunds in the center total", () => {
    const result = calculate(household(), date);
    const slices = donutSlices(
      result.report.categories.map((r) => ({ ...r, color: "#2056d9" })),
    );
    expect(slices).toEqual([
      {
        id: "house",
        name: "House",
        amount: 1020,
        color: "#2056d9",
        start: 0,
        portion: 1,
      },
    ]);
    const chart = (active?: string) =>
      renderToStaticMarkup(
        <DonutChart
          result={result}
          group="category"
          drill={() => {}}
          slices={slices}
          active={active}
          highlight={() => {}}
        />,
      );
    expect(chart()).toContain("Net spending");
    expect(chart()).toContain("$0.20");
    expect(chart("house")).toContain("100.0%");
    expect(chart("house")).toContain("$10.20");
  });
  it("keeps segments in breakdown order and handles no positive spending", () => {
    const row = { id: "a", name: "A", color: "#2056d9", amount: 75 };
    expect(
      donutSlices([
        { ...row, amount: 0 },
        { ...row, amount: -10 },
      ]),
    ).toEqual([]);
    expect(
      donutSlices([row, { ...row, id: "b", amount: 25 }]).map((s) => [
        s.start,
        s.portion,
      ]),
    ).toEqual([
      [0, 0.75],
      [0.75, 0.25],
    ]);
  });
});

describe("Report date ranges", () => {
  it.each([
    ["2028-02-03", "month", "2028-02-01", "2028-02-29"],
    ["2028-03-01", "lastMonth", "2028-02-01", "2028-02-29"],
    ["2027-01-08", "lastMonth", "2026-12-01", "2026-12-31"],
    ["2026-03-31", "quarter", "2026-01-01", "2026-03-31"],
    ["2026-04-01", "quarter", "2026-04-01", "2026-06-30"],
    ["2026-12-30", "year", "2026-01-01", "2026-12-31"],
  ] as const)("uses the household day %s for %s", (day, preset, start, end) => {
    expect(reportDates(day, preset)).toEqual({ start, end });
  });

  it("keeps the observation day inside the selected dates", () => {
    const custom = { start: "2026-12-12", end: "2026-12-14" };
    expect(reportDates(date, custom)).toEqual(custom);
    expect(reportDay(date, custom)).toBe(date);
    expect(reportDay("2026-12-01", custom)).toBe(custom.start);
    expect(reportDay("2027-01-01", custom)).toBe(custom.end);
  });

  it("includes the first and last months of This year in totals, chart and CSV", () => {
    const data = household();
    data.transactions.push({
      ...data.transactions[2],
      id: "january",
      date: "2026-01-01",
    });
    const result = calculate(data, date, reportDates(date, "year"));
    expect(result.report.income).toBe(4000);
    expect(result.trend).toHaveLength(12);
    expect(result.trend.reduce((sum, p) => sum + p.income, 0)).toBe(
      result.report.income,
    );
    const csv = reportCSV("Cash flow", data, result);
    expect(csv[1].slice(0, 4)).toEqual(["2026-01-01", "2026-01-31", "USD", 20]);
    expect(csv.at(-1)?.slice(0, 4)).toEqual([
      "2026-12-01",
      "2026-12-31",
      "USD",
      20,
    ]);
    expect(calculate(data, date).trend).toHaveLength(6);
  });

  it("keeps a calendar month independent of weekly budget periods", () => {
    const data = household();
    data.settings.schedule = {
      unit: "week",
      interval: 1,
      anchor: "2026-12-07",
    };
    const result = calculate(data, date, reportDates(date, "month"));
    expect(result.trend[0].start).toBe("2026-12-01");
    expect(result.trend.at(-1)?.end).toBe("2027-01-01");
    expect(result.report.expenses).toBe(20);
  });
});
