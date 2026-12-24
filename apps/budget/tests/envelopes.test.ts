import { describe, expect, it } from "vitest";
import { initial } from "../src/initial";
import { addDays, dateInZone } from "../src/engine-calendar";
import {
  applyEnvelope,
  envelopeFor,
  envelopeSummary,
  runFunding,
  validateEnvelopes,
  type Envelope,
} from "../src/envelopes";
import type { Bill, Data, Transaction } from "../src/model";

const today = "2028-01-31";
const later = addDays(today, 1);
const next = "2028-02-29";
const trip: Envelope = {
  id: "trip",
  name: "Vacation",
  from: today,
  target: 50000,
  categories: ["travel"],
};
const schedule = { anchor: today, interval: 1, unit: "month" as const };
const auto: Envelope = {
  ...trip,
  contribution: 12000,
  schedule,
  due: "2028-06-01",
};
const repairs: Envelope = {
  ...auto,
  id: "repairs",
  categories: ["repair"],
  name: "Repairs",
  contribution: 8000,
  due: "2028-02-28",
};
function home(balance = 56000) {
  const d = initial(today);
  d.accounts = [
    {
      id: "checking",
      name: "Checking",
      balance,
      date: today,
      currency: "USD",
      kind: "cash",
    },
    {
      id: "savings",
      name: "Savings",
      balance: 200000,
      date: today,
      currency: "USD",
      kind: "cash",
    },
    {
      id: "card",
      name: "Everyday card",
      balance: 0,
      date: today,
      currency: "USD",
      kind: "credit",
      creditLimit: 300000,
    },
  ];
  d.categories = ["food", "repair", "travel", "rent"].map((id) => ({
    id,
    name: id,
  }));
  d.categories.push({
    id: "meals",
    name: "Vacation meals",
    parentId: "travel",
  });
  d.targets = [
    { from: "2028-01-01", categoryId: "food", amount: 48000, rollover: true },
  ];
  choose(d, ["checking"]);
  return d;
}
function choose(d: Data, accounts: string[], days = 30) {
  applyEnvelope(
    d,
    { kind: "funding", value: { id: "household", accounts, days } },
    today,
  );
}
function create(d: Data, value = trip, opening = 0) {
  applyEnvelope(d, { kind: "envelope", value, opening }, today);
}
function buy(partial: Partial<Transaction> = {}): Transaction {
  return {
    id: "buy",
    accountId: "checking",
    categoryId: "meals",
    date: today,
    payee: "Dinner",
    type: "expense",
    amount: -5000,
    ...partial,
  };
}
function scheduled(partial: Partial<Bill> = {}): Bill {
  return {
    id: "rent",
    accountId: "checking",
    categoryId: "rent",
    name: "Rent",
    from: today,
    due: later,
    mode: "scheduled",
    amount: -30000,
    ...partial,
  };
}
const summary = (d: Data, date = today) => envelopeSummary(d, date);

