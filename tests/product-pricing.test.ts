import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueSession } from "../apps/account/src/control";
import { isAnnualPrice } from "../apps/account/src/pricing";
import { managedSyncAnnualUsd, managedSyncQuote, managedSyncNotice } from "../packages/shared/managed-sync";
import { app, gatewayFixture } from "./fixtures/hosted";

afterEach(() => vi.restoreAllMocks());

it("quotes monthly sync once across both apps and annual extras per distinct login", () => {
  // Repeated IDs represent accounts from one Item, including use in both apps.
  for (const [items, monthlyUsd, extraAnnualUsd, total] of [
    [[], 0, 0, 0],
    [["a"], 1.5, 0, 18],
    [["a", "a", "b"], 1.5, 0, 18],
    [["a", "a", "b", "c", "c"], 1.5, 5, 23],
    [["a", "b", "c", "d"], 1.5, 10, 28],
  ] as const) {
    expect(managedSyncQuote(items)).toEqual({ monthlyUsd, extraAnnualUsd });
    expect(managedSyncAnnualUsd(items)).toBe(total);
  }
  expect(managedSyncNotice).toContain("+$1.50/month");
  expect(managedSyncNotice).toContain("$5/year");
  expect(managedSyncNotice).toContain("unavailable");
});

it("requires the exact active USD annual price for each plan", () => {
  const price = {
    active: true,
    currency: "usd",
    unit_amount: 1000,
    recurring: { interval: "year", interval_count: 1 },
  };
  expect(isAnnualPrice(price, "budget")).toBe(true);
  for (const override of [
    { active: false },
    { currency: "cad" },
    { unit_amount: 1500 },
    { recurring: null },
    { recurring: { interval: "month", interval_count: 12 } },
    { recurring: { ...price.recurring, interval_count: 2 } },
    { recurring: { ...price.recurring, usage_type: "metered" } },
  ])
    expect(isAnnualPrice({ ...price, ...override }, "budget")).toBe(false);
});

async function setup() {
  const { db, env, request, service } = gatewayFixture();
  db.raw.exec(`UPDATE customers SET paid_until=0,stripe_customer='cus_owner';
    INSERT INTO budget_households(id,binding,state) VALUES('one','BUDGET_DB_one','ready');`);
  const ready = vi.fn(async () => new Response(null, { status: 204 }));
  Object.assign(env, {
    BUDGET_ORIGIN: "https://budget.example.test",
    BUDGET: { fetch: ready },
    STRIPE_SECRET: "synthetic",
    STRIPE_PRICE: "suite",
    STRIPE_PREVIOUS_PRICES: "legacy",
    STRIPE_FINANCE_PRICE: "work",
    STRIPE_BUDGET_PRICE: "home",
  });
  const headers = {
    Cookie: (await issueSession(env, "owner", app)).split(";")[0],
    Origin: app,
  };
  const start = (query: string) =>
    request(app + "/cloud/checkout?" + query, { headers, method: "POST" });
  const account = async (query = "") =>
    (await request(app + "/cloud/account" + query, { headers })).text();
  const owner = () =>
    db.raw.prepare("SELECT * FROM hosted_accounts WHERE id='owner'").get()!;
  const finish = () =>
    request(app + "/cloud/account?checkout=complete", { headers });
  return {
    db,
    env,
    service,
    request,
    headers,
    ready,
    start,
    account,
    owner,
    finish,
  };
}

