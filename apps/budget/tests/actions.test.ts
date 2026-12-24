import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyActions } from "../src/actions";
import { demo } from "../src/demo";
import { calculate, dateInZone, periodAt } from "../src/engine";
import { initial } from "../src/initial";
import type { Action, Data, Schedule } from "../src/model";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const grocery = "groceries";
function household() {
  return applyActions(initial("2026-11-01"), {
    kind: "category",
    value: { id: grocery, name: "Groceries" },
  });
}
function target(
  from: string,
  amount: number,
  rollover = false,
  schedule?: Schedule,
): Action {
  return {
    kind: "target",
    value: { categoryId: grocery, from, amount, rollover, schedule },
  };
}
function exception(period: string, amount: number): Action {
  return { kind: "override", value: { categoryId: grocery, period, amount } };
}
function changeCalendar(
  data: Data,
  anchor: string,
  interval = 10,
  unit: Schedule["unit"] = "day",
) {
  return applyActions(data, {
    kind: "settings",
    value: { ...data.settings, schedule: { anchor, unit, interval } },
  });
}

describe("target commands", () => {
  it("distinguishes a one-time amount, a recurring change, and an explicit zero", () => {
    const data = household();
    const planned = () =>
      ["2026-11-12", "2026-12-31", "2027-01-15", "2027-02-12"].map(
        (date) => calculate(data, date).target,
      );
    applyActions(data, [
      target("2026-11-01", 50000),
      exception("2026-12-01", 65000),
      exception("2027-02-01", 0),
    ]);
    expect(planned()).toEqual([50000, 65000, 50000, 0]);
    applyActions(data, target("2026-12-01", 62500));
    expect(planned()).toEqual([50000, 62500, 62500, 0]);
    expect(data.overrides).toEqual([
      { categoryId: grocery, period: "2027-02-01", amount: 0 },
    ]);
    applyActions(data, {
      kind: "clearOverride",
      categoryId: grocery,
      period: "2027-02-01",
    });
    expect(planned()).toEqual([50000, 62500, 62500, 62500]);
    applyActions(data, target("2026-12-01", 70000));
    expect(data.targets).toHaveLength(2);
    expect(planned()).toEqual([50000, 70000, 70000, 70000]);
  });
  it("rejects mid-period amounts, missing categories, and currency changes with saved plans", () => {
    const data = household();
    applyActions(data, target("2026-12-01", 10000));
    const before = structuredClone(data);
    for (const invalid of [
      target("2026-12-15", 20000),
      exception("2026-12-15", 20000),
      {
        kind: "override",
        value: { categoryId: "missing", amount: 100, period: "2026-12-01" },
      },
      { kind: "settings", value: { ...data.settings, currency: "CAD" } },
    ] as Action[]) {
      expect(() => applyActions(data, invalid)).toThrow();
      expect(data).toEqual(before);
    }
  });
  it("keeps rollover enabled during a spread bill and restores normal editing after deletion", () => {
    const data = household();
    applyActions(data, [
      {
        kind: "account",
        value: {
          id: "cash",
          name: "Checking",
          kind: "cash",
          balance: 20000,
          currency: "USD",
          date: "2026-12-01",
        },
      },
      {
        kind: "bill",
        value: {
          id: "b",
          name: "Membership",
          mode: "spread",
          accountId: "cash",
          categoryId: grocery,
          amount: -10001,
          from: "2026-12-01",
          due: "2027-02-10",
        },
      },
    ]);
    expect(calculate(data, "2027-02-10").rows[0]).toMatchObject({
      rollover: true,
      carry: 6666,
      target: 3335,
      available: 10001,
    });
    expect(() =>
      applyActions(data, target("2027-01-01", 10000, false)),
    ).toThrow();
    applyActions(data, [
      { kind: "delete", entity: "bill", id: "b" },
      target("2027-01-01", 10000, false),
    ]);
    expect(calculate(data, "2027-02-10").rows[0]).toMatchObject({
      rollover: false,
      carry: 0,
      target: 10000,
    });
  });
});