describe("real household cash", () => {
  it("separates cash from limits and refunds actual portions, even after a category move", () => {
    const d = home();
    create(d, trip, 20000);
    expect(summary(d)).toMatchObject({
      available: 36000,
      held: 20000,
      cash: 56000,
    });
    expect(d.transactions).toHaveLength(0);
    d.transactions.push(buy());
    expect(summary(d)).toMatchObject({
      available: 36000,
      held: 15000,
      cash: 51000,
    });
    d.categories.at(-1)!.moves = [
      { from: "2027-01-01", parentId: "travel" },
      { from: later, parentId: "food" },
    ];
    d.transactions.push(
      buy({ id: "refund", refundOf: "buy", amount: 1500, date: later }),
    );
    expect(envelopeFor(d, "meals", later)).toBeUndefined();
    expect(summary(d, later)).toMatchObject({
      available: 36000,
      cash: 52500,
      held: 16500,
    });
    d.transactions[0].amount = -26000;
    const s = summary(d, later);
    expect(s.rows[0]).toMatchObject({ balance: 0, uncovered: 4500 });
    expect(s.issues.join()).toMatch(/uncovered/);
    expect(d.targets[0].amount).toBe(48000);
  });
  it("preserves excluded cash activity and the household account filter without double-counting a split", () => {
    const d = home();
    create(d, trip, 20000);
    d.plans = [
      {
        id: "plan",
        type: "accounts",
        period: "2028-01-01",
        accounts: ["checking"],
      },
    ];
    d.transactions.push(
      buy({
        splits: [
          { categoryId: "food", amount: -3200 },
          { categoryId: "meals", amount: -1800 },
        ],
      }),
      buy({ id: "excluded", excluded: true }),
      buy({ id: "other", accountId: "savings" }),
      buy({ id: "tomorrow", date: later }),
    );
    expect(summary(d)).toMatchObject({
      held: 18200,
      cash: 46000,
      available: 27800,
    });
    d.transactions.push(
      buy({ id: "return", refundOf: "buy", refundSplit: 1, amount: 800 }),
    );
    expect(summary(d).rows[0].spent).toBe(1000);
    choose(d, ["savings"]);
    expect(summary(d)).toMatchObject({ cash: 195000, held: 19000 });
    expect(d.plans[0]).toMatchObject({ accounts: ["checking"] });
  });
  it("does not fund envelopes with a balance reconstructed from a future opening", () => {
    const d = home();
    d.accounts[0].date = later;
    d.transactions.push(buy());
    expect(summary(d).cash).toBe(0);
    expect(summary(d, later).cash).toBe(56000);
  });
  it("uses closing snapshots, detects a changed bank source and preserves reservations when scope shrinks", () => {
    const d = home();
    d.accounts[0].providerId = "bank-handle";
    d.transactions.push(buy());
    expect(summary(d).available).toBe(0);
    choose(d, ["checking"]);
    create(d, trip, 20000);
    expect(summary(d)).toMatchObject({ cash: 56000, held: 15000 });
    d.observations = [{ accountId: "checking", date: later, balance: 30000 }];
    d.transactions.push(
      buy({ id: "already", date: later, categoryId: "food" }),
    );
    expect(summary(d, later).cash).toBe(30000);
    d.transactions.push(
      buy({ id: "after", date: addDays(later, 1), categoryId: "food" }),
    );
    expect(summary(d, addDays(later, 1)).cash).toBe(25000);
    expect(() => choose(d, ["card"])).toThrow(/cash/);
    choose(d, []);
    expect(summary(d)).toMatchObject({
      held: 15000,
      available: 0,
      shortfall: 15000,
    });
  });
  it("does not spend forecast deposits or count internal transfers, skipped items or out-of-window payments", () => {
    const d = home();
    choose(d, ["checking", "savings"]);
    d.bills = [
      scheduled({
        due: addDays(today, 29),
        changed: [{ date: addDays(today, 29), amount: -24000 }],
      }),
      scheduled({ id: "internal", toAccountId: "savings" }),
      scheduled({ id: "paused", paused: true }),
      scheduled({ id: "income", amount: 500000 }),
      scheduled({ id: "skipped", skipped: [later] }),
      scheduled({ id: "day31", due: addDays(today, 30) }),
    ];
    expect(summary(d)).toMatchObject({
      through: addDays(today, 29),
      available: 232000,
      bills: 24000,
    });
    d.transactions.push(
      buy({
        amount: -24000,
        categoryId: "rent",
        occurrence: "rent:" + addDays(today, 29),
      }),
    );
    expect(summary(d)).toMatchObject({ bills: 0, available: 232000 });
  });
  it("holds the spread amount until the corresponding payment rather than counting both", () => {
    const d = home();
    d.bills = [scheduled({ mode: "spread", from: "2028-01-01", due: later })];
    const s = summary(d);
    expect(s.bills).toBe(30000);
    expect(s.payments.find((p) => p.kind === "reserve")?.amount).toBe(15000);
    expect(s.payments.find((p) => p.kind === "bill")?.amount).toBe(15000);
    choose(d, ["checking"], 1);
    expect(summary(d).bills).toBe(15000);
  });
  it("protects unsettled card spending, nets the scheduled payment and clears it on the matched posting", () => {
    const d = home();
    create(d, trip, 20000);
    d.transactions.push(buy({ accountId: "card" }));
    expect(summary(d)).toMatchObject({
      available: 36000,
      held: 15000,
      cards: 5000,
      cash: 56000,
    });
    d.bills = [
      scheduled({ id: "payment", amount: -2000, toAccountId: "card" }),
    ];
    expect(summary(d)).toMatchObject({
      available: 36000,
      bills: 2000,
      cards: 3000,
    });
    d.transactions.push(
      buy({ accountId: "card", id: "refund", amount: 1000, refundOf: "buy" }),
    );
    expect(summary(d)).toMatchObject({
      available: 36000,
      held: 16000,
      bills: 2000,
      cards: 2000,
    });
    d.transactions.push(
      buy({
        id: "send",
        date: later,
        type: "transfer",
        transferId: "paid",
        occurrence: "payment:" + later,
        amount: -2000,
      }),
      buy({
        id: "receive",
        date: later,
        type: "transfer",
        transferId: "paid",
        accountId: "card",
        amount: 2000,
      }),
    );
    expect(summary(d, later)).toMatchObject({
      available: 36000,
      held: 16000,
      bills: 0,
      cards: 2000,
      cash: 54000,
    });
  });
  it("tracks manual adjustments against their original amount and ignores identical retries", () => {
    const d = home();
    create(d);
    const add = {
      kind: "allocate" as const,
      id: "fund1",
      amount: 12000,
      envelopeId: "trip",
    };
    applyEnvelope(d, add, today);
    applyEnvelope(d, add, today);
    expect(d.allocations).toHaveLength(1);
    expect(() => applyEnvelope(d, { ...add, amount: 200 }, today)).toThrow();
    applyEnvelope(
      d,
      { ...add, id: "release", amount: -4000, adjusts: add.id },
      today,
    );
    expect(summary(d).held).toBe(8000);
    expect(() =>
      applyEnvelope(
        d,
        { ...add, id: "release2", amount: -8100, adjusts: add.id },
        today,
      ),
    ).toThrow();
    validateEnvelopes(d);
  });
});

