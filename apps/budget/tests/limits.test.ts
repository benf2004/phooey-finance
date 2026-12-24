import { describe, expect, it } from "vitest";
import { applyActions } from "../src/actions";
import { backupEnvelope, planRestore } from "../src/backup";
import { registerRows, selectedParts } from "../src/client/format";
import { calculate } from "../src/engine";
import { initial } from "../src/initial";
import type { Data, Transaction } from "../src/model";
import { scheduleConflict } from "../src/planning";
import { type BudgetAction, planQuery, spendingPlan } from "../src/named";

const jan = "2028-01-01",
  feb = "2028-02-01",
  mar = "2028-03-01";
function household() {
  const d = initial(jan);
  d.categories = [
    { id: "food", name: "Food" },
    { id: "dining", name: "Dining out", parentId: "food" },
    { id: "coffee", name: "Coffee", parentId: "dining" },
    { id: "groceries", name: "Groceries", parentId: "food" },
    { id: "travel", name: "Transport" },
  ];
  d.accounts = ["cash", "second"].map((id) => ({
    id,
    name: id,
    currency: "USD",
    kind: "cash",
    date: jan,
    balance: 100000,
  }));
  return d;
}
function purchase(
  id: string,
  amount: number,
  categoryId: string,
  extra: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    categoryId,
    amount: -amount,
    date: feb,
    payee: "Shop",
    accountId: "cash",
    type: "expense",
    ...extra,
  };
}
type LimitAction = Extract<BudgetAction, { kind: "budget" }>;
const dining = { categoryId: "dining", amount: 20000 };
const coffee = { categoryId: "coffee", amount: 3000 };
function limit(
  category: string,
  amount: number,
  extra: Partial<LimitAction["value"]> = {},
): LimitAction {
  return {
    kind: "budget",
    value: {
      id: "limit-" + category,
      name: category,
      categories: [category],
      from: feb,
      amount,
      rollover: false,
      ...extra,
    },
  };
}
function food(extra: Partial<LimitAction["value"]> = {}) {
  return limit("food", 60000, {
    limits: [dining],
    absorb: ["limit-dining"],
    ...extra,
  });
}
function row(d: Data, day = feb) {
  return spendingPlan(d, calculate(d, day, { horizon: 1 })).budgets[0];
}

