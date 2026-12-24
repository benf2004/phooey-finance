import { it, describe, expect, vi, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";
import { issueSession, type Customer } from "../apps/account/src/control";
import { claimGift, reconcileGift } from "../apps/account/src/gifts";
import { processClosure, retryClosures } from "../apps/account/src/closure";
import { hash, now } from "../apps/finance/src/server/util";
import worker from "../apps/account/src/worker";
import invoicer from "../apps/invoicer/src/worker/index";

afterEach(() => vi.unstubAllGlobals());

async function fixture() {
  const { db, env } = gatewayFixture("https://accounts.google.com|person");
  const ledger = sqlite("apps/finance/migrations");
  const invoices = sqlite("apps/invoicer/migrations");
  const files = new Set(["attachments/private/one", "exports/generated/0"]);
  const apiKey = "local-".repeat(8);
  const customer = () =>
    db.raw
      .prepare("SELECT * FROM hosted_accounts WHERE id='owner'")
      .get() as unknown as Customer;
  const outstanding: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      outstanding.push(p);
    },
  } as unknown as ExecutionContext;
  const invoiceEnv = {
    DB: invoices as unknown as D1Database,
    ASSETS: env.ASSETS,
    KEY_NAMESPACE: "one",
    ADMIN_KEY: apiKey,
  };
  const invoice = vi.fn(async (req: Request) =>
    invoicer.fetch(req, invoiceEnv),
  );
  const slot = {
    WORKSPACE_ID: "one",
    DB: ledger as unknown as D1Database,
    INVOICER_KEY: apiKey,
    INVOICER: { fetch: invoice } as unknown as Fetcher,
    SUITE_FILES_BUCKET: "phooey-hosted-one-files",
    SUITE_HAS_INVOICER: "true",
    FILES: {
      list: async () => ({
        objects: [...files].map((key) => ({ key })),
        truncated: false,
      }),
      delete: async (keys: string[]) => keys.forEach((k) => files.delete(k)),
    } as unknown as R2Bucket,
  };
  env.WORKSPACE_SERVICE_one = {
    fetch: async (req: Request) => worker.fetch(req, { ...env, ...slot }, ctx),
  } as unknown as Fetcher;
  env.STRIPE_SECRET = "local";
  env.STRIPE_PRICE = "price";
  env.STRIPE_WEBHOOK_SECRET = "stripe_test";
  env.BUDGET_ORIGIN = "https://budget.example.test";
  env.BUDGET = {
    fetch: async () => new Response(null, { status: 204 }),
  } as unknown as Fetcher;
  const cookie = (await issueSession(env, "owner", app)).split(";")[0];
  const request = (
    path: string,
    fields?: Record<string, string>,
    Cookie = cookie,
  ) =>
    worker.fetch(
      new Request(app + path, {
        headers: { Origin: app, Cookie },
        method: fields ? "POST" : "GET",
        body: fields ? new URLSearchParams(fields) : undefined,
      }),
      env,
      ctx,
    );
  const webhook = (type: string, object: Record<string, unknown>) => {
    const time = now(),
      body = JSON.stringify({ type, data: { object } });
    const mac = createHmac("sha256", "stripe_test")
      .update(time + "." + body)
      .digest("hex");
    return worker.fetch(
      new Request(app + "/cloud/webhook", {
        method: "POST",
        headers: { "Stripe-Signature": "t=" + time + ",v1=" + mac },
        body,
      }),
      env,
      ctx,
    );
  };
  const ticket = async () => {
    const html = await (await request("/cloud/closure")).text();
    return html.match(/name="ticket" value="([^"]+)"/)?.[1] ?? "";
  };
  const submit = (ticket: string) =>
    request("/cloud/closure", { confirmation: "CLOSE MY ACCOUNT", ticket });
  const stage = () =>
    db.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='owner'")
      .get()?.stage;
  return {
    db,
    env,
    slot,
    invoices,
    invoice,
    ledger,
    files,
    customer,
    cookie,
    request,
    webhook,
    ticket,
    submit,
    stage,
    settle: async () => Promise.all(outstanding.splice(0)),
  };
}

