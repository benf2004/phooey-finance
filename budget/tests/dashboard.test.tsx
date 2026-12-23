import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  budgetQuery,
  dashboardKey,
  dashboardLayout,
} from "../src/client/dashboard";
import { selectedParts, registerRows } from "../src/client/format";
import { Context, type Workspace } from "../src/client/workspace";
import { Budget } from "../src/client/Budget";
import { Plan } from "../src/client/Plan";
import { BalanceDetails, planTotals } from "../src/client/BalanceDetails";
import { MoneyMove, freeToMove, moveRows } from "../src/client/Targets";
import { Scheduled } from "../src/client/Scheduled";
import { calculate } from "../src/engine";
import { demo } from "../src/demo";
import { initial, starterCategories } from "../src/initial";

describe("personal dashboard", () => {
  it("preserves the default activity sections in the demo and new household", () => {
    const day = "2027-01-03";
    for (const data of [demo(), initial(day)]) {
      const ctx = {
        data,
        day,
        today: day,
        result: calculate(data, day),
        household: { id: "demo" },
        session: { userId: "demo" },
        edit: true,
      } as Workspace;
      const html = renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <Budget />
          <Scheduled />
        </Context.Provider>,
      );
      expect(html.indexOf("Upcoming")).toBeLessThan(
        html.indexOf("Recent activity"),
      );
      expect(html).toContain("Customize dashboard");
      expect(html).toContain("Savings envelopes");
      expect(html).toContain("Projects");
      if (!data.categories.length)
        expect(html).toContain("Use starter categories");
    }
  });
  it("can reorder, hide, resize and watch categories without sharing layouts between users or households", () => {
    const prefs = dashboardLayout(null);
    expect(prefs.widgets.filter((w) => w.visible).map((w) => w.name)).toEqual([
      "upcoming",
      "recent",
    ]);
    prefs.widgets[0].visible = false;
    prefs.widgets[2].visible = true;
    prefs.widgets[2].size = 8;
    prefs.widgets.reverse();
    prefs.watch.push("food");
    expect(dashboardLayout(JSON.stringify(prefs))).toEqual(prefs);
    expect(dashboardLayout("invalid")).toEqual(dashboardLayout(null));
    expect(dashboardKey("one", "a")).not.toBe(dashboardKey("one", "b"));
    expect(dashboardKey("one", "a")).not.toBe(dashboardKey("two", "a"));
  });
  it("restricts budget drilldowns to posted, included allocations and loan interest", () => {
    const date = "2027-01-03";
    const d = initial(date);
    d.categories = starterCategories();
    const [home, , g, dining] = d.categories;
    d.targets = [
      {
        categoryId: g.id,
        from: "2027-01-01",
        amount: 15000,
        rollover: true,
        accounts: ["bank"],
      },
    ];
    d.accounts = ["bank", "card", "hidden"].map((id) => ({
      id,
      name: id,
      currency: "USD",
      date,
      kind: "cash",
      balance: 100000,
      excluded: id === "hidden",
    }));
    d.transactions = [
      {
        id: "mixed",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "card",
        type: "expense",
        splits: [
          { categoryId: g.id, amount: -800 },
          { categoryId: dining.id, amount: -1200 },
        ],
      },
      {
        id: "excluded",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "bank",
        categoryId: dining.id,
        type: "expense",
        excluded: true,
      },
      {
        id: "pending",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "bank",
        categoryId: dining.id,
        type: "expense",
        pending: true,
      },
      {
        id: "hidden",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "hidden",
        categoryId: dining.id,
        type: "expense",
      },
      {
        id: "loan",
        amount: -3000,
        date,
        payee: "Loan",
        accountId: "bank",
        categoryId: home.id,
        type: "expense",
      },
    ];
    d.assets = [
      {
        id: "debt",
        name: "Home",
        kind: "loan",
        date,
        currency: "USD",
        cost: 20000,
        activity: [
          {
            id: "repay",
            kind: "repayment",
            transactionId: "loan",
            date,
            amount: 3000,
            interest: 300,
          },
        ],
      },
    ];
    const result = calculate(d, date);
    expect(result.spent).toBe(2300);
    expect(result.report.expenses).toBe(2300);
    for (const [id, spent] of [
      [dining.id, 1200],
      ["$outside", 800],
      [home.id, 300],
      [g.id, 0],
    ] as const) {
      const q = budgetQuery(d, result, [id]);
      const actual = registerRows(d, q)
        .flatMap((t) => selectedParts(t, q))
        .reduce((sum, s) => sum - s.amount, 0);
      expect(actual).toBe(spent);
      expect(result.rows.find((r) => r.categoryId === id)?.spent).toBe(spent);
    }
  });
});

