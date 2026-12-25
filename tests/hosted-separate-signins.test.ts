import { expect, it, describe } from "vitest";
import { fixture, sqlite, app as financeApp } from "./fixtures/hosted";
import { issueSession, reserve, pkceChallenge } from "../apps/account/src/control";
import { handle } from "../apps/budget/src/worker";
import type { Env as BudgetEnv } from "../apps/budget/src/server/access";
import { hash, now, randomToken } from "../apps/finance/src/server/util";
import { writeFileSync } from "node:fs";

const app = process.env.PHOOEY_TEST_ACCOUNT_HOST === "1" ? "https://account.phooey.foo" : financeApp;

const budgetOrigin = "https://budget.example.test";
const invoiceOrigin = "https://invoicer.example.test";
const loginCookie = (r: Response, name = "login") =>
  r.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-phooey_" + name + "="))
    ?.split(";")[0] ?? "";
const post = (body: Record<string, string>, Cookie: string) => ({
  method: "POST",
  body: new URLSearchParams(body),
  headers: {
    Cookie,
    Origin: app,
    "Content-Type": "application/x-www-form-urlencoded",
  },
});
const flowHash = async (r: Response) =>
  hash(loginCookie(r, "budget_review").split("=")[1]!);

function d1(source: ReturnType<typeof sqlite>) {
  const { raw } = source;
  function prepare(sql: string, params: any[] = []) {
    const stmt = raw.prepare(sql);
    const run = () => ({
      results: stmt.all(...params),
      meta: {
        changes: raw.prepare("select changes() as changes").get()?.changes,
      },
    });
    return {
      ...{
        bind: (...args: any[]) => prepare(sql, args),
        run: async () => run(),
        all: async () => run(),
        first: async (column?: string) => {
          const row = stmt.get(...params);
          return column ? (row?.[column] ?? null) : (row ?? null);
        },
      },
    };
  }
  return { ...source, prepare } as unknown as D1Database;
}

