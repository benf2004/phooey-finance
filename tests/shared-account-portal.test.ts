import { describe, it, expect } from "vitest";
import { gatewayFixture, app } from "./fixtures/hosted";
import { issueSession, identityNamespace, portal } from "../src/hosted/control";
import { hash } from "../src/server/util";
const account = "https://account.phooey.foo";
const cookie = (res: Response) => res.headers.getSetCookie()[0].split(";")[0];
const location = (res: Response) => new URL(res.headers.get("location")!, account).href;

describe("optional shared account host", () => {
  it("owns account and security UI without moving identity subjects or Finance OAuth resource", async () => {
    const { db, env, request } = gatewayFixture("melody:" + app + "|owner-id");
    try {
      env.ACCOUNT_ORIGIN = account;
      const session = (await issueSession(env, "owner", account)).split(";")[0];
      expect(portal(env)).toBe(account);
      expect(identityNamespace(env)).toBe(app);
      expect((await request(app + "/cloud/account")).headers.get("location")).toBe(account + "/cloud/account");
      expect((await request(account + "/cloud/account", { headers: { Cookie: session } })).status).toBe(200);
      const metadata = await request(app + "/.well-known/oauth-authorization-server");
      expect(await metadata.json()).toMatchObject({ issuer: app, authorization_endpoint: app + "/oauth/authorize" });
      expect((await request(account + "/.well-known/oauth-authorization-server")).status).not.toBe(200);
      expect((await request(account + "/api/session", { headers: { Cookie: session } })).status).not.toBe(200);
      expect((await request(app + "/api/session", { headers: { Cookie: session } })).status).toBe(401);
      expect((await request(account + "/admin", { headers: { Cookie: session } })).status).toBe(403);
      db.raw.prepare("INSERT INTO account_admins(customer) VALUES(?)").run("owner");
      expect((await request(account + "/admin", { headers: { Cookie: session } })).status).toBe(200);
      const changed = await request(account + "/cloud/account/name", {
        method: "POST", headers: { Cookie: session, Origin: account, "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Fictional owner" }),
      });
      expect(changed.status).toBe(200);
      expect(db.raw.prepare("SELECT id,subject,display_name FROM customers WHERE id='owner'").get()).toMatchObject({id:"owner",subject:"melody:" + app + "|owner-id",display_name:"Fictional owner"});
      expect((await request(account + "/cloud/account/name", {
        method: "POST", headers: { Cookie: session, Origin: app, "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Forged" }),
      })).status).toBe(403);
    } finally { db.raw.close(); }
  });
  it("binds Finance handoff to browser, account session and exact resource origin", async () => {
    const { db, env, request } = gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN = account;
      const session = (await issueSession(env, "owner", account)).split(";")[0];
      const destination = "/transactions?transfers=linked";
      const start = await request(app + destination);
      expect(start.status).toBe(303);
      expect(location(start)).toMatch(/^https:\/\/account\.phooey\.foo\/cloud\/finance\?ticket=/);
      const grant = await request(location(start), { headers: { Cookie: session } });
      expect(location(grant)).toMatch(/^https:\/\/finance\.phooey\.foo\/cloud\/accept\?ticket=/);
      const accept = await request(location(grant), { headers: { Cookie: cookie(start) } });
      expect(accept.headers.get("location")).toBe(destination);
      const financeCookie = cookie(accept);
      const row = db.raw.prepare("SELECT audience,customer FROM sessions WHERE digest=?").get(await hash(financeCookie.split("=")[1]));
      expect(row).toMatchObject({ audience: app, customer: "owner" });
      expect((await request(location(grant), { headers: { Cookie: cookie(start) } })).status).toBe(400);
      const otherStart = await request(app + destination);
      const otherGrant = await request(location(otherStart), { headers: { Cookie: session } });
      expect((await request(location(otherGrant))).status).toBe(403);
      const revokedStart = await request(app + destination);
      const revokedGrant = await request(location(revokedStart), { headers: { Cookie: session } });
      db.raw.prepare("DELETE FROM sessions WHERE audience=?").run(account);
      expect((await request(location(revokedGrant), { headers: { Cookie: cookie(revokedStart) } })).status).toBe(403);
    } finally { db.raw.close(); }
  });
  it("hands Budget and Invoicer distinct audience sessions through the account host", async () => {
    const { db, env, request, service } = gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN = account;
      env.BUDGET_ORIGIN = "https://budget.phooey.foo";
      env.INVOICER_ORIGIN = "https://invoicer.phooey.foo";
      env.BUDGET = { fetch: async () => Response.json({ ok: true }) } as unknown as Fetcher;
      (env as any).WORKSPACE_SERVICE_one = { fetch: service };
      const session = (await issueSession(env, "owner", account)).split(";")[0];
      for (const product of [env.BUDGET_ORIGIN,env.INVOICER_ORIGIN]) {
        const start = await request(product + "/auth/login");
        expect(location(start)).toMatch(/^https:\/\/account\.phooey\.foo\/cloud\/(budget|invoicer)\?nonce=/);
        const grant = await request(location(start), { headers: { Cookie: session } });
        const accept = await request(location(grant), { headers: { Cookie: cookie(start) } });
        expect(accept.status).toBe(303);
        const row = db.raw.prepare("SELECT audience,customer FROM sessions WHERE digest=?").get(await hash(cookie(accept).split("=")[1]));
        expect(row).toMatchObject({ audience: product, customer: "owner" });
      }
    } finally { db.raw.close(); }
  });
  it("uses account host for native Finance browser cookie and preserves native callback state", async () => {
    const { db, env, request } = gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN = account;
      const session = (await issueSession(env, "owner", account)).split(";")[0];
      const state = "s".repeat(43), proof = "p".repeat(43);
      const start = await request(app + "/cloud/mobile/start?challenge=" + proof + "&state=" + state);
      expect(location(start)).toBe(account + "/cloud/mobile/start?challenge=" + proof + "&state=" + state);
      const browser = await request(location(start));
      expect(browser.headers.get("location")).toBe("/cloud/account");
      const finish = await request(account + "/cloud/mobile/authorize", {method:"POST",headers: {Cookie: session + "; " + cookie(browser), Origin: account}});
      const callback = new URL(finish.headers.get("location")!);
      expect(callback.protocol).toBe("phooeyfinance:");
      expect(callback.searchParams.get("state")).toBe(state);
      expect(callback.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    } finally { db.raw.close(); }
  });
  it("preserves OAuth authorization request through account sign-in", async () => {
    const { db, env, request } = gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN = account;
      const next = "/oauth/authorize?client_id=test&state=original";
      const start = await request(app + next);
      const login = await request(location(start));
      expect(login.headers.get("location")).toBe("/cloud/start?next=/cloud/finance");
      const signedIn = (await issueSession(env, "owner", account)).split(";")[0];
      const resumed = await request(account + "/cloud/finance", { headers: { Cookie: signedIn + "; " + cookie(login) } });
      const accepted = await request(location(resumed), { headers: { Cookie: cookie(start) } });
      expect(accepted.headers.get("location")).toBe(next);
    } finally { db.raw.close(); }
  });
});
