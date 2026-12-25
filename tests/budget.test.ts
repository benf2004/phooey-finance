import { describe, expect, it } from "vitest";
import { sqlite, fixture, app } from "./fixtures/hosted";
import {
  challenge,
  issueSession,
  reserve,
  pkceChallenge,
} from "../apps/account/src/control";
import { handle, scheduled } from "../apps/budget/src/worker";
import { storage } from "../apps/budget/src/server/storage";
import type { Env as BudgetEnv } from "../apps/budget/src/server/access";
import suite from "../packages/suite/suite";
import type { Action, Data } from "../apps/budget/src/model";
const origin = "https://budget.example.test";
const secret = "s".repeat(48);
function d1(source: ReturnType<typeof sqlite>) {
  const { raw } = source;
  function prepare(sql: string, params: any[] = []) {
    const stmt = raw.prepare(sql);
    function run() {
      const results = stmt.all(...params);
      return {
        results,
        meta: {
          changes: raw.prepare("select changes() as changes").get()?.changes,
        },
      };
    }
    return {
      bind: (...args: any[]) => prepare(sql, args),
      run: async () => run(),
      all: async () => run(),
      first: async (column?: string) => {
        const row = stmt.get(...params);
        return column ? (row?.[column] ?? null) : (row ?? null);
      },
    };
  }
  return { ...source, prepare } as unknown as D1Database;
}
function hosting() {
  const { env, db, request } = fixture();
  const a = sqlite("apps/budget/migrations"),
    b = sqlite("apps/budget/migrations");
  a.raw.exec("INSERT INTO budget_identity VALUES(1,'one',1)");
  b.raw.exec("INSERT INTO budget_identity VALUES(1,'two',1)");
  db.raw
    .exec(`INSERT INTO budget_households(id,binding,state) VALUES('one','BUDGET_DB_one','ready'),('two','BUDGET_DB_two','ready');
 INSERT INTO customers(id,email,subject,paid_until) VALUES('guest','guest@example.test','guest-user',0),('second','second@example.test','second-user',unixepoch()+3600);
 INSERT INTO workspaces VALUES('two','https://another.example.test','second');`);
  const budget = {
    CONTROL: d1(db),
    BUDGET_DB_one: d1(a),
    BUDGET_DB_two: d1(b),
    BUDGET_SECRET: secret,
    BUDGET_ORIGIN: origin,
    PORTAL: app,
  } as unknown as BudgetEnv;
  env.BUDGET_ORIGIN = origin;
  env.BUDGET = { fetch: (req: Request) => handle(req, budget) } as Fetcher;
  const cookie = async (who: string, domain = origin) =>
    (await issueSession(env, who, domain)).split(";")[0];
  const call = (
    who: string,
    path: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) =>
    request(origin + "/api" + path, {
      method,
      headers: {
        Cookie: who,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { env, db, a, b, budget, request, cookie, call };
}
const action: Action[] = [
  {
    kind: "account",
    value: {
      id: "a",
      name: "Bank",
      balance: 20000,
      currency: "USD",
      kind: "cash",
      date: "2026-11-30",
    },
  },
  { kind: "category", value: { id: "g", name: "Groceries" } },
  {
    kind: "target",
    value: {
      from: "2026-12-01",
      categoryId: "g",
      amount: 20000,
      rollover: false,
    },
  },
  {
    kind: "transaction",
    value: {
      id: "t",
      accountId: "a",
      type: "expense",
      amount: -4250,
      payee: "Grocer",
      categoryId: "g",
      date: "2026-12-10",
    },
  },
];
const write = { revision: 0, action, requestKey: "purchase-1" };
describe("Budget product boundaries", () => {
  it("provides the configured public home to browsers without requiring a session", async () => {
    const { budget, call } = hosting();
    expect(await (await call("", "/bootstrap")).json()).not.toHaveProperty("promoUrl");
    budget.BUDGET_PROMO_ORIGIN = "https://getbudget.example.test";
    expect(await (await call("", "/bootstrap")).json()).toMatchObject({
      promoUrl: budget.BUDGET_PROMO_ORIGIN + "/",
      loginUrl: "/auth/login",
    });
    expect((await call("", "/session")).status).toBe(401);
  });

  it("persists a matched payment and restores the category on unlink without automatic relinking", async () => {
    const { cookie, call } = hosting();
    const token = await cookie("owner");
    await call(token, "/session");
    const path = "/households/one";
    const read = async () => (await call(token, path + "/data")).json<Data>();
    async function commit(revision: number, action: Action | Action[]) {
      const payload = { requestKey: "mobile-pay-" + revision, revision, action };
      for (let send = 0; send < 2; send++) {
        const response = await call(token, path + "/actions", payload);
        expect(response.status, await response.text()).toBe(200);
      }
      const data = await read();
      expect(data.revision).toBe(revision + 1);
      return data;
    }
    await commit(0, action);
    const matched = await commit(1, [
      {
        kind: "account",
        value: {
          id: "card",
          name: "Card",
          kind: "credit",
          currency: "USD",
          balance: -4250,
          date: "2026-11-30",
        },
      },
      {
        kind: "transaction",
        value: {
          id: "payment",
          accountId: "card",
          type: "income",
          date: "2026-12-13",
          amount: 4250,
          payee: "Payment received",
        },
      },
    ]);
    expect(matched.transactions).toHaveLength(2);
    const linked = matched.transactions.find((t) => t.id === "t")!;
    expect(linked.transferOrigin).toMatchObject({
      automatic: true,
      type: "expense",
      categoryId: "g",
    });
    expect(linked.transferId).toBeTruthy();
    expect(
      matched.transactions.every(
        (t) => t.type === "transfer" && t.transferId === linked.transferId,
      ),
    ).toBe(true);
    const report = async () =>
      (await call(token, path + "/reports?date=2026-12-12")).json<{
        remaining: number;
      }>();
    expect((await report()).remaining).toBe(20000);
    await commit(2, { kind: "unlinkTransfer", left: "t", right: "payment" });
    const restored = await commit(3, { kind: "matchTransfers" });
    expect(restored.transactions.find((t) => t.id === "t")).toMatchObject({
      type: "expense",
      categoryId: "g",
    });
    expect((await report()).remaining).toBe(15750);
  });
  it("saves nested and independent limits in one revision with a single household total", async () => {
    const { cookie, call } = hosting();
    const token = await cookie("owner");
    await call(token, "/session");
    const path = "/households/one";
    const from = "2026-12-01";
    const entries: Action[] = [
      action[0],
      { kind: "category", value: { id: "food", name: "Food" } },
      {
        kind: "category",
        value: { id: "g", name: "Groceries", parentId: "food" },
      },
      { kind: "category", value: { id: "transport", name: "Transport" } },
      {
        kind: "budget",
        value: {
          id: "food-limit",
          categories: ["food"],
          name: "Food",
          from,
          amount: 20000,
          rollover: false,
          limits: [{ categoryId: "g", amount: 10000 }],
        },
      },
      {
        kind: "budget",
        value: {
          id: "travel-limit",
          categories: ["transport"],
          name: "Transport",
          from,
          amount: 5000,
          rollover: false,
        },
      },
      action[3],
    ];
    const response = await call(token, path + "/actions", {
      revision: 0,
      action: entries,
      requestKey: "mobile-limits",
    });
    expect(response.status, await response.text()).toBe(200);
    const data = await (await call(token, path + "/data")).json<Data>();
    expect(data.revision).toBe(1);
    expect(
      data.targets.find((t) => t.categoryId === "food-limit")?.limits,
    ).toMatchObject([{ categoryId: "g", amount: 10000 }]);
    const report = await (
      await call(token, path + "/reports?date=2026-12-12")
    ).json();
    expect(report).toMatchObject({
      planned: { target: 25000, spent: 4250, remaining: 20750 },
    });
  });
  it("keeps Budget signup on the $10 offer while ordinary guest sign-ins still reach Budget", async () => {
    const { request, cookie } = hosting();
    const { route } = await startBudgetLogin(request, "?signup=1");
    const prompt = await request(route.href);
    const Cookie = [...prompt.headers.getSetCookie().map(c => c.split(";")[0]), await cookie("guest",app)].join("; ");
    const resumed = await request(app + "/cloud/budget", {headers:{Cookie}});
    expect(resumed.headers.get("Location")).toBe("/cloud/account?plan=budget");
    const ordinary = await startBudgetLogin(request, "");
    const regular = await request(ordinary.route.href, {headers:{Cookie}});
    expect(regular.headers.get("Location")).toContain(origin + "/auth/accept");
  });
  it("enforces the sponsor's Budget term for activation, household access and existing members", async () => {
    const { db, call, cookie } = hosting();
    const owner = await cookie("owner"), guest = await cookie("guest");
    db.raw.exec("UPDATE customers SET plan='finance' WHERE id='owner'");
    expect(await (await call(owner, "/session")).json()).toMatchObject({households: []});
    expect(db.raw.prepare("SELECT state FROM budget_households WHERE id='one'").get()?.state).toBe("ready");
    db.raw.exec("UPDATE customers SET plan='budget' WHERE id='owner'");
    const session = await (await call(owner,"/session")).json<{financeUrl?:string}>();
    expect(session.financeUrl).toBeUndefined();
    db.raw.exec("INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Guest','viewer')");
    for (const token of [owner, guest]) expect((await call(token,"/households/one/data")).status).toBe(200);
    db.raw.exec("UPDATE customers SET plan='finance' WHERE id='owner'");
    for (const token of [owner, guest]) expect((await call(token,"/households/one/data")).status).toBe(404);
  });
  it("shows the standalone Budget offer and omits business fields on Budget signup", async () => {
    const { env, cookie, request } = hosting();
    const cookieHeader = await cookie("guest", app);
    const settings = await (
      await request(app + "/cloud/account?plan=budget", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(settings).toContain("/cloud/checkout?plan=budget");
    expect(settings).toContain("$10/year");
    expect(settings).not.toContain("$19/year");
    env.MELODY = {} as Fetcher;
    const ticket = await challenge(env, "signup", {
      email: "budget@example.test",
      subject: "new",
      destination: "/cloud/budget",
    });
    const page = await request(app + "/cloud/signup/profile", {
      headers: { Cookie: "__Host-phooey_login=" + ticket },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('name="displayName"');
    expect(html).not.toContain('name="businessName"');
  });
  async function startBudgetLogin(
    request: ReturnType<typeof hosting>["request"],
    query: string,
    page = "",
  ) {
    const start = await request(origin + "/auth/login" + query);
    expect(start.status).toBe(303);
    const route = new URL(start.headers.get("location")!);
    const nonce = route.searchParams.get("nonce");
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const entry = start.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Host-phooey_budget_enter="))!;
    const browser = entry.split(";")[0];
    expect(browser).toBe(
      "__Host-phooey_budget_enter=" + nonce + (page ? "." + page : ""),
    );
    expect(entry).toContain("; HttpOnly; Secure;");
    expect(entry).not.toMatch(/;\s*Domain=/i);
    return { route, nonce, browser };
  }

  it.each([
    ["", "/cloud/start", ""],
    ["?signup=1", "/cloud/signup", ""],
    ["?signup=1&signup=1", "/cloud/start", ""],
    ["?next=transactions", "/cloud/start", "transactions"],
  ])(
    "resumes the Budget page after /auth/login%s via %s",
    async (query, path, page) => {
      const { request, cookie, call } = hosting();
      const { route, nonce, browser } = await startBudgetLogin(
        request,
        query,
        page,
      );
      expect(route.href).toBe(
        app +
          "/cloud/budget?nonce=" +
          nonce +
          (path === "/cloud/signup" ? "&signup=1" : ""),
      );
      const prompt = await request(route.href);
      const login = new URL(prompt.headers.get("location")!, app);
      expect(login.origin).toBe(app);
      expect(login.pathname).toBe(path);
      expect([...login.searchParams]).toEqual([["next", "/cloud/budget"]]);
      const portalNonce = prompt.headers.getSetCookie()[0].split(";")[0];
      expect(portalNonce).toBe("__Host-phooey_budget_nonce=" + nonce);
      expect(await (await request(login.href)).text()).toContain(
        "/cloud/social/google?next=%2Fcloud%2Fbudget",
      );

      // Simulate a completed sign-in without calling an external provider.
      const headers = {
        Cookie: portalNonce + "; " + (await cookie("owner", app)),
      };
      const resume = await request(login.href, { headers });
      expect(resume.headers.get("location")).toBe("/cloud/budget");
      const handoff = await request(app + "/cloud/budget", { headers });
      const accepted = await request(handoff.headers.get("location")!, {
        headers: { Cookie: browser },
      });
      expect(accepted.headers.get("location")).toBe("/#" + (page || "budget"));
      const token = accepted.headers.getSetCookie()[0].split(";")[0];
      expect((await call(token, "/session")).status).toBe(200);
    },
  );

  it("keeps allowlisted page names on Budget and sends only the nonce to a signed-in portal", async () => {
    const { request, cookie } = hosting();
    const headers = { Cookie: await cookie("owner", app) };
    const pages = [
      "transactions",
      "organize/rules",
      "connections",
      "data",
      "notifications",
      "periods",
    ];
    const invalid = [
      "next=https://other.example.test",
      "next=//other.example.test",
      "next=%",
      "next=constructor",
      "next=demo%2Ftransactions",
      "next=%23invite%3Dprivate",
      "next=transactions%3Faccount%3Dprivate",
      "next=organize%2F..%2Frules",
      "next=transactions&next=transactions",
      "next=transactions&next=reports",
      "next=transactions%0D%0Aprivate",
    ];
    const cases = [
      ...pages.map((page) => ["next=" + encodeURIComponent(page), page]),
      ...invalid.map((query) => [query, ""]),
    ];
    for (const [query, page] of cases) {
      const { route, nonce, browser } = await startBudgetLogin(
        request,
        "?" + query,
        page,
      );
      expect(route.href).toBe(app + "/cloud/budget?nonce=" + nonce);
      const handoff = await request(route.href, { headers });
      const accepted = await request(handoff.headers.get("location")!, {
        headers: { Cookie: browser },
      });
      expect(accepted.headers.get("location"), query).toBe(
        "/#" + (page || "budget"),
      );
    }
  });

  it("checks the nonce and page again at acceptance and retains the consent fallback", async () => {
    const { request, cookie } = hosting();
    const headers = { Cookie: await cookie("owner", app) };
    const { route, browser } = await startBudgetLogin(request, "?signup=1");
    const accept = async (Cookie: string) => {
      const handoff = await request(route.href, { headers });
      return request(handoff.headers.get("location")!, { headers: { Cookie } });
    };
    for (const suffix of [
      "//other.example.test",
      "transactions.extra",
      "unknown",
    ]) {
      const res = await accept(browser + "." + suffix);
      expect(res.headers.get("location")).toBe("/#budget");
    }
    const other = await startBudgetLogin(request, "?next=reports", "reports");
    expect((await accept(other.browser)).status).toBe(403);
    const consent = await accept(
      browser + ".transactions; budget_consent=" + "a".repeat(64),
    );
    expect(consent.headers.get("location")).toBe("/#connections");
  });

  it("rejects a pending handoff if the original portal session was revoked", async () => {
    const { request, cookie, db } = hosting();
    const start = await request(origin + "/auth/login");
    const handoff = await request(start.headers.get("location")!, {
      headers: { Cookie: await cookie("owner", app) },
    });
    db.raw.exec("DELETE FROM sessions");
    expect(
      (
        await request(handoff.headers.get("location")!, {
          headers: { Cookie: start.headers.getSetCookie()[0].split(";")[0] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(origin + "/auth/login", {
          method: "POST",
          headers: { Origin: app },
          body: "invite=" + "a".repeat(64),
        })
      ).status,
    ).toBe(403);
  });
  it("probes an isolated binding, rejects missing secrets and prevents races for the last complete slot", async () => {
    const { env, budget, db } = hosting();
    budget.FILES = {} as R2Bucket;
    budget.JOBS = {} as BudgetEnv["JOBS"];
    const probe = (id: string) =>
      handle(
        new Request("https://budget-internal.invalid/ready/" + id),
        budget,
      );
    expect((await probe("one")).status).toBe(204);
    expect((await probe("missing")).status).toBe(503);
    budget.BUDGET_SECRET = "";
    expect((await probe("one")).status).toBe(503);
    db.raw
      .exec(`INSERT INTO customers(id,email,subject) VALUES('fourth','fourth@example.test','fourth');
   INSERT INTO workspaces VALUES('first','https://first.test',NULL),('last','https://last.test',NULL);
   INSERT INTO budget_households(id,state,binding) VALUES('last','ready','BUDGET_DB_last')`);
    const attempts = await Promise.allSettled([
      reserve(env, "guest"),
      reserve(env, "fourth"),
    ]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      db.raw.prepare("SELECT owner FROM workspaces WHERE id='first'").get()
        ?.owner,
    ).toBeNull();
    const winner = String(
      db.raw.prepare("SELECT owner FROM workspaces WHERE id='last'").get()
        ?.owner,
    );
    expect((await reserve(env, winner)).id).toBe("last");
  });
  it("replaces and revokes invitation links and returns the destination household to another owner", async () => {
    const { call, cookie, budget } = hosting();
    const a = await cookie("owner"),
      b = await cookie("second");
    const first = await Promise.all([call(a, "/session"), call(a, "/session")]);
    for (const res of first)
      expect(
        (await res.json<{ households: unknown[] }>()).households,
      ).toHaveLength(1);
    const path = "/households/one/invitations";
    const invite = async () =>
      (
        await (
          await call(a, path, { email: "second@example.test", role: "viewer" })
        ).json<{ url: string }>()
      ).url.split("=")[1];
    const old = await invite(),
      latest = await invite();
    expect((await call(b, "/accept", { token: old })).status).toBe(403);
    const open = await (await call(a, path)).json<{ id: string }[]>();
    expect(open).toHaveLength(1);
    expect(JSON.stringify(open)).not.toContain(latest);
    expect((await call(a, path + "/" + open[0].id, {}, "DELETE")).status).toBe(
      200,
    );
    expect((await call(b, "/accept", { token: latest })).status).toBe(403);
    const joined = await call(b, "/accept", { token: await invite() });
    expect(await joined.json()).toEqual({ householdId: "one" });
    budget.BUDGET_DB_two = undefined;
    const partial = await (
      await call(b, "/session")
    ).json<{ ownUnavailable: boolean; households: { id: string }[] }>();
    expect(partial.ownUnavailable).toBe(true);
    expect(partial.households.map((h) => h.id)).toEqual(["one"]);
    expect((await call(b, path)).status).toBe(403);
    expect((await call(b, "/households/one/data")).status).toBe(200);
  });
  it("uses one browser-bound ticket and refuses Finance cookies on Budget", async () => {
    const { cookie, request, call } = hosting();
    const portalCookie = await cookie("guest", app);
    expect((await call(portalCookie, "/session")).status).toBe(401);
    const start = await request(origin + "/auth/login?next=transactions", {
      method: "POST",
      headers: { Origin: origin },
      body: new URLSearchParams({ invite: "a".repeat(64) }),
    });
    const handoff = await request(start.headers.get("location")!, {
      headers: { Cookie: portalCookie },
    });
    const target = handoff.headers.get("location")!;
    expect(target).toContain(origin + "/auth/accept");
    const browser = start.headers
      .getSetCookie()
      .map((v) => v.split(";")[0])
      .join("; ");
    const accepted = await request(target, {
      headers: { Cookie: browser + "; budget_consent=" + "b".repeat(64) },
    });
    expect(accepted.headers.get("location")).toBe("/#invite=" + "a".repeat(64));
    const token = accepted.headers.getSetCookie()[0].split(";")[0];
    expect((await call(token, "/session")).status).toBe(200);
    expect(
      (await request(target, { headers: { Cookie: browser } })).status,
    ).toBe(400);
  });
  async function nativeGrant(ctx: ReturnType<typeof hosting>, who = "guest") {
    const { cookie, request } = ctx;
    const verifier = "a".repeat(43),
      state = "s".repeat(43);
    const params = new URLSearchParams({
      state,
      challenge: await pkceChallenge(verifier),
    });
    const start = await request(origin + "/auth/mobile/start?" + params);
    expect(start.status).toBe(303);
    const browser = start.headers.getSetCookie()[0].split(";")[0];
    const route = start.headers.get("location")!;
    expect(route).toMatch(
      /^https:\/\/finance\.phooey\.foo\/cloud\/budget\?nonce=/,
    );
    const portalCookie = await cookie(who, app);
    const handoff = await request(route, { headers: { Cookie: portalCookie } });
    const target = handoff.headers.get("location")!;
    const accept = await request(target, { headers: { Cookie: browser } });
    expect(accept.status).toBe(303);
    const callback = new URL(accept.headers.get("location")!);
    expect(callback.protocol).toBe("phooeybudget:");
    expect(callback.host).toBe("signin");
    expect(callback.searchParams.get("state")).toBe(state);
    expect([...callback.searchParams.keys()]).toEqual(["code", "state"]);
    expect(accept.headers.get("set-cookie")).not.toContain(
      "__Host-phooey_session",
    );
    expect(
      (await request(target, { headers: { Cookie: browser } })).status,
    ).toBe(400);
    const code = callback.searchParams.get("code");
    return (proof = verifier, from = origin) =>
      request(origin + "/auth/mobile/exchange", {
        method: "POST",
        headers: { Origin: from, "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier: proof }),
      });
  }
  it("exchanges one verifier-bound native code for a guest Budget session", async () => {
    const ctx = hosting();
    const { call, request, cookie, db } = ctx;
    expect(
      (await request(origin + "/auth/mobile/start?state=bad")).status,
    ).toBe(400);
    const exchange = await nativeGrant(ctx);
    expect((await exchange("b".repeat(43))).status).toBe(400);
    expect((await exchange(undefined, app)).status).toBe(403);
    const session = await exchange();
    expect(session.status).toBe(200);
    expect(session.headers.get("cache-control")).toContain("no-store");
    const header = session.headers.getSetCookie()[0];
    expect(header).toMatch(
      /^__Host-phooey_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure;/,
    );
    const guest = header.split(";")[0];
    const portal = db.raw
      .prepare(
        "SELECT expires FROM sessions WHERE audience=? AND customer='guest'",
      )
      .get(app);
    expect(await session.json()).toEqual({ expires: portal?.expires });
    expect((await exchange()).status).toBe(400);
    expect(await (await call(guest, "/session")).json()).toMatchObject({
      userId: "guest",
      households: [],
    });
    const owner = await cookie("owner");
    await call(owner, "/session");
    const { url } = await (
      await call(owner, "/households/one/invitations", {
        email: "guest@example.test",
        role: "viewer",
      })
    ).json<{ url: string }>();
    const token = url.split("=")[1];
    expect((await call(guest, "/accept", { token })).status).toBe(200);
    expect((await call(guest, "/households/one/data")).status).toBe(200);
    expect((await call(guest, "/households/one/actions", write)).status).toBe(
      403,
    );
    expect(
      db.raw.prepare("SELECT id FROM workspaces WHERE owner='guest'").get(),
    ).toBeUndefined();
    expect((await call(guest, "/logout", {})).status).toBe(200);
    expect((await call(guest, "/session")).status).toBe(401);
  });
  it("rechecks the source portal session and expires native grants", async () => {
    const ctx = hosting();
    let exchange = await nativeGrant(ctx, "owner");
    ctx.db.raw.exec("DELETE FROM sessions");
    expect((await exchange()).status).toBe(403);
    exchange = await nativeGrant(ctx, "owner");
    ctx.db.raw.exec("UPDATE challenges SET expires=0");
    expect((await exchange()).status).toBe(400);
    const { request } = ctx;
    const start = await request(
      origin +
        "/auth/mobile/start?state=" +
        "c".repeat(43) +
        "&challenge=" +
        "d".repeat(43),
    );
    const handoff = await request(start.headers.get("location")!, {
      headers: { Cookie: await ctx.cookie("guest", app) },
    });
    expect((await request(handoff.headers.get("location")!)).status).toBe(403);
  });
  it("isolates the same account and transaction IDs, replays requests safely and detects stale bindings", async () => {
    const { cookie, call, budget, a, b } = hosting();
    const owner = await cookie("owner"),
      other = await cookie("second");
    for (const who of [owner, other])
      expect((await call(who, "/session")).status).toBe(200);
    const path = "/households/one";
    for (let i = 0; i < 2; i++)
      expect((await call(owner, path + "/actions", write)).status).toBe(200);
    expect(
      (
        await call(owner, path + "/actions", {
          ...write,
          requestKey: "purchase-2",
        })
      ).status,
    ).toBe(409);
    const report = await (
      await call(owner, path + "/reports?date=2026-12-12")
    ).json<{ remaining: number }>();
    expect(report.remaining).toBe(15750);
    expect(
      await (await call(owner, path + "/data?knownRevision=1")).json(),
    ).toEqual({ unchanged: true });
    expect(
      await (await call(owner, path + "/data?knownRevision=0")).json(),
    ).toMatchObject({ revision: 1 });
    expect((await call(other, path + "/data?knownRevision=1")).status).toBe(
      404,
    );
    expect((await call(other, path + "/data")).status).toBe(404);
    expect((await call(other, "/households/two/data")).status).toBe(200);
    expect(
      b.raw.prepare("select count(*) n from budget_records").get()?.n,
    ).toBe(0);
    expect(
      a.raw
        .prepare(
          "select count(*) n from budget_records where collection='transactions'",
        )
        .get()?.n,
    ).toBe(1);
    budget.BUDGET_DB_two = budget.BUDGET_DB_one;
    expect((await call(other, "/households/two/data")).status).toBe(503);
    budget.BUDGET_DB_one = undefined;
    expect((await call(owner, path + "/data")).status).toBe(503);
  });
  it("admits a guest with no empty workspaces, then enforces demotion, expiry and removal", async () => {
    const { cookie, call, db } = hosting();
    const owner = await cookie("owner"),
      guest = await cookie("guest");
    await call(owner, "/session");
    const path = "/households/one";
    const { url } = await (
      await call(owner, path + "/invitations", {
        email: "guest@example.test",
        role: "editor",
      })
    ).json<{ url: string }>();
    const token = url.split("=")[1];
    expect((await call(owner, "/accept", { token })).status).toBe(403);
    expect((await call(guest, "/accept", { token })).status).toBe(200);
    expect((await call(guest, "/accept", { token })).status).toBe(403);
    expect(
      db.raw.prepare("SELECT id FROM workspaces WHERE owner='guest'").get(),
    ).toBeUndefined();
    expect((await call(guest, path + "/actions", write)).status).toBe(200);
    expect((await call(guest, path + "/export")).status).toBe(403);
    expect(
      (await call(owner, path + "/members/guest", { role: "viewer" }, "PATCH"))
        .status,
    ).toBe(200);
    expect((await call(guest, path + "/actions", write)).status).toBe(403);
    expect((await call(guest, path + "/data")).status).toBe(200);
    db.raw.exec("UPDATE customers SET paid_until=0 WHERE id='owner'");
    expect((await call(guest, path + "/data")).status).toBe(404);
    db.raw.exec(
      "UPDATE customers SET paid_until=unixepoch()+120 WHERE id='owner'",
    );
    expect(
      (await call(owner, path + "/members/guest", {}, "DELETE")).status,
    ).toBe(200);
    expect((await call(guest, path + "/data")).status).toBe(404);
  });
  it("rolls back a conflicting purchase and its checkpoint together", async () => {
    const { budget } = hosting();
    const db = budget.BUDGET_DB_one!,
      repo = storage(db, "one", "owner");
    const a = await repo.load(),
      b = await repo.load();
    await repo.save(a);
    await expect(
      repo.save(b, [
        db.prepare("INSERT INTO budget_limits VALUES('conflict',1,1)"),
      ]),
    ).rejects.toMatchObject({ status: 409 });
    expect(await db.prepare("SELECT * FROM budget_limits").first()).toBeNull();
  });
  it("serves the mounted app with its own cookie and no business authority", async () => {
    const standalone = sqlite("apps/budget/migrations"),
      other = sqlite("apps/finance/migrations");
    const key = "x".repeat(48);
    const env = {
      BUDGET_DB: d1(standalone),
      DB: d1(other),
      BUDGET_SECRET: secret,
      ADMIN_KEY: key,
    } as unknown as Parameters<typeof suite.fetch>[1];
    const call = (path: string, cookie = "", data?: unknown) =>
      suite.fetch(
        new Request(origin + path, {
          method: data ? "POST" : "GET",
          headers: {
            Origin: origin,
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: data ? JSON.stringify(data) : undefined,
        }) as Parameters<typeof suite.fetch>[0],
        env,
        {} as ExecutionContext,
      );
    const login = await call("/budget/api/login", "", { key });
    expect(login.status).toBe(200);
    const token = login.headers.get("set-cookie")!.split(";")[0];
    expect(
      (await call("/budget/api/households/local/actions", token, write)).status,
    ).toBe(200);
    const saved = await (
      await call("/budget/api/households/local/data", token)
    ).json<Data>();
    expect(saved.transactions).toHaveLength(1);
    expect(
      other.raw.prepare("SELECT COUNT(*) n FROM transactions").get()?.n,
    ).toBe(0);
    expect(
      (
        await call(
          "/budget/api/households/local/data",
          "__Host-phooey_session=test",
        )
      ).status,
    ).toBe(401);
    expect((await call("/api/accounts", token)).status).not.toBe(200);
  });

  it("retains a deletion tombstone and retries interrupted file cleanup without touching another household", async () => {
    const { cookie, call, budget, a, b, db } = hosting();
    const owner = await cookie("owner");
    await call(owner, "/session");
    expect((await call(owner, "/households/one/actions", write)).status).toBe(
      200,
    );
    const files = new Set(["imports/one/f", "sync/one/f", "exports/two/f"]);
    let interrupted = true;
    budget.FILES = {
      list: async ({ prefix }: { prefix: string }) => {
        if (interrupted) {
          interrupted = false;
          throw Error("transient failure");
        }
        return {
          objects: [...files]
            .filter((f) => f.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        };
      },
      delete: async (keys: string[]) => keys.forEach((k) => files.delete(k)),
    } as unknown as R2Bucket;
    expect((await call(owner, "/households/one", {}, "DELETE")).status).toBe(
      503,
    );
    expect((await call(owner, "/households/one/data")).status).toBe(404);
    await scheduled(budget);
    expect([...files]).toEqual(["exports/two/f"]);
    expect(
      db.raw.prepare("SELECT state FROM budget_households WHERE id='one'").get()
        ?.state,
    ).toBe("retired");
    expect(
      a.raw.prepare("SELECT count(*) n FROM budget_records").get()?.n,
    ).toBe(0);
    expect(
      b.raw.prepare("SELECT version FROM budget_identity").get()?.version,
    ).toBe(1);
  });
  it("restores a household to isolated storage and checks the original totals and identity before use", async () => {
    const { cookie, call, a } = hosting();
    const owner = await cookie("owner");
    await call(owner, "/session");
    await call(owner, "/households/one/actions", write);
    const copy = sqlite("apps/budget/migrations");
    for (const t of [
      "budget_identity",
      "budget_settings",
      "budget_records",
      "budget_commits",
    ]) {
      for (const row of a.raw.prepare("SELECT * FROM " + t).all()) {
        const fields = Object.keys(row);
        copy.raw
          .prepare(
            "INSERT INTO " +
              t +
              " VALUES(" +
              fields.map(() => "?").join(",") +
              ")",
          )
          .run(...Object.values(row));
      }
    }
    const restored = storage(d1(copy), "one", "owner");
    const data = await restored.load();
    expect(data).toEqual(
      await (await call(owner, "/households/one/export")).json(),
    );
    await expect(storage(d1(copy), "two", "owner").load()).rejects.toThrow();
    copy.raw.close();
  });
});

describe("Budget control and retention", () => {
  it("only resets the confirmed household, keeps roles and removes old approvals and recovery files", async () => {
    const { budget, db, a, b, call, cookie } = hosting();
    const owner = await cookie("owner"),
      second = await cookie("second");
    await call(owner, "/session");
    await call(second, "/session");
    for (const [key, user] of [
      ["one", owner],
      ["two", second],
    ])
      expect(
        (await call(user, "/households/" + key + "/actions", write)).status,
      ).toBe(200);
    db.raw.exec(
      "INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Jo','editor')",
    );
    a.raw.exec(
      "INSERT INTO budget_approvals VALUES('p','g','owner',1,'fingerprint','{}',unixepoch()+600,NULL)",
    );
    const files = new Set([
      "imports/one/a",
      "backups/one/t",
      "backups/two/t",
      "backups/one-extra/t",
    ]);
    budget.FILES = {
      list: async ({ prefix }: { prefix: string }) => ({
        objects: [...files]
          .filter((k) => k.startsWith(prefix))
          .map((key) => ({ key })),
        truncated: false,
      }),
      delete: async (keys: string[]) => keys.forEach((k) => files.delete(k)),
    } as unknown as R2Bucket;
    const input = { name: "My household", revision: 1 };
    const path = "/households/one/clear";
    expect((await call(await cookie("guest"), path, input)).status).toBe(403);
    expect((await call(owner, path, { ...input, revision: 0 })).status).toBe(
      409,
    );
    expect((await call(owner, path, input)).status).toBe(200);
    expect([...files]).toEqual(["backups/two/t", "backups/one-extra/t"]);
    expect(
      a.raw.prepare("SELECT count(*) n FROM budget_approvals").get()?.n,
    ).toBe(0);
    expect(
      a.raw.prepare("SELECT count(*) n FROM budget_changes").get()?.n,
    ).toBe(0);
    expect(
      b.raw
        .prepare(
          "SELECT count(*) n FROM budget_records WHERE collection='transactions'",
        )
        .get()?.n,
    ).toBe(1);
    expect(
      db.raw
        .prepare("SELECT role FROM budget_members WHERE person='guest'")
        .get()?.role,
    ).toBe("editor");
  });
  it("routes the hosted transport and rejects another product's credential", async () => {
    const { request, call, cookie } = hosting();
    const owner = await cookie("owner");
    await call(owner, "/session");
    const route = "/households/one/connections";
    const created = await call(owner, route, {
      action: "create",
      label: "Read only",
      days: 1,
      scopes: [],
    });
    const { token } = (await created.json()) as { token: string };
    expect(token).toMatch(/^pbudget_/);
    const invoke = (token: string) =>
      request(origin + "/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    expect((await invoke("finance-only")).status).toBe(401);
    const tools = await invoke(token);
    expect(tools.status).toBe(200);
    expect(await tools.text()).toContain("budget_accounts");
    const { grants } = (await (await call(owner, route)).json()) as {
      grants: { id: string; scopes: string }[];
    };
    expect(grants[0].scopes).toBe("budget:read");
    await call(owner, route, { action: "revoke", id: grants[0].id });
    expect((await invoke(token)).status).toBe(401);
  });
});
