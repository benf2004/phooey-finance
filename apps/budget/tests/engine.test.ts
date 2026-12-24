import { describe, expect, it } from "vitest";
import { datedWealth } from "../src/client/wealth-view";
import { reportCSV } from "../src/client/reports-data";
import {
  addDays,
  calculate,
  dateInZone,
  periodAt,
  periodFor,
  validateSchedule,
} from "../src/engine";
import {
  occurrenceDate,
  occurrences,
  periodCount,
} from "../src/engine-calendar";
import type { Bill, Data, Schedule, Transaction } from "../src/model";

function schedule(
  anchor: string,
  unit: Schedule["unit"] = "month",
  interval = 1,
): Schedule {
  return { anchor, unit, interval };
}
function blank(): Data {
  return {
    revision: 1,
    settings: {
      name: "Family",
      timeZone: "America/New_York",
      currency: "USD",
      schedule: schedule("2027-01-01"),
    },
    accounts: [
      {
        id: "cash",
        name: "Checking",
        balance: 200000,
        date: "2027-01-01",
        kind: "cash",
        currency: "USD",
      },
    ],
    categories: [
      { id: "food", name: "Groceries" },
      { id: "other", name: "Home" },
    ],
    observations: [],
    rules: [],
    targets: [],
    overrides: [],
    transactions: [],
    bills: [],
  };
}
function post(
  amount: number,
  date: string,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id: "id-" + amount,
    amount,
    date,
    payee: "Market",
    accountId: "cash",
    type: "expense",
    categoryId: "food",
    ...overrides,
  };
}
const bill: Bill = {
  id: "b",
  accountId: "cash",
  name: "Insurance",
  categoryId: "other",
  from: "2027-01-01",
  due: "2027-06-20",
  amount: -60000,
  mode: "spread",
};

describe("household calendar", () => {
  it("uses the household's local date and keeps day lengths independent of DST", () => {
    expect(
      dateInZone("America/New_York", new Date("2028-03-01T02:00:00Z")),
    ).toBe("2028-02-29");
    expect(dateInZone("Asia/Tokyo", new Date("2028-03-01T02:00:00Z"))).toBe(
      "2028-03-01",
    );
    expect(addDays("2027-03-12", 5)).toBe("2027-03-17");
    expect(validateSchedule(schedule("2027-02-29"))).toBe(false);
    expect(validateSchedule(schedule("2028-02-29", "year", 0))).toBe(false);
    expect(() =>
      periodFor(schedule("2027-01-01", "week", -1), "2027-02-01"),
    ).toThrow();
  });
  it("recovers the original calendar day after short months and leap years", () => {
    const s = schedule("2028-01-31");
    expect(periodFor(s, "2028-01-30")).toEqual({
      start: "2027-12-31",
      end: "2028-01-31",
    });
    expect(periodFor(s, "2028-02-29")).toEqual({
      start: "2028-02-29",
      end: "2028-03-31",
    });
    expect(periodFor(schedule("2028-02-29", "year"), "2031-05-01")).toEqual({
      start: "2031-02-28",
      end: "2032-02-29",
    });
  });
  it("places twice-monthly and every other Friday on different calendars", () => {
    const twice = schedule("2027-01-01", "twice-monthly"),
      fortnight = schedule("2027-01-01", "week", 2);
    const year = { start: "2027-01-01", end: "2028-01-01" };
    expect(occurrences(twice, year)).toBe(24);
    expect(occurrences(fortnight, year)).toBe(27);
    expect(periodFor(twice, "2027-01-16").end).toBe("2027-02-01");
    expect(periodFor(fortnight, "2027-01-15").end).toBe("2027-01-29");
  });
  it("preserves boundaries and direct indexing for arbitrary anchors", () => {
    for (const unit of [
      "twice-monthly",
      "month",
      "week",
      "year",
      "day",
    ] as const) {
      for (const anchor of [
        "2028-01-31",
        "2028-02-29",
        "2028-06-01",
        "2027-01-16",
      ]) {
        const s = schedule(anchor, unit, 3);
        for (let i = -3; i < 8; i++) {
          const start = occurrenceDate(s, i),
            end = occurrenceDate(s, i + 1);
          expect(periodFor(s, start)).toEqual({ start, end });
          expect(periodFor(s, addDays(end, -1))).toEqual({ start, end });
        }
      }
    }
  });
  it("covers the last day once and leaves old periods intact after a schedule change", () => {
    const d = blank();
    d.settings.history = [schedule("2027-01-01")];
    d.settings.schedule = schedule("2027-03-01", "day", 10);
    expect(periodAt(d, "2027-02-28")).toEqual({
      start: "2027-02-01",
      end: "2027-03-01",
    });
    expect(periodAt(d, "2027-03-01")).toEqual({
      start: "2027-03-01",
      end: "2027-03-11",
    });
    expect(periodCount(d, "2027-01-05", "2027-03-10")).toBe(3);
    expect(periodCount(d, "2027-01-05", "2027-03-11")).toBe(4);
  });
});

