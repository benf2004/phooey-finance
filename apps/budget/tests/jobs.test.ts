import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { transferScanReady } from "../src/server/jobs-common";
import { storage } from "../src/server/storage";
import {
  handleJobs,
  processJob,
  scheduleSync,
  type JobContext,
} from "../src/server/jobs";
import { readLimited } from "../../../packages/bank/simplefin";
import type { Role } from "../src/model";

// Exercise the real migrations, transaction guards and row diff logic without remote bindings.
function localDb() {
  const raw = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort())
    raw.exec(readFileSync(new URL(file, migrations), "utf8"));
  function statement(sql: string, parameters: SQLInputValue[] = []) {
    const stmt = raw.prepare(sql);
    function execute() {
      const rows = stmt.all(...parameters);
      return {
        results: rows,
        meta: raw.prepare("SELECT changes() AS changes").get(),
      };
    }
    return {
      bind: (...values: SQLInputValue[]) => statement(sql, values),
      run: async () => execute(),
      all: async () => execute(),
      first: async () => stmt.get(...parameters) ?? null,
      execute,
    };
  }
  const db = {
    prepare: statement,
    async batch(statements: { execute(): unknown }[]) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((s) => s.execute());
        raw.exec("COMMIT");
        return results;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
  return { db, raw };
}

const cleanup: DatabaseSync[] = [];
afterEach(() => {
  for (const db of cleanup.splice(0)) db.close();
  vi.unstubAllGlobals();
});