describe("dashboard actions", () => {
  const day = "2027-01-03";
  function sample(edit: boolean) {
    const data = initial(day);
    data.categories = [
      { id: "parent", name: "Food" },
      { id: "child", name: "Coffee", parentId: "parent" },
      { id: "other", name: "Clothes" },
      { id: "unused", name: "Travel" },
    ];
    data.accounts = [
      {
        id: "cash",
        name: "Cash",
        kind: "cash",
        currency: "USD",
        date: day,
        balance: 50000,
      },
    ];
    data.targets = [
      {
        categoryId: "parent",
        amount: 3000,
        from: "2027-01-01",
        rollover: true,
      },
      { categoryId: "other", amount: 5000, from: "2027-01-01", rollover: true },
    ];
    data.transactions = [
      {
        id: "coffee",
        type: "expense",
        amount: -3500,
        accountId: "cash",
        categoryId: "child",
        date: day,
        payee: "Cafe",
      },
    ];
    const result = calculate(data, day);
    return {
      data,
      result,
      day,
      today: day,
      household: { id: "demo" },
      session: { userId: "demo" },
      edit,
    } as Workspace;
  }
  it("keeps shared purchases in a single target and only exposes edits to editors", () => {
    for (const edit of [false, true]) {
      const ctx = sample(edit);
      expect(planTotals(ctx.result.rows)).toMatchObject({
        target: 8000,
        spent: 3500,
        remaining: 4500,
      });
      const html = renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <Budget />
          <Plan />
        </Context.Provider>,
      );
      expect(html).toContain("View Food spending, $35.00");
      expect(html).not.toContain("View Coffee spending, $35.00");
      expect(html).toContain("View period spending, $35.00");
      expect(html).toContain("Food balance details, -$5.00 left");
      expect(html).not.toContain("Edit limit for Coffee");
      expect(html.includes("Edit limit for Food")).toBe(edit);
      expect(html).not.toContain("Edit limit for Travel");
      expect(html.includes("Add budget")).toBe(edit);
      expect(html.includes("Period &amp; accounts")).toBe(edit);
      expect(html.includes("Move limit")).toBe(edit);
    }
  });
  it("previews the selected deficit without allocating reserved funds", () => {
    const ctx = sample(true);
    const source = ctx.result.rows.find((r) => r.categoryId === "other")!;
    const preview = () =>
      renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <MoneyMove to="parent" />
        </Context.Provider>,
      );
    expect(preview()).toContain('value="5.00"');
    source.reserved = 4825;
    expect(preview()).toContain('value="1.75"');
    source.reserved = 5000;
    expect(preview()).toContain("No unreserved money");
    expect(ctx.data.plans).toBeUndefined();
  });
  it("offers only unreserved money from eligible categories and keeps details read-only for viewers", () => {
    const ctx = sample(true);
    const { rows } = ctx.result;
    const clothes = rows.find((r) => r.categoryId === "other")!;
    const food = rows.find((r) => r.categoryId === "parent")!;
    clothes.reserved = 1900;
    expect(freeToMove(clothes)).toBe(3100);
    expect(
      moveRows(rows, ctx.data.categories).map((r) => r.categoryId),
    ).not.toContain("child");
    const details = (row: typeof clothes, edit = true) =>
      renderToStaticMarkup(
        <Context.Provider value={{ ...ctx, edit }}>
          <BalanceDetails
            name={row.name}
            categoryId={row.categoryId}
            totals={planTotals([row])}
            onView={() => {}}
          />
        </Context.Provider>,
      );
    expect(details(clothes)).toContain("Move up to $31.00");
    expect(details(clothes)).toContain("$19.00 reserved for bills");
    expect(details(food)).toContain("Cover overspending");
    expect(details(food, false)).toContain("View transactions");
    expect(details(food, false)).not.toContain("Cover overspending");
    clothes.reserved = 5000;
    expect(details(food)).not.toContain("Cover overspending");
  });
});