describe("budget calculations", () => {
  it("counts occurrences across month boundaries and carries at the household boundary only", () => {
    const d = blank();
    d.settings.schedule = schedule("2027-01-27", "day", 10);
    d.targets = [
      {
        categoryId: "food",
        from: "2027-01-27",
        amount: 15000,
        rollover: true,
        schedule: schedule("2027-01-27", "week"),
      },
    ];
    d.transactions = [post(-28000, "2027-02-05"), post(-5000, "2027-02-06")];
    expect(calculate(d, "2027-02-05")).toMatchObject({
      target: 30000,
      spent: 28000,
      remaining: 2000,
    });
    expect(calculate(d, "2027-02-06")).toMatchObject({
      target: 15000,
      carry: 2000,
      available: 17000,
      spent: 5000,
    });
  });
  it("counts only active weeks and handles four or five Fridays", () => {
    const d = blank();
    d.targets = [
      {
        categoryId: "food",
        from: "2027-01-01",
        amount: 15000,
        rollover: false,
        schedule: schedule("2027-01-01", "week"),
      },
    ];
    expect(calculate(d, "2027-01-01").target).toBe(75000);
    expect(calculate(d, "2027-02-17").target).toBe(60000);
    expect(calculate(d, "2026-12-01").target).toBe(0);
  });
  it("preserves explicit exceptions, including zero, when a recurring amount changes", () => {
    const d = blank();
    d.targets = [
      {
        categoryId: "food",
        from: "2027-11-01",
        amount: 50000,
        rollover: false,
      },
    ];
    d.overrides = [
      { categoryId: "food", period: "2027-12-01", amount: 65000 },
      { categoryId: "food", period: "2028-02-01", amount: 0 },
    ];
    expect(calculate(d, "2027-12-30").target).toBe(65000);
    expect(calculate(d, "2028-01-01").target).toBe(50000);
    d.targets.push({
      categoryId: "food",
      from: "2027-12-01",
      amount: 65000,
      rollover: false,
    });
    expect(calculate(d, "2027-11-11").target).toBe(50000);
    expect(calculate(d, "2028-01-01").target).toBe(65000);
    expect(calculate(d, "2028-02-12").target).toBe(0);
    d.overrides.pop();
    expect(calculate(d, "2028-02-12").target).toBe(65000);
  });
  it("recomputes after a late correction, recategorization or refund, without carrying a deficit", () => {
    const d = blank();
    d.targets = [
      { categoryId: "food", from: "2027-12-01", amount: 50000, rollover: true },
    ];
    d.overrides = [{ categoryId: "food", period: "2027-12-01", amount: 65000 }];
    d.transactions = [post(-60000, "2027-12-24")];
    const jan = () => calculate(d, "2028-01-15");
    expect(jan().available).toBe(55000);
    d.transactions.push(post(-4000, "2027-12-31"));
    expect(jan()).toMatchObject({
      target: 50000,
      carry: 1000,
      available: 51000,
    });
    expect(jan().available).toBe(51000);
    d.transactions[1].amount = -7000;
    expect(jan().available).toBe(50000);
    d.transactions[1].categoryId = "other";
    d.transactions.push(post(2000, "2028-01-03"));
    expect(jan().remaining).toBe(57000);
    expect(calculate(d, "2028-02-01").available).toBe(107000);
    d.transactions.splice(0, 1);
    expect(jan().available).toBe(115000);
  });
  it("starts a fresh period after disabling rollover", () => {
    const d = blank();
    d.targets = [
      { categoryId: "food", from: "2027-01-01", amount: 10000, rollover: true },
      {
        categoryId: "food",
        from: "2027-04-01",
        amount: 10000,
        rollover: false,
      },
    ];
    expect(calculate(d, "2027-03-01").available).toBe(30000);
    expect(calculate(d, "2027-04-01").available).toBe(10000);
  });
});