async function fixture(householdId = "h42") {
  const { raw, db } = localDb();
  cleanup.push(raw);
  raw
    .prepare("INSERT INTO budget_identity(singleton,household) VALUES(1,?)")
    .run(householdId);
  const files = new Map<string, string>();
  const queue: string[] = [];
  const roles = new Map<string, Role>([
    ["o", "owner"],
    ["e", "editor"],
    ["v", "viewer"],
  ]);
  const ctx: JobContext = {
    db,
    householdId,
    actorId: "o",
    role: "owner",
    secret: "household-specific-test-key-is-long-enough",
    files: {
      put: async (k: string, v: string) => files.set(k, v),
      delete: async (k: string) => files.delete(k),
      get: async (k: string) =>
        files.has(k) ? { json: async () => JSON.parse(files.get(k)!) } : null,
    } as unknown as R2Bucket,
    async authorize(actor: string) {
      return roles.get(actor) ?? null;
    },
    async enqueue(id: string) {
      queue.push(id);
    },
    ...storage(db, householdId, "test"),
  };
  const data = await ctx.load();
  data.accounts.push({
    id: "a",
    date: "2026-01-01",
    kind: "cash",
    name: "A",
    currency: "USD",
    balance: 10000,
  });
  data.categories.push({ id: "food", name: "Food" });
  data.rules.push({ id: "market", categoryId: "food", match: "market" });
  await ctx.save(data);
  const call = async (
    path: string,
    input?: unknown,
    actor = "o",
    method = input ? "POST" : "GET",
  ) => {
    const res = await handleJobs(
      new Request("https://budget.example/api" + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: input ? JSON.stringify(input) : undefined,
      }),
      path.split("?")[0],
      { ...ctx, role: roles.get(actor)!, actorId: actor },
    );
    if (!res) throw Error("missing endpoint");
    return {
      status: res.status,
      data: (await res.json()) as Record<string, any>,
    };
  };
  const consume = async () => {
    const next = queue.shift();
    if (!next) throw Error("empty queue");
    await processJob(next, ctx);
  };
  const drain = async () => {
    let n = 0;
    while (queue.length && n++ < 50) await consume();
    expect(queue).toEqual([]);
  };
  return { ctx, raw, files, queue, roles, call, consume, drain };
}
function csv(n: number) {
  return {
    accountId: "a",
    text:
      "Date,Payee,Amount\n" +
      Array.from(
        { length: n },
        (_, i) => "2026-01-01,Market " + i + ",-1.23",
      ).join("\n"),
  };
}
describe("household jobs", () => {
  it("waits for the final CSV page before matching and undoes both sides atomically", async () => {
    for (const ambiguous of [true, false]) {
      const f = await fixture();
      const d = await f.ctx.load();
      d.accounts.push({
        ...d.accounts[0],
        id: "card",
        name: "Card",
        kind: "credit",
      });
      d.transactions.push({
        id: "payment",
        type: "income",
        date: "2026-01-01",
        amount: 4200,
        payee: "Card payment",
        accountId: "card",
      });
      await f.ctx.save(d);
      const statement = csv(51);
      statement.text = statement.text.replace(
        "Market 0,-1.23",
        "Market 0,-42.00",
      );
      if (ambiguous)
        statement.text = statement.text.replace(
          "Market 50,-1.23",
          "Market 50,-42.00",
        );
      const job = (await f.call("/imports", statement)).data.jobId;
      await f.consume();
      expect(await transferScanReady(f.ctx.db)).toBe(false);
      expect((await f.ctx.load()).transactions.some((t) => t.transferId)).toBe(
        false,
      );
      await f.drain();
      expect(await transferScanReady(f.ctx.db)).toBe(true);
      const applied = await f.ctx.load();
      expect(applied.transactions.filter((t) => t.transferId)).toHaveLength(
        ambiguous ? 0 : 2,
      );
      const result = await f.call("/imports/undo", {
        job,
        revision: applied.revision,
      });
      expect(result.status).toBe(200);
      expect((await f.ctx.load()).transactions).toEqual(d.transactions);
    }
  });
  it("cleans a staging object if the Editor is revoked during upload", async () => {
    const f = await fixture();
    const put = f.ctx.files.put;
    f.ctx.files.put = (async (k: string, v: string) => {
      const file = await put(k, v);
      f.roles.delete("e");
      return file;
    }) as R2Bucket["put"];
    const result = await f.call("/imports", csv(5), "e");
    expect(result.status).toBe(403);
    expect(f.files.size).toBe(0);
    expect(f.queue).toHaveLength(0);
    expect((await f.call("/jobs")).data.jobs).toHaveLength(0);
  });
  it("retries a lost initial dispatch and preserves one job for equivalent mappings", async () => {
    const f = await fixture();
    const enqueue = f.ctx.enqueue;
    f.ctx.enqueue = async () => {
      throw new Error("queue offline");
    };
    expect((await f.call("/imports", csv(2))).status).toBe(503);
    f.ctx.enqueue = enqueue;
    const mapping = { date: 0, payee: 1, amount: 2 };
    const retry = await f.call("/imports", { ...csv(2), mapping });
    await f.drain();
    const again = await f.call("/imports", {
      ...csv(2),
      mapping: { ...mapping, category: null },
    });
    expect(again.data.jobId).toBe(retry.data.jobId);
    expect((await f.call("/jobs")).data.jobs).toHaveLength(1);
    expect((await f.ctx.load()).transactions).toHaveLength(2);
  });
  it("requests message redelivery when a follow-up send fails after a successful checkpoint", async () => {
    const f = await fixture();
    const id = (await f.call("/imports", csv(75))).data.jobId;
    const enqueue = f.ctx.enqueue;
    f.ctx.enqueue = async () => {
      throw new Error("queue offline");
    };
    await expect(f.consume()).rejects.toThrow("schedule the next batch");
    expect((await f.ctx.load()).transactions).toHaveLength(50);
    expect((await f.call("/jobs")).data.jobs[0].status).toBe("queued");
    f.ctx.enqueue = enqueue;
    await processJob(id, f.ctx);
    expect((await f.ctx.load()).transactions).toHaveLength(75);
  });
  it("allows a fresh upload to finish an expired import safely", async () => {
    const f = await fixture();
    const id = (await f.call("/imports", csv(75))).data.jobId;
    await f.consume();
    f.files.clear();
    await f.drain();
    expect((await f.call("/jobs")).data.jobs[0]).toMatchObject({
      processed: 50,
      status: "cancelled",
    });
    const next = (await f.call("/imports", csv(75))).data.jobId;
    expect(next).not.toBe(id);
    await f.drain();
    expect((await f.ctx.load()).transactions).toHaveLength(75);
  });
  it("commits rows and cursor together, blocks a revoked Editor and resumes as Owner", async () => {
    const { ctx, queue, files, roles, call, consume, drain } = await fixture();
    expect((await call("/imports", csv(75), "v")).status).toBe(403);
    const first = await call("/imports", csv(75), "e");
    expect(first.status).toBe(202);
    const id = first.data.jobId;
    expect([...files.keys()]).toEqual(["imports/h42/" + id]);
    expect((await call("/imports", csv(75), "e")).data.jobId).toBe(id);
    await consume();
    expect((await ctx.load()).transactions).toHaveLength(50);
    roles.set("e", "viewer");
    await consume();
    expect((await call("/jobs")).data.jobs[0]).toMatchObject({
      processed: 50,
      status: "paused",
    });
    expect((await call("/jobs/" + id + "/resume", {}, "e")).status).toBe(403);
    expect((await call("/jobs/" + id + "/resume", {})).status).toBe(200);
    await drain();
    await processJob(id, ctx);
    expect((await call("/imports", csv(75))).data.jobId).toBe(id);
    const data = await ctx.load();
    expect(data.transactions).toHaveLength(75);
    expect(
      data.transactions.every(
        (t) => t.categoryId === "food" && t.amount === -123,
      ),
    ).toBe(true);
    expect(queue).toEqual([]);
    expect(files.size).toBe(0);
  });
  it("uses the D1 guard to reject a revoked lease even after loading a batch", async () => {
    const { ctx, call, raw } = await fixture();
    const id = (await call("/imports", csv(2))).data.jobId;
    await processJob(id, {
      ...ctx,
      save: async (d, extra) => {
        raw.exec("UPDATE budget_jobs SET lease=NULL,status='cancelled'");
        await ctx.save(d, extra);
      },
    });
    expect((await ctx.load()).transactions).toHaveLength(0);
    expect((await call("/jobs")).data.jobs[0]).toMatchObject({
      processed: 0,
      status: "cancelled",
    });
  });
  it("recovers a lost queue message and prevents a cross-household job replay", async () => {
    const { ctx, raw, call, queue, drain } = await fixture();
    const other = await fixture("other");
    const id = (await call("/imports", csv(2))).data.jobId;
    queue.length = 0;
    await processJob(id, other.ctx);
    expect((await other.ctx.load()).transactions).toHaveLength(0);
    raw.exec("UPDATE budget_jobs SET updated=0");
    await scheduleSync(ctx);
    await drain();
    expect((await ctx.load()).transactions).toHaveLength(2);
  });
  it("accepts two intentional same-day purchases, preserves corrected rows on replay", async () => {
    const { ctx, call, drain } = await fixture();
    const input = {
      accountId: "a",
      text: "date,description,amount\n2026-03-09,Tea,-5.10\n2026-03-09,Tea,-5.10",
    };
    expect((await call("/imports/preview", input)).data.rows[1].duplicate).toBe(
      true,
    );
    await call("/imports", input);
    await drain();
    const data = await ctx.load();
    expect(data.transactions).toHaveLength(2);
    data.transactions[0].payee = "Coffee";
    await ctx.save(data);
    await call("/imports", { ...input, skipRows: [3] });
    await drain();
    const records = (await ctx.load()).transactions;
    expect(records).toHaveLength(2);
    expect(records[0].payee).toBe("Coffee");
  });
});

