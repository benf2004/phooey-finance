import { describe, it, expect, vi } from "vitest";
import { gatewayFixture, app } from "./fixtures/hosted";
import { completeSignIn, issueSession, identityNamespace, portal } from "../apps/account/src/control";
import { hash } from "../apps/finance/src/server/util";
import { authenticator } from "./finance-authenticator";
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
  it("preserves the isolated legacy workspace handoff for an already-assigned reviewer", async () => {
    const {db,env,request}=gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN=account;
      const query="?slot=reviewer01&nonce="+"Z".repeat(43)+"&view=dashboard";
      const entry=await request(app+"/cloud/authorize-workspace"+query);
      expect(entry.headers.get("location")).toBe(account+"/cloud/authorize-workspace"+query);
      const untrusted=await request(app+"/cloud/authorize-workspace"+query,{method:"POST",headers:{Origin:app}});
      expect(untrusted.status).toBe(404);
    } finally {db.raw.close();}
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
  it("keeps the isolated complimentary reviewer and owner routed to their own workspace services", async () => {
    const {db,env,request}=gatewayFixture();
    try {
      env.ACCOUNT_ORIGIN=account;env.INVOICER_ORIGIN="https://invoicer.phooey.foo";
      db.raw.prepare("INSERT INTO customers(id,email,subject) VALUES(?,?,?)").run("reviewer","reviewer@example.test","reviewer-subject");
      db.raw.prepare("INSERT INTO workspaces VALUES(?,?,?)").run("reviewer01","https://reviewer.example.test","reviewer");
      db.raw.prepare("INSERT INTO account_admins(customer) VALUES(?)").run("owner");
      db.raw.prepare("INSERT INTO free_accounts(customer,granted_by) VALUES(?,?)").run("reviewer","owner");
      (env as any).WORKSPACE_SERVICE_one={fetch:async()=>Response.json({workspace:"owner"})};
      (env as any).WORKSPACE_SERVICE_reviewer01={fetch:async()=>Response.json({workspace:"reviewer"})};
      for(const product of [app,env.INVOICER_ORIGIN]){
        const endpoint=product+"/api/test";
        for(const principal of ["owner","reviewer"]){
          const session=(await issueSession(env,principal,product)).split(";")[0];
          expect(await(await request(endpoint,{headers:{Cookie:session}})).json()).toEqual({workspace:principal});
        }
      }
      const accountSession=(await issueSession(env,"reviewer",account)).split(";")[0];
      expect((await request(account+"/admin",{headers:{Cookie:accountSession}})).status).toBe(403);
      expect(db.raw.prepare("SELECT owner FROM workspaces WHERE id='reviewer01'").get()).toEqual({owner:"reviewer"});
    } finally {db.raw.close();}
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
  it("uses the account host for Stripe checkout success, cancel and billing portal return without a real charge",async()=>{
    const {db,env,request}=gatewayFixture();
    env.ACCOUNT_ORIGIN=account;env.STRIPE_SECRET="synthetic-test-key";env.STRIPE_PRICE="price_bundle";env.STRIPE_FINANCE_PRICE="price_synthetic";
    db.raw.exec("UPDATE customers SET paid_until=0,stripe_customer='cus_fiction' WHERE id='owner'");
    const calls=new Map<string,URLSearchParams>();
    const mock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init)=>{
      const u=new URL(String(input));expect(u.origin).toBe("https://api.stripe.com");
      if(u.pathname==="/v1/prices/price_synthetic")return Response.json({id:"price_synthetic",active:true,currency:"usd",unit_amount:1500,recurring:{interval:"year",interval_count:1}});
      calls.set(u.pathname,new URLSearchParams(String(init?.body)));
      if(u.pathname==="/v1/checkout/sessions")return Response.json({id:"cs_fiction",url:"https://checkout.example.test/fiction"});
      if(u.pathname==="/v1/billing_portal/sessions")return Response.json({url:"https://billing.example.test/fiction"});
      throw Error("Unexpected synthetic Stripe request");
    });
    try{
      const headers={Origin:account,Cookie:(await issueSession(env,"owner",account)).split(";")[0]};
      expect((await request(account+"/cloud/checkout?plan=finance",{method:"POST",headers})).headers.get("location")).toBe("https://checkout.example.test/fiction");
      const checkout=calls.get("/v1/checkout/sessions")!;
      expect(checkout.get("success_url")).toBe(account+"/cloud/account?checkout=complete");
      expect(checkout.get("cancel_url")).toBe(account+"/cloud/account?plan=finance");
      expect((await request(account+"/cloud/billing",{method:"POST",headers})).headers.get("location")).toBe("https://billing.example.test/fiction");
      expect(calls.get("/v1/billing_portal/sessions")!.get("return_url")).toBe(account+"/cloud/account");
    }finally{mock.mockRestore();db.raw.close()}
  });
  it("retains the root identity while enrolling a new account-domain passkey", async () => {
    const subject = "https://accounts.google.com|owner";
    const { db, env, request } = gatewayFixture(subject);
    try {
      env.MELODY = {} as Fetcher;
      db.raw.prepare("INSERT INTO account_admins(customer) VALUES(?)").run("owner");
      const c = (r: Response, name: string) => r.headers.getSetCookie().find(value => value.startsWith("__Host-phooey_"+name+"="))!.split(";")[0];
      const post = (origin: string, path: string, Cookie: string, body: unknown = {}) => request(origin+"/cloud/security/"+path, {method:"POST",headers:{Origin:origin,Cookie,"Content-Type":"application/json"},body:JSON.stringify(body)});
      async function enroll(origin: string, session: string) {
        const key=authenticator(origin);
        const challenge=await post(origin,"register/options",session,{role:"primary",label:origin});
        expect(challenge.status).toBe(200);
        const enrolled=await post(origin,"register/finish",session+"; "+c(challenge,"ceremony"),key.register((await challenge.json() as {challenge:string}).challenge));
        expect(enrolled.status).toBe(200);
        return key;
      }
      const old = await enroll(app,(await issueSession(env,"owner",app)).split(";")[0]);
      env.ACCOUNT_ORIGIN=account;
      const verified = await completeSignIn(env,subject,"owner@example.test");
      const fresh = await enroll(account,c(verified,"session"));
      const stale = await post(account,"login/options","");
      expect((await post(account,"login/finish",c(stale,"ceremony"),old.authenticate((await stale.json() as {challenge:string}).challenge,"owner"))).status).toBe(403);
      const login = await post(account,"login/options","");
      const loggedIn=await post(account,"login/finish",c(login,"ceremony"),fresh.authenticate((await login.json() as {challenge:string}).challenge,"owner"));
      expect(loggedIn.status).toBe(200);
      const verifiedOwner=db.raw.prepare("SELECT customer,audience FROM sessions WHERE digest=?").get(await hash(c(loggedIn,"session").split("=")[1]));
      expect(verifiedOwner).toMatchObject({customer:"owner",audience:account});
      expect(db.raw.prepare("SELECT customer FROM account_admins WHERE customer='owner'").get()).toBeTruthy();
      expect(db.raw.prepare("SELECT count(*) AS n FROM login_keys WHERE customer='owner'").get()?.n).toBe(2);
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