describe("Flexible subcategory limits", () => {
  it("uses the tightest remaining allowance without reserving money or duplicating the forecast", () => {
    const d = household();
    applyActions(d, [
      limit("food", 60000, { limits: [coffee, dining] }),
      limit("travel", 10000),
    ]);
    d.transactions = [
      purchase("shop", 50000, "groceries"),
      purchase("lunch", 4000, "dining"),
    ];
    const result = calculate(d, feb);
    expect(result.planned).toMatchObject({
      target: 70000,
      spent: 54000,
      remaining: 16000,
    });
    expect(row(d)).toMatchObject({
      remaining: 6000,
      limits: [
        { ...coffee, spent: 0, remaining: 3000 },
        { ...dining, spent: 4000, remaining: 6000 },
      ],
    });
    d.transactions = [
      purchase("meal", 19000, "dining"),
      purchase("drink", 500, "coffee"),
    ];
    expect(row(d).limits).toMatchObject([
      { ...coffee, spent: 500, remaining: 500 },
      { ...dining, spent: 19500, remaining: 500 },
    ]);
    const withLimits = calculate(d, feb);
    delete d.targets[0].limits;
    expect(calculate(d, feb).forecast).toEqual(withLimits.forecast);
  });

  it("does not label an unspent child as overspent when a sibling exhausted the parent", () => {
    const d = household();
    applyActions(d, limit("food", 60000, { limits: [dining, coffee] }));
    d.transactions = [purchase("shop", 65000, "groceries")];
    expect(row(d)).toMatchObject({
      remaining: -5000,
      limits: [{ remaining: 0 }, { remaining: 0 }],
    });
    d.transactions.push(purchase("lunch", 21000, "dining"));
    expect(row(d)).toMatchObject({
      remaining: -26000,
      limits: [{ remaining: -1000 }, { remaining: 0 }],
    });
  });

  it("uses eligible split portions and linked refunds for both levels and their register queries", () => {
    const d = household();
    applyActions(
      d,
      limit("food", 60000, { limits: [dining, coffee], accounts: ["cash"] }),
    );
    d.transactions = [
      purchase("split", 7000, "", {
        splits: [
          { categoryId: "coffee", amount: -2000 },
          { categoryId: "dining", amount: -3000 },
          { categoryId: "travel", amount: -2000 },
        ],
      }),
      purchase("refund", -500, "travel", { refundOf: "split", refundSplit: 0 }),
      purchase("pending", 111, "coffee", { pending: true }),
      purchase("excluded", 222, "coffee", { excluded: true }),
      purchase("other", 333, "coffee", { accountId: "second" }),
    ];
    const result = calculate(d, feb);
    expect(result.planned?.spent).toBe(4500);
    expect(result.outsideSpent).toBe(2333);
    const limits = spendingPlan(d, result).budgets[0].limits!;
    expect(limits).toMatchObject([
      { ...dining, spent: 4500, remaining: 15500 },
      { ...coffee, spent: 1500, remaining: 1500 },
    ]);
    for (const cap of limits) {
      const query = planQuery(d, result, cap);
      expect(cap.transactionIds).toEqual(["split", "refund"]);
      const parts = registerRows(d, query).flatMap((t) =>
        selectedParts(t, query),
      );
      expect(parts.reduce((sum, p) => sum - p.amount, 0)).toBe(cap.spent);
    }
  });

  it.each([
    { spent: 17000, deficit: false, carry: 3000 },
    { spent: 23000, deficit: true, carry: -3000 },
    { spent: 23000, deficit: false, carry: 0 },
  ])(
    "keeps opening carry of $carry once when the new parent does not roll over",
    ({ spent, deficit, carry }) => {
      const d = household();
      applyActions(
        d,
        limit("dining", 20000, { from: jan, rollover: true, deficit }),
      );
      d.transactions = [
        purchase("last", spent, "dining", { date: jan }),
        purchase("now", 17000, "dining"),
      ];
      const before = row(d, jan);
      applyActions(d, food());
      expect(row(d, jan)).toEqual(before);
      expect(row(d)).toMatchObject({
        carry,
        spent: 17000,
        remaining: 43000 + carry,
        limits: [{ ...dining, carry, spent: 17000, remaining: 3000 + carry }],
      });
      expect(calculate(d, feb).planned).toEqual({
        target: 60000,
        carry,
        available: 60000 + carry,
        spent: 17000,
        remaining: 43000 + carry,
      });
      expect(row(d, mar)).toMatchObject({
        carry: 0,
        remaining: 60000,
        limits: [{ carry: 0, remaining: 20000 }],
      });
    },
  );

  it("replays late corrections, carries only the parent forward, and keeps history across backup and restore", () => {
    const d = household();
    applyActions(d, [
      limit("dining", 20000, { from: jan, rollover: true }),
      limit("groceries", 30000, { from: jan, rollover: true, deficit: true }),
    ]);
    d.transactions = [
      purchase("d", 17000, "dining", { date: jan }),
      purchase("g", 32000, "groceries", { date: jan }),
      purchase("c", 500, "coffee"),
    ];
    applyActions(
      d,
      food({
        absorb: ["limit-dining", "limit-groceries"],
        limits: [
          { ...dining, amount: 24000 },
          { categoryId: "groceries", amount: 30000 },
        ],
        rollover: true,
      }),
    );
    const file = JSON.parse(JSON.stringify(backupEnvelope(d)));
    const { next } = planRestore(initial(jan), file, "replace");
    expect(planRestore(next, file, "merge").conflicts).toEqual([]);
    expect(row(next)).toMatchObject({
      carry: 1000,
      remaining: 60500,
      limits: [
        { carry: 3000, remaining: 26500 },
        { carry: -2000, remaining: 28000 },
      ],
    });
    next.transactions[0].amount = -18000;
    expect(row(next)).toMatchObject({
      carry: 0,
      remaining: 59500,
      limits: [{ carry: 2000 }, { carry: -2000 }],
    });
    expect(row(next, mar)).toMatchObject({
      carry: 59500,
      limits: [{ carry: 0 }, { carry: 0 }],
    });
    file.data.plans[0].lines[0].categoryId = "missing";
    expect(() => planRestore(initial(jan), file, "replace")).toThrow();
  });

  it("can add an intermediate parent, then its parent in the same period without losing the original rollover", () => {
    const d = household();
    applyActions(d, limit("coffee", 3000, { from: jan, rollover: true }));
    applyActions(
      d,
      limit("dining", 20000, { limits: [coffee], absorb: ["limit-coffee"] }),
    );
    applyActions(d, food({ limits: [dining, coffee] }));
    expect(row(d)).toMatchObject({
      carry: 3000,
      remaining: 63000,
      limits: [
        { ...dining, carry: 3000, remaining: 23000 },
        { ...coffee, carry: 3000, remaining: 6000 },
      ],
    });
    expect(
      planRestore(initial(jan), backupEnvelope(d), "replace").next.plans,
    ).toHaveLength(1);
  });

  it("keeps cash reserved for a bill separate from the converted spending allowance", () => {
    const d = household();
    d.bills = [
      {
        id: "b",
        name: "Meal plan",
        from: jan,
        due: mar,
        amount: -6000,
        categoryId: "dining",
        accountId: "cash",
        mode: "spread",
      },
    ];
    applyActions(d, limit("dining", 20000, { from: jan, rollover: true }));
    d.transactions = [purchase("jan", 17000, "dining", { date: jan })];
    applyActions(d, food());
    expect(row(d)).toMatchObject({
      target: 62000,
      carry: 5000,
      reserved: 4000,
      limits: [{ ...dining, carry: 3000, remaining: 23000 }],
    });
    applyActions(
      d,
      limit("food", 55000, { limits: [{ ...dining, amount: 21000 }] }),
    );
    expect(row(d)).toMatchObject({
      carry: 5000,
      reserved: 4000,
      limits: [{ carry: 3000, remaining: 24000 }],
    });
    expect(row(d, mar)).toMatchObject({ carry: 4000, limits: [{ carry: 0 }] });
  });

  it("rejects a dated move away from the parent, conflicting envelopes and splits that would erase a cap", () => {
    const d = household();
    applyActions(d, limit("food", 60000, { limits: [dining] }));
    expect(() =>
      applyActions(d, {
        kind: "category",
        effective: mar,
        value: { id: "dining", name: "Dining out", parentId: "travel" },
      }),
    ).toThrow(/subcategory/);
    expect(() =>
      applyActions(d, {
        kind: "plan",
        value: {
          type: "split",
          id: "change",
          period: mar,
          categoryId: "food",
          lines: [
            { categoryId: "dining", amount: 20000, weight: 1 },
            { categoryId: "groceries", amount: 40000, weight: 2 },
          ],
        },
      }),
    ).toThrow(/subcategory limits/);
    const other = household();
    other.envelopes = [
      {
        id: "e",
        name: "Cafe",
        from: feb,
        categories: ["coffee"],
        target: 5000,
      },
    ];
    expect(() =>
      applyActions(other, limit("food", 60000, { limits: [dining] })),
    ).toThrow(/envelope/);
    expect(other.targets).toEqual([]);
  });

  it("protects the date of a scheduled rollover when changing the calendar", () => {
    const d = household();
    applyActions(d, [limit("dining", 20000), food({ from: mar })]);
    expect(
      scheduleConflict(d, { anchor: feb, unit: "week", interval: 1 }),
    ).toBe(mar);
    expect(
      scheduleConflict(d, { anchor: feb, unit: "month", interval: 1 }),
    ).toBeUndefined();
  });

  it("keeps a split from overwriting a scheduled subcategory limit", () => {
    const d = household();
    applyActions(d, [
      limit("food", 60000),
      limit("food", 60000, { from: mar, limits: [dining] }),
    ]);
    expect(() =>
      applyActions(d, {
        kind: "plan",
        value: {
          type: "split",
          id: "switch",
          period: mar,
          categoryId: "food",
          lines: [
            { categoryId: "dining", amount: 20000, weight: 1 },
            { categoryId: "groceries", amount: 40000, weight: 2 },
          ],
        },
      }),
    ).toThrow(/scheduled limit/);
    expect(row(d, mar).limits).toMatchObject([dining]);
  });

  it("rolls back a mixed batch if a later limit fails", () => {
    const d = household();
    applyActions(d, limit("food", 60000));
    const before = structuredClone(d);
    expect(() =>
      applyActions(d, [
        {
          kind: "plan",
          value: {
            type: "split",
            id: "split",
            period: mar,
            categoryId: "food",
            lines: [
              { categoryId: "dining", amount: 20000, weight: 1 },
              { categoryId: "groceries", amount: 40000, weight: 2 },
            ],
          },
        },
        limit("travel", 5000, { strategy: "balance", by: "" }),
      ]),
    ).toThrow(/deadline/);
    expect(d).toEqual(before);
  });

  it("reports a missing or invalid deadline in plain language before saving any limits", () => {
    const d = household();
    for (const by of ["", "2028-02-31", jan]) {
      expect(() =>
        applyActions(d, [
          limit("travel", 30000),
          limit("food", 60000, { rollover: true, strategy: "balance", by }),
        ]),
      ).toThrow(/^Choose a .*deadline/);
      expect(d.targets).toEqual([]);
    }
    applyActions(
      d,
      limit("food", 60000, { rollover: true, strategy: "balance", by: mar }),
    );
    expect(row(d).target).toBe(30000);
  });

  it("does not absorb unrelated or unsafe rules or partially save other categories", () => {
    for (const extra of [
      { accounts: ["cash"] },
      { once: true },
      { snooze: mar },
      { coverFrom: "travel" },
      { strategy: "refill" as const, rollover: true },
      { schedule: { unit: "week" as const, interval: 1, anchor: feb } },
      { categories: ["dining", "groceries"] },
    ]) {
      const d = household();
      applyActions(d, limit("dining", 20000, extra));
      const before = structuredClone(d);
      expect(() => applyActions(d, [limit("travel", 10000), food()])).toThrow();
      expect(d).toEqual(before);
    }
    const d = household();
    applyActions(d, limit("dining", 20000));
    expect(() => applyActions(d, food({ coverFrom: "limit-dining" }))).toThrow(
      /overspending/,
    );
    expect(() => applyActions(d, food({ limits: [] }))).toThrow(/existing/);
    expect(() => applyActions(d, food({ absorb: ["missing"] }))).toThrow(
      /changed/,
    );
    expect(() => applyActions(d, food({ limits: [dining, dining] }))).toThrow(
      /once/,
    );
    expect(() =>
      applyActions(
        d,
        food({ limits: [dining, { categoryId: "travel", amount: 0 }] }),
      ),
    ).toThrow(/subcategory/);
    expect(row(d).budgetId).toBe("limit-dining");
    applyActions(d, {
      kind: "override",
      value: { categoryId: "limit-dining", period: feb, amount: 0 },
    });
    expect(() => applyActions(d, food())).toThrow(/regular/);
    applyActions(d, limit("dining", 21000, { from: mar }));
    applyActions(d, {
      kind: "clearOverride",
      categoryId: "limit-dining",
      period: feb,
    });
    expect(() => applyActions(d, food())).toThrow(/future/);
  });
});