describe("Hosted suite account", () => {
  it("reviews sessions, scopes revocation to the account and keeps the current session", async () => {
    const { request, db, env } = await fixture();
    const profile = await (await request("/cloud/account")).text();
    expect(profile).toContain('id="closure" href="/cloud/closure"');
    expect(profile).toContain('href="/cloud/gifts"');
    db.raw.exec(
      "INSERT INTO customers(id,email,subject) VALUES('guest','guest@example.test','other')",
    );
    await issueSession(env, "guest", app);
    await issueSession(env, "owner", "https://budget.example.test");
    const html = await (await request("/cloud/sessions")).text();
    expect(html).toContain("https://budget.example.test");
    const keys = [...html.matchAll(/name="revoke" value="([0-9a-f]+)"/g)];
    expect(keys.length).toBe(2);
    expect((await request("/cloud/sessions", { revoke: "other" })).status).toBe(
      404,
    );
    expect(
      (await request("/cloud/sessions", { revoke: "others" })).status,
    ).toBe(303);
    expect((await request("/cloud/account")).status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) n FROM sessions").get()?.n).toBe(2);
    const body = await (await request("/cloud/sessions")).text();
    expect(
      (
        await request("/cloud/sessions", {
          revoke: body.match(/name="revoke" value="([0-9a-f]+)"/)![1],
        })
      ).status,
    ).toBe(303);
    expect(
      db.raw.prepare("SELECT customer FROM sessions").get()?.customer,
    ).toBe("guest");
  });

  it("keeps gift purchases off by default while allowing redemption", async () => {
    const { db, env, request } = await fixture();
    const stripe = vi.fn();
    vi.stubGlobal("fetch", stripe);
    const profile = await (await request("/cloud/account")).text();
    expect(profile).toContain("Redeem a gift code");
    expect(profile).not.toContain("Give or redeem");
    const gifts = await (await request("/cloud/gifts")).text();
    expect(gifts).not.toContain("/cloud/gifts/buy");
    expect(gifts).toContain("/cloud/gifts/claim");
    expect((await request("/cloud/gifts/buy", {})).status).toBe(503);
    env.SUITE_GIFT_CHECKOUT = "false";
    expect((await request("/cloud/gifts/buy", {})).status).toBe(503);
    expect(db.raw.prepare("SELECT 1 FROM suite_gifts").get()).toBeUndefined();
    expect(stripe).not.toHaveBeenCalled();
  });

  it("binds code issuance to verified Checkout, gift redemptions to one extension and keeps it through repeated billing events", async () => {
    const { db, env, customer, request, webhook } = await fixture();
    db.raw.exec(
      "INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active')",
    );
    const account = customer();
    const session = {
      id: "cs_gift",
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      amount_subtotal: 1900,
      currency: "usd",
      payment_intent: "pi_test",
      metadata: { suite_gift: "" },
    };
    const stripe = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/checkout/sessions")) {
        const fields = new URLSearchParams(init.body as URLSearchParams);
        expect(fields.get("mode")).toBe("payment");
        session.metadata.suite_gift = fields.get("metadata[suite_gift]")!;
        return Response.json({
          id: "cs_gift",
          url: "https://checkout.stripe.test/session",
        });
      }
      if (url.includes("/subscriptions/sub"))
        return Response.json({
          id: "sub",
          customer: "cus",
          status: "canceled",
          ended_at: now(),
          items: { data: [{ price: { id: "price" } }] },
        });
      return Response.json(session);
    });
    vi.stubGlobal("fetch", stripe);
    env.SUITE_GIFT_CHECKOUT = "true";
    expect(await (await request("/cloud/account")).text()).toContain("Give or redeem");
    expect(await (await request("/cloud/gifts")).text()).toContain("/cloud/gifts/buy");
    expect(
      (await request("/cloud/gifts/buy", {})).headers.get("location"),
    ).toBe("https://checkout.stripe.test/session");
    // Turning off new purchases must still honor a completed Checkout.
    env.SUITE_GIFT_CHECKOUT = "false";
    expect(
      (
        await request("/cloud/gifts/issue", {
          gift: session.metadata.suite_gift,
        })
      ).status,
    ).toBe(409);
    expect((await webhook("checkout.session.completed", session)).status).toBe(
      200,
    );
    expect(await (await request("/cloud/closure")).text()).toContain(
      "Issue and copy the gift code",
    );
    const reveal = async () => {
      const html = await (
        await request("/cloud/gifts/issue", {
          gift: session.metadata.suite_gift,
        })
      ).text();
      return html.match(/aria-label="Gift code" value="([^"]+)"/)?.[1] ?? "";
    };
    const retired = await reveal(),
      code = await reveal();
    expect(code.length).toBe(43);
    expect(db.raw.prepare("SELECT digest FROM suite_gifts").get()?.digest).toBe(
      await hash(code),
    );
    await expect(claimGift(env, account, retired)).rejects.toThrow(/unused/);
    expect((await request("/cloud/gifts/claim", { code })).status).toBe(303);
    await expect(claimGift(env, account, code)).rejects.toThrow(/unused/);
    await reconcileGift(env, "cs_gift");
    expect((await webhook("checkout.session.completed", session)).status).toBe(
      200,
    );
    const end = account.paid_until + 365 * 86400;
    expect(customer().paid_until).toBe(end);
    db.raw.exec(
      "UPDATE customers SET stripe_customer='cus',subscription='sub' WHERE id='owner'",
    );
    for (let i = 0; i < 2; i++)
      expect(
        (await webhook("customer.subscription.deleted", { id: "sub" })).status,
      ).toBe(200);
    expect(customer().paid_until).toBe(end);
  });

  it("requires recent authentication, typed confirmation and a fresh review of affected people", async () => {
    const { request, db, ticket, submit, stage } = await fixture();
    const first = await ticket();
    expect(
      (
        await request("/cloud/closure", {
          ticket: first,
          confirmation: "wrong",
        })
      ).status,
    ).toBe(400);
    db.raw.exec(
      "INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active')",
    );
    expect((await submit(first)).status).toBe(409);
    const second = await ticket();
    db.raw.exec(
      "INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Member','viewer')",
    );
    expect((await submit(second)).status).toBe(409);
    const review = await (await request("/cloud/closure")).text();
    expect(review).toContain("Member (viewer)");
    expect(review).toContain("https://budget.example.test/#settings");
    const stale = await ticket();
    db.raw.exec("UPDATE sessions SET expires=unixepoch()+600");
    expect((await submit(stale)).status).toBe(403);
    expect(stage()).toBeUndefined();
  });

  it("retries cleanup, cancels once, locks restored data and leaves guest households intact", async () => {
    const {
      request,
      customer,
      webhook,
      env,
      slot,
      db,
      ticket,
      submit,
      stage,
      settle,
      files,
      invoices,
      ledger,
    } = await fixture();
    db.raw.exec(
      "UPDATE customers SET stripe_customer='cus',subscription='sub' WHERE id='owner';" +
        "INSERT INTO customers(id,email,subject) VALUES('other','two@example.test','two');" +
        "INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active'),('two','other','BUDGET_DB_two','active');" +
        "INSERT INTO budget_members(household,person,name,role) VALUES('one','other','Guest','editor'),('two','owner','Owner elsewhere','viewer'),('two','friend','Friend','editor');" +
        "INSERT INTO budget_grants(id,household,person,client,label,scopes,expires) VALUES('a','one','other','test','test','[]',0),('b','two','owner','test','test','[]',0),('c','two','friend','test','test','[]',0)",
    );
    ledger.raw.exec("INSERT INTO settings(key,value) VALUES('secret','gone')");
    let cancels = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toContain("/subscriptions/sub");
      if (init.method === "DELETE") cancels++;
      return Response.json({
        id: "sub",
        customer: "cus",
        status: cancels ? "canceled" : "active",
      });
    });
    slot.SUITE_FILES_BUCKET = "phooey-hosted-budget-files";
    const pending = await submit(await ticket());
    expect(pending.status).toBe(303);
    const receipt = pending.headers.getSetCookie()[0].split(";")[0];
    await settle();
    expect(stage()).toBe("workspace");
    expect(cancels).toBe(1);
    expect(
      (await request("/cloud/closure/status", undefined, receipt)).status,
    ).toBe(202);
    expect(files.size).toBe(2);
    expect(db.raw.prepare("SELECT COUNT(*) n FROM sessions").get()?.n).toBe(0);
    expect(db.raw.prepare("SELECT id FROM budget_grants").all()).toEqual([
      { id: "c" },
    ]);
    expect(db.raw.prepare("SELECT person FROM budget_members").all()).toEqual([
      { person: "friend" },
    ]);
    expect(
      db.raw.prepare("SELECT state FROM budget_households WHERE id='two'").get()
        ?.state,
    ).toBe("active");
    expect(
      (await webhook("customer.subscription.updated", { id: "sub" })).status,
    ).toBe(200);
    expect(customer().paid_until).toBe(0);
    slot.SUITE_FILES_BUCKET = "phooey-hosted-one-files";
    await retryClosures(env);
    expect(stage()).toBe("budget");
    expect(files.size).toBe(0);
    expect(ledger.raw.prepare("SELECT count(*) n FROM settings").get()?.n).toBe(
      0,
    );
    expect(
      invoices.raw.prepare("SELECT count(*) n FROM businesses").get()?.n,
    ).toBe(0);
    expect(customer()).toMatchObject({
      email: "",
      subscription: null,
      stripe_customer: null,
    });
    db.raw.exec(
      "UPDATE budget_households SET state='retired',owner=NULL WHERE id='one'",
    );
    await processClosure(env, "owner");
    expect(stage()).toBe("complete");
    expect(cancels).toBe(1);
    expect(
      (await request("/cloud/closure/status", undefined, receipt)).status,
    ).toBe(200);
    expect((await request("/cloud/closure/status")).status).toBe(404);
    ledger.raw.exec(
      "INSERT INTO settings(key,value) VALUES('old-backup','private')",
    );
    await expect(issueSession(env, "owner", app)).rejects.toThrow(/closure/);
    expect(() =>
      db.raw.exec("UPDATE workspaces SET owner='other' WHERE id='one'"),
    ).toThrow(/Retired/);
    expect(() =>
      db.raw.exec(
        "UPDATE customers SET paid_until=unixepoch()+100 WHERE id='owner'",
      ),
    ).toThrow(/closure/);
    expect(
      (await webhook("customer.subscription.updated", { id: "sub" })).status,
    ).toBe(200);
    expect(customer().paid_until).toBe(0);
  });
});