describe("versioned household calendar", () => {
  it("preserves old dates and replays a corrected purchase across a new period length", () => {
    const data = household();
    const entry = {
      id: "lunch",
      accountId: "card",
      categoryId: grocery,
      type: "expense" as const,
      date: "2026-12-31",
      payee: "Market",
      amount: -42000,
    };
    applyActions(data, [
      {
        kind: "account",
        value: {
          id: "card",
          name: "Card",
          kind: "credit",
          balance: 0,
          date: "2026-11-01",
          currency: "USD",
        },
      },
      target("2026-12-01", 50000, true),
      { kind: "transaction", value: entry },
    ]);
    const original = calculate(data, "2026-12-31").rows;
    expect(() => changeCalendar(data, "2026-12-21")).toThrow();
    changeCalendar(data, "2027-01-01");
    applyActions(
      data,
      target("2027-01-01", 15000, true, {
        anchor: "2027-01-01",
        unit: "week",
        interval: 1,
      }),
    );
    expect(calculate(data, "2026-12-31").rows).toEqual(original);
    expect(calculate(data, "2027-01-10")).toMatchObject({
      period: { start: "2027-01-01", end: "2027-01-11" },
      target: 30000,
      carry: 8000,
      available: 38000,
    });
    applyActions(data, {
      kind: "transaction",
      value: { ...entry, amount: -49000 },
    });
    expect(calculate(data, "2027-01-11")).toMatchObject({
      target: 15000,
      carry: 31000,
      available: 46000,
    });
    applyActions(data, { kind: "delete", entity: "transaction", id: "lunch" });
    expect(calculate(data, "2027-01-11")).toMatchObject({
      carry: 80000,
      available: 95000,
    });
  });
  it("uses the household's local date when deciding the next change boundary", () => {
    const data = household();
    vi.setSystemTime(new Date("2027-01-01T01:30:00Z"));
    applyActions(data, [
      {
        kind: "settings",
        value: { ...data.settings, timeZone: "America/Los_Angeles" },
      },
      target("2026-12-01", 10000),
    ]);
    changeCalendar(data, "2027-01-01", 1, "week");
    expect(periodAt(data, "2026-12-31")).toEqual({
      start: "2026-12-01",
      end: "2027-01-01",
    });
    expect(periodAt(data, "2027-01-01")).toEqual({
      start: "2027-01-01",
      end: "2027-01-08",
    });
  });
  it("preserves completed versions when a pending change is replaced and a later one follows", () => {
    const data = household();
    applyActions(data, target("2026-12-01", 10000, true));
    changeCalendar(data, "2027-01-01", 1, "week");
    changeCalendar(data, "2027-01-01", 10);
    vi.setSystemTime(new Date("2027-01-18T12:00:00Z"));
    changeCalendar(data, "2027-01-21", 2, "week");
    expect(data.settings.history?.map((s) => s.anchor)).toEqual([
      "2026-11-01",
      "2027-01-01",
    ]);
    expect(periodAt(data, "2027-01-20")).toEqual({
      start: "2027-01-11",
      end: "2027-01-21",
    });
    expect(periodAt(data, "2027-01-22")).toEqual({
      start: "2027-01-21",
      end: "2027-02-04",
    });
    expect(calculate(data, "2027-01-22").available).toBe(40000);
  });
  it("preserves the old calendar even if only a one-time target exists", () => {
    const data = household();
    applyActions(data, exception("2026-12-01", 12300));
    expect(() => changeCalendar(data, "2026-12-05")).toThrow();
    changeCalendar(data, "2027-01-01");
    expect(calculate(data, "2026-12-25").target).toBe(12300);
    expect(calculate(data, "2027-01-01").target).toBe(0);
  });
  it.each([target("2027-02-01", 15000), exception("2027-02-01", 15000)])(
    "rejects a calendar that strands a future $kind between new period starts",
    (action) => {
      const data = household();
      applyActions(data, action);
      const old = structuredClone(data);
      expect(() => changeCalendar(data, "2027-01-01")).toThrow();
      expect(data).toEqual(old);
      changeCalendar(data, "2027-01-01", 1, "twice-monthly");
      expect(calculate(data, "2027-02-01").target).toBe(15000);
    },
  );
});