const setup = {
  token: btoa("https://bridge.simplefin.org/simplefin/claim/synthetic"),
};
const access = "https://owner:synthetic-secret@bridge.simplefin.org/simplefin";
function bank() {
  const posted = Math.floor(Date.now() / 1000) - 10;
  const raw = {
    accounts: [
      {
        id: "checking",
        currency: "USD",
        name: "Checking",
        balance: "200.00",
        "balance-date": posted,
        transactions: [
          {
            id: "tx",
            posted,
            description: "Market",
            amount: "-42.50",
            pending: false,
          },
        ],
      },
      {
        id: "private",
        currency: "USD",
        name: "Secret checking",
        balance: "9999.99",
        "balance-date": posted,
        transactions: [
          {
            id: "tx",
            posted,
            description: "Do not share",
            amount: "-8.75",
            pending: false,
          },
        ],
      },
    ],
    errors: [] as string[],
  };
  const requests: {
    url: URL;
    auth: string | null;
    mode: RequestRedirect | undefined;
  }[] = [];
  const state = { claim: 200, accounts: 200, intercept: () => {} };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: URL, options: RequestInit) => {
      const url = new URL(value);
      requests.push({
        url,
        auth: new Headers(options.headers).get("Authorization"),
        mode: options.redirect,
      });
      if (url.pathname.includes("/claim/"))
        return new Response(access, { status: state.claim });
      if (!url.searchParams.has("balances-only")) state.intercept();
      return Response.json(raw, { status: state.accounts });
    }),
  );
  return { requests, state, raw };
}
async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const first = await f.call("/connection", setup);
  expect(first.status).toBe(200);
  return f.call("/connection/select", {
    generation: first.data.generation,
    accountIds: ["checking"],
    start: new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10),
  });
}

