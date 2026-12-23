import { describe, expect, it, afterEach } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { backupEnvelope, planRestore } from "../src/backup";
import { applyActions } from "../src/actions";
import { calculate } from "../src/engine";
import { initial } from "../src/initial";
import { accountImpact, applyWealth } from "../src/wealth";
import { clearFinances } from "../src/reset";
import { dateInZone } from "../src/engine-calendar";
import { storage } from "../src/server/storage";
import { backups } from "../src/server/backups";
import type { JobContext } from "../src/server/jobs-common";
import { guardContribution, fundScheduled } from "../src/server/funding";

// Exercise actual migration SQL, including the D1 batch rollback on a race.
const open: DatabaseSync[] = [];
afterEach(() => {
  for (const raw of open.splice(0)) raw.close();
});
function household() {
  const raw = new DatabaseSync(":memory:");
  open.push(raw);
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith(".sql"))
    .sort())
    raw.exec(readFileSync(new URL(file, migrations), "utf8"));
  raw.exec("INSERT INTO budget_identity VALUES(1,'local',1)");
  function prepare(sql: string, params: SQLInputValue[] = []) {
    const statement = raw.prepare(sql);
    function execute() {
      return {
        results: statement.all(...params),
        meta: raw.prepare("SELECT changes() AS changes").get(),
      };
    }
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      first: async () => statement.get(...params) ?? null,
      all: async () => execute(),
      run: async () => execute(),
      execute,
    };
  }
  const db = {
    prepare,
    async batch(commands: { execute: () => unknown }[]) {
      raw.exec("BEGIN");
      try {
        const rows = commands.map((c) => c.execute());
        raw.exec("COMMIT");
        return rows;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { raw, db, ...storage(db, "local", "owner") };
}

const today = dateInZone("UTC");
const start = today.slice(0, 7) + "-01";
function oldPlan() {
  const data = initial(today);
  data.accounts = [
    {
      id: "bank",
      name: "Checking",
      date: today,
      balance: 50000,
      currency: "USD",
      kind: "cash",
    },
  ];
  data.categories = [
    { id: "food", name: "Food" },
    { id: "trip", name: "Trip" },
  ];
  data.targets = [
    { categoryId: "food", amount: 5000, rollover: true, from: start },
  ];
  data.overrides = [{ categoryId: "food", amount: 5500, period: start }];
  data.goals = [
    {
      id: "legacy",
      name: "Holiday",
      balance: 750,
      contribution: 100,
      target: 10000,
    },
  ];
  return data;
}
function currentPlan() {
  const data = oldPlan();
  data.settings.activated = start;
  data.budgets = [{ id: "meals", name: "Meals at home" }];
  data.targets = [
    { ...data.targets[0], categoryId: "meals", branches: ["food"] },
  ];
  data.overrides[0].categoryId = "meals";
  data.envelopes = [
    {
      id: "vacation",
      name: "Vacation",
      goalId: "legacy",
      categories: ["trip"],
      target: 10000,
      from: today,
      contribution: 250,
      schedule: { anchor: today, unit: "month", interval: 1 },
    },
  ];
  data.funding = [
    {
      id: "household",
      accounts: ["bank"],
      days: 18,
      confirmed: [{ accountId: "bank" }],
    },
  ];
  data.allocations = [
    {
      id: "opening",
      envelopeId: "vacation",
      date: today,
      source: "opening",
      amount: 500,
    },
  ];
  return data;
}

describe("Plan durability", () => {
  it("reloads a converted subcategory with a single rollover and independent earlier history", async () => {
    const store = household();
    const d = await store.load();
    Object.assign(d, initial("2028-01-01"));
    d.categories = [
      { id: "food", name: "Food" },
      { id: "cafe", name: "Cafe", parentId: "food" },
    ];
    applyActions(d, {
      kind: "target",
      value: {
        categoryId: "cafe",
        from: "2028-01-01",
        amount: 1500,
        rollover: true,
      },
    });
    await store.save(d);
    const next = await store.load();
    applyActions(next, {
      kind: "budget",
      value: {
        id: "meal",
        name: "Food",
        categories: ["food"],
        from: "2028-02-01",
        amount: 5000,
        rollover: false,
        limits: [{ categoryId: "cafe", amount: 2000 }],
        absorb: ["cafe"],
      },
    });
    await store.save(next);
    const saved = await store.load();
    expect(calculate(saved, "2028-01-01").planned?.target).toBe(1500);
    const result = calculate(saved, "2028-02-01");
    expect(result.planned).toMatchObject({
      target: 5000,
      carry: 1500,
      remaining: 6500,
    });
    expect(
      result.rows.find((r) => r.budgetId === "meal")?.limits,
    ).toMatchObject([
      { categoryId: "cafe", amount: 2000, carry: 1500, remaining: 3500 },
    ]);
  });
  it("protects direct and transaction-level planning references when deleting accounts", () => {
    const remove = {
      kind: "deleteAccount" as const,
      id: "bank",
      name: "Checking",
    };
    for (const link of [
      (d: ReturnType<typeof oldPlan>) => {
        d.targets[0].accounts = ["bank"];
      },
      (d: ReturnType<typeof oldPlan>) => {
        d.plans = [
          {
            type: "accounts",
            id: "selected",
            period: start,
            accounts: ["bank"],
          },
        ];
      },
      (d: ReturnType<typeof oldPlan>) => {
        d.funding = currentPlan().funding;
      },
      (d: ReturnType<typeof oldPlan>) => {
        d.goals![0].accountId = "bank";
      },
      (d: ReturnType<typeof oldPlan>) => {
        d.goals![0].entries = ["purchase"];
      },
      (d: ReturnType<typeof oldPlan>) => {
        d.projects = [
          {
            id: "kitchen",
            name: "Kitchen",
            limit: 30000,
            entries: ["purchase"],
            match: "",
            start,
            lines: [],
          },
        ];
      },
    ]) {
      const d = oldPlan();
      d.transactions = [
        {
          id: "purchase",
          date: today,
          accountId: "bank",
          type: "expense",
          payee: "Market",
          amount: -300,
        },
      ];
      link(d);
      const before = backupEnvelope(d).data;
      expect(accountImpact(d, "bank").linked).toBe(true);
      expect(() => applyWealth(d, remove)).toThrow(/linked/);
      expect(backupEnvelope(d).data).toEqual(before);
      clearFinances(d);
      expect(accountImpact(d, "bank").linked).toBe(false);
      expect(backupEnvelope(d).data.accounts).toHaveLength(0);
    }
    const d = oldPlan();
    expect(accountImpact(d, "bank").linked).toBe(false);
    applyWealth(d, remove);
    expect(backupEnvelope(d).data.accounts).toHaveLength(0);
  });
  it("materializes legacy names once, at the next successful commit", async () => {
    const store = household();
    const data = await store.load();
    Object.assign(data, oldPlan());
    await store.save(data);
    const loaded = await store.load();
    expect(loaded.budgets).toMatchObject([
      { id: "food", name: "Food", legacyCategoryId: "food" },
    ]);
    const count = () =>
      store.raw
        .prepare(
          "SELECT count(*) n FROM budget_records WHERE collection='budgets'",
        )
        .get()?.n;
    expect(count()).toBe(0);
    await store.save(loaded);
    expect(count()).toBe(1);
    expect(await store.load()).toEqual(loaded);
    expect(loaded.allocations ?? []).toHaveLength(0);
  });
  it("retains an explicit activation date when no budgets exist and keeps old raw settings readable", async () => {
    const store = household();
    const empty = await store.load();
    empty.settings.activated = start;
    await store.save(empty);
    const loaded = await store.load();
    expect(loaded.settings).toEqual(empty.settings);
    expect(loaded.budgets ?? []).toEqual([]);
    expect(
      planRestore(loaded, oldPlan(), "merge").next.settings.activated,
    ).toBe(start);
    expect(
      planRestore(loaded, oldPlan(), "replace").next.settings.activated,
    ).toBeUndefined();
    expect(
      planRestore(initial(), backupEnvelope(loaded), "replace").next.settings
        .activated,
    ).toBe(start);
  });
  it("leaves overlapping legacy budgets untouched", async () => {
    const store = household();
    const data = await store.load();
    Object.assign(data, oldPlan());
    data.targets[0].include = ["trip"];
    data.targets.push({ ...data.targets[0], categoryId: "trip", include: [] });
    await store.save(data);
    const result = await store.load();
    expect(result.targets).toEqual(data.targets);
    expect(result.budgets ?? []).toEqual([]);
  });
  it("imports raw and v1 data without replacing the name or funding a tracker", () => {
    const current = oldPlan();
    current.budgets = [
      { id: "food", name: "Weekly food", legacyCategoryId: "food", version: 1 },
    ];
    for (const file of [
      oldPlan(),
      { format: "phooey-budget", version: 1, data: oldPlan() },
    ]) {
      const first = planRestore(current, file, "merge");
      expect(first.conflicts).toHaveLength(0);
      expect(first.next.budgets).toEqual(current.budgets);
      expect(first.next.allocations).toEqual([]);
      expect(first.next.goals).toEqual(current.goals);
      expect(planRestore(first.next, file, "merge").added).toBe(0);
      expect(planRestore(current, file, "replace").next.budgets?.[0].name).toBe(
        "Food",
      );
    }
  });
  it("restores named exceptions, opening balances and decisions without paying twice", () => {
    const data = currentPlan();
    data.reviews = [
      {
        id: "review",
        date: today,
        status: "resolved",
        items: [
          {
            envelopeId: "vacation",
            occurrence: "vacation:" + today,
            requested: 250,
            suggested: 100,
            approved: 100,
          },
        ],
      },
    ];
    data.allocations!.push({
      id: "approved",
      source: "review",
      envelopeId: "vacation",
      occurrence: "vacation:" + today,
      date: today,
      amount: 100,
    });
    const file = backupEnvelope(data);
    expect(file.version).toBe(2);
    const { next } = planRestore(
      initial(),
      JSON.parse(JSON.stringify(file)),
      "replace",
    );
    expect(backupEnvelope(next).data).toEqual(file.data);
    expect(planRestore(next, file, "merge")).toMatchObject({
      added: 0,
      updated: 0,
      conflicts: [],
    });
    const alternative = structuredClone(file);
    alternative.data.allocations[0].id = "repeated";
    expect(() => planRestore(next, alternative, "merge")).toThrow(/opening/);
    const changed = structuredClone(file);
    changed.data.budgets[0].name = "Meals";
    expect(planRestore(next, changed, "merge").conflicts).toMatchObject([
      { key: "budgets:meals" },
    ]);
    expect(
      planRestore(next, changed, "merge", { "budgets:meals": "backup" }).next
        .budgets?.[0].name,
    ).toBe("Meals");
  });
  it("rejects dangling links, incompatible planning currencies and ambiguous identities", () => {
    for (const change of [
      (d: ReturnType<typeof currentPlan>) => {
        d.allocations![0].envelopeId = "missing";
      },
      (d: ReturnType<typeof currentPlan>) => {
        d.envelopes![0].categories = ["unknown"];
      },
      (d: ReturnType<typeof currentPlan>) => {
        d.funding![0].accounts = ["unavailable"];
      },
      (d: ReturnType<typeof currentPlan>) => {
        d.goals = [];
      },
      (d: ReturnType<typeof currentPlan>) => {
        d.budgets![0].id = "food";
      },
      (d: ReturnType<typeof currentPlan>) => {
        d.targets[0].branches = ["missing"];
      },
    ]) {
      const invalid = currentPlan();
      change(invalid);
      expect(() => planRestore(initial(), invalid, "replace")).toThrow();
    }
    const differentCurrency = oldPlan();
    differentCurrency.accounts[0].currency = "EUR";
    expect(() => planRestore(oldPlan(), differentCurrency, "merge")).toThrow(
      /same account ID/,
    );
    const foreign = initial();
    foreign.settings.currency = "EUR";
    expect(() =>
      planRestore(foreign, backupEnvelope(currentPlan()), "merge"),
    ).toThrow(/currency/);
  });
  it("defers on an incomplete import, rechecks at commit and safely retries after a reset", async () => {
    const store = household();
    const data = await store.load();
    Object.assign(data, currentPlan());
    await store.save(data, [], "restore");
    await fundScheduled({ ...store, pauseAutofunding: true }, data);
    expect(data.envelopes![0].checkedThrough).toBeUndefined();
    expect(data.allocations).toHaveLength(1);
    const guard = await guardContribution(store.db, data);
    store.raw.exec(
      "INSERT INTO budget_jobs(id,kind,actor,payload,processed,status) VALUES('import','import','owner','{}',1,'running')",
    );
    await expect(store.save(data, guard)).rejects.toMatchObject({
      status: 409,
    });
    await expect(guardContribution(store.db, data)).rejects.toMatchObject({
      status: 409,
    });
    await fundScheduled(store, data);
    expect(data.revision).toBe(1);
    store.raw.exec("UPDATE budget_jobs SET status='complete'");
    await fundScheduled(store, data);
    const saved = await store.load();
    expect(saved.allocations).toHaveLength(2);
    expect(saved.allocations?.[1]).toMatchObject({
      amount: 250,
      source: "automatic",
      occurrence: "vacation:" + today,
    });
    await fundScheduled(store, saved);
    expect(saved.revision).toBe(2);
    clearFinances(saved);
    await store.save(saved);
    const clear = await store.load();
    await fundScheduled(store, clear);
    expect(clear.revision).toBe(3);
    expect(clear.settings.activated).toBeUndefined();
    for (const key of [
      "budgets",
      "funding",
      "reviews",
      "envelopes",
      "allocations",
    ] as const)
      expect(clear[key] ?? []).toEqual([]);
  });
  it("preserves the current ledger if the owner loses access or recovery storage fails, then replaces safely", async () => {
    const store = household();
    const data = Object.assign(await store.load(), currentPlan());
    await store.save(data);
    store.raw
      .exec(`INSERT INTO budget_jobs(id,kind,actor,payload,status) VALUES('old','import','owner','{}','running');
      INSERT INTO budget_connection(singleton,actor,secret,generation,mappings,status,last_success)
      VALUES(1,'owner','test','g','{"feed":"bank"}','connected',unixepoch());`);
    const saved = new Map<string, string>();
    let fail = true;
    let access = true;
    const ctx: JobContext = {
      ...store,
      role: "owner",
      actorId: "owner",
      householdId: "local",
      secret: "",
      authorize: async () => (access ? "owner" : null),
      enqueue: async () => {},
      files: {
        put: async (key: string, body: string) => {
          if (fail) throw Error("Recovery unavailable");
          saved.set(key, body);
        },
        delete: async (key: string) => {
          saved.delete(key);
        },
      } as unknown as R2Bucket,
    };
    const replace = () =>
      backups(
        new Request("https://local.test/backups/restore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "replace",
            backup: oldPlan(),
            revision: data.revision,
            confirmation: "RESTORE",
          }),
        }),
        "/backups/restore",
        ctx,
      );
    await expect(replace()).rejects.toThrow(/Recovery/);
    expect(await store.load()).toEqual(data);
    fail = false;
    access = false;
    await expect(replace()).rejects.toMatchObject({ status: 403 });
    expect(await store.load()).toEqual(data);
    access = true;
    const result = (await replace()) as { backupId: string };
    const copy = JSON.parse(saved.get("backups/local/" + result.backupId)!);
    expect(copy).toMatchObject({
      version: 2,
      data: { settings: { activated: start }, allocations: [{ amount: 500 }] },
    });
    const restored = await store.load();
    expect(restored.revision).toBe(data.revision + 1);
    expect(restored.settings.activated).toBeUndefined();
    expect(restored.envelopes ?? []).toHaveLength(0);
    expect(restored.allocations ?? []).toHaveLength(0);
    expect(
      store.raw.prepare("SELECT status FROM budget_jobs WHERE id='old'").get()
        ?.status,
    ).toBe("cancelled");
    expect(
      store.raw.prepare("SELECT status FROM budget_connection").get()?.status,
    ).toBe("paused");
    await expect(replace()).rejects.toMatchObject({ status: 409 });
    expect(await store.load()).toEqual(restored);
  });
  it("requires the same bank mapping and a completed, fresh refresh", async () => {
    const store = household();
    const d = currentPlan();
    d.accounts[0].providerId = "feed";
    d.funding![0].confirmed![0].providerId = "feed";
    const blocked = () =>
      expect(guardContribution(store.db, d)).rejects.toMatchObject({
        status: 409,
      });
    await blocked();
    store.raw
      .exec(`INSERT INTO budget_connection(singleton,actor,secret,generation,mappings,status,last_success)
    VALUES(1,'owner','test','g','{"other":"bank"}','connected',unixepoch())`);
    await blocked();
    store.raw.exec(
      `UPDATE budget_connection SET mappings='{"feed":"bank"}',last_success=unixepoch()-90000`,
    );
    await blocked();
    store.raw.exec(
      "UPDATE budget_connection SET last_success=unixepoch(),status='attention'",
    );
    await blocked();
    store.raw.exec("UPDATE budget_connection SET status='connected'");
    const guard = await guardContribution(store.db, d);
    await store.db.batch(guard);
  });
});