describe("contribution decisions", () => {
  it("reviews a whole short day in deadline order, reprices when cash changes, and commits one edited decision", () => {
    const d = home(10000);
    create(d, auto);
    create(d, repairs);
    expect(runFunding(d, today)).toBe(true);
    expect(summary(d).reviews[0].items).toMatchObject([
      { envelopeId: "repairs", requested: 8000, suggested: 8000 },
      { envelopeId: "trip", requested: 12000, suggested: 2000 },
    ]);
    expect(d.allocations ?? []).toHaveLength(0);
    expect(summary(d).available).toBe(10000);
    expect(runFunding(d, later)).toBe(false);
    const id = d.reviews![0].id;
    d.transactions.push(buy({ id: "new", categoryId: "food", amount: -2500 }));
    expect(summary(d).reviews[0].items[0].suggested).toBe(7500);
    const review = {
      kind: "reviewFunding" as const,
      id,
      items: [{ envelopeId: "repairs", amount: 8000 }],
    };
    expect(() => applyEnvelope(d, review, today)).toThrow(/available cash/);
    expect(d.allocations ?? []).toHaveLength(0);
    review.items[0].amount = 6800;
    applyEnvelope(d, review, today);
    expect(summary(d).rows.map((e) => e.balance)).toEqual([0, 6800]);
    expect(summary(d).reviews).toHaveLength(0);
    expect(() => applyEnvelope(d, review, today)).toThrow(/pending/);
    expect(runFunding(d, later)).toBe(false);
    validateEnvelopes(d);
  });
  it("keeps display order for ties and puts undated items last without committing partial amounts", () => {
    const d = home(13000);
    create(d, { ...auto, due: undefined });
    create(d, repairs);
    create(d, { ...repairs, id: "home", categories: ["rent"] });
    runFunding(d, today);
    expect(
      summary(d).reviews[0].items.map((i) => [i.envelopeId, i.suggested]),
    ).toEqual([
      ["repairs", 8000],
      ["home", 5000],
      ["trip", 0],
    ]);
    applyEnvelope(
      d,
      { kind: "reviewFunding", id: d.reviews![0].id, items: [] },
      today,
    );
    expect(runFunding(d, today)).toBe(false);
    expect(summary(d).held).toBe(0);
    validateEnvelopes(d);
  });
  it("honors the local day, clips month ends and caps contributions at the remaining goal", () => {
    const d = home();
    create(d, { ...auto, target: 18000 });
    create(d, { ...repairs, schedule: undefined, contribution: undefined });
    const nearMidnight = new Date("2028-02-29T01:00:00Z");
    expect(dateInZone("America/New_York", nearMidnight)).toBe("2028-02-28");
    expect(runFunding(d, today)).toBe(true);
    expect(summary(d).rows[0].next).toBe(next);
    expect(runFunding(d, dateInZone("America/New_York", nearMidnight))).toBe(
      false,
    );
    expect(runFunding(d, next)).toBe(true);
    expect(summary(d, next).rows[0].next).toBeUndefined();
    expect(d.allocations?.map((i) => i.amount)).toEqual([12000, 6000]);
    expect(runFunding(d, next)).toBe(false);
    expect(summary(d, next).rows[1].balance).toBe(0);
    validateEnvelopes(d);
  });
  it("resumes missed days once, without catch-up before activation, even after restore", () => {
    const d = home();
    create(d, {
      ...auto,
      schedule: { ...schedule, unit: "week" },
      target: 45000,
    });
    const fourth = addDays(today, 21);
    runFunding(d, fourth);
    expect(d.allocations?.map((a) => a.amount)).toEqual([
      12000, 12000, 12000, 9000,
    ]);
    const copy: Data = JSON.parse(JSON.stringify(d));
    validateEnvelopes(copy);
    expect(runFunding(copy, fourth)).toBe(false);
    copy.allocations!.push({ ...copy.allocations![0], id: "again" });
    expect(() => validateEnvelopes(copy)).toThrow(/occurrence/);
    expect(() =>
      create(home(), {
        ...auto,
        schedule: { ...schedule, anchor: "2027-11-01" },
      }),
    ).toThrow(/today/);
  });
  it("uses review for an overdue payment, unverified settlement, pending transaction or stale feed even when enough cash appears available", () => {
    for (const scenario of [
      "overdue",
      "pending",
      "ambiguous",
      "stale",
      "unknown",
    ]) {
      const d = home();
      create(d, auto);
      if (scenario === "overdue")
        d.bills = [
          scheduled({ from: "2028-01-28", due: "2028-01-29", amount: -900 }),
        ];
      if (scenario === "pending") d.transactions.push(buy({ pending: true }));
      if (scenario === "ambiguous")
        d.transactions.push(
          buy({ accountId: "card" }),
          buy({
            id: "unknown",
            accountId: "card",
            type: "transfer",
            amount: 5000,
          }),
        );
      if (scenario === "stale") {
        d.accounts[0].providerId = "linked";
        d.accounts[0].date = "2028-01-22";
        choose(d, ["checking"]);
      }
      if (scenario === "unknown") d.accounts[0].date = later;
      expect(runFunding(d, today)).toBe(true);
      expect(d.reviews?.[0].reason, scenario).toBeTruthy();
      expect(d.allocations ?? []).toHaveLength(0);
    }
  });
  it("keeps tracker progress separate and checks both conversions against one shared amount", () => {
    const d = home(100000);
    d.bills = [scheduled()];
    d.goals = ["one", "two", "three"].map((id) => ({
      id,
      name: id,
      accountId: "checking",
      balance: 0,
      target: 100000,
      contribution: 5000,
    }));
    expect(summary(d).trackers.map((t) => t.progress)).toEqual([
      100000, 100000, 100000,
    ]);
    expect(summary(d).held).toBe(0);
    const converted = { ...trip, target: 100000, goalId: "one" };
    create(d, converted, 50000);
    const second = {
      ...converted,
      id: "two",
      goalId: "two",
      categories: ["repair"],
    };
    expect(() => create(d, second, 25000)).toThrow(/cash/);
    expect(d.envelopes).toHaveLength(1);
    create(d, second, 20000);
    expect(() => create(d, { ...second, id: "again" })).toThrow(/reviewed/);
    applyEnvelope(d, { kind: "skipGoal", id: "three" }, today);
    expect(summary(d).trackers).toMatchObject([{ id: "three", skipped: true }]);
    expect(summary(d).available).toBe(0);
    expect(runFunding(d, later)).toBe(false);
    validateEnvelopes(d);
  });
});
describe("funding edits and late corrections", () => {
  it("keeps estimated balances and skipped trackers as historical evidence, never as allocations", () => {
    const d = home();
    d.goals = ["a", "b"].map((id) => ({
      id,
      name: id,
      target: 60000,
      balance: 100,
      contribution: 500,
      accountId: "checking",
    }));
    create(d, { ...trip, goalId: "a" });
    applyEnvelope(d, { kind: "skipGoal", id: "b" }, today);
    d.transactions.push(buy({ categoryId: "food" }));
    choose(d, ["checking", "savings"]);
    const s = summary(d);
    expect(s.held).toBe(0);
    expect(s.rows[0].priorProgress).toBe(56000);
    expect(s.trackers).toMatchObject([
      { id: "b", skipped: true, progress: 56000 },
    ]);
    expect(() => create(d, { ...repairs, goalId: "b" })).toThrow(/reviewed/);
    validateEnvelopes(d);
  });
  it("allows changing the future amount without changing the month-end anchor or posted history", () => {
    const d = home();
    create(d, auto);
    runFunding(d, today);
    applyEnvelope(
      d,
      { kind: "envelope", value: { ...auto, contribution: 4500 } },
      later,
    );
    expect(summary(d, later).rows[0].next).toBe(next);
    runFunding(d, next);
    expect(summary(d, next).rows[0].next).toBe("2028-03-31");
    expect(d.allocations!.map((a) => a.amount)).toEqual([12000, 4500]);
    validateEnvelopes(d);
  });
  it("retains the source of a late refund on a closed envelope without stranding cash or blocking unrelated funding", () => {
    const d = home();
    create(d, trip, 5000);
    expect(() =>
      applyEnvelope(
        d,
        { kind: "envelope", value: { ...trip, archived: true } },
        today,
      ),
    ).toThrow(/Release/);
    d.transactions.push(buy());
    applyEnvelope(
      d,
      { kind: "envelope", value: { ...trip, archived: true } },
      today,
    );
    d.transactions.push(
      buy({ id: "refund", refundOf: "buy", date: later, amount: 2500 }),
    );
    expect(summary(d, later)).toMatchObject({
      cash: 53500,
      held: 0,
      available: 53500,
    });
    expect(summary(d, later).rows[0].released).toBe(2500);
    create(d, repairs);
    runFunding(d, later);
    expect(summary(d, later).rows[1].balance).toBe(8000);
    validateEnvelopes(d);
  });
  it("rejects an edited request above the item cap and duplicate choices even if cash subsequently covers both", () => {
    const d = home(2000);
    create(d, auto);
    create(d, repairs);
    runFunding(d, today);
    const id = d.reviews![0].id;
    d.transactions.push(
      buy({
        id: "income",
        amount: 90000,
        type: "income",
        categoryId: undefined,
      }),
    );
    const a = { envelopeId: "trip", amount: 1000 };
    for (const items of [
      [a, a],
      [{ ...a, amount: 13000 }],
      [{ ...a, amount: -1 }],
    ]) {
      expect(() =>
        applyEnvelope(d, { kind: "reviewFunding", id, items }, today),
      ).toThrow();
      expect(summary(d).held).toBe(0);
    }
    expect(runFunding(d, later)).toBe(false);
    applyEnvelope(d, { kind: "reviewFunding", id, items: [a] }, today);
    expect(summary(d).held).toBe(1000);
    validateEnvelopes(d);
  });
});
it("ignores unmatched historical card payments before activation and confirms covered contributions together", () => {
  const d = home(45000);
  create(d, auto, 9000);
  create(d, repairs);
  d.transactions.push(
    buy({
      id: "old",
      type: "transfer",
      accountId: "card",
      date: "2027-12-12",
      amount: 13000,
    }),
    buy({ accountId: "card" }),
  );
  expect(summary(d).issues).toEqual([]);
  expect(runFunding(d, today)).toBe(true);
  expect(summary(d).reviews).toHaveLength(0);
  expect(
    d.allocations
      ?.filter((a) => a.source === "automatic")
      .map((a) => [a.occurrence, a.amount]),
  ).toEqual([
    ["repairs:" + today, 8000],
    ["trip:" + today, 12000],
  ]);
  expect(summary(d)).toMatchObject({
    available: 16000,
    held: 24000,
    cards: 5000,
  });
  expect(runFunding(d, today)).toBe(false);
  validateEnvelopes(d);
});

it("caps catch-up by the remaining cash and keeps unresolved dates pending across retries", () => {
  const d = home(30000);
  create(d, auto);
  const march = "2028-03-31";
  runFunding(d, march);
  expect(summary(d, march)).toMatchObject({ held: 24000, available: 6000 });
  expect(summary(d, march).reviews[0]).toMatchObject({
    date: march,
    items: [{ requested: 12000, suggested: 6000 }],
  });
  expect(runFunding(d, "2028-04-30")).toBe(false);
  expect(d.allocations).toHaveLength(2);
  validateEnvelopes(d);
});