describe("SimpleFIN Bridge", () => {
  it("preserves separate payees and bank text, including on settlement", async () => {
    const f = await fixture();
    const { raw } = bank();
    const tx = raw.accounts[0].transactions[0];
    Object.assign(tx, {description: "Wendy’s Orem UT", pending: true});
    await connect(f);
    await f.drain();
    expect((await f.ctx.load()).transactions[0]).toMatchObject({
      payee: "Wendy's", note: "Wendy’s Orem UT", rawPayee: "Wendy’s Orem UT",
    });
    Object.assign(tx, {payee: "Juniper Books", description: "JUNIPER 102 DENVER CO", pending: false});
    await f.call("/connection/refresh", {});
    await f.drain();
    expect((await f.ctx.load()).transactions).toMatchObject([{
      payee: "Juniper Books", note: "JUNIPER 102 DENVER CO", rawPayee: "JUNIPER 102 DENVER CO",
    }]);
  });
  it("matches a posted bank entry to a prior manual card payment after completing the feed", async () => {
    const f = await fixture();
    const { raw } = bank();
    const data = await f.ctx.load();
    data.transactions.push({
      id: "manual",
      type: "income",
      date: new Date(raw.accounts[0].transactions[0].posted * 1000)
        .toISOString()
        .slice(0, 10),
      amount: 4250,
      payee: "Card payment",
      accountId: "a",
    });
    await f.ctx.save(data);
    await connect(f);
    await f.drain();
    const rows = (await f.ctx.load()).transactions;
    expect(rows).toHaveLength(2);
    expect(
      rows.every((t) => t.transferOrigin?.automatic && t.type === "transfer"),
    ).toBe(true);
    expect(
      rows.find((t) => t.providerId === "tx")?.transferOrigin?.categoryId,
    ).toBe("food");
    expect(rows[0].transferId).toBe(rows[1].transferId);
  });
  it("refetches an expired window without counting its committed page twice", async () => {
    const f = await fixture();
    const { raw } = bank();
    const tx = raw.accounts[0].transactions[0];
    raw.accounts[0].transactions = Array.from({ length: 103 }, (_, i) => ({
      ...tx,
      id: "bank-" + i,
    }));
    await connect(f);
    await f.consume();
    await f.consume();
    expect((await f.ctx.load()).transactions).toHaveLength(100);
    f.files.clear();
    await f.drain();
    expect((await f.ctx.load()).transactions).toHaveLength(103);
    expect((await f.call("/jobs")).data.jobs[0]).toMatchObject({
      processed: 103,
      total: 103,
      status: "complete",
    });
  });
  it("prevents an old statement overwriting a newer refresh or relinking to an unrelated account", async () => {
    const f = await fixture();
    const { raw } = bank();
    const id = (await connect(f)).data.jobId;
    await f.consume();
    f.roles.delete("o");
    await f.drain();
    f.roles.set("o", "owner");
    raw.accounts[0].transactions[0].amount = "-100.00";
    await f.call("/connection/refresh", {});
    await f.drain();
    expect((await f.call("/jobs/" + id + "/resume", {})).status).toBe(409);
    expect((await f.ctx.load()).transactions[0].amount).toBe(-10000);
    const generation = (await f.call("/connection")).data.generation;
    expect(
      (
        await f.call("/connection/select", {
          generation,
          accountIds: ["checking"],
          mapping: { checking: "a" },
        })
      ).status,
    ).toBe(400);
  });
  it("rejects invalid hosts, redirections, and large server responses", async () => {
    const f = await fixture(),
      { requests, state } = bank();
    expect((await f.call("/connection", setup, "v")).status).toBe(403);
    for (const value of [
      "http://bridge.simplefin.org/simplefin/claim/x",
      "https://evil.example/simplefin/claim/x",
      "https://bridge.simplefin.org:8090/simplefin/claim/x",
    ])
      expect((await f.call("/connection", { token: btoa(value) })).status).toBe(
        400,
      );
    expect(requests.length).toBe(0);
    state.claim = 302;
    const res = await f.call("/connection", setup);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res)).not.toContain("synthetic");
    expect(requests.map((r) => r.mode)).toEqual(["manual"]);
    expect(await readLimited(new Response("A".repeat(4)), 3)).toBeNull();
    expect((await f.call("/connection")).data.connected).toBe(false);
  });
  it("stores a household-bound encrypted URL, shares only selected data and preserves manual corrections", async () => {
    const f = await fixture(),
      { requests, raw } = bank();
    const id = (await connect(f)).data.jobId;
    const secret = String(
      f.raw.prepare("SELECT secret FROM budget_connection").get()!.secret,
    );
    expect(secret).not.toContain("synthetic");
    expect((await f.call("/connection", setup)).status).toBe(409);
    expect(
      requests.filter((r) => r.url.pathname.includes("/claim/")),
    ).toHaveLength(1);
    expect(
      JSON.stringify((await f.call("/connection", undefined, "e")).data),
    ).not.toContain("private");
    expect(
      (await f.call("/connection", undefined, "e")).data.accounts,
    ).toBeUndefined();
    await f.consume();
    expect(requests[1].url.searchParams.get("balances-only")).toBe("1");
    expect(requests[2].url.searchParams.getAll("account")).toEqual([
      "checking",
    ]);
    expect(requests.every((r) => r.mode === "manual" && !r.url.password)).toBe(
      true,
    );
    expect(requests[2].auth?.startsWith("Basic ")).toBe(true);
    expect([...f.files.values()].join("")).not.toContain("Do not share");
    expect([...f.files.keys()][0]).toContain("sync/h42/" + id);
    await f.drain();
    const data = await f.ctx.load();
    expect(data.accounts).toHaveLength(2);
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0]).toMatchObject({
      amount: -4250,
      payee: "Market",
      categoryId: "food",
    });
    expect(data.observations[0].balance).toBe(20000);
    data.transactions[0].edited = true;
    data.transactions[0].payee = "Farmers market";
    await f.ctx.save(data);
    raw.accounts[0].transactions[0].amount = "-40.00";
    await f.call("/connection/refresh", {});
    await f.drain();
    const updated = await f.ctx.load();
    expect(updated.transactions).toHaveLength(1);
    expect(updated.transactions[0]).toMatchObject({
      amount: -4000,
      payee: "Farmers market",
    });
    expect(updated.observations).toHaveLength(1);
    await scheduleSync(f.ctx);
    expect(f.queue).toEqual([]);
    const wrongHousehold = { ...f.ctx, householdId: "h43" };
    const request = new Request("https://budget.example/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const mismatch = await handleJobs(
      request,
      "/connection/discover",
      wrongHousehold,
    );
    expect(mismatch?.status).toBe(502);
  });
  it("keeps a deleted charge out of the next overlapping provider window", async () => {
    const f = await fixture();
    bank();
    await connect(f);
    await f.drain();
    const data = await f.ctx.load();
    expect(data.transactions).toHaveLength(1);
    data.transactions = [];
    await f.ctx.save(data);
    await f.call("/connection/refresh", {});
    await f.drain();
    expect((await f.ctx.load()).transactions).toEqual([]);
    expect(
      f.raw.prepare("SELECT provider FROM budget_bank_skips").get()?.provider,
    ).toBe("tx");
  });
  it("stops when the Owner disconnects after an untrusted account response", async () => {
    const f = await fixture();
    const { state } = bank();
    await connect(f);
    state.intercept = () => {
      f.raw.exec("DELETE FROM budget_connection");
    };
    await f.drain();
    expect((await f.ctx.load()).transactions).toHaveLength(0);
    expect(f.files.size).toBe(0);
    expect(f.raw.prepare("SELECT status FROM budget_jobs").get()?.status).toBe(
      "cancelled",
    );
  });
  it("rejects a stale staged response on disconnect, then preserves history across an explicit relink", async () => {
    const f = await fixture(),
      { raw } = bank();
    await connect(f);
    await f.drain();
    const initial = await f.ctx.load();
    raw.accounts[0].transactions[0].amount = "-1.00";
    await f.call("/connection/refresh", {});
    await f.consume();
    expect(f.files.size).toBe(1);
    await f.call("/connection", undefined, "o", "DELETE");
    expect(f.files.size).toBe(0);
    await f.drain();
    expect((await f.ctx.load()).transactions).toEqual(initial.transactions);
    const claim = await f.call("/connection", setup);
    expect(
      (
        await f.call("/connection/select", {
          generation: claim.data.generation,
          accountIds: ["checking"],
        })
      ).status,
    ).toBe(400);
    await f.call("/connection/select", {
      generation: claim.data.generation,
      accountIds: ["checking"],
      mapping: { checking: initial.accounts[1].id },
    });
    await f.drain();
    const after = await f.ctx.load();
    expect(after.accounts).toHaveLength(2);
    expect(after.transactions).toHaveLength(1);
    expect(after.transactions[0].amount).toBe(-100);
  });
  it("distinguishes pending from posted data and retries a partial feed without exposing its errors", async () => {
    const f = await fixture(),
      { raw } = bank();
    raw.accounts[0].transactions[0].pending = true;
    await connect(f);
    await f.drain();
    expect((await f.ctx.load()).transactions[0].pending).toBe(true);
    const previous = (await f.call("/connection")).data.lastSuccess;
    raw.accounts[0].transactions[0].pending = false;
    raw.errors.push("hidden private data");
    await f.call("/connection/refresh", {});
    await f.drain();
    const result = await f.ctx.load();
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].pending).toBe(false);
    const status = await f.call("/connection");
    expect(status.data).toMatchObject({
      lastSuccess: previous,
      status: "attention",
    });
    expect(status.data.error).not.toContain("private data");
  });
  it("preserves the earlier balance after failed refresh attempts and allows recovery", async () => {
    const f = await fixture(),
      { state } = bank();
    await connect(f);
    await f.drain();
    const before = await f.ctx.load();
    state.accounts = 502;
    const id = (await f.call("/connection/refresh", {})).data.jobId;
    await f.drain();
    expect((await f.ctx.load()).observations).toEqual(before.observations);
    expect((await f.call("/connection")).data.status).toBe("attention");
    expect(
      f.raw.prepare("SELECT attempts FROM budget_jobs WHERE id=?").get(id)
        ?.attempts,
    ).toBe(4);
    state.accounts = 200;
    await f.call("/jobs/" + id + "/resume", {});
    await f.drain();
    expect((await f.call("/connection")).data.status).toBe("connected");
  });
  it("does not commit a provider response when the owner loses the subscription during fetch", async () => {
    const f = await fixture(),
      { state } = bank();
    await connect(f);
    state.intercept = () => {
      f.roles.delete("o");
    };
    await f.drain();
    expect((await f.ctx.load()).transactions).toEqual([]);
    expect(f.files.size).toBe(0);
    expect(f.raw.prepare("SELECT status FROM budget_jobs").get()?.status).toBe(
      "paused",
    );
  });
});