describe("occasional bills", () => {
  it("sets aside exactly the bill and forecasts a single cash payment", () => {
    const d = blank();
    d.bills = [bill];
    const jan = calculate(d, "2027-01-01");
    expect(jan).toMatchObject({ target: 10000, carry: 0 });
    expect(jan.forecast.days.at(-1)?.budget).toBe(200000);
    const june = calculate(d, "2027-06-01");
    expect(june).toMatchObject({
      target: 10000,
      carry: 50000,
      remaining: 60000,
    });
    expect(june.forecast.days.at(-1)).toMatchObject({
      scheduled: 140000,
      budget: 140000,
      historical: 140000,
    });
    d.transactions.push(
      post(-60000, "2027-06-19", {
        categoryId: "other",
        occurrence: "b:2027-06-20",
      }),
    );
    const paid = calculate(d, "2027-06-19");
    expect(paid.remaining).toBe(0);
    expect(paid.forecast.events).toHaveLength(0);
    expect(paid.forecast.days.at(-1)?.scheduled).toBe(140000);
  });
  it("allocates the final cent in the due period and handles due-only mode", () => {
    const d = blank();
    d.bills = [{ ...bill, amount: -10000, from: "2027-04-01" }];
    const targets = () =>
      ["04", "05", "06"].map(
        (month) => calculate(d, "2027-" + month + "-01").target,
      );
    expect(targets()).toEqual([3333, 3333, 3334]);
    d.bills[0].mode = "due";
    expect(targets()).toEqual([0, 0, 10000]);
  });
  it("does not allocate later installments for an early payment or borrow from another bill", () => {
    const d = blank();
    d.bills = [bill, { ...bill, id: "b2", amount: -30000 }];
    d.transactions = [
      post(-60000, "2027-04-28", {
        categoryId: "other",
        occurrence: "b:2027-06-20",
      }),
    ];
    expect(calculate(d, "2027-04-30").remaining).toBe(0);
    const june = calculate(d, "2027-06-01");
    expect(june.target).toBe(15000);
    expect(june.forecast.events.map((e) => e.billId)).toEqual(["b2"]);
  });
  it("saves again for the next cycle only after the due period", () => {
    const d = blank();
    d.bills = [{ ...bill, repeat: schedule(bill.due, "month", 6) }];
    d.transactions = [
      post(-60000, bill.due, {
        categoryId: "other",
        occurrence: "b:" + bill.due,
      }),
    ];
    const july = calculate(d, "2027-07-01");
    expect(july.available).toBe(10000);
    expect(july.forecast.days.at(-1)?.budget).toBe(140000);
  });
});