describe("hosted plans", () => {
  it("rejects missing, unknown, duplicate, client-priced and ambiguously configured selections before billing", async () => {
    const { env, start, owner } = await setup();
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(Error("Unexpected provider request"));
    for (const query of [
      "",
      "plan=invoicer",
      "plan=constructor",
      "plan=budget&price=1",
      "plan=budget&plan=finance",
      "plan=managed",
    ])
      expect((await start(query)).status).toBe(400);
    for (const price of [undefined, "suite", "legacy", "work"]) {
      env.STRIPE_BUDGET_PRICE = price;
      expect((await start("plan=budget")).status).toBe(503);
    }
    expect(network).not.toHaveBeenCalled();
    expect(owner().checkout_attempt).toBeNull();
  });

  it.each([
    ["budget", "home", 1000, false, true],
    ["finance", "work", 1500, true, false],
    ["bundle", "suite", 1900, true, true],
  ] as const)(
    "checks out %s with one line item and enforces the trial across products",
    async (plan, price, amount, business, budget) => {
      const {
        ready,
        start,
        finish,
        owner,
        account,
        request,
        headers,
        service,
      } = await setup();
      const forms: URLSearchParams[] = [];
      const end = Math.floor(Date.now() / 1000) + 86400;
      const customer = "cus_owner";
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === "/v1/prices/" + price)
          return Response.json({
            id: price,
            active: true,
            currency: "usd",
            unit_amount: amount,
            recurring: { interval: "year", interval_count: 1 },
          });
        if (path === "/v1/checkout/sessions") {
          forms.push(new URLSearchParams(String(init?.body)));
          return Response.json({
            id: "cs",
            url: "https://checkout.example.test/plan",
          });
        }
        if (path === "/v1/checkout/sessions/cs")
          return Response.json({
            customer,
            status: "complete",
            subscription: "sub",
          });
        if (path === "/v1/subscriptions/sub")
          return Response.json({
            id: "sub",
            customer,
            status: "trialing",
            trial_end: end,
            metadata: { plan: "bundle" },
            items: {
              data: [
                {
                  price: {
                    id: price,
                    currency: "usd",
                    unit_amount: amount,
                    recurring: { interval: "year", interval_count: 1 },
                  },
                  quantity: 1,
                },
              ],
            },
          });
        throw Error(path);
      });
      const offer = await account("?plan=" + plan);
      expect(offer).toContain("/cloud/checkout?plan=" + plan);
      expect(offer).toContain("$" + amount / 100 + "/year");
      expect((await start("plan=" + plan)).status).toBe(303);
      expect(ready).toHaveBeenCalledTimes(budget ? 1 : 0);
      expect(forms).toHaveLength(1);
      expect(forms[0].get("line_items[0][price]")).toBe(price);
      expect(forms[0].get("line_items[0][quantity]")).toBe("1");
      expect(forms[0].has("line_items[1][price]")).toBe(false);
      expect(forms[0].get("subscription_data[trial_period_days]")).toBe("14");
      expect(forms[0].get("payment_method_collection")).toBe("if_required");
      expect(owner().paid_until).toBe(0);
      await finish();
      expect(owner()).toMatchObject({
        plan,
        finance_until: business ? end : 0,
        budget_until: budget ? end : 0,
      });
      const current = await account("?plan=bundle");
      expect(current.includes("Open Finance dashboard")).toBe(business);
      expect(current.includes("Open Invoicer")).toBe(business);
      expect(current.includes("Open Budget")).toBe(budget);
      expect((await start("plan=bundle")).status).toBe(409);
      if (!business) {
        for (const path of [
          "/api/export",
          "/api/backup",
          "/api/session",
          "/invoicer/api/v1/invoices",
        ])
          expect((await request(app + path, { headers })).status).toBe(402);
        expect(
          (
            await request(app + "/cloud/mobile/authorize", {
              method: "POST",
              headers,
            })
          ).status,
        ).toBe(403);
        expect(service).not.toHaveBeenCalled();
      }
    },
  );

  it("does not turn a client hint, mixed subscription or unknown price into access", async () => {
    const { db, owner, finish } = await setup();
    db.raw.exec("UPDATE customers SET checkout_id='cs',checkout_plan='bundle'");
    let ids = ["unknown"];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const customer = "cus_owner";
      if (String(input).includes("/checkout/"))
        return Response.json({
          customer,
          status: "complete",
          subscription: "sub",
        });
      return Response.json({
        customer,
        id: "sub",
        status: "active",
        current_period_end: 2000000000,
        latest_invoice: {
          status: "paid",
          billing_reason: "subscription_cycle",
        },
        items: {
          data: ids.map((id) => ({
            quantity: 1,
            price: {
              id,
              unit_amount: 1000,
              currency: "usd",
              recurring: { interval: "year", interval_count: 1 },
            },
          })),
        },
      });
    });
    for (const items of [
      ["unknown"],
      ["suite"],
      ["home", "suite"],
      ["work", "addon"],
    ]) {
      ids = items;
      await finish();
      expect(owner().paid_until).toBe(0);
    }
    ids = ["legacy"];
    await finish();
    expect(owner()).toMatchObject({
      plan: "bundle",
      budget_until: 2000000000,
      finance_until: 2000000000,
    });
  });

  it("starts a stacked suite gift after the standalone term and keeps both products through expiry", async () => {
    const { db, owner } = await setup();
    db.raw
      .exec(`UPDATE customers SET plan='budget',paid_until=unixepoch()+86400;
      INSERT INTO suite_gifts(id,payment,state) VALUES('gift','test','paid');
      UPDATE suite_gifts SET state='claimed',recipient='owner' WHERE id='gift';`);
    expect(owner().finance_until).toBe(0);
    expect(owner().gift_until).toBe(Number(owner().gift_from) + 31536000);
    db.raw.exec("UPDATE customers SET gift_from=unixepoch()-1");
    expect(owner().finance_until).toBe(owner().gift_until);
    expect(owner().budget_until).toBe(owner().gift_until);
  });
});