describe("File history and recovery", () => {
  it("merges missing fields, protects later edits and lets an editor undo a completed import", async () => {
    const f = await fixture();
    const data = await f.ctx.load();
    data.transactions.push({
      id: "old",
      date: "2026-03-09",
      amount: -401,
      payee: "Market",
      accountId: "a",
      type: "expense",
    });
    await f.ctx.save(data);
    const input = {
      accountId: "a",
      text: "Date,Payee,Amount,Type,Category,Notes\n2026-03-09,Market,-4.01,expense,Food,fix me\n2026-03-10,Credit,10,income,Food,keep",
      decisions: { 2: "merge" },
      revision: data.revision,
    };
    expect((await f.call("/imports", input, "e")).status).toBe(202);
    await f.drain();
    const result = await f.ctx.load();
    expect(result.transactions[0]).toMatchObject({
      id: "old",
      note: "fix me",
      categoryId: "food",
    });
    expect(result.transactions[1]).toMatchObject({
      type: "income",
      categoryId: "food",
      amount: 1000,
    });
    result.transactions[1].note = "Edited in register";
    await f.ctx.save(result);
    const history = await f.call("/imports/history", undefined, "e");
    const job = history.data[0].id;
    expect((await f.call("/imports/undo", { job }, "v")).status).toBe(403);
    const preview = await f.call("/imports/undo", { job }, "e");
    expect(preview.data).toMatchObject({
      restored: 1,
      removed: 0,
      edited: ["Credit"],
    });
    expect(
      (
        await f.call(
          "/imports/undo",
          { job, revision: preview.data.revision },
          "e",
        )
      ).status,
    ).toBe(200);
    const after = await f.ctx.load();
    expect(after.transactions[0].note).toBeUndefined();
    expect(after.transactions[1].note).toBe("Edited in register");
  });
  it("enforces owner and revision, validates links and keeps safety snapshots", async () => {
    const f = await fixture(),
      data = await f.ctx.load();
    const incoming = structuredClone(data);
    incoming.accounts[0].balance = 42;
    const payload = {
      backup: incoming,
      revision: data.revision,
      mode: "replace",
      confirmation: "RESTORE",
    };
    expect((await f.call("/backups/restore", payload, "e")).status).toBe(403);
    expect(
      (await f.call("/backups/restore", { ...payload, revision: 0 })).status,
    ).toBe(409);
    expect(
      (
        await f.call("/backups/restore", {
          ...payload,
          backup: {
            ...incoming,
            observations: [
              { accountId: "other", date: "2026-01-01", balance: 1 },
            ],
          },
        })
      ).status,
    ).toBe(400);
    expect(f.files.size).toBe(0);
    const res = await f.call("/backups/restore", payload);
    expect(res.status).toBe(200);
    expect((await f.ctx.load()).accounts[0].balance).toBe(42);
    const path = "/backups/" + res.data.backupId;
    expect((await f.call(path, undefined, "v")).status).toBe(403);
    expect((await f.call(path)).data.data.accounts[0].balance).toBe(10000);
    expect(f.files.size).toBe(1);
    await scheduleSync({ ...f.ctx, hosted: true });
    await scheduleSync({ ...f.ctx, hosted: true });
    expect(f.files.size).toBe(2);
    expect((await f.call("/backups")).data).toHaveLength(2);
  });
});
describe("Lunch Flow", () => {
  it("keeps both feeds independent, scopes credentials and refreshes holdings once", async () => {
    const f = await fixture();
    bank();
    await connect(f);
    const token = "private-fixture-key";
    const sf = globalThis.fetch;
    const date = new Date().toISOString().slice(0, 10);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (value: URL, opts: RequestInit) => {
        const url = new URL(value);
        if (url.host === "bridge.simplefin.org") return sf(value, opts);
        expect(url.origin).toBe("https://lunchflow.app");
        expect(opts.redirect).toBe("manual");
        expect(new Headers(opts.headers).get("x-api-key")).toBe(token);
        if (url.pathname.endsWith("/balance"))
          return Response.json({ balance: { amount: 150, currency: "USD" } });
        if (url.pathname.endsWith("/transactions"))
          return Response.json({
            transactions: [
              {
                id: "tx",
                date,
                accountId: 7,
                merchant: "Grocer",
                description: "Debit at Grocer",
                amount: -1.23,
                isPending: false,
              },
            ],
          });
        if (url.pathname.endsWith("/holdings"))
          return Response.json({
            holdings: [
              {
                currency: "USD",
                security: { tickerSymbol: "EX", name: "Example" },
                price: 10,
                quantity: 2,
                costBasis: 17,
              },
            ],
          });
        return Response.json({
          accounts: [
            {
              id: 7,
              currency: "USD",
              institution_name: "Bank",
              provider: "snaptrade",
              name: "Investments",
            },
          ],
        });
      }),
    );
    const path = "/connection/lunchflow";
    expect((await f.call(path, { token }, "e")).status).toBe(403);
    const discovered = await f.call(path, { token });
    expect(discovered.status).toBe(200);
    expect(JSON.stringify(discovered.data)).not.toContain(token);
    expect(
      f.raw
        .prepare("SELECT secret FROM budget_connection WHERE singleton=2")
        .get()?.secret,
    ).not.toContain(token);
    const select = {
      generation: discovered.data.generation,
      accountIds: ["lf:7"],
      start: date,
    };
    expect((await f.call(path + "/select", select)).status).toBe(200);
    expect(f.queue).toHaveLength(2);
    await f.drain();
    await f.call(path + "/refresh", {});
    await f.drain();
    const data = await f.ctx.load();
    expect(
      data.transactions.filter((t) => t.source === "simplefin"),
    ).toHaveLength(1);
    expect(
      data.transactions.filter((t) => t.source === "lunchflow"),
    ).toMatchObject([{ amount: -123, date, providerId: "lf:tx", payee: "Grocer", note: "Debit at Grocer" }]);
    expect(data.assets).toMatchObject([{ symbol: "EX", units: "2" }]);
    expect(data.prices).toMatchObject([{ source: "lunchflow", amount: 1000 }]);
    expect((await f.call("/jobs?kind=sync&slot=1")).data.jobs).toHaveLength(1);
    expect((await f.call("/jobs?kind=sync&slot=2")).data.jobs).toHaveLength(2);
    expect((await f.call("/jobs?kind=sync")).data.jobs).toHaveLength(3);
    await f.call(path, undefined, "o", "DELETE");
    expect((await f.call("/connection")).data.connected).toBe(true);
    expect((await f.call(path)).data.connected).toBe(false);
  });
});