describe("reports and balances", () => {
  it("uses the selected currency, excludes pending activity and replaces parents with splits", () => {
    const d = blank(),
      date = "2027-01-15";
    d.accounts.push({ ...d.accounts[0], id: "two", currency: "CAD" });
    d.transactions = [
      post(320000, date, {
        type: "income",
        categoryId: undefined,
        payee: "Work",
      }),
      post(-10000, date, {
        categoryId: undefined,
        splits: [
          { amount: -7000, categoryId: "food" },
          { amount: -3000, categoryId: "other" },
        ],
      }),
      post(-230000, date, { payee: "Rent", categoryId: "other" }),
      post(-2000, date, { pending: true }),
      post(-2000, date, { accountId: "two" }),
      post(-50000, date, { type: "transfer", transferId: "1" }),
      post(50000, date, { type: "transfer", transferId: "1" }),
    ];
    const r = calculate(d, date);
    expect(r.spent).toBe(240000);
    expect(r.report).toMatchObject({
      income: 320000,
      expenses: 240000,
      net: 80000,
      savingsRate: 25,
    });
    expect(r.report.categories.map((f) => f.amount)).toEqual([233000, 7000]);
    expect(r.report.payees.map((f) => f.amount)).toEqual([230000, 10000]);
    expect(r.netWorth).toBe(280000);
    const groceries = calculate(d, date, {
      categoryId: "food",
      type: "expense",
      payee: "mARK",
      start: date,
      end: date,
    });
    expect(groceries.report.transactions).toHaveLength(1);
    expect(groceries.report.transactions[0].amount).toBe(-7000);
    expect(groceries.report).toMatchObject({
      expenses: 7000,
      savingsRate: null,
    });
    expect(d.transactions[1].amount).toBe(-10000);
    expect(calculate(d, date, { currency: "CAD" }).report.expenses).toBe(2000);
  });
  it("preserves refund signs and provides drilldown for uncategorized purchases", () => {
    const d = blank(),
      date = "2027-01-10";
    d.transactions = [
      post(5000, date),
      post(-6000, date, { categoryId: undefined }),
      post(10000, date, { type: "income", categoryId: undefined }),
    ];
    const r = calculate(d, date);
    expect(r.spent).toBe(1000);
    expect(r.rows.map((row) => row.spent)).toEqual([-5000, 0, 6000]);
    expect(
      calculate(d, date, { categoryId: "" }).report.transactions,
    ).toHaveLength(1);
    expect(
      calculate(d, date, { categoryId: "uncategorized" }).report.expenses,
    ).toBe(6000);
  });
  it("reconstructs history before a manual opening and recalculates edits without moving that opening", () => {
    const d = blank();
    d.accounts[0].date = "2027-03-01";
    d.transactions = [
      post(-1200, "2027-03-01"),
      post(40000, "2027-02-06", { type: "income", source: "csv" }),
      post(-3000, "2027-01-10"),
      post(-2500, "2027-02-08", { excluded: true }),
      post(-6000, "2027-01-02", { pending: true }),
      post(500, "2027-02-08"),
    ];
    const before = structuredClone(d);
    const result = calculate(d, "2027-03-10", {
      start: "2026-12-01",
      end: "2027-03-10",
      payee: "unrelated",
    });
    expect(result.report.transactions).toEqual([]);
    expect(result.trend.map((t) => t.netWorth)).toEqual([
      null,
      162000,
      200000,
      198800,
    ]);
    expect(reportCSV("Net worth", d, result)[2]).toEqual([
      "2027-01-01",
      "2027-01-31",
      "USD",
      1620,
      1620,
    ]);
    expect(calculate(d, "2027-01-08").netWorth).toBeNull();
    expect(calculate(d, "2027-01-09").cash).toBe(165000);
    expect(calculate(d, "2027-01-10").cash).toBe(162000);
    expect(calculate(d, "2027-02-06").cash).toBe(202000);
    expect(calculate(d, "2027-02-08").cash).toBe(200000);
    expect(result.cash).toBe(198800);
    expect(d).toEqual(before);
    d.transactions[1].amount = 50000;
    expect(calculate(d, "2027-01-10").cash).toBe(152000);
    expect(calculate(d, "2027-03-10").cash).toBe(198800);
    d.transactions.splice(2, 1);
    expect(calculate(d, "2027-01-10").netWorth).toBeNull();
  });

  it("undoes bank closing-day entries and respects later snapshots and paired transfers", () => {
    const d = blank();
    d.accounts.push({
      id: "card",
      kind: "credit",
      currency: "USD",
      name: "Card",
      providerId: "bank",
      balance: -30000,
      date: "2027-04-01",
    });
    d.observations = [
      { accountId: "card", date: "2027-03-01", balance: -12000 },
      { accountId: "card", date: "2027-02-01", balance: -10000 },
    ];
    d.transactions = [
      post(-4000, "2027-01-11", { accountId: "card" }),
      post(-2000, "2027-02-01", { accountId: "card" }),
      post(-1500, "2027-02-01", { accountId: "card", pending: true }),
      post(-3000, "2027-01-20", { type: "transfer", transferId: "pair" }),
      post(3000, "2027-01-20", {
        accountId: "card",
        type: "transfer",
        transferId: "pair",
      }),
    ];
    const jan = datedWealth(d, "2027-01-11");
    expect(jan.total).toBe(189000);
    const result = calculate(d, "2027-01-31");
    expect(result.trend.at(-1)).toMatchObject({
      cash: 197000,
      netWorth: 189000,
    });
    expect(reportCSV("Net worth", d, result).at(-1)?.slice(-2)).toEqual([
      1890, 1970,
    ]);
    expect(jan.rows.find((r) => r.account?.id === "card")).toMatchObject({
      value: -11000,
      reconstructedFrom: {
        date: "2027-02-01",
        balance: -10000,
        opening: false,
      },
    });
    expect(calculate(d, "2027-01-10").netWorth).toBe(193000);
    expect(calculate(d, "2027-01-20")).toMatchObject({
      cash: 197000,
      netWorth: 189000,
    });
    expect(calculate(d, "2027-01-20", { accountId: "card" }).netWorth).toBe(
      -8000,
    );
    expect(
      calculate(d, "2027-04-01")
        .trend.slice(-4)
        .map((t) => t.netWorth),
    ).toEqual([189000, 187000, 185000, 167000]);
  });

  it("uses the opening before a same-day reconciliation only for earlier dates", () => {
    const d = blank();
    d.observations.push({
      accountId: "cash",
      date: "2027-01-01",
      balance: 140000,
    });
    d.transactions = [post(-2000, "2026-12-31"), post(-5000, "2027-01-01")];
    expect(calculate(d, "2026-12-30").cash).toBe(202000);
    expect(calculate(d, "2026-12-31").cash).toBe(200000);
    expect(calculate(d, "2027-01-01").cash).toBe(140000);
  });

  it("uses dated bank observations, flags missing balances, and counts opening-day manual entries", () => {
    const d = blank();
    d.accounts.push({
      id: "card",
      kind: "credit",
      currency: "USD",
      name: "Card",
      providerId: "1",
      balance: -20000,
      date: "2027-04-01",
    });
    d.observations = [
      { accountId: "card", date: "2027-02-01", balance: -10000 },
    ];
    d.transactions = [
      post(-5000, "2027-01-01"),
      post(-2000, "2027-02-01", { accountId: "card" }),
      post(-3000, "2027-03-10", { accountId: "card" }),
      post(-2000, "2027-04-01", { accountId: "card" }),
    ];
    const r = calculate(d, "2027-04-15");
    expect(r.cash).toBe(195000);
    expect(r.netWorth).toBe(175000);
    expect(r.trend.slice(-4).map((p) => p.netWorth)).toEqual([
      null,
      185000,
      182000,
      175000,
    ]);
    expect(calculate(d, "2027-01-31").netWorth).toBeNull();
    expect(calculate(d, "2027-04-15", { accountId: "cash" }).netWorth).toBe(
      195000,
    );
  });
});