it("prepares one confirmed Finance upgrade only after checking the subscription and Budget capacity", async () => {
  const { env, db, headers, request, account, ready, owner } = await setup();
  const upgrade = () =>
    request(app + "/cloud/add-budget", { method: "POST", headers });
  db.raw.exec(
    "UPDATE customers SET plan='finance', subscription='sub',paid_until=unixepoch()+86000",
  );
  expect((await upgrade()).status).toBe(409);
  env.STRIPE_UPGRADE_PORTAL = "bpc_test";
  expect(await account()).toContain("Add Budget for $4/year");
  let customer = "wrong";
  const forms: URLSearchParams[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/subscriptions/sub")
      return Response.json({
        customer,
        id: "sub",
        status: "active",
        items: { data: [{ id: "item", quantity: 1, price: { id: "work" } }] },
      });
    if (path === "/v1/prices/suite")
      return Response.json({
        id: "suite",
        active: true,
        currency: "usd",
        unit_amount: 1900,
        recurring: { interval: "year", interval_count: 1 },
      });
    if (path === "/v1/billing_portal/sessions") {
      forms.push(new URLSearchParams(String(init?.body)));
      return Response.json({ url: "https://billing.example.test/confirm" });
    }
    throw Error(path);
  });
  expect((await upgrade()).status).toBe(409);
  customer = "cus_owner";
  ready.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await upgrade()).status).toBe(503);
  expect((await upgrade()).headers.get("Location")).toBe(
    "https://billing.example.test/confirm",
  );
  expect(forms).toHaveLength(1);
  expect(Object.fromEntries(forms[0])).toMatchObject({
    customer,
    configuration: "bpc_test",
    "flow_data[type]": "subscription_update_confirm",
    "flow_data[subscription_update_confirm][subscription]": "sub",
    "flow_data[subscription_update_confirm][items][0][id]": "item",
    "flow_data[subscription_update_confirm][items][0][price]": "suite",
  });
  expect(owner().budget_until).toBe(0);
});