function hosting() {
  const f = fixture();
  if (app !== financeApp) f.env.ACCOUNT_ORIGIN = app;
  f.env.BUDGET_ORIGIN = budgetOrigin;
  f.env.INVOICER_ORIGIN = invoiceOrigin;
  f.env.SEPARATE_SIGNINS = "true";
  f.env.MELODY_CLIENT = "test-client";
  let emailVerified = true;
  let secondEmail = "personal@example.test";
  let secondAuthId = "personal-principal";
  let secondProvider: "Google" | "Apple" | null = null;
  f.env.MELODY = {
    async fetch(req: Request) {
      if (req.url.endsWith("/token")) {
        const code = new URLSearchParams(await req.text()).get("code");
        return Response.json({ access_token: code });
      }
      if (req.url.endsWith("/userinfo")) {
        const which = req.headers.get("Authorization")?.split(" ")[1];
        const secondary = which === "personal";
        return Response.json({
          authId: secondary ? secondAuthId : "work-principal",
          email: secondary ? secondEmail : "work@example.test",
          emailVerified: secondary ? emailVerified : true,
          socialAccountType: secondary ? secondProvider : null,
          socialAccountId:
            secondary && secondProvider ? "provider-personal-subject" : null,
          attributes: { displayName: secondary ? "Personal" : "Work" },
        });
      }
      return Response.json({ ok: true });
    },
  } as Fetcher;
  const budgetDB = sqlite("apps/budget/migrations");
  budgetDB.raw.exec("INSERT INTO budget_identity VALUES(1,'newslot',1)");
  const budgetEnv = {
    CONTROL: d1(f.db),
    BUDGET_DB_newslot: d1(budgetDB),
    BUDGET_SECRET: "s".repeat(48),
    BUDGET_ORIGIN: budgetOrigin,
    PORTAL: app,
  } as unknown as BudgetEnv;
  f.env.BUDGET = { fetch: (req: Request) => handle(req, budgetEnv) } as Fetcher;
  const request = f.request;
  const start = async () => {
    const r = await request(
      app + "/cloud/signup?signins=separate&next=/cloud/signup/separate",
    );
    const url = new URL(r.headers.get("Location")!);
    expect(url.searchParams.get("step")).toBe("sign_up");
    const callback = await request(
      app + "/cloud/callback?code=work&state=" + url.searchParams.get("state"),
      {
        headers: { Cookie: loginCookie(r) },
      },
    );
    expect(callback.headers.get("Location")).toBe(
      app + "/cloud/signup/separate",
    );
    const work = loginCookie(callback, "session");
    expect(work).not.toBe("");
    const workId = String(
      f.db.raw
        .prepare("SELECT id FROM customers WHERE email='work@example.test'")
        .get()?.id,
    );
    return { work, workId };
  };
  async function prove(work: string) {
    const setup = await request(
      app + "/cloud/signup/separate/start",
      post({}, work),
    );
    expect(setup.status).toBe(303);
    const auth = new URL(setup.headers.get("Location")!);
    expect(auth.searchParams.get("step")).toBe("sign_up");
    return request(
      app +
        "/cloud/callback?code=personal&state=" +
        auth.searchParams.get("state"),
      {
        headers: { Cookie: work + "; " + loginCookie(setup) },
      },
    );
  }
  async function pair() {
    const { work, workId } = await start();
    const proof = await prove(work);
    expect(proof.headers.get("Location")).toBe("/cloud/signup/separate/review");
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM customers WHERE email='personal@example.test'")
        .get(),
    ).toBeUndefined();
    const review = work + "; " + loginCookie(proof, "budget_review");
    const page = await request(app + "/cloud/signup/separate/review", {
      headers: { Cookie: review },
    });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("personal@example.test");
    const confirm = await request(
      app + "/cloud/signup/separate/review",
      post({ flow: await flowHash(proof), name: "Personal" }, review),
    );
    expect(confirm.headers.get("Location")).toBe(
      "/cloud/signup/separate/complete",
    );
    const personalId = String(
      f.db.raw
        .prepare("SELECT personal FROM suite_budget_logins WHERE sponsor=?")
        .get(workId)?.personal,
    );
    expect(personalId).not.toBe("undefined");
    return { work, workId, personalId, review, proof };
  }
  async function reservePaid(workId: string) {
    f.db.raw
      .prepare("INSERT INTO workspaces VALUES(?,?,NULL)")
      .run("newslot", "https://newslot.example.test");
    f.db.raw.exec(
      "INSERT INTO budget_households(id,binding,state) VALUES('newslot','BUDGET_DB_newslot','ready')",
    );
    await reserve(f.env, workId);
    f.db.raw
      .prepare("UPDATE customers SET paid_until=? WHERE id=?")
      .run(now() + 86400, workId);
  }
  async function signBudget(work: string) {
    const login = await request(budgetOrigin + "/auth/login");
    expect(login.status).toBe(303);
    const enter = loginCookie(login, "budget_enter");
    const handoff = await request(login.headers.get("Location")!, {
      headers: { Cookie: work },
    });
    expect(handoff.headers.get("Location")).toBe(
      "/cloud/start?next=/cloud/budget&budgetOnly=1",
    );
    const nonce = loginCookie(handoff, "budget_nonce");
    const login2 = await request(app + handoff.headers.get("Location"), {
      headers: { Cookie: work + "; " + nonce },
    });
    const auth = new URL(login2.headers.get("Location")!);
    const callback = await request(
      app +
        "/cloud/callback?code=personal&state=" +
        auth.searchParams.get("state"),
      {
        headers: { Cookie: work + "; " + nonce + "; " + loginCookie(login2) },
      },
    );
    expect(callback.headers.get("Location")).toBe(app + "/cloud/budget");
    const scoped = loginCookie(callback, "budget_portal");
    expect(scoped).not.toBe("");
    expect(loginCookie(callback, "session")).toBe("");
    const handoff2 = await request(callback.headers.get("Location")!, {
      headers: { Cookie: [work, nonce, scoped].join("; ") },
    });
    expect(new URL(handoff2.headers.get("Location")!).origin).toBe(
      budgetOrigin,
    );
    const accepted = await request(handoff2.headers.get("Location")!, {
      headers: { Cookie: enter },
    });
    expect(accepted.headers.get("Location")).toBe("/#budget");
    return { scoped, budgetSession: loginCookie(accepted, "session") };
  }
  const session = (Cookie: string) =>
    request(budgetOrigin + "/api/session", { headers: { Cookie } });
  return {
    ...f,
    start,
    prove,
    pair,
    reservePaid,
    signBudget,
    session,
    unverified: () => {
      emailVerified = false;
    },
    collision: () => {
      secondEmail = "work@example.test";
      secondAuthId = "work-principal";
    },
    emailCollision: () => {
      secondEmail = "WORK@example.test";
      secondProvider = "Google";
    },
    provider: (p: "Google" | "Apple") => {
      secondProvider = p;
    },
  };
}
describe("feature-gated separate Budget login, real hosted routes", () => {
  it("offers separate sign-ins for the bundle only when enabled", async () => {
    const f = hosting();
    f.env.SEPARATE_SIGNINS = undefined;
    const old = await f.request(app + "/cloud/signup?next=/cloud/budget");
    expect(old.status).toBe(303);
    f.env.SEPARATE_SIGNINS = "true";
    expect((await f.request(app + "/cloud/signup?next=/cloud/budget")).status).toBe(303);
    const page = await f.request(app + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbundle");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("One sign-in");
    expect(html).toContain("Separate sign-ins");
    expect(html).toContain("next=%2Fcloud%2Faccount%3Fplan%3Dbundle");
    expect(html).toContain("next=/cloud/signup/separate");
  });
  it("requires two verified identities and explicit confirmation; no extra slot or billing", async () => {
    const f = hosting();
    const { workId, personalId, review, proof } = await f.pair();
    const rows = f.db.raw
      .prepare(
        "SELECT id,paid_until,stripe_customer,subscription FROM customers WHERE id IN (?,?)",
      )
      .all(workId, personalId);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          id: workId,
          paid_until: 0,
          stripe_customer: null,
          subscription: null,
        },
        {
          id: personalId,
          paid_until: 0,
          stripe_customer: null,
          subscription: null,
        },
      ]),
    );
    expect(
      f.db.raw
        .prepare("SELECT count(*) n FROM workspaces WHERE owner IN (?,?)")
        .get(workId, personalId)?.n,
    ).toBe(0);
    const replay = await f.request(
      app + "/cloud/signup/separate/review",
      post({ flow: await flowHash(proof), name: "Again" }, review),
    );
    expect(replay.status).not.toBe(303);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(1);
  });
  it("rejects unverified alternate and same identity", async () => {
    const a = hosting(),
      b = hosting();
    const wa = await a.start(),
      wb = await b.start();
    a.unverified();
    b.collision();
    expect((await a.prove(wa.work)).status).toBe(403);
    expect((await b.prove(wb.work)).status).toBe(409);
    expect(
      a.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
    expect(
      b.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
  });
  it.each(["Google", "Apple"] as const)(
    "accepts a separately verified %s subject without linking it to the work principal",
    async (provider) => {
      const f = hosting();
      f.provider(provider);
      const { workId, personalId } = await f.pair();
      const issuer =
        provider === "Google"
          ? "https://accounts.google.com"
          : "https://appleid.apple.com";
      expect(
        f.db.raw
          .prepare("SELECT customer FROM login_identities WHERE subject=?")
          .get(issuer + "|provider-personal-subject")?.customer,
      ).toBe(personalId);
      expect(workId).not.toBe(personalId);
      await f.reservePaid(workId);
      const work = (await issueSession(f.env, workId, app)).split(";")[0]!;
      const signed = await f.signBudget(work);
      expect((await f.session(signed.budgetSession)).status).toBe(200);
    },
  );
  it("does not link by a matching email even if the new provider has its own subject", async () => {
    const f = hosting(),
      { work } = await f.start();
    f.emailCollision();
    expect((await f.prove(work)).status).toBe(409);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
  });
  it("cancelled browser proof does not create an identity in the app", async () => {
    const f = hosting(),
      { work } = await f.start();
    const proof = await f.prove(work);
    const review = work + "; " + loginCookie(proof, "budget_review");
    expect(
      (
        await f.request(
          app + "/cloud/signup/separate/review",
          post({ flow: await flowHash(proof), cancel: "1" }, review),
        )
      ).headers.get("Location"),
    ).toBe("/cloud/account");
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM customers WHERE email='personal@example.test'")
        .get(),
    ).toBeUndefined();
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
  });
  it("blocks concurrent reservation between proof and commit without leaving an orphan personal customer", async () => {
    const f = hosting(),
      { work, workId } = await f.start();
    const proof = await f.prove(work);
    await f.reservePaid(workId);
    const review = work + "; " + loginCookie(proof, "budget_review");
    const r = await f.request(
      app + "/cloud/signup/separate/review",
      post({ flow: await flowHash(proof), name: "Personal" }, review),
    );
    expect(r.status).toBe(409);
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM customers WHERE email='personal@example.test'")
        .get(),
    ).toBeUndefined();
  });
  it("single paid slot activates only the personal Budget; protect business portal and scoped sessions", async () => {
    const f = hosting(),
      { work, workId, personalId } = await f.pair();
    await f.reservePaid(workId);
    const { scoped, budgetSession } = await f.signBudget(work);
    const session = await f.session(budgetSession);
    expect(session.status).toBe(200);
    const data = (await session.json()) as {
      userId: string;
      budgetOnly?: boolean;
      accountUrl?: string;
      financeUrl?: string;
      households: { id: string; role: string }[];
    };
    expect(data.userId).toBe(personalId);
    expect(data.budgetOnly).toBe(true);
    expect(data.accountUrl).toBe(app + "/cloud/signup/budget-email");
    expect(data.financeUrl).toBeUndefined();
    expect(data.households).toContainEqual(
      expect.objectContaining({ id: "newslot", role: "owner" }),
    );
    expect(
      f.db.raw.prepare("SELECT owner FROM workspaces WHERE id='newslot'").get()
        ?.owner,
    ).toBe(workId);
    expect(
      f.db.raw
        .prepare("SELECT owner FROM budget_households WHERE id='newslot'")
        .get()?.owner,
    ).toBe(personalId);
    // Even a missed entry-point check cannot mint the wrong product session.
    await expect(issueSession(f.env, workId, budgetOrigin)).rejects.toThrow(
      /separate Budget sign-in/,
    );
    expect((await f.session(work)).status).toBe(401);
    // Scoped portal cookie cannot become a business login even when copied to its cookie name.
    const forged = scoped.replace("budget_portal=", "session=");
    const business = await f.request(app + "/cloud/account", {
      headers: { Cookie: forged },
    });
    expect(business.headers.get("Location")).toContain("/cloud/start");
    await expect(issueSession(f.env, personalId, app)).rejects.toThrow(
      /Sign in through Budget/,
    );
    await expect(
      issueSession(f.env, personalId, invoiceOrigin),
    ).rejects.toThrow(/Sign in through Budget/);
    // Ordinary work login remains usable after personal handoff.
    expect(
      (await f.request(app + "/cloud/account", { headers: { Cookie: work } }))
        .status,
    ).toBe(200);
  });
  it("wrong identity during separate Budget login leaves the work session unchanged", async () => {
    const f = hosting(),
      { work, workId } = await f.pair();
    const login = await f.request(budgetOrigin + "/auth/login");
    const handoff = await f.request(login.headers.get("Location")!, {
      headers: { Cookie: work },
    });
    const nonce = loginCookie(handoff, "budget_nonce");
    const oauth = await f.request(app + handoff.headers.get("Location"), {
      headers: { Cookie: work + "; " + nonce },
    });
    const state = new URL(oauth.headers.get("Location")!).searchParams.get(
      "state",
    );
    const wrong = await f.request(
      app + "/cloud/callback?code=work&state=" + state,
      { headers: { Cookie: [work, nonce, loginCookie(oauth)].join("; ") } },
    );
    expect(wrong.status).toBe(403);
    expect(loginCookie(wrong, "session")).toBe("");
    expect(
      f.db.raw
        .prepare("SELECT customer FROM sessions WHERE digest=?")
        .get(await hash(work.split("=")[1]!))?.customer,
    ).toBe(workId);
  });

  it("binds the dedicated Budget portal session to the native PKCE exchange and forbids replay", async () => {
    const f = hosting(),
      { work, workId, personalId } = await f.pair();
    await f.reservePaid(workId);
    const verifier = randomToken(),
      state = randomToken();
    const start = await f.request(
      budgetOrigin +
        "/auth/mobile/start?" +
        new URLSearchParams({
          challenge: await pkceChallenge(verifier),
          state,
        }),
    );
    const entry = loginCookie(start, "budget_enter");
    const handoff = await f.request(start.headers.get("Location")!, {
      headers: { Cookie: work },
    });
    const nonce = loginCookie(handoff, "budget_nonce");
    const oauth = await f.request(app + handoff.headers.get("Location"), {
      headers: { Cookie: work + "; " + nonce },
    });
    const callback = await f.request(
      app +
        "/cloud/callback?code=personal&state=" +
        new URL(oauth.headers.get("Location")!).searchParams.get("state"),
      {
        headers: { Cookie: [work, nonce, loginCookie(oauth)].join("; ") },
      },
    );
    const scoped = loginCookie(callback, "budget_portal");
    const handoff2 = await f.request(callback.headers.get("Location")!, {
      headers: { Cookie: [work, nonce, scoped].join("; ") },
    });
    const accept = await f.request(handoff2.headers.get("Location")!, {
      headers: { Cookie: entry },
    });
    const native = new URL(accept.headers.get("Location")!);
    expect(native.protocol).toBe("phooeybudget:");
    expect(native.searchParams.get("state")).toBe(state);
    const exchange = (verify: string) =>
      f.request(budgetOrigin + "/auth/mobile/exchange", {
        method: "POST",
        headers: { Origin: budgetOrigin, "Content-Type": "application/json" },
        body: JSON.stringify({
          code: native.searchParams.get("code"),
          verifier: verify,
        }),
      });
    expect((await exchange(randomToken())).status).not.toBe(200);
    const accepted = await exchange(verifier);
    expect(accepted.status).toBe(200);
    const data = (await (
      await f.session(loginCookie(accepted, "session"))
    ).json()) as { userId: string; households: unknown[] };
    expect(data.userId).toBe(personalId);
    expect(data.households).toContainEqual(
      expect.objectContaining({ id: "newslot" }),
    );
    expect((await exchange(verifier)).status).not.toBe(200);
  });

  it("checks real Budget MCP transport against the designated household, and revocation invalidates the grant", async () => {
    const f = hosting(),
      { work, workId } = await f.pair();
    await f.reservePaid(workId);
    const { budgetSession } = await f.signBudget(work);
    expect((await f.session(budgetSession)).status).toBe(200);
    const created = await f.request(
      budgetOrigin + "/api/households/newslot/connections",
      {
        method: "POST",
        headers: {
          Cookie: budgetSession,
          Origin: budgetOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "create",
          label: "Synthetic",
          days: 1,
          scopes: [],
        }),
      },
    );
    expect(created.status).toBe(200);
    const { token } = (await created.json()) as { token: string };
    const invoke = () =>
      f.request(budgetOrigin + "/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    const tools = await invoke();
    expect(tools.status).toBe(200);
    expect(await tools.text()).toContain("budget_accounts");
    const business = await f.request(financeApp + "/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: "{}",
    });
    expect(business.status).not.toBe(200);
    await f.request(
      app + "/cloud/signup/separate/manage",
      post({ action: "suspend", confirm: "1" }, work),
    );
    expect((await invoke()).status).toBe(401);
  });
  it("Budget logout invalidates just its originating scoped portal session and leaves work and another device signed in", async () => {
    const f = hosting(),
      { work, workId, personalId } = await f.pair();
    await f.reservePaid(workId);
    const one = await f.signBudget(work),
      two = await f.signBudget(work);
    expect((await f.session(one.budgetSession)).status).toBe(200);
    expect((await f.session(two.budgetSession)).status).toBe(200);
    const logout = await f.request(budgetOrigin + "/api/logout", {
      method: "POST",
      headers: { Cookie: one.budgetSession, Origin: budgetOrigin },
    });
    expect(logout.status).toBe(200);
    expect((await f.session(one.budgetSession)).status).toBe(401);
    expect((await f.session(two.budgetSession)).status).toBe(200);
    const previous = await hash(one.scoped.split("=")[1]!);
    const other = await hash(two.scoped.split("=")[1]!);
    expect(
      f.db.raw.prepare("SELECT 1 FROM sessions WHERE digest=?").get(previous),
    ).toBeUndefined();
    expect(
      f.db.raw
        .prepare("SELECT customer FROM sessions WHERE digest=?")
        .get(other)?.customer,
    ).toBe(personalId);
    expect(
      (await f.request(app + "/cloud/account", { headers: { Cookie: work } }))
        .status,
    ).toBe(200);
  });

  it("suspends and reconnects only after the original Budget identity is independently reverified", async () => {
    const f = hosting(),
      { work, workId, personalId } = await f.pair();
    const manage = app + "/cloud/signup/separate/manage";
    await f.reservePaid(workId);
    const signed = await f.signBudget(work);
    expect((await f.session(signed.budgetSession)).status).toBe(200);
    const page = await f.request(manage, { headers: { Cookie: work } });
    expect(await page.text()).toContain("Suspend Budget sign-in");
    const suspend = await f.request(
      manage,
      post({ action: "suspend", confirm: "1" }, work),
    );
    expect(suspend.headers.get("Location")).toBe(
      "/cloud/signup/separate/manage",
    );
    expect((await f.session(signed.budgetSession)).status).toBe(401);
    const reconnect = await f.request(
      manage,
      post({ action: "reconnect" }, work),
    );
    const oauth = new URL(reconnect.headers.get("Location")!);
    expect(oauth.searchParams.get("step")).toBeNull();
    const wrong = await f.request(
      app +
        "/cloud/callback?code=work&state=" +
        oauth.searchParams.get("state"),
      { headers: { Cookie: [work, loginCookie(reconnect)].join("; ") } },
    );
    expect(wrong.status).toBe(403);
    const retry = await f.request(manage, post({ action: "reconnect" }, work));
    const auth = new URL(retry.headers.get("Location")!);
    const proof = await f.request(
      app +
        "/cloud/callback?code=personal&state=" +
        auth.searchParams.get("state"),
      { headers: { Cookie: [work, loginCookie(retry)].join("; ") } },
    );
    expect(proof.headers.get("Location")).toBe(
      "/cloud/signup/separate/manage/review",
    );
    const review = work + "; " + loginCookie(proof, "budget_review");
    const restore = await f.request(
      manage + "/review",
      post({ flow: await flowHash(proof), action: "restore" }, review),
    );
    expect(restore.headers.get("Location")).toBe(
      "/cloud/signup/separate/manage",
    );
    expect(
      f.db.raw
        .prepare("SELECT state FROM suite_budget_logins WHERE sponsor=?")
        .get(workId)?.state,
    ).toBe("active");
    expect((await f.session(signed.budgetSession)).status).toBe(401);
    const fresh = await f.signBudget(work);
    const data = (await (await f.session(fresh.budgetSession)).json()) as {
      userId: string;
      households: { id: string; role: string }[];
    };
    expect(data.userId).toBe(personalId);
    expect(data.households).toContainEqual(
      expect.objectContaining({ id: "newslot", role: "owner" }),
    );
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(1);
  });

  it("does not reconnect if the original Budget identity requires an additional local factor", async () => {
    const f = hosting(),
      { work, personalId } = await f.pair();
    const manage = app + "/cloud/signup/separate/manage";
    await f.request(manage, post({ action: "suspend", confirm: "1" }, work));
    f.db.raw
      .prepare("INSERT INTO login_totp VALUES(?,?,?)")
      .run(personalId, "test-secret", -1);
    const reconnect = await f.request(
      manage,
      post({ action: "reconnect" }, work),
    );
    const oauth = new URL(reconnect.headers.get("Location")!);
    const proof = await f.request(
      app +
        "/cloud/callback?code=personal&state=" +
        oauth.searchParams.get("state"),
      { headers: { Cookie: [work, loginCookie(reconnect)].join("; ") } },
    );
    expect(proof.status).toBe(403);
    expect(
      f.db.raw
        .prepare("SELECT state FROM suite_budget_logins WHERE personal=?")
        .get(personalId)?.state,
    ).toBe("suspended");
  });
  it("expires both products under the single plan, prevents independent billing and suspends access without falling back", async () => {
    const f = hosting(),
      { work, workId, personalId } = await f.pair();
    await f.reservePaid(workId);
    const { budgetSession } = await f.signBudget(work);
    expect((await f.session(budgetSession)).status).toBe(200);
    f.db.raw
      .prepare("UPDATE customers SET paid_until=0 WHERE id=?")
      .run(workId);
    const expired = (await (await f.session(budgetSession)).json()) as {
      households: unknown[];
    };
    expect(expired.households).toEqual([]);
    expect(() =>
      f.db.raw
        .prepare("UPDATE customers SET paid_until=? WHERE id=?")
        .run(now() + 1000, personalId),
    ).toThrow(/original suite plan/);
    expect(() =>
      f.db.raw.prepare("INSERT INTO account_admins VALUES(?)").run(personalId),
    ).toThrow(/suite administration/);
    expect(() =>
      f.db.raw
        .prepare("INSERT INTO suite_closures(customer) VALUES(?)")
        .run(workId),
    ).toThrow(/separate review/);
    f.db.raw
      .prepare("UPDATE customers SET paid_until=? WHERE id=?")
      .run(now() + 10000, workId);
    f.db.raw
      .prepare(
        "UPDATE suite_budget_logins SET state='suspended' WHERE sponsor=?",
      )
      .run(workId);
    expect((await f.session(budgetSession)).status).toBe(401);
    expect(() =>
      f.db.raw
        .prepare("DELETE FROM suite_budget_logins WHERE sponsor=?")
        .run(workId),
    ).toThrow(/ownership must be reviewed/);
    expect(
      f.db.raw
        .prepare(
          "SELECT principal FROM budget_entitlements WHERE household='newslot'",
        )
        .get()?.principal,
    ).toBeNull();
    expect(
      f.db.raw
        .prepare("SELECT owner FROM budget_households WHERE id='newslot'")
        .get()?.owner,
    ).toBe(personalId);
  });
});