it("requires hosted Platform authorization, validates single-use state and rotates expired credentials", async () => {
  const f = await fixture("one");
  f.ctx.hosted = true;
  const path = "/connection/lunchflow";
  expect((await f.call(path)).data.platform).toBe("disabled");
  expect((await f.call(path, { token: "private-api-user-key" })).status).toBe(
    403,
  );
  f.ctx.lunchFlow = {
    clientId: "test",
    secret: "client-secret",
    origin: "https://budget.example",
  };
  const start = await f.call(path + "/authorize", {});
  const url = new URL(start.data.url);
  expect(url.origin + url.pathname).toBe(
    "https://www.lunchflow.app/api/platform/oauth/authorize",
  );
  expect(url.searchParams.get("redirect_uri")).toBe(
    "https://budget.example/auth/lunchflow",
  );
  const state = url.searchParams.get("state");
  const callback = (s: string) =>
    handleJobs(
      new Request("https://budget.example/callback?code=test&state=" + s),
      path + "/accept",
      f.ctx,
    );
  expect((await callback("invalid"))?.status).toBe(403);
  let attempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string, options: RequestInit) => {
      const uri = new URL(value);
      expect(uri.origin).toBe("https://www.lunchflow.app");
      expect(options.redirect).toBe("manual");
      if (uri.pathname.endsWith("/token")) {
        attempts++;
        const body = JSON.parse(String(options.body));
        expect(body.grant_type).toBe(
          attempts === 1 ? "authorization_code" : "refresh_token",
        );
        return Response.json({
          access_token: "test-access-" + attempts,
          refresh_token: "test-refresh-" + attempts,
          expires_in: attempts === 1 ? 1 : 3600,
        });
      }
      expect(new Headers(options.headers).get("authorization")).toBe(
        "Bearer test-access-2",
      );
      return Response.json({ accounts: [] });
    }),
  );
  expect((await callback(state!))?.status).toBe(200);
  expect(attempts).toBe(2);
  expect((await f.call(path + "/discover", {})).status).toBe(200);
  expect(attempts).toBe(2);
  await f.call(path, undefined, "o", "DELETE");
  expect((await callback(state!))?.status).toBe(403);
});