it("expires a different open plan before creating a new checkout, without granting access", async () => {
  const { start, db, owner } = await setup();
  db.raw.exec(
    "UPDATE customers SET checkout_id='old',checkout_attempt='try',checkout_plan='bundle'",
  );
  let expired = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/prices/home")
      return Response.json({
        id: "home",
        active: true,
        currency: "usd",
        unit_amount: 1000,
        recurring: { interval: "year", interval_count: 1 },
      });
    if (path === "/v1/checkout/sessions/old")
      return Response.json({
        customer: "cus_owner",
        status: "open",
        metadata: { price: "suite", offer: "finance-14-days-no-card" },
      });
    if (path === "/v1/checkout/sessions/old/expire") {
      expired = true;
      return Response.json({ status: "expired" });
    }
    if (path === "/v1/checkout/sessions" && expired)
      return Response.json({
        id: "new",
        url: "https://checkout.example.test/home",
      });
    throw Error(path);
  });
  expect((await start("plan=budget")).status).toBe(303);
  expect(owner()).toMatchObject({
    checkout_id: "new",
    checkout_plan: "budget",
    paid_until: 0,
  });
});

it("migrates existing hosted subscribers, trials and gifts without dropping access or remapping households", () => {
  const dir = "apps/account/hosted/migrations/";
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql") && f < "0020")
      .sort()) {
      db.exec(readFileSync(dir + file, "utf8"));
    }
    for (const id of ["subscriber", "trial", "gift"]) {
      db.prepare(
        "INSERT INTO customers(id,subject,email,paid_until) VALUES(?,?,?,unixepoch()+86400)",
      ).run(id, id, id + "@example.test");
      db.prepare("INSERT INTO workspaces(id,owner,origin) VALUES(?,?,?)").run(
        id,
        id,
        "@" + id,
      );
    }
    db.exec(
      "UPDATE customers SET gift_until=paid_until WHERE id='gift'; UPDATE customers SET trial_ends_at=paid_until WHERE id='trial'",
    );
    db.exec(readFileSync(dir + "0020_product_plans.sql", "utf8"));
    const rows = db
      .prepare(
        `SELECT c.id FROM hosted_accounts c JOIN budget_entitlements e ON e.sponsor=c.id
      WHERE c.plan='bundle' AND c.finance_until=c.paid_until AND e.paid_until=c.paid_until
      AND e.storage_owner=c.id AND e.principal=c.id`,
      )
      .all();
    expect(rows).toHaveLength(3);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.exec(readFileSync("apps/account/hosted/reports.sql", "utf8"));
  } finally {
    db.close();
  }
});

it("requires a paid invoice before applying a Finance upgrade and preserves the old term on payment failure", async () => {
  const { env, db, request, owner } = await setup();
  const time = Math.floor(Date.now() / 1000),
    end = time + 10000;
  await db
    .prepare(
      "UPDATE customers SET subscription='sub',plan='finance',paid_until=?",
    )
    .bind(end)
    .run();
  env.STRIPE_WEBHOOK_SECRET = "test";
  let status = "open";
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      id: "sub",
      customer: "cus_owner",
      status: "active",
      current_period_end: end,
      latest_invoice: { status, billing_reason: "subscription_update" },
      items: {
        data: [
          {
            quantity: 1,
            price: {
              id: "suite",
              currency: "usd",
              unit_amount: 1900,
              recurring: { interval: "year", interval_count: 1 },
            },
          },
        ],
      },
    }),
  );
  const body = JSON.stringify({
    type: "customer.subscription.updated",
    data: { object: { id: "sub" } },
  });
  const signature = createHmac("sha256", "test")
    .update(time + "." + body)
    .digest("hex");
  const reconcile = () =>
    request(app + "/cloud/webhook", {
      method: "POST",
      body,
      headers: { "Stripe-Signature": "t=" + time + ",v1=" + signature },
    });
  expect((await reconcile()).status).toBe(200);
  expect(owner()).toMatchObject({
    plan: "finance",
    finance_until: end,
    budget_until: 0,
  });
  status = "paid";
  expect((await reconcile()).status).toBe(200);
  expect(owner()).toMatchObject({
    plan: "bundle",
    finance_until: end,
    budget_until: end,
  });
});
