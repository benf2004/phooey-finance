import { CategoryTree } from "../src/client/CategoryTree";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { applyActions } from "../src/actions";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import type { Data, Action } from "../src/model";
import { spendingPlan } from "../src/named";
import { Context, type Workspace } from "../src/client/workspace";
import { PlanPanel, PlanPanels } from "../src/client/PlanPanel";
import {
  Plan,
  resolvePlanLink,
  canCancelBudgetChange,
} from "../src/client/Plan";
import {
  LimitEdit,
  PlanEditor,
  currentCycle,
  previewBudget,
} from "../src/client/PlanEditor";
import { categoryChoices, PlanCategoryPicker } from "../src/client/PlanFields";
import { CategoryForm, MoneyMove } from "../src/client/Targets";

const from = "2028-01-01",
  today = "2028-01-18";
function imported() {
  const d = initial(today);
  d.accounts = [
    {
      id: "bank",
      name: "Checking",
      kind: "cash",
      balance: 100000,
      date: from,
      currency: "USD",
    },
  ];
  d.categories = [
    { id: "food", name: "Food", icon: "utensils" },
    { id: "buy", name: "Groceries", parentId: "food" },
    { id: "eat", name: "Dining out", parentId: "food" },
    { id: "rice", name: "Rice", parentId: "buy" },
    { id: "travel", name: "Transit" },
    { id: "home", name: "Housing" },
  ];
  d.transactions = [
    {
      id: "purchase",
      date: today,
      type: "expense",
      accountId: "bank",
      source: "csv",
      categoryId: "rice",
      amount: -1700,
      payee: "Market",
    },
  ];
  return d;
}
const first = {
  kind: "budget",
  value: {
    id: "food-limit",
    name: "Meals",
    from,
    amount: 5000,
    categories: ["food"],
    rollover: true,
  },
} as const satisfies Action;
function render(data: Data, node: ReactNode, edit = true, owner = edit) {
  const ctx = {
    data,
    day: today,
    today,
    result: calculate(data, today),
    household: { id: "test" },
    session: { userId: "test" },
    owner,
    edit,
  } as Workspace;
  return renderToStaticMarkup(
    <Context.Provider value={ctx}>{node}</Context.Provider>,
  );
}

describe("Plan setup and permissions", () => {
  it("offers bank linking to owners and manual accounts to editors", () => {
    const d = initial(today);
    expect(render(d, <Plan />)).toContain("Connect bank");
    expect(render(d, <Plan />, true, false)).toContain("Add account");
    expect(render(d, <Plan />, true, false)).not.toContain("Connect bank");
    expect(render(d, <Plan />, false)).not.toContain(">Add account<");
  });
  it("keeps imported purchases available without inferring any limits", () => {
    const d = imported();
    const home = render(d, <Plan />);
    expect(home).toContain("Set up budget");
    expect(home).toContain("Outside budget");
    expect(home).not.toContain("Edit limit for");
    expect(render(d, <PlanEditor />)).toMatch(
      /Period &amp; accounts.*Budget period.*Start date.*Resets.*Included accounts.*Checking.*Continue/,
    );
    expect(d.targets).toEqual([]);
  });
  it("keeps a committed calendar when only dated events exist", () => {
    const d = imported();
    d.plans = [
      { type: "accounts", period: from, id: "included", accounts: ["bank"] },
    ];
    const html = render(d, <PlanEditor />);
    expect(html).toContain("Existing schedules use this period");
    expect(html).not.toContain("Start date");
    expect(html).toContain("January 2028");
  });
  it("uses the current cycle and a real preview with zero changes on cancel", () => {
    const d = imported();
    const original = structuredClone(d);
    const schedule = { unit: "month" as const, interval: 1, anchor: from };
    expect(
      currentCycle({ ...schedule, anchor: "2028-01-19" }, today),
    ).toBeUndefined();
    expect(currentCycle({ ...schedule, unit: "week" }, today)).toBeUndefined();
    const cycle = currentCycle(schedule, today)!;
    expect(cycle).toEqual({ start: from, end: "2028-02-01" });
    const p = previewBudget(
      d,
      [
        { kind: "settings", value: { ...d.settings, schedule } },
        {
          kind: "plan",
          value: {
            id: "scope",
            type: "accounts",
            period: from,
            accounts: ["bank"],
          },
        },
        {
          kind: "budget",
          value: {
            ...first.value,
            schedule: { unit: "week", interval: 1, anchor: from },
          },
        },
      ],
      cycle,
      first.value.id,
    );
    expect(p).toMatchObject({ target: 25000, spent: 1700, remaining: 23300 });
    expect(d).toEqual(original);
  });
  it("shows specific actions without a pencil, and hides editing from viewers", () => {
    const d = applyActions(imported(), first);
    const home = render(d, <Plan />);
    expect(home).toContain("Period &amp; accounts");
    expect(home).toContain("Add budget");
    expect(home).not.toContain("Manage categories");
    expect(home).toContain("Edit limit for Meals");
    expect(home).not.toMatch(/pencil|Edit target/i);
    const read = render(d, <Plan />, false);
    expect(read).toContain("Open Meals details");
    expect(read).toContain("View Meals spending, $17.00");
    expect(read).not.toMatch(
      /Add budget|Add envelope|Edit limit|Manage categories/,
    );
    expect(render(d, <PlanEditor categoryId="travel" />)).toMatch(
      /Budget name.*value="Transit".*Repeats.*Once.*Weekly.*Custom.*Roll over unused limit/,
    );
  });
});

