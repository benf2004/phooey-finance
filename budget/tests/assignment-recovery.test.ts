import { it, expect } from "vitest";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import { applyActions } from "../src/actions";
import {
  collisions,
  compareAssignments,
} from "../src/client/ReviewAssignments";
import { migrateBudgets, spendingPlan } from "../src/named";

const start = "2027-01-01",
  feb = "2027-02-01",
  march = "2027-03-01";
function setup() {
  const d = initial(start);
  d.categories = [
    { id: "parent", name: "Food" },
    { id: "child", name: "Coffee", parentId: "parent" },
    { id: "meals", name: "Meals", parentId: "parent" },
  ];
  d.accounts = [
    {
      id: "bank",
      name: "Bank",
      date: start,
      kind: "cash",
      balance: 100000,
      currency: "USD",
    },
  ];
  d.transactions = [
    {
      id: "cafe",
      accountId: "bank",
      payee: "Cafe",
      date: start,
      type: "expense",
      categoryId: "child",
      amount: -1000,
    },
  ];
  return d;
}
it("keeps ambiguous legacy spending inspectable and verifies a correction before applying it", () => {
  const d = setup();
  d.targets = [
    { categoryId: "parent", from: start, amount: 5000, rollover: true },
    { categoryId: "child", from: start, amount: 2000, rollover: false },
  ];
  const before = structuredClone(d);
  expect(migrateBudgets(d)[0]).toContain("overlap");
  expect(calculate(d, start)).toMatchObject({
    outsideSpent: 1000,
    planned: { spent: 0 },
  });
  const preview = compareAssignments(d, collisions(d), ["parent"]);
  expect(preview.changes[0]).toMatchObject({
    before: { target: 7000, spent: 0 },
    after: { target: 5000, spent: 1000, remaining: 4000 },
  });
  expect(d).toEqual(before);
  applyActions(d, preview.actions);
  expect(migrateBudgets(d)).toEqual([]);
  expect(calculate(d, feb).planned?.carry).toBe(4000);
});
function sharedLimit() {
  const d = setup();
  d.categories.push({ id: "travel", name: "Travel" });
  d.budgets = [{ id: "shared", name: "Everyday" }];
  d.targets = [
    {
      categoryId: "shared",
      branches: ["child", "meals", "travel"],
      from: start,
      amount: 5000,
      rollover: false,
    },
    { categoryId: "child", from: start, amount: 2000, rollover: false },
    { categoryId: "meals", from: start, amount: 3000, rollover: false },
  ];
  return d;
}
it("removes both overlapping branches in one edit and keeps the period exception", () => {
  const d = sharedLimit();
  d.overrides = [{ categoryId: "shared", period: start, amount: 4000 }];
  const before = structuredClone(d);
  const preview = compareAssignments(d, collisions(d), ["child", "meals"]);
  expect(d).toEqual(before);
  expect(preview.actions).toMatchObject([
    { kind: "target", value: { categoryId: "shared", branches: ["travel"] } },
    { kind: "override", value: d.overrides[0] },
  ]);
  applyActions(d, preview.actions);
  expect(collisions(d)).toEqual([]);
  expect(calculate(d, start).planned).toMatchObject({
    target: 9000,
    spent: 1000,
  });
  expect(calculate(d, feb).planned?.target).toBe(10000);
});
it("offers each disputed branch once when the same two limits share several", () => {
  const d = sharedLimit();
  d.categories.push({ id: "tea", name: "Tea", parentId: "child" });
  d.budgets!.push({ id: "second", name: "Restaurants" });
  d.targets = [
    d.targets[0],
    { ...d.targets[1], categoryId: "second", branches: ["child", "meals"] },
  ];
  const rows = collisions(d);
  expect(rows.map((r) => r.id)).toEqual(["child", "meals"]);
  const preview = compareAssignments(d, rows, ["second", "shared"]);
  applyActions(d, preview.actions);
  expect(collisions(d)).toEqual([]);
  expect(d.targets).toMatchObject([
    { categoryId: "shared", branches: ["meals", "travel"] },
    { categoryId: "second", branches: ["child"] },
  ]);
});
it("keeps earlier branch removals when the last branch leaves in a later period", () => {
  const d = sharedLimit();
  d.targets[0].branches = ["child", "meals"];
  d.targets[2].from = feb;
  const preview = compareAssignments(d, collisions(d), ["child", "meals"]);
  expect(preview.actions).toMatchObject([
    { kind: "target", value: { from: start, branches: ["meals"] } },
    { kind: "endBudget", id: "shared", from: feb },
  ]);
  applyActions(d, preview.actions);
  expect(collisions(d)).toEqual([]);
  expect(calculate(d, start).planned?.target).toBe(7000);
  expect(calculate(d, feb).planned?.target).toBe(5000);
});
it("preserves a named root's identity through a split, correction and merge", () => {
  const d = setup();
  applyActions(d, {
    kind: "budget",
    value: {
      id: "groceries",
      name: "At home",
      from: start,
      amount: 6000,
      categories: ["parent"],
      rollover: true,
    },
  });
  const lines = [
    { categoryId: "child", amount: 4000, weight: 4 },
    { categoryId: "meals", amount: 1000, weight: 1 },
  ];
  applyActions(d, {
    kind: "plan",
    value: {
      type: "split",
      categoryId: "parent",
      period: feb,
      id: "first",
      lines,
    },
  });
  const carry = () =>
    spendingPlan(d, calculate(d, feb)).budgets.map((b) => b.carry);
  expect(carry()).toEqual([4000, 1000]);
  d.transactions[0].amount = -2000;
  expect(carry()).toEqual([3200, 800]);
  applyActions(d, {
    kind: "plan",
    value: {
      type: "merge",
      period: march,
      id: "second",
      categoryId: "parent",
      amount: 5000,
      lines,
    },
  });
  expect(spendingPlan(d, calculate(d, march)).budgets).toMatchObject([
    { budgetId: "groceries", name: "At home", carry: 9000 },
  ]);
});