describe("sample household", () => {
  it("opens on a calculated budget with enough history and keeps edits local to the sample", () => {
    const data = demo(),
      day = dateInZone(data.settings.timeZone);
    const first = calculate(data, day);
    expect(first.rows.length).toBeGreaterThan(1);
    expect(first.spent).toBe(first.report.expenses);
    expect(first.remaining).toBe(first.target + first.carry - first.spent);
    expect(first.forecast.dailyAverage).not.toBeNull();
    expect(first.forecast.events.length).toBeGreaterThan(0);
    const row = first.rows.find((r) => r.name === "Groceries")!;
    applyActions(data, {
      kind: "override",
      value: {
        categoryId: row.categoryId,
        period: first.period.start,
        amount: row.target + 700,
      },
    });
    expect(calculate(data, day).remaining).toBe(first.remaining + 700);
    expect(calculate(demo(), day).remaining).toBe(first.remaining);
  });
});

describe("clearing future recurring changes", () => {
  const remove = (from: string, categoryId = grocery): Action => ({
    kind: "clearTarget",
    categoryId,
    from,
  });
  it("removes only the selected version, preserves exceptions, and restores the prior amount", () => {
    const data = household();
    applyActions(data, [
      target("2026-11-01", 35000),
      target("2027-01-01", 50000),
      target("2027-03-01", 62500),
      { kind: "category", value: { id: "transit", name: "Transit" } },
      {
        kind: "target",
        value: {
          categoryId: "transit",
          from: "2027-01-01",
          amount: 3000,
          rollover: false,
        },
      },
      exception("2027-01-01", 0),
      exception("2027-04-01", 65000),
    ]);
    const exceptions = structuredClone(data.overrides);
    applyActions(data, remove("2027-01-01"));
    expect(data.overrides).toEqual(exceptions);
    expect(data.targets).toHaveLength(3);
    expect(calculate(data, "2027-01-12").target).toBe(3000);
    expect(calculate(data, "2027-02-12").target).toBe(38000);
    expect(calculate(data, "2027-03-12").target).toBe(65500);
    expect(calculate(data, "2027-04-12").target).toBe(68000);
    expect(() => applyActions(data, remove("2027-01-01"))).toThrow();
  });
  it("unblocks a schedule change after clearing the misaligned target", () => {
    const data = household();
    applyActions(data, [
      target("2026-11-01", 15000),
      target("2027-02-01", 20000),
    ]);
    expect(() => changeCalendar(data, "2027-01-01")).toThrow();
    applyActions(data, remove("2027-02-01"));
    changeCalendar(data, "2027-01-01");
    expect(calculate(data, "2027-02-01")).toMatchObject({
      period: { start: "2027-01-31", end: "2027-02-10" },
      target: 15000,
    });
  });
  it("rejects started, missing, invalid and misaligned changes without altering a rule", () => {
    const data = household();
    applyActions(data, [
      target("2026-11-01", 10000),
      target("2026-12-01", 20000),
      target("2027-01-01", 30000),
    ]);
    const before = structuredClone(data);
    for (const cmd of [
      remove("2026-11-01"),
      remove("2026-12-01"),
      remove("2027-01-01", "missing"),
      remove("2027-01-02"),
      remove("2027-02-01"),
      remove("2027-02-29"),
    ]) {
      expect(() => applyActions(data, cmd)).toThrow();
      expect(data).toEqual(before);
    }
  });
  it("uses the household's midnight to determine whether a change has started", () => {
    const data = household();
    applyActions(data, [
      {
        kind: "settings",
        value: { ...data.settings, timeZone: "America/Los_Angeles" },
      },
      target("2027-01-01", 50000),
    ]);
    vi.setSystemTime(new Date("2027-01-01T07:59:59Z"));
    expect(
      applyActions(structuredClone(data), remove("2027-01-01")).targets,
    ).toHaveLength(0);
    vi.setSystemTime(new Date("2027-01-01T08:00:00Z"));
    expect(() => applyActions(data, remove("2027-01-01"))).toThrow();
    expect(data.targets).toHaveLength(1);
  });
});
