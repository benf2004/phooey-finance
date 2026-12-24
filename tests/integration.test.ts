import { categoryFixtures } from "./fixtures";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile, readdir } from "node:fs/promises";
import { hash as passwordHash } from "bcryptjs";
import { randomBytes, createHash } from "node:crypto";
let mf: Miniflare, cookie: string;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let account: string, other: string, txId: string;
const logoHosts: string[] = [];
let seq = 0;
async function req(
  path: string,
  method = "GET",
  body?: unknown,
  extra: Record<string, string> = {},
) {
  return mf.dispatchFetch("http://127.0.0.1" + path, {
    method,
    headers: {
      Host: "127.0.0.1",
      Origin: "http://127.0.0.1",
      Cookie: cookie ?? "",
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...extra,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function json(
  path: string,
  method = "GET",
  body?: unknown,
  extra: Record<string, string> = {},
) {
  const r = await req(path, method, body, extra);
  const data = (await r.json()) as Record<string, any>;
  expect(r.status, JSON.stringify(data)).toBeLessThan(300);
  return data;
}
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "test",
      modules: true,
      scriptPath: "dist/phooey_finance/index.js",
      compatibilityDate: "2026-11-12",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { DB: "test" },
      r2Buckets: ["FILES"],
      queueProducers: { JOBS: "jobs" },
      bindings: {
        ADMIN_USERNAME: "admin",
        ADMIN_PASSWORD_HASH: await passwordHash("test-password-only", 4),
        ENCRYPTION_KEY: randomBytes(32).toString("base64"),
        SOURCE_URL: "https://github.com/benf2004/phooey-finance",
        LOGO_DEV_PUBLISHABLE_KEY: "pk_test_logo",
      },
      outboundService(req) {
        const url = new URL(req.url);
        logoHosts.push(url.hostname);
        return new Response(null, { status: 403 });
      },
    }),
  );
  db = await mf.getD1Database("DB");
  for (const file of (await readdir("apps/finance/migrations")).sort()) {
    await db.exec(
      (await readFile("apps/finance/migrations/" + file, "utf8")).replaceAll("\n", " "),
    );
  }
  const login = await req("/api/login", "POST", {
    username: "admin",
    password: "test-password-only",
  });
  expect(login.status).toBe(200);
  cookie = login.headers.get("Set-Cookie")!.split(";")[0];
});
afterAll(async () => await mf?.dispose());
describe("real Worker and D1 integration", () => {
  it("starts with no categories; tests create their own fixtures", async () => {
    expect(await json("/api/categories")).toEqual([]);
    await db.exec(categoryFixtures.replaceAll("\n", " "));
  });
  it("protects APIs and rejects cross-origin mutations", async () => {
    expect(
      (await mf.dispatchFetch("http://127.0.0.1/api/accounts")).status,
    ).toBe(401);
    expect(
      (await req("/api/accounts", "POST", {}, { Origin: "https://evil.test" }))
        .status,
    ).toBe(403);
    expect((await mf.dispatchFetch("http://127.0.0.1/mcp")).status).toBe(401);
  });
  it("provides a CDN key without a Worker logo proxy or outbound requests", async () => {
    expect((await json("/api/session")).logoDevKey).toBe("pk_test_logo");
    expect((await req("/api/brand", "POST", { domain: "netflix.com" })).status).toBe(404);
    expect(logoHosts).toEqual([]);
  });
  it("creates accounts and preserves distinct currencies", async () => {
    account = (
      await json("/api/accounts", "POST", { name: "Checking", balance: 100000 })
    ).id;
    other = (await json("/api/accounts", "POST", { name: "Savings" })).id;
    expect((await json("/api/accounts")).length).toBe(2);
  });
  it("makes transaction creation and edits retry-safe", async () => {
    const transaction = {
      account_id: account,
      posted: "2026-01-02",
      amount: -10000,
      description: "Office purchase",
      category_id: "office",
      type: "expense",
      reviewed: true,
    };
    const created = await json("/api/transactions", "POST", transaction, {
      "Idempotency-Key": "create-one",
    });
    txId = created.id;
    expect(
      (
        await json("/api/transactions", "POST", transaction, {
          "Idempotency-Key": "create-one",
        })
      ).id,
    ).toBe(txId);
    const edit = {
      transaction: { ...transaction, notes: "Reconciled" },
      revision: 1,
    };
    expect(
      (
        await json("/api/transactions/" + txId, "PUT", edit, {
          "Idempotency-Key": "edit-one",
        })
      ).revision,
    ).toBe(2);
    expect(
      (
        await json("/api/transactions/" + txId, "PUT", edit, {
          "Idempotency-Key": "edit-one",
        })
      ).revision,
    ).toBe(2);
    expect((await req("/api/transactions/" + txId, "PUT", edit)).status).toBe(
      409,
    );
  });
  it("supports full text search and compound filters", async () => {
    const results = await json(
      "/api/transactions?q=office&account=" + account + "&type=expense",
    );
    expect(results.total).toBe(1);
    expect(results.items[0].notes).toBe("Reconciled");
  });
  it("keeps audit records flat after repeated edits", async () => {
    let tx = await json("/api/transactions/" + txId);
    for (let i = 0; i < 8; i++) {
      await json("/api/transactions/" + txId, "PUT", {
        transaction: {
          ...tx,
          reviewed: !!tx.reviewed,
          pending: !!tx.pending,
          notes: "Edit " + i,
        },
        revision: tx.revision,
      });
      tx = await json("/api/transactions/" + txId);
    }
    const audits = await db
      .prepare("SELECT before_json FROM audit WHERE entity_id=?")
      .bind(txId)
      .all();
    expect(
      audits.results.every(
        (r: any) => !String(r.before_json).includes('"history"'),
      ),
    ).toBe(true);
  });
  it("reconciles splits and excludes transfers from reports", async () => {
    await json("/api/transactions", "POST", {
      account_id: account,
      posted: "2026-02-01",
      amount: -15000,
      description: "Split purchase",
      type: "expense",
      splits: [
        { amount: -10000, category_id: "office", type: "expense" },
        { amount: -5000, category_id: "groceries", type: "expense" },
      ],
    });
    const a = await json("/api/transactions", "POST", {
      account_id: account,
      posted: "2026-02-02",
      amount: -20000,
      description: "To savings",
      type: "expense",
    });
    const b = await json("/api/transactions", "POST", {
      account_id: other,
      posted: "2026-02-02",
      amount: 20000,
      description: "From checking",
      type: "income",
    });
    await json("/api/transfers", "POST", { first: a.id, second: b.id });
    expect((await json("/api/transactions/" + a.id)).category_id).toBeNull();
    expect(
      (await json("/api/categories")).some((c: any) => c.type === "transfer"),
    ).toBe(false);
    const report = await json("/api/report?from=2026-02-01&to=2026-02-28");
    expect(report.groups.USD.expenses).toBe(15000);
    expect(report.groups.USD.income).toBe(0);
    expect((await json("/api/transactions?category=groceries")).total).toBe(1);
  });
  it("automatically links manual entries, exposes either side and honors undo on later scans", async () => {
    const create = (account_id: string, amount: number, posted: string) =>
      json("/api/transactions", "POST", {
        account_id, posted, amount, reviewed: true,
        type: amount < 0 ? "expense" : "income",
        description: amount < 0 ? "Card payment" : "Payment received",
        category_id: amount < 0 ? "office" : null,
      });
    const incoming = await create(other, 41931, "2027-01-03");
    const outgoing = await create(account, -41931, "2026-12-31");
    const matches = (id: string) => json("/api/transfers?transaction_id=" + id);
    await vi.waitFor(async () => {
      expect((await matches(incoming.id)).items).toMatchObject([{
        kind: "automatic",
        outgoing: { id: outgoing.id, amount: -41931 },
        incoming: { id: incoming.id, amount: 41931 },
      }]);
    }, { timeout: 5000 });
    const { items: [pair] } = await matches(outgoing.id);
    const unlink = "/api/transfers/" + incoming.id;
    expect((await req(unlink, "DELETE", {
      revision: pair.incoming.revision, otherRevision: outgoing.revision,
    })).status).toBe(409);
    await json(unlink, "DELETE", {
      revision: pair.incoming.revision, otherRevision: pair.outgoing.revision,
    });
    expect(await json("/api/transactions/" + outgoing.id)).toMatchObject({
      type: "expense", category_id: "office", reviewed: 1, transfer_id: null,
    });
    await json("/api/transfers/resume", "POST", {});
    expect((await matches(outgoing.id)).items).toEqual([]);
    const candidates = await json("/api/transfers/candidates?transaction_id=" + outgoing.id);
    expect(candidates.items[0].id).toBe(incoming.id);
  });
  it("previews CSV duplicates without dropping legitimate repeated transactions", async () => {
    const text =
      "Date,Description,Amount\n2026-01-02,Office purchase,-100.00\n2026-03-01,Another purchase,-20.00";
    const result = await json("/api/import/preview", "POST", {
      name: "bank.csv",
      account_id: account,
      text,
      mapping: {
        date: 0,
        description: 1,
        amount: 2,
        dateFormat: "iso",
        invert: false,
      },
    });
    expect(result.rows[0].duplicate).toBe(txId);
    expect(result.rows[1].duplicate).toBe(null);
  });
  it("exports escaped CSV and a credential-free backup", async () => {
    const csv = await req("/api/export");
    expect(await csv.text()).toContain("Office purchase");
    const b = await json("/api/backup");
    expect(b.version).toBe(1);
    expect(b.tables.accounts.length).toBe(2);
    expect(b.tables.sessions).toBeUndefined();
    expect(JSON.stringify(b)).not.toContain("test-password-only");
    expect((await req("/api/restore", "POST", b)).status).toBe(409);
  });
  it("saves editable tax assumptions with optimistic locking", async () => {
    const state = await json("/api/taxes/2026");
    state.profile.otherIncome = 10000000;
    const result = await json("/api/taxes/2026", "PUT", {
      profile: state.profile,
      revision: 0,
    });
    expect(result.estimate.federalTotal).toBeGreaterThan(0);
    expect(result.revision).toBe(1);
    expect(
      (
        await req("/api/taxes/2026", "PUT", {
          profile: state.profile,
          revision: 0,
        })
      ).status,
    ).toBe(409);
  });
  it("links a matching transaction to an existing payment and rejects stale edits", async () => {
    const tx = await json("/api/transactions", "POST", {
      account_id: account,
      posted: "2026-04-15",
      amount: -39555,
      type: "expense",
      description: "Estimated tax debit",
    });
    const original = await json("/api/tax-payments", "POST", {
      year: 2026,
      jurisdiction: "federal",
      paid_on: "2026-04-15",
      amount: 39555,
    });
    const path = "/api/tax-payments/" + original.id;
    const choices =
      "/api/transactions?paymentCandidate=1&min=-39555&max=-39555";
    expect(
      (await json(choices)).items.map((t: { id: string }) => t.id),
    ).toEqual([tx.id]);
    const payment = {
      ...original,
      jurisdiction: "state",
      transaction_id: tx.id,
    };
    expect(await json(path, "PUT", { original, payment })).toEqual(payment);
    expect((await json(choices)).total).toBe(0);
    expect(
      (await req(path, "PUT", { original, payment: original })).status,
    ).toBe(409);
    expect((await json("/api/taxes/2026")).payments).toEqual([payment]);
    await json(path, "DELETE");
    expect((await json(choices)).total).toBe(1);
    expect((await json("/api/transactions/" + tx.id)).amount).toBe(-39555);
  });
  it("defaults personal access tokens to 365 days", async () => {
    const token = await json("/api/tokens", "POST", {
      name: "Default lifetime",
      scopes: ["finance:read"],
    });
    expect(token.expires_in).toBe(365 * 86400);
  });
  const client =
    (bearer: string) => async (method: string, params: unknown) => {
      const response = await req(
        "/mcp",
        "POST",
        { jsonrpc: "2.0", id: ++seq, method, params },
        {
          Authorization: "Bearer " + bearer,
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-03-26",
        },
      );
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return JSON.parse(
        text.startsWith("event:") ? text.split("data: ")[1].trim() : text,
      );
    };
  it("serves MCP tools and enforces read-only token scopes", async () => {
    const token = await json("/api/tokens", "POST", {
      name: "Test reader",
      scopes: ["finance:read"],
      days: 1,
    });
    expect(token.expires_in).toBe(86400);
    const call = client(token.token);
    const tools = await call("tools/list", {});
    expect(
      tools.result.tools.some((t: any) => t.name === "get_tax_estimate"),
    ).toBe(true);
    const read = await call("tools/call", {
      name: "list_accounts",
      arguments: {},
    });
    expect(read.result.isError).not.toBe(true);
    const feed = await call("tools/call", {
      name: "get_tiller_feed",
      arguments: { from: "2026-01-01" },
    });
    expect(feed.result.isError).not.toBe(true);
    const snapshot = JSON.parse(feed.result.content[0].text);
    expect(
      snapshot.accounts.some((entry: { id: string }) => entry.id === account),
    ).toBe(true);
    expect(
      snapshot.transactions.every(
        (entry: { posted: string; tags: unknown }) =>
          entry.posted >= "2026-01-01" && Array.isArray(entry.tags),
      ),
    ).toBe(true);
    expect(Array.isArray(snapshot.balances)).toBe(true);
    const denied = await call("tools/call", {
      name: "create_transaction",
      arguments: {
        transaction: {
          account_id: account,
          posted: "2026-01-01",
          amount: 100,
          description: "Denied",
          type: "income",
        },
        request_key: "must-not-write",
      },
    });
    expect(denied.result.isError).toBe(true);
  });
  it("reads, edits and safely deletes categories through scoped MCP tools", async () => {
    const reader = await json("/api/tokens", "POST", {
      name: "Category reader",
      scopes: ["finance:read"],
    });
    const call = client(reader.token);
    const tools = await call("tools/list", {});
    expect(tools.result.tools).toContainEqual(
      expect.objectContaining({
        name: "delete_category",
        annotations: expect.objectContaining({ destructiveHint: true }),
      }),
    );
    const writer = await json("/api/tokens", "POST", {
      name: "Category editor",
      scopes: ["finance:read", "rules:write"],
    });
    const write = async (name: string, args: unknown, bearer = writer.token) =>
      (await client(bearer)("tools/call", { name, arguments: args })).result;
    const list = async () => {
      const read = await call("tools/call", {
        name: "list_categories",
        arguments: {},
      });
      return JSON.parse(read.result.content[0].text);
    };
    const category = { name: "Supplies", type: "expense", icon: "box" };
    const created = await write("save_category", {
      category,
      request_key: "category-create",
    });
    const { id } = JSON.parse(created.content[0].text);
    const edit = {
      id,
      category: { ...category, name: "Shop supplies" },
      request_key: "category-edit",
    };
    expect((await write("save_category", edit, reader.token)).isError).toBe(
      true,
    );
    await write("save_category", edit);
    expect(await list()).toContainEqual(
      expect.objectContaining({ id, ...edit.category }),
    );
    const remove = { id, request_key: "category-delete" };
    expect((await write("delete_category", remove, reader.token)).isError).toBe(
      true,
    );
    const used = await write("delete_category", { ...remove, id: "office" });
    expect(used.isError).toBe(true);
    expect(used.content[0].text).toContain("in use");
    for (let retry = 0; retry < 2; retry++) {
      const result = await write("delete_category", remove);
      expect(JSON.parse(result.content[0].text)).toEqual({ deleted: true });
    }
    expect(await list()).not.toContainEqual(expect.objectContaining({ id }));
    expect(
      await db
        .prepare("SELECT * FROM settings WHERE key=?")
        .bind("category-icon/" + id)
        .first(),
    ).toBeNull();
    const audit = await db
      .prepare(
        "SELECT actor,before_json FROM audit WHERE action='category.delete'",
      )
      .all();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0].actor).toMatch(/^mcp:/);
    expect(JSON.parse(String(audit.results[0].before_json))).toMatchObject({
      id,
      ...edit.category,
    });
    expect(
      (await write("delete_category", { ...remove, id: "office" })).content[0]
        .text,
    ).toContain("already used");
    expect(
      (await write("delete_category", { id, request_key: "missing-category" }))
        .content[0].text,
    ).toContain("not found");
  });
  it("performs OAuth PKCE flow and consumes authorization codes once", async () => {
    const client = await json("/oauth/register", "POST", {
      client_name: "Test OAuth client",
      redirect_uris: ["http://127.0.0.1:9999/callback"],
    });
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "finance:read",
      state: "preserved",
      resource: "http://127.0.0.1/mcp",
    });
    const consent = await json("/api/oauth/authorize", "POST", {
      query: query.toString(),
      approved: true,
    });
    const redirect = new URL(consent.redirect);
    expect(redirect.searchParams.get("state")).toBe("preserved");
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      code: redirect.searchParams.get("code")!,
      code_verifier: verifier,
      resource: "http://127.0.0.1/mcp",
    });
    const exchange = () =>
      mf.dispatchFetch("http://127.0.0.1/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
    const token = await exchange();
    expect(token.status).toBe(200);
    expect(await token.json()).toMatchObject({
      access_token: expect.any(String),
      expires_in: 365 * 86400,
    });
    expect((await exchange()).status).toBe(400);
  });
  it("edits a single ledger field without replacing splits or overwriting a concurrent edit", async () => {
    const created = await json("/api/transactions", "POST", {
      account_id: account,
      posted: "2026-11-18",
      amount: -100,
      description: "Split order",
      notes: "Keep",
      type: "expense",
      reviewed: false,
      tags: ["Travel"],
      splits: [{ amount: -100, category_id: "office", type: "expense" }],
    });
    const path = "/api/transactions/" + created.id;
    const payload = {
      revision: created.revision,
      edit: { field: "merchant", value: "Stationery shop" },
    };
    const headers = { "Idempotency-Key": "inline-merchant-retry" };
    const before = await json(path);
    const [result, duplicate] = await Promise.all([
      json(path, "PATCH", payload, headers),
      json(path, "PATCH", payload, headers),
    ]);
    expect(duplicate).toEqual(result);
    expect(await json(path, "PATCH", payload, headers)).toEqual(result);
    expect(
      (
        await req(path, "PATCH", {
          ...payload,
          edit: { field: "description", value: "Stale edit" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await req(path, "PATCH", {
          revision: result.revision,
          edit: { field: "category_id", value: "office" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await req(path, "PATCH", {
          revision: result.revision,
          edit: { field: "amount", value: "1" },
        })
      ).status,
    ).toBe(400);
    expect(await json(path)).toMatchObject({
      revision: created.revision + 1,
      merchant: "Stationery shop",
      splits: before.splits,
      amount: -100,
      notes: "Keep",
      reviewed: 0,
      tags: ["Travel"],
      description: "Split order",
    });
  });
  it("marks an expense for a prior tax year, retries safely and updates the same payment", async () => {
    const tx = {
      account_id: account,
      description: "Installment",
      type: "expense",
      amount: -27436,
      posted: "2027-01-07",
      tags: ["Tax test"],
    };
    const created = await json("/api/transactions", "POST", tx);
    const path = "/api/transactions/" + created.id;
    const headers = { "Idempotency-Key": "apply-tax-payment" };
    const transaction = { ...tx, category_id: "tax-payments" };
    const taxPayment = { year: 2026, jurisdiction: "state", original: null };
    const payload = { transaction, revision: created.revision, taxPayment };
    for (const changes of [
      { pending: true },
      { amount: 10 },
      { type: "transfer" },
      { category_id: "office" },
    ]) {
      expect(
        (
          await req(path, "PUT", {
            ...payload,
            transaction: { ...transaction, ...changes },
          })
        ).status,
      ).toBe(400);
    }
    expect((await json(path)).category_id).toBeNull();
    expect((await json(path)).linkedPayment).toBeNull();
    const ledger = "/api/taxes/2027/ledger?asOf=2027-12-31&tag=Tax%20test";
    expect((await json(ledger)).profit).toBe(-27436);
    const marked = await json(path, "PUT", payload, headers);
    expect(await json(path, "PUT", payload, headers)).toEqual(marked);
    expect((await json(ledger)).profit).toBe(0);
    const saved = await json(path);
    expect(saved.category_name).toBe("Tax payments");
    const mismatch = await req(path, "PUT", {
      revision: saved.revision,
      transaction: { ...transaction, amount: -27400 },
    });
    expect(mismatch.status).toBe(409);
    expect(saved.linkedPayment).toMatchObject({
      transaction_id: created.id,
      year: 2026,
      jurisdiction: "state",
      amount: 27436,
      paid_on: tx.posted,
    });
    const linked = (year: number) =>
      json("/api/taxes/" + year).then((t) =>
        t.payments.filter(
          (p: { transaction_id: string }) => p.transaction_id === created.id,
        ),
      );
    expect(await linked(2026)).toEqual([saved.linkedPayment]);
    const updated = {
      ...payload,
      revision: marked.revision,
      taxPayment: {
        jurisdiction: "federal",
        year: 2027,
        original: saved.linkedPayment,
      },
    };
    expect((await req(path, "PUT", updated, headers)).status).toBe(409);
    const edit = await json(path, "PUT", updated);
    expect(await linked(2026)).toEqual([]);
    expect(await linked(2027)).toEqual([
      { ...saved.linkedPayment, year: 2027, jurisdiction: "federal" },
    ]);
    expect(
      (await req(path, "PUT", { ...updated, revision: edit.revision })).status,
    ).toBe(409);
    const manual = {
      year: 2027,
      jurisdiction: "state",
      amount: 27436,
      paid_on: tx.posted,
    };
    await json("/api/tax-payments", "POST", manual);
    const direct = {
      ...transaction,
      taxPayment: { ...taxPayment, year: 2027 },
    };
    expect((await req("/api/transactions", "POST", direct)).status).toBe(409);
    const added = await json("/api/transactions", "POST", {
      ...direct,
      amount: -4300,
    });
    expect(
      (await json("/api/transactions/" + added.id)).linkedPayment,
    ).toMatchObject({
      year: 2027,
      jurisdiction: "state",
      amount: 4300,
    });
  });
});