describe("cash forecasts", () => {
  it("applies scheduled, uncommitted and weighted historical spending independently", () => {
    const d = blank();
    // 90 days of coverage in Jan–Mar. Historical net deposits offset daily
    // spending so the forecast starts with exactly $2,000.
    d.transactions = [
      post(-135000, "2027-01-30"),
      post(135000, "2027-02-18", { type: "income" }),
      post(-120000, "2027-03-01", { occurrence: "rent:2027-03-01" }),
      post(120000, "2027-03-01", { type: "income" }),
    ];
    d.targets = [
      {
        from: "2027-04-01",
        categoryId: "food",
        amount: 30000,
        rollover: false,
      },
    ];
    d.bills = [
      {
        ...bill,
        id: "pay",
        mode: "scheduled",
        amount: 150000,
        due: "2027-04-22",
      },
      {
        ...bill,
        id: "rent",
        mode: "scheduled",
        amount: -120000,
        due: "2027-04-23",
      },
      {
        ...bill,
        id: "delivery",
        mode: "scheduled",
        amount: -10000,
        due: "2027-04-25",
        categoryId: "food",
      },
    ];
    const r = calculate(d, "2027-04-21", { horizon: 10 });
    expect(r.forecast.dailyAverage).toBe(1500);
    expect(r.forecast.days.at(-1)).toEqual({
      date: "2027-04-30",
      scheduled: 220000,
      budget: 200000,
      historical: 205000,
    });
    d.transactions.push(
      post(-10000, "2027-04-21", { occurrence: "delivery:2027-04-25" }),
    );
    expect(
      calculate(d, "2027-04-21", { horizon: 10 }).forecast.days.at(-1),
    ).toEqual(r.forecast.days.at(-1));
  });
  it("does not spend projected rollover twice across multiple periods", () => {
    const d = blank();
    d.targets = [
      { categoryId: "food", amount: 10000, from: "2027-01-01", rollover: true },
    ];
    const forecast = calculate(d, "2027-01-31", { horizon: 29 }).forecast;
    expect(forecast.days[0].budget).toBe(190000);
    expect(forecast.days.at(-1)?.budget).toBe(180000);
    expect(forecast.days.at(-1)?.historical).toBeNull();
  });
  it("counts cash leaving for card payments once and nets transfers inside selected cash accounts", () => {
    const d = blank();
    d.accounts.push(
      { ...d.accounts[0], id: "card", balance: 0, kind: "credit" },
      { ...d.accounts[0], id: "savings", balance: 0 },
    );
    d.bills = [
      {
        ...bill,
        id: "card-buy",
        mode: "scheduled",
        amount: -5000,
        due: "2027-01-15",
        accountId: "card",
      },
      {
        ...bill,
        id: "card-payment",
        mode: "scheduled",
        amount: -5000,
        due: "2027-01-18",
        toAccountId: "card",
      },
      {
        ...bill,
        id: "transfer",
        mode: "scheduled",
        amount: -25000,
        due: "2027-01-25",
        toAccountId: "savings",
      },
    ];
    expect(calculate(d, "2027-01-01").forecast.days.at(-1)).toMatchObject({
      scheduled: 195000,
      budget: 195000,
    });
    expect(
      calculate(d, "2027-01-01", { accountId: "cash" }).forecast.days.at(-1)
        ?.scheduled,
    ).toBe(170000);
    expect(
      calculate(d, "2027-01-01", { accountId: "savings" }).forecast.days.at(-1)
        ?.scheduled,
    ).toBe(25000);
  });
});