if (process.env.PHOOEY_SIGNIN_PREVIEW_DIR)
  it("captures real hosted route markup with synthetic verified identities", async () => {
    const dest = process.env.PHOOEY_SIGNIN_PREVIEW_DIR!;
    const write = async (name: string, r: Response) => {
      expect(r.status).toBe(200);
      writeFileSync(dest + "/" + name + ".html", await r.text());
    };
    const f = hosting();
    await write(
      "01-choice",
      await f.request(app + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbundle"),
    );
    const { work } = await f.start();
    await write(
      "02-budget-verify",
      await f.request(app + "/cloud/signup/separate", {
        headers: { Cookie: work },
      }),
    );
    const proof = await f.prove(work);
    const review = work + "; " + loginCookie(proof, "budget_review");
    await write(
      "03-review",
      await f.request(app + "/cloud/signup/separate/review", {
        headers: { Cookie: review },
      }),
    );
    const confirm = await f.request(
      app + "/cloud/signup/separate/review",
      post({ flow: await flowHash(proof), name: "Personal" }, review),
    );
    await write(
      "04-confirmed",
      await f.request(app + confirm.headers.get("Location"), {
        headers: { Cookie: work },
      }),
    );
    await write(
      "05-manage",
      await f.request(app + "/cloud/signup/separate/manage", {
        headers: { Cookie: work },
      }),
    );
  });