describe("Plan assignments and navigation", () => {
  it("allows only non-overlapping category branches and shows their current owners", () => {
    const d = imported();
    const taken = new Map([["buy", "Market"]]);
    const choices = categoryChoices(d.categories, [], taken, from);
    expect(choices.find((o) => o.value === "food")?.owner).toBe("Market");
    expect(choices.find((o) => o.value === "rice")?.owner).toBe("Market");
    expect(choices.find((o) => o.value === "eat")?.owner).toBeUndefined();
    const free = categoryChoices(
      d.categories,
      ["rice", "travel"],
      new Map(),
      from,
    );
    expect(free.find((o) => o.value === "food")!.next()).toEqual([
      "travel",
      "food",
    ]);
    const markup = render(
      d,
      <PlanCategoryPicker
        value={[]}
        taken={taken}
        day={from}
        onChange={() => {}}
      />,
    );
    expect(markup).toContain("In Market");
    expect(markup).toContain('aria-label="Food › Groceries" disabled=""');
  });
  it("opens the correct destination, including unplanned categories without activity", () => {
    const d = applyActions(imported(), first);
    const plan = spendingPlan(d, calculate(d, today));
    expect(resolvePlanLink(d, today, plan, { categoryId: "rice" })).toEqual({
      budgetId: "food-limit",
      categoryId: "rice",
    });
    expect(resolvePlanLink(d, today, plan, { categoryId: "travel" })).toEqual({
      outside: true,
      categoryId: "travel",
    });
    expect(
      resolvePlanLink(d, today, plan, {
        section: "envelopes",
        categoryId: "home",
      }),
    ).toEqual({ envelope: true, categoryId: "home" });
  });
  it("uses the suite panel with a labelled close action for details", () => {
    const html = render(
      imported(),
      <PlanPanels>
        <PlanPanel title="Food" onClose={() => {}}>
          <p>Spending by category</p>
        </PlanPanel>
      </PlanPanels>,
    );
    expect(html).toContain('class="suite-panel budget-panel pp-panel"');
    expect(html).toContain('aria-label="Close details"');
    expect(html).toContain("Spending by category");
  });
  it("does not let one rule in a split or merge be cancelled independently", () => {
    const feb = "2028-02-01",
      mar = "2028-03-01";
    const lines = [
      { categoryId: "buy", amount: 3500, weight: 7 },
      { categoryId: "eat", amount: 1500, weight: 3 },
    ];
    const d = applyActions(imported(), [
      first,
      {
        kind: "plan",
        value: {
          type: "split",
          period: feb,
          id: "split",
          categoryId: "food",
          lines,
        },
      },
      {
        kind: "plan",
        value: {
          type: "merge",
          period: mar,
          id: "merge",
          categoryId: "food",
          amount: 5000,
          lines,
        },
      },
      {
        kind: "budget",
        value: {
          ...first.value,
          from: feb,
          name: "House",
          id: "home-limit",
          categories: ["home"],
        },
      },
    ]);
    expect(canCancelBudgetChange(d, "buy", feb, today)).toBe(false);
    expect(canCancelBudgetChange(d, "eat", feb, today)).toBe(false);
    expect(canCancelBudgetChange(d, "food-limit", mar, today)).toBe(false);
    expect(canCancelBudgetChange(d, "home-limit", feb, today)).toBe(true);
    expect(canCancelBudgetChange(d, "home-limit", feb, mar)).toBe(false);
  });
  it("keeps categories independent from the budget editor", () => {
    const d = applyActions(imported(), first);
    const category = render(d, <CategoryForm category={d.categories[0]} />);
    expect(category).toContain("Add subcategory");
    expect(category).not.toMatch(/Budget name|Roll over|Limit \(USD\)|Repeats/);
    expect(render(d, <CategoryTree query="Rice" />)).toContain(
      "Food › Groceries › Rice",
    );
  });
  it("shows recurring or temporary limits and an immediate preview, including intentional zero", () => {
    const d = applyActions(imported(), [
      first,
      {
        kind: "override",
        value: { categoryId: first.value.id, amount: 0, period: from },
      },
    ]);
    const row = spendingPlan(d, calculate(d, today)).budgets[0];
    const html = render(d, <LimitEdit row={row} />);
    expect(html).toContain("This and future periods");
    expect(html).toContain("This period");
    expect(html).toContain("Restore regular limit");
    expect(html).toContain("-$17.00");
  });
  it("previews both remaining balances for a move between named budgets", () => {
    const d = applyActions(imported(), [
      first,
      {
        kind: "budget",
        value: {
          ...first.value,
          id: "ride",
          name: "Commute",
          categories: ["travel"],
        },
      },
    ]);
    d.transactions.push({
      ...d.transactions[0],
      id: "trip",
      categoryId: "travel",
      amount: -5500,
    });
    const html = render(d, <MoneyMove to="ride" />);
    expect(html).toContain("Move limit");
    expect(html).toContain("$33.00 → $28.00");
    expect(html).toContain("-$5.00 → $0.00");
    expect(d.plans).toBeUndefined();
  });
});