describe("rebuilding sparse budget histories", () => {
  it("matches a period-by-period fold for a multi-year daily plan with late edits", () => {
    const d = blank();
    d.settings.schedule = schedule("2027-01-01", "day");
    d.targets = [
      { categoryId: "food", rollover: true, from: "2027-01-01", amount: 10 },
      {
        categoryId: "food",
        rollover: true,
        from: "2028-05-12",
        amount: 90,
        schedule: schedule("2028-05-12", "week", 2),
      },
    ];
    d.transactions = [
      post(-1500, "2027-07-02"),
      post(-12000, "2028-09-12"),
      post(300, "2029-01-20"),
    ];
    d.overrides = [{ categoryId: "food", period: "2028-06-30", amount: 100 }];
    d.bills = [
      {
        ...bill,
        due: "2027-12-28",
        amount: -36599,
        repeat: schedule("2027-12-28", "year"),
      },
    ];
    const result = calculate(d, "2029-01-23");
    // Force each prior period to have an activity boundary without changing spend.
    for (let day = "2027-01-01"; day < "2029-01-23"; day = addDays(day, 1)) {
      d.transactions.push(post(-1, day), post(1, day));
    }
    const full = calculate(d, "2029-01-23");
    expect(result.rows).toEqual(full.rows);
    expect(result.forecast.days).toEqual(full.forecast.days);
  });
  it("retains the rounding remainder until the last installment", () => {
    const d = blank();
    d.bills = [{ ...bill, amount: -10001, from: "2027-04-01" }];
    expect(
      ["04", "05", "06"].map((m) => calculate(d, "2027-" + m + "-01").target),
    ).toEqual([3333, 3333, 3335]);
  });
  it("expands repeat payments by the original anchor and never loses a second event in one period", () => {
    const d = blank();
    d.bills = [
      {
        ...bill,
        due: "2027-01-01",
        amount: -1000,
        repeat: schedule("2027-01-01", "week"),
      },
    ];
    const result = calculate(d, "2027-01-01", { horizon: 31 });
    expect(result.target).toBe(5000);
    expect(result.forecast.events.map((e) => e.date)).toEqual([
      "2027-01-01",
      "2027-01-08",
      "2027-01-15",
      "2027-01-22",
      "2027-01-29",
    ]);
    expect(result.forecast.days.at(-1)).toMatchObject({
      scheduled: 195000,
      budget: 195000,
    });
    d.bills[0].repeat!.interval = 0;
    expect(() => calculate(d, "2027-01-01")).toThrow();
  });
  it("rejects invalid windows instead of returning a misleading empty report", () => {
    expect(() =>
      calculate(blank(), "2027-01-01", {
        start: "2027-02-01",
        end: "2027-01-05",
      }),
    ).toThrow();
    expect(() => calculate(blank(), "2027-01-01", { horizon: 0 })).toThrow();
  });
});