it("restores 100 rows or merges them with 30 later purchases, aborting safely if backup storage fails", async () => {
  const f = await fixture();
  await f.call("/imports", csv(100));
  await f.drain();
  const backup = await f.ctx.load(),
    current = await f.ctx.load();
  current.transactions.push(
    ...current.transactions
      .slice(0, 30)
      .map((t, i) => ({ ...t, id: "later" + i })),
  );
  await f.ctx.save(current);
  const payload = {
    backup,
    mode: "merge",
    revision: current.revision,
    confirmation: "RESTORE",
  };
  expect((await f.call("/backups/restore", payload)).status).toBe(200);
  const merged = await f.ctx.load();
  expect(merged.transactions).toHaveLength(130);
  const replace = { ...payload, mode: "replace", revision: merged.revision };
  const put = f.ctx.files.put;
  f.ctx.files.put = async () => {
    throw Error("unavailable");
  };
  expect((await f.call("/backups/restore", replace)).status).toBe(503);
  expect((await f.ctx.load()).transactions).toHaveLength(130);
  f.ctx.files.put = put;
  expect((await f.call("/backups/restore", replace)).status).toBe(200);
  expect((await f.ctx.load()).transactions).toHaveLength(100);
});

describe("bank amounts by account currency", () => {
  it.each([
    {
      currency: "JPY",
      precision: 0,
      balance: "1081.00",
      debit: "-100.0",
      invalid: "-100.5",
      expected: [1081, -100],
    },
    {
      currency: "BHD",
      precision: 3,
      balance: "1081.4170",
      debit: "-1.001",
      invalid: "-1.0015",
      expected: [1081417, -1001],
    },
  ])(
    "keeps SimpleFIN $currency units exact and rejects sub-minor cash revisions",
    async ({ currency, precision, balance, debit, invalid, expected }) => {
      const f = await fixture();
      const { raw } = bank();
      const external = raw.accounts[0];
      external.currency = currency;
      external.balance = balance;
      external.transactions[0].amount = debit;
      expect((await connect(f)).status).toBe(200);
      await f.drain();
      const data = await f.ctx.load();
      const linked = data.accounts.find((a) => a.providerId === external.id);
      expect(linked).toMatchObject({
        currency,
        precision,
        balance: expected[0],
      });
      expect(data.observations).toMatchObject([
        { accountId: linked!.id, balance: expected[0] },
      ]);
      expect(data.transactions).toMatchObject([
        { accountId: linked!.id, amount: expected[1] },
      ]);
      external.balance = "123";
      external.transactions[0].amount = invalid;
      await f.call("/connection/refresh", {});
      await f.drain();
      expect((await f.call("/connection")).data.status).toBe("attention");
      const updated = await f.ctx.load();
      expect(updated.accounts.find((a) => a.id === linked!.id)?.balance).toBe(
        expected[0],
      );
      expect(updated.transactions[0].amount).toBe(expected[1]);
    },
  );
  it("converts mixed Lunch Flow accounts, valuations and dated cost snapshots with one rounding step", async () => {
    const f = await fixture(),
      date = new Date().toISOString().slice(0, 10);
    const feeds = [
      {
        id: 1,
        currency: "JPY",
        balance: 1234,
        debit: -706,
        price: 8.5,
        cost: 82,
      },
      {
        id: 2,
        currency: "BHD",
        balance: 1.234,
        debit: -0.706,
        price: 0.0085,
        cost: 0.082,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const path = new URL(input).pathname;
        const feed = feeds.find((a) => path.includes("/" + a.id + "/"));
        if (!feed)
          return Response.json({
            accounts: feeds.map((a) => ({
              id: a.id,
              currency: a.currency,
              name: "Investments " + a.currency,
              provider: "snaptrade",
            })),
          });
        const { id, currency, balance, debit, price, cost } = feed;
        if (path.endsWith("/transactions"))
          return Response.json({
            transactions: [
              {
                id: "debit",
                accountId: id,
                amount: debit,
                date,
                description: "Market",
                currency,
              },
            ],
          });
        if (path.endsWith("/balance"))
          return Response.json({ balance: { amount: balance, currency } });
        return Response.json({
          holdings: [
            {
              currency,
              security: { tickerSymbol: "EX" },
              quantity: 10,
              price,
              costBasis: cost,
            },
          ],
        });
      }),
    );
    const prefix = "/connection/lunchflow";
    const start = await f.call(prefix, { token: "test-fixture-key" });
    const result = await f.call(prefix + "/select", {
      generation: start.data.generation,
      accountIds: ["lf:1", "lf:2"],
      start: date,
    });
    expect(result.status).toBe(200);
    await f.drain();
    const d = await f.ctx.load();
    expect(d.accounts.filter((a) => a.providerId)).toMatchObject([
      { currency: "JPY", precision: 0, balance: 1234 },
      { currency: "BHD", precision: 3, balance: 1234 },
    ]);
    expect(d.transactions.map((t) => t.amount)).toEqual([-706, -706]);
    expect(d.assets).toMatchObject([
      { currency: "JPY", cost: 82 },
      { currency: "BHD", cost: 82 },
    ]);
    expect(d.prices).toHaveLength(2);
    for (const point of d.prices ?? [])
      expect(point).toMatchObject({
        amount: 9,
        cost: 82,
        units: "10",
        source: "lunchflow",
      });
  });
});
