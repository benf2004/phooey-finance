import { describe, expect, it } from "vitest";
import { applyActions } from "../src/actions";
import { backupEnvelope, planRestore, previewRestore } from "../src/backup";
import { calculate } from "../src/engine";
import { initial } from "../src/initial";
import type { BudgetAction } from "../src/named";

const jan = "2028-01-01";
const feb = "2028-02-01";
const cafe = { categoryId: "cafe", amount: 1500 };
const dining = { categoryId: "dining", amount: 2500 };

function household() {
  const d = initial(jan);
  d.categories = [
    { id: "food", name: "Food" },
    { id: "dining", name: "Dining", parentId: "food" },
    { id: "cafe", name: "Cafe", parentId: "dining" },
    { id: "travel", name: "Travel" },
  ];
  return d;
}

function limit(
  category: string,
  amount: number,
  extra: Partial<Extract<BudgetAction, { kind: "budget" }>["value"]> = {},
): BudgetAction {
  return {
    kind: "budget",
    value: {
      id: "limit-" + category,
      name: category,
      categories: [category],
      from: feb,
      amount,
      rollover: true,
      ...extra,
    },
  };
}

function combine() {
  return limit("food", 6000, { absorb: ["limit-cafe"], limits: [cafe] });
}

describe("Restoring nested limits", () => {
  it("offers a single choice when the new parent retires a child from the same period", () => {
    const current = applyActions(household(), [
      limit("cafe", 1000, { from: jan }),
      limit("cafe", 1500),
    ]);
    const original = structuredClone(current);
    const file = backupEnvelope(
      applyActions(structuredClone(current), [
        combine(),
        limit("travel", 4000),
      ]),
    );
    const preview = planRestore(current, file, "merge");
    expect(preview.conflicts).toMatchObject([
      {
        name: "Linked limits and rollover",
        current: expect.stringContaining("USD 15.00"),
        backup: expect.stringContaining("USD 60.00"),
      },
    ]);
    expect(preview.next.plans).toEqual([]);
    expect(calculate(preview.next, feb).planned).toMatchObject({
      target: 5500,
      carry: 1000,
    });
    const saved = planRestore(current, file, "merge", {
      [preview.conflicts[0].key]: "backup",
    }).next;
    expect(saved.plans).toHaveLength(1);
    expect(calculate(saved, feb).planned).toMatchObject({
      target: 10000,
      carry: 1000,
    });
    expect(calculate(saved, jan).planned).toEqual(
      calculate(current, jan).planned,
    );
    expect(planRestore(saved, file, "merge")).toMatchObject({
      added: 0,
      removed: 0,
      updated: 0,
      conflicts: [],
    });
    expect(current).toEqual(original);
  });

  it("can restore the independent limit without keeping a stale transfer or removing unrelated records", () => {
    const old = applyActions(household(), limit("cafe", 1500));
    const file = backupEnvelope(old);
    const now = applyActions(structuredClone(old), [
      combine(),
      limit("travel", 4000),
    ]);
    const preview = planRestore(now, file, "merge");
    expect(preview.next.plans).toHaveLength(1);
    expect(preview.conflicts).toHaveLength(1);
    const saved = planRestore(now, file, "merge", {
      [preview.conflicts[0].key]: "backup",
    });
    expect(saved.removed).toBe(2);
    expect(saved.next.plans).toEqual([]);
    expect(calculate(saved.next, feb).planned?.target).toBe(5500);
  });

  it("keeps conflict choices available when a later edit requires the new parent", () => {
    const current = applyActions(household(), limit("cafe", 1500));
    const march = "2028-03-01";
    const file = backupEnvelope(
      applyActions(structuredClone(current), [
        combine(),
        limit("food", 7000, { from: march, limits: [cafe] }),
      ]),
    );
    const preview = previewRestore(current, file, "merge");
    expect(preview.next).toBeUndefined();
    expect(preview.conflicts).toHaveLength(1);
    expect(() => planRestore(current, file, "merge")).toThrow(/overlap/);
    const selected = planRestore(current, file, "merge", {
      [preview.conflicts[0].key]: "backup",
    });
    expect(calculate(selected.next, march).planned?.target).toBe(7000);
  });

  it("groups a second conversion with the original rollover and rejects incomplete files", () => {
    const current = applyActions(household(), [
      limit("cafe", 1500),
      limit("dining", 2500, { absorb: ["limit-cafe"], limits: [cafe] }),
    ]);
    const file = backupEnvelope(
      applyActions(
        structuredClone(current),
        limit("food", 6000, {
          absorb: ["limit-dining"],
          limits: [dining, cafe],
        }),
      ),
    );
    const preview = planRestore(current, file, "merge");
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.next.plans).toEqual(current.plans);
    const saved = planRestore(current, file, "merge", {
      [preview.conflicts[0].key]: "backup",
    });
    expect(saved.next.plans).toEqual(file.data.plans);
    expect(calculate(saved.next, feb).planned?.target).toBe(6000);
    file.data.targets = file.data.targets.filter(
      (t) => t.categoryId !== "limit-cafe",
    );
    expect(() => planRestore(current, file, "merge")).toThrow(
      /original limits/,
    );
  });
});