describe("date and amount integrity", () => {
  it("clips both comparison boundaries for a custom report", () => {
    const d = blank();
    d.transactions = [
      post(-100, "2027-01-14"),
      post(-600, "2027-01-15"),
      post(-250, "2027-02-15"),
      post(-300, "2027-02-16"),
    ];
    const r = calculate(d, "2027-02-18", {
      start: "2027-01-15",
      end: "2027-02-15",
    });
    expect(r.report.expenses).toBe(850);
    expect(
      r.trend.map(({ start, end, expenses }) => [start, end, expenses]),
    ).toEqual([
      ["2027-01-15", "2027-02-01", 600],
      ["2027-02-01", "2027-02-16", 250],
    ]);
  });
  it("replaces an upcoming matched event with the posting's real amount and date only once", () => {
    const d = blank();
    d.bills = [
      { ...bill, mode: "scheduled", due: "2027-01-13", amount: -15000 },
    ];
    d.transactions = [
      post(-15700, "2027-01-12", { occurrence: "b:2027-01-13" }),
    ];
    const projected = calculate(d, "2027-01-11", { horizon: 3 });
    expect(projected.forecast.days.map((p) => p.scheduled)).toEqual([
      200000, 184300, 184300,
    ]);
    expect(calculate(d, "2027-01-12").forecast.events).toHaveLength(0);
  });
});
