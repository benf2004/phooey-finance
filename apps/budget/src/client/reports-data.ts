import type { Data, Result } from "../model";
import { allocations } from "../engine-reports";
import { addDays } from "../engine-calendar";
import { moneyFlow } from "./flow";

export type ReportPage = "Spending" | "Cash flow" | "Net worth" | "Forecast";
export type SpendingGroup = "category" | "payee";
export type CashLine = "scheduled" | "budget" | "historical";

export function matchingPurchases(
  report: Result["report"],
  group: SpendingGroup,
  id: string,
) {
  return report.transactions.filter(
    (t) =>
      t.type === "expense" &&
      (group === "payee"
        ? t.payee === id
        : allocations(t).some((s) => s.categoryId === id)),
  );
}

// Keep plan amounts separate from the spending breakdown. Parent and child
// limits can both appear here, but purchases and totals must only count once.
export function reportLimits(result: Result) {
  const limits = new Map<
    string,
    Pick<
      Result["rows"][number],
      "name" | "target" | "carry" | "remaining" | "available"
    > & { parent?: string }
  >();
  for (const row of result.rows) {
    // A shared limit has no single category to display it on.
    if (!row.budgetId || row.reportCategory === null) continue;
    limits.set(row.reportCategory ?? row.categoryId, row);
    for (const limit of row.limits ?? []) {
      limits.set(limit.categoryId, {
        name: limit.name,
        target: limit.amount,
        carry: limit.carry,
        available: limit.amount + limit.carry,
        remaining: limit.remaining,
        parent: row.name,
      });
    }
  }
  return limits;
}

export function breakdown(
  result: Result,
  group: SpendingGroup,
  showPlan: boolean,
  limits = showPlan ? reportLimits(result) : undefined,
) {
  if (group === "payee")
    return result.report.payees.map((item) => ({ ...item, available: null }));
  const byCategory = new Map(
    result.report.categories.map((item) => [item.id, item]),
  );
  const available = new Map<string, number>();
  if (showPlan && limits) {
    function include(id: string, row: { name: string; available: number }) {
      if (!byCategory.has(id))
        byCategory.set(id, { id, name: row.name, amount: 0 });
      available.set(id, row.available);
    }
    // A bill can have an allowance even without a category limit.
    for (const row of result.rows)
      if (!row.budgetId && row.available) include(row.categoryId, row);
    for (const [id, row] of limits) include(id, row);
  }
  return [...byCategory.values()].map((item) => ({
    ...item,
    available: showPlan ? (available.get(item.id) ?? 0) : null,
  }));
}

// The chart shows ribbons at a common scale. The largest categories keep
// individual labels, with a reconciled total for the rest in the final row.
type Segment = ReturnType<typeof moneyFlow>["incoming"][number];
export type Ribbon = Segment & {
  width: number;
  center: number;
  hub: number;
  ids: string[];
};
function compact(items: Segment[]) {
  const categories = items.filter((item) => item.categoryId !== undefined);
  if (categories.length <= 7)
    return items.map((item) => ({
      ...item,
      ids: item.categoryId === undefined ? [] : [item.categoryId],
    }));
  const largest = [...categories].sort((a, b) => b.amount - a.amount);
  const rest = largest.slice(6);
  return [
    ...items
      .filter((item) => item.categoryId === undefined)
      .map((item) => ({ ...item, ids: [] as string[] })),
    ...largest
      .slice(0, 6)
      .map((item) => ({ ...item, ids: [item.categoryId!] })),
    {
      kind: rest[0].kind,
      label: rest[0].kind === "refund" ? "Other refunds" : "Other spending",
      amount: rest.reduce((sum, item) => sum + item.amount, 0),
      ids: rest.map((item) => item.categoryId!),
    },
  ];
}

export function ribbons(report: Result["report"]) {
  const { incoming, outgoing, total } = moneyFlow(report);
  const left = compact(incoming),
    right = compact(outgoing);
  const thickness = 120;
  const height = thickness + Math.max(left.length, right.length, 2) * 48;
  function layout(items: ReturnType<typeof compact>): Ribbon[] {
    let used = 0;
    return items.map((item, i) => {
      const width = (item.amount * thickness) / total;
      const midpoint = used + width / 2;
      used += width;
      return {
        ...item,
        width,
        center: midpoint + ((height - thickness) * (i + 0.5)) / items.length,
        hub: midpoint + (height - thickness) / 2,
      };
    });
  }
  return { height, total, incoming: layout(left), outgoing: layout(right) };
}

// Calculate each day's additional spending from consecutive projected
// balances. This preserves the exact cents assigned to that day by the engine.
export function dailyChanges(result: Result, i: number) {
  const today = result.forecast.days[i];
  const last = result.forecast.days[i - 1];
  const scheduled = today.scheduled - (last?.scheduled ?? result.cash);
  return {
    scheduled,
    budget: today.budget - (last?.budget ?? result.cash) - scheduled,
    historical:
      today.historical === null
        ? null
        : today.historical - (last?.historical ?? result.cash) - scheduled,
  };
}

import { currencyDigits } from "../currency";
type CsvRow = (string | number)[];
export function reportCSV(
  view: ReportPage,
  data: Data,
  result: Result,
): CsvRow[] {
  const { report, trend, currency, forecast } = result;
  const amount = (cents: number | null) =>
    cents === null ? "" : cents / 10 ** currencyDigits(currency);
  if (view === "Cash flow")
    return [
      [
        "Start",
        "End",
        "Currency",
        "Income",
        "Expenses",
        "Net cash flow",
        "Savings rate (%)",
      ],
      ...trend.map((t) => [
        t.start,
        addDays(t.end, -1),
        currency,
        amount(t.income),
        amount(t.expenses),
        amount(t.net),
        t.savingsRate ?? "",
      ]),
    ];
  if (view === "Net worth")
    return [
      ["Start", "End", "Currency", "Net worth", "Cash balance"],
      ...trend.map((t) => [
        t.start,
        addDays(t.end, -1),
        currency,
        amount(t.netWorth),
        amount(t.cash),
      ]),
    ];
  if (view === "Forecast")
    return [
      [
        "Date",
        "Currency",
        "Scheduled",
        "Budget",
        "Historical",
        "Scheduled change",
        "Budget change beyond schedule",
        "Historical change beyond schedule",
      ],
      ...forecast.days.map((t, i) => {
        const changes = dailyChanges(result, i);
        return [
          t.date,
          currency,
          amount(t.scheduled),
          amount(t.budget),
          amount(t.historical),
          amount(changes.scheduled),
          amount(changes.budget),
          amount(changes.historical),
        ];
      }),
    ];
  // Export the same filtered allocations used by the report. Transfers are
  // explicitly labeled and never included in the spending and income sums.
  const categories = new Map(data.categories.map((c) => [c.id, c.name]));
  const names = new Map(data.accounts.map((a) => [a.id, a.name]));
  return [
    [
      "Date",
      "Account",
      "Payee",
      "Category",
      "Type",
      "Currency",
      "Signed amount",
    ],
    ...report.transactions.flatMap((t) =>
      allocations(t).map((s) => [
        t.date,
        names.get(t.accountId) ?? "",
        t.payee,
        categories.get(s.categoryId) ?? "",
        t.type,
        currency,
        amount(s.amount),
      ]),
    ),
  ];
}
