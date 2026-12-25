import { expect, it, describe } from "vitest";
import { fixture, app as financeApp } from "./fixtures/hosted";
import { hash, now } from "../apps/finance/src/server/util";
import { writeFileSync } from "node:fs";
const app = process.env.PHOOEY_TEST_ACCOUNT_HOST === "1" ? "https://account.phooey.foo" : financeApp;

const path = "/cloud/signup/budget-invite";
const cookie = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-phooey_" + name + "="))
    ?.split(";")[0] ?? "";
const post = (data: Record<string, string>, Cookie: string) => ({
  method: "POST",
  body: new URLSearchParams(data),
  headers: {
    Cookie,
    Origin: app,
    "Content-Type": "application/x-www-form-urlencoded",
  },
});
function host() {
  const f = fixture();
  if (app !== financeApp) f.env.ACCOUNT_ORIGIN = app;
  f.env.SEPARATE_SIGNINS = "true";
  f.env.BUDGET_INVITES = "true";
  f.env.BUDGET_ORIGIN = "https://budget.example.test";
  f.env.MELODY_CLIENT = "test";
  const messages: any[] = [];
  let address = "personal@example.test",
    verified = true,
    provider: null | "Google" | "Apple" = null,
    authId = "personal-id";
  f.env.BUDGET_INVITE_MAIL = {
    fetch: async (req: Request) => {
      messages.push(await req.json());
      return new Response("OK");
    },
  } as Fetcher;
  f.env.MELODY = {
    fetch: async (req: Request) => {
      if (req.url.endsWith("/token"))
        return Response.json({
          access_token: new URLSearchParams(await req.text()).get("code"),
        });
      if (req.url.endsWith("/userinfo")) {
        const personal = req.headers.get("Authorization") === "Bearer personal";
        return Response.json({
          authId: personal ? authId : "work-id",
          email: personal ? address : "work@example.test",
          emailVerified: personal ? verified : true,
          socialAccountType: personal ? provider : null,
          socialAccountId: personal && provider ? "stable-provider-id" : null,
          attributes: { displayName: personal ? "Personal" : "Work" },
        });
      }
      return Response.json({ ok: true });
    },
  } as Fetcher;
  async function profile(plan: string) {
    const initial = await f.request(app + "/cloud/signup?next=" +
      encodeURIComponent("/cloud/account?plan=" + plan));
    expect(initial.status).toBe(303);
    const state = new URL(initial.headers.get("Location")!).searchParams.get(
      "state",
    );
    const callback = await f.request(
      app + "/cloud/callback?code=work&state=" + state,
      { headers: { Cookie: cookie(initial, "login") } },
    );
    expect(callback.headers.get("Location")).toBe("/cloud/signup/profile");
    const proof = cookie(callback, "login"),
      flow = await hash(proof.split("=")[1]);
    const page = await f.request(app + "/cloud/signup/profile", {
      headers: { Cookie: proof },
    });
    const html = await page.text();
    const confirm = async (extra: Record<string, string> = {}) =>
      f.request(
        app + "/cloud/signup/profile",
        post({ displayName: "Work", flow, ...extra }, proof),
      );
    return { confirm, proof, html };
  }
  async function signup() {
    const { html, confirm, proof } = await profile("bundle");
    expect(html).toContain("Finance, Invoicer and Budget · $19/year");
    expect(html).toContain(
      'name="budgetSeparate" id="budget-separate" aria-label="Use a different login for Budget">',
    );
    expect(html).toContain(
      'href="https://getbudget.phooey.foo/" target="_blank" rel="noopener noreferrer">Budget</a>',
    );
    expect(html).toContain(
      'role="tooltip">Use your personal email for Budget instead of your work email.',
    );
    expect(html).not.toContain("Choose your sign-ins");
    expect(html).toContain("<label>Business name<input");
    expect(html).not.toContain("Business name (optional)");
    expect(html).toContain(
      'Budget email <span class="signup-required" aria-hidden="true">*</span>',
    );
    expect(html).toContain('aria-required="true" name="budgetEmail"');
    if (process.env.PHOOEY_INVITE_PREVIEW_DIR)
      writeFileSync(
        process.env.PHOOEY_INVITE_PREVIEW_DIR + "/signup.html",
        html,
      );
    return { confirm, proof };
  }
  async function invited() {
    const sign = await signup();
    const done = await sign.confirm({
      budgetSeparate: "on",
      budgetEmail: address,
    });
    expect(done.status).toBe(303);
    expect(done.headers.get("Location")).toContain(path + "/manage?sent=1");
    expect(messages).toHaveLength(1);
    expect(messages[0].to).toBe(address);
    return { work: cookie(done, "session"), link: messages[0].url };
  }
  async function open(link: string, work = "") {
    const landing = await f.request(link, { headers: { Cookie: work } });
    expect(landing.status).toBe(303);
    const token = cookie(landing, "budget_invite");
    const page = await f.request(app + path, { headers: { Cookie: token } });
    expect(page.status).toBe(200);
    const started = await f.request(app + path, post({}, token));
    const auth = new URL(started.headers.get("Location")!);
    return f.request(
      app +
        "/cloud/callback?code=personal&state=" +
        auth.searchParams.get("state"),
      {
        headers: {
          Cookie: [token, cookie(started, "login"), work]
            .filter(Boolean)
            .join("; "),
        },
      },
    );
  }
  return {
    ...f,
    messages,
    profile,
    signup,
    invited,
    open,
    setAddress: (v: string) => (address = v),
    setAuthId: (v: string) => (authId = v),
    setVerified: (v: boolean) => (verified = v),
    setProvider: (v: "Google" | "Apple") => (provider = v),
  };
}
describe("optional signup invitation", () => {
  it.each([
    ["budget", "Budget · $10/year"],
    ["finance", "Finance with Invoicer · $15/year"],
    ["bundle", "Finance, Invoicer and Budget · $19/year"],
  ])("keeps the %s offer from verified signup through checkout selection", async (plan, label) => {
    const f = host();
    const { html, confirm } = await f.profile(plan);
    expect(html).toContain(label + " after a 30-day free trial. No card required.");
    expect(html.includes('name="budgetSeparate"')).toBe(plan === "bundle");
    expect(html.includes('name="businessName"')).toBe(plan !== "budget");
    const done = await confirm();
    const destination = app + "/cloud/account?plan=" + plan;
    expect(done.headers.get("Location")).toBe(destination);
    const account = await f.request(destination, {
      headers: { Cookie: cookie(done, "session") },
    });
    expect(await account.text()).toContain("/cloud/checkout?plan=" + plan);
  });

  it("leaves ordinary signup unchanged when unchecked; does not send mail", async () => {
    const f = host();
    const signup = await f.signup();
    const done = await signup.confirm({ budgetEmail: "personal@example.test" });
    expect(done.status).toBe(303);
    expect(f.messages).toHaveLength(0);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_invites").get()?.n,
    ).toBe(0);
  });
  it("rejects same email while preserving the signup form", async () => {
    const f = host();
    const s = await f.signup();
    const result = await s.confirm({
      budgetSeparate: "on",
      budgetEmail: "WORK@example.test",
    });
    expect(result.status).toBe(400);
    expect(await result.text()).toContain("Enter a different email");
    expect(f.messages).toHaveLength(0);
  });
  it("sends to a synthetic sink; creates only the scoped recipient on verified redemption", async () => {
    const f = host();
    const { link, work } = await f.invited();
    expect(
      f.db.raw
        .prepare(
          "SELECT count(*) n FROM customers WHERE email='personal@example.test'",
        )
        .get()?.n,
    ).toBe(0);
    const result = await f.open(link, work);
    expect(result.status).toBe(303);
    expect(cookie(result, "budget_portal")).not.toBe("");
    // Email recipients do not have a pre-existing Budget sign-in nonce.
    expect(result.headers.get("Location")).toBe(f.env.BUDGET_ORIGIN + "/auth/login");
    expect(cookie(result, "session")).toBe("");
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_invites").get()?.n,
    ).toBe(0);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(1);
    expect((await f.request(link)).status).toBe(410);
  });
  it.each(["Google", "Apple"] as const)(
    "accepts the verified %s stable identity",
    async (provider) => {
      const f = host();
      const { link } = await f.invited();
      f.setProvider(provider);
      const result = await f.open(link);
      expect(result.status).toBe(303);
      const user = f.db.raw
        .prepare(
          "SELECT subject FROM customers WHERE email='personal@example.test'",
        )
        .get();
      expect(user?.subject).toContain("stable-provider-id");
    },
  );
  it("does not bind wrong or unverified identity", async () => {
    const f = host();
    const { link } = await f.invited();
    f.setAddress("different@example.test");
    expect((await f.open(link)).status).toBe(403);
    f.setAddress("personal@example.test");
    f.setVerified(false);
    expect((await f.open(link)).status).toBe(403);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_invites").get()?.n,
    ).toBe(1);
  });
  it("rotates old invitation on change, revokes on cancel, never allocates while pending", async () => {
    const f = host();
    const { link, work } = await f.invited();
    let invite = f.db.raw.prepare("SELECT * FROM suite_budget_invites").get()!;
    expect(() =>
      f.db.raw
        .prepare(
          "INSERT INTO workspaces VALUES('reserved','https://reserved.example.test',?)",
        )
        .run(invite.sponsor),
    ).toThrow();
    const change = await f.request(
      app + path + "/manage",
      post(
        {
          action: "change",
          flow: String(invite.digest),
          email: "next@example.test",
        },
        work,
      ),
    );
    expect(change.status).toBe(303);
    expect(f.messages[1].to).toBe("next@example.test");
    expect((await f.request(link)).status).toBe(410);
    invite = f.db.raw.prepare("SELECT * FROM suite_budget_invites").get()!;
    const cancel = await f.request(
      app + path + "/manage",
      post({ action: "cancel", flow: String(invite.digest) }, work),
    );
    expect(cancel.status).toBe(303);
    expect((await f.request(f.messages[1].url)).status).toBe(410);
  });
  it("does not use a passwordless ceremony to bypass the invitation's verified-email proof", async () => {
    const f = host();
    const { link } = await f.invited();
    const landing = await f.request(link);
    const started = await f.request(
      app + path,
      post({}, cookie(landing, "budget_invite")),
    );
    const blocked = await f.request(app + "/cloud/security/login/options", {
      method: "POST",
      headers: {
        Origin: app,
        Cookie: cookie(started, "login"),
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(blocked.status).toBe(403);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
  });
  it("rejects expired invite and no account created", async () => {
    const f = host();
    const { link } = await f.invited();
    f.db.raw
      .prepare("UPDATE suite_budget_invites SET expires=?")
      .run(now() - 1);
    expect((await f.request(link)).status).toBe(410);
    expect(
      f.db.raw.prepare("SELECT count(*) n FROM suite_budget_logins").get()?.n,
    ).toBe(0);
  });
});

const emailPath = "/cloud/signup/budget-email";
const acceptPath = emailPath + "/accept";
async function pair(f: ReturnType<typeof host>) {
  const { link, work } = await f.invited();
  const accepted = await f.open(link);
  expect(accepted.status).toBe(303);
  const personal = cookie(accepted, "budget_portal");
  const ids = f.db.raw
    .prepare("SELECT sponsor,personal FROM suite_budget_logins")
    .get()!;
  return { work, personal, ids };
}
async function proofNew(f: ReturnType<typeof host>, url: string) {
  const landing = await f.request(url);
  expect(landing.status).toBe(303);
  const token = cookie(landing, "budget_email");
  const started = await f.request(app + acceptPath, post({}, token));
  const state = new URL(started.headers.get("Location")!).searchParams.get(
    "state",
  );
  const callback = await f.request(
    app + "/cloud/callback?code=personal&state=" + state,
    { headers: { Cookie: token + "; " + cookie(started, "login") } },
  );
  return { callback, token };
}
describe("accepted Budget email change", () => {
  it("requires the current owner and cannot be approved by the sponsor alone", async () => {
    const f = host();
    const { work } = await pair(f);
    const account = await f.request(app + "/cloud/account", {
      headers: { Cookie: work },
    });
    const accountHtml = await account.text();
    expect(accountHtml).toContain('href="' + emailPath + '">Change email</a>');
    if (process.env.PHOOEY_EMAIL_PREVIEW_DIR)
      writeFileSync(
        process.env.PHOOEY_EMAIL_PREVIEW_DIR + "/account.html",
        accountHtml,
      );
    const settings = await f.request(app + emailPath, {
      headers: { Cookie: work },
    });
    expect(await settings.text()).toContain("Verify Budget sign-in");
    expect(
      (
        await f.request(
          app + emailPath,
          post({ email: "new@example.test", own: "1" }, work),
        )
      ).status,
    ).toBe(403);
    const reauth = await f.request(app + emailPath + "/reauth", {
      headers: { Cookie: work },
    });
    const state = new URL(reauth.headers.get("Location")!).searchParams.get(
      "state",
    );
    const wrong = await f.request(
      app + "/cloud/callback?code=work&state=" + state,
      { headers: { Cookie: work + "; " + cookie(reauth, "login") } },
    );
    expect(wrong.status).toBe(403);
    expect(f.messages).toHaveLength(1);
  });
  it("preserves one personal principal, household and plan, verifies new email, revokes only old Budget credentials", async () => {
    const f = host();
    const { work, personal, ids } = await pair(f);
    const screen = await f.request(app + emailPath, {
      headers: { Cookie: work + "; " + personal },
    });
    const screenHtml = await screen.text();
    expect(screenHtml).toContain("This is my email address.");
    if (process.env.PHOOEY_EMAIL_PREVIEW_DIR)
      writeFileSync(
        process.env.PHOOEY_EMAIL_PREVIEW_DIR + "/change.html",
        screenHtml,
      );
    const prior = f.db.raw
      .prepare(
        "SELECT subject,email,security_version FROM customers WHERE id=?",
      )
      .get(ids.personal)!;
    f.db.raw
      .prepare(
        "INSERT INTO workspaces VALUES('mybudget','https://slot2.example.test',?)",
      )
      .run(ids.sponsor);
    f.db.raw
      .prepare(
        "INSERT INTO budget_households(id,owner,binding,state) VALUES('mybudget',?,'BUDGET_DB_mybudget','active')",
      )
      .run(ids.personal);
    f.db.raw
      .prepare("UPDATE customers SET paid_until=? WHERE id=?")
      .run(now() + 86400, ids.sponsor);
    f.db.raw
      .prepare(
        "INSERT INTO budget_grants(id,household,person,client,label,scopes,digest,expires) VALUES('g','mybudget',?,'agent','Tool','read','grant',?)",
      )
      .run(ids.personal, now() + 3600);
    const sent = await f.request(
      app + emailPath,
      post({ email: "new@example.test", own: "1" }, work + "; " + personal),
    );
    expect(sent.status).toBe(303);
    expect(f.messages[1].to).toBe("new@example.test");
    expect(
      f.db.raw
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(ids.personal)?.email,
    ).toBe(prior.email);
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM sessions WHERE customer=?")
        .get(ids.personal),
    ).toBeTruthy();
    f.setAddress("wrong@example.test");
    f.setAuthId("new-id");
    expect((await proofNew(f, f.messages[1].url)).callback.status).toBe(403);
    f.setAddress("new@example.test");
    const { callback, token } = await proofNew(f, f.messages[1].url);
    expect(callback.status).toBe(303);
    expect(callback.headers.get("Location")).toBe(acceptPath + "/review");
    expect(
      f.db.raw
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(ids.personal)?.email,
    ).toBe(prior.email);
    const review = cookie(callback, "budget_email_review");
    const confirm = await f.request(
      app + acceptPath + "/review",
      post({ flow: await hash(review.split("=")[1]) }, token + "; " + review),
    );
    expect(confirm.status).toBe(303);
    expect(cookie(confirm, "budget_portal")).toMatch(/budget_portal=.+/);
    const newOwner = f.db.raw
      .prepare(
        "SELECT subject,email,security_version FROM customers WHERE id=?",
      )
      .get(ids.personal)!;
    expect(newOwner.email).toBe("new@example.test");
    expect(newOwner.subject).toContain("new-id");
    expect(newOwner.security_version).toBe(Number(prior.security_version) + 1);
    expect(
      f.db.raw
        .prepare("SELECT personal FROM suite_budget_logins WHERE sponsor=?")
        .get(ids.sponsor)?.personal,
    ).toBe(ids.personal);
    expect(
      f.db.raw
        .prepare("SELECT owner FROM budget_households WHERE id='mybudget'")
        .get()?.owner,
    ).toBe(ids.personal);
    expect(
      f.db.raw.prepare("SELECT owner FROM workspaces WHERE id='mybudget'").get()
        ?.owner,
    ).toBe(ids.sponsor);
    expect(
      f.db.raw
        .prepare("SELECT count(*) n FROM budget_grants WHERE person=?")
        .get(ids.personal)?.n,
    ).toBe(0);
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM sessions WHERE digest=?")
        .get(await hash(personal.split("=")[1])),
    ).toBeUndefined();
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM sessions WHERE digest=?")
        .get(await hash(work.split("=")[1])),
    ).toBeTruthy();
    expect(f.messages[2].to).toBe(prior.email);
    expect((await f.request(f.messages[1].url)).status).toBe(410);
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM retired_budget_login_subjects WHERE subject=?")
        .get(prior.subject),
    ).toBeTruthy();
    f.setAddress(String(prior.email));
    f.setAuthId("personal-id");
    const start = await f.request(app + "/cloud/start");
    const state = new URL(start.headers.get("Location")!).searchParams.get(
      "state",
    );
    expect(
      (
        await f.request(app + "/cloud/callback?code=personal&state=" + state, {
          headers: { Cookie: cookie(start, "login") },
        })
      ).status,
    ).toBe(403);
  });
  it("cancel invalidates new-email proof without changing or signing out the owner", async () => {
    const f = host();
    const { personal, ids } = await pair(f);
    expect(
      (
        await f.request(
          app + emailPath,
          post({ email: "new@example.test", own: "1" }, personal),
        )
      ).status,
    ).toBe(303);
    f.setAddress("new@example.test");
    f.setAuthId("new-id");
    const { callback, token } = await proofNew(f, f.messages[1].url);
    expect(callback.status).toBe(303);
    const change = f.db.raw
      .prepare("SELECT * FROM suite_budget_email_changes")
      .get()!;
    expect(
      (
        await f.request(
          app + emailPath,
          post({ action: "cancel", flow: String(change.digest) }, personal),
        )
      ).status,
    ).toBe(303);
    const review = cookie(callback, "budget_email_review");
    expect(
      (
        await f.request(
          app + acceptPath + "/review",
          post(
            { flow: await hash(review.split("=")[1]) },
            token + "; " + review,
          ),
        )
      ).status,
    ).toBe(410);
    expect(
      f.db.raw
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(ids.personal)?.email,
    ).toBe("personal@example.test");
    expect(
      f.db.raw
        .prepare("SELECT 1 FROM sessions WHERE digest=?")
        .get(await hash(personal.split("=")[1])),
    ).toBeTruthy();
  });
  it("does not merge an existing account with the Budget owner", async () => {
    const f = host();
    const { personal, ids } = await pair(f);
    expect(
      (
        await f.request(
          app + emailPath,
          post({ email: "owner@example.test", own: "1" }, personal),
        )
      ).status,
    ).toBe(303);
    f.setAddress("owner@example.test");
    f.setAuthId("new-id");
    expect((await proofNew(f, f.messages[1].url)).callback.status).toBe(409);
    expect(
      f.db.raw
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(ids.personal)?.email,
    ).toBe("personal@example.test");
  });
  it("rejects expired replacement tokens and keeps the prior login", async () => {
    const f = host();
    const { personal, ids } = await pair(f);
    expect(
      (
        await f.request(
          app + emailPath,
          post({ email: "new@example.test", own: "1" }, personal),
        )
      ).status,
    ).toBe(303);
    f.db.raw
      .prepare("UPDATE suite_budget_email_changes SET expires=?")
      .run(now() - 1);
    expect((await f.request(f.messages[1].url)).status).toBe(410);
    expect(
      f.db.raw
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(ids.personal)?.email,
    ).toBe("personal@example.test");
  });
  it("accepts a new provider-verified address for the same stable subject without replacing the identity", async () => {
    const f = host();
    const { personal, ids } = await pair(f);
    const previous = f.db.raw
      .prepare("SELECT subject FROM customers WHERE id=?")
      .get(ids.personal)?.subject;
    expect(
      (
        await f.request(
          app + emailPath,
          post({ email: "new@example.test", own: "1" }, personal),
        )
      ).status,
    ).toBe(303);
    f.setAddress("new@example.test");
    const { callback, token } = await proofNew(f, f.messages[1].url);
    expect(callback.status).toBe(303);
    const review = cookie(callback, "budget_email_review");
    expect(
      (
        await f.request(
          app + acceptPath + "/review",
          post(
            { flow: await hash(review.split("=")[1]) },
            token + "; " + review,
          ),
        )
      ).status,
    ).toBe(303);
    expect(
      f.db.raw
        .prepare("SELECT subject FROM customers WHERE id=?")
        .get(ids.personal)?.subject,
    ).toBe(previous);
    expect(
      f.db.raw
        .prepare("SELECT count(*) n FROM retired_budget_login_subjects")
        .get()?.n,
    ).toBe(0);
  });
  it("requires a configured local second factor for current-owner reauthentication", async () => {
    const f = host();
    const { work, ids } = await pair(f);
    f.db.raw
      .prepare("INSERT INTO login_totp VALUES(?,?,?)")
      .run(ids.personal, "synthetic-secret-not-used", 0);
    const reauth = await f.request(app + emailPath + "/reauth", {
      headers: { Cookie: work },
    });
    const state = new URL(reauth.headers.get("Location")!).searchParams.get(
      "state",
    );
    const callback = await f.request(
      app + "/cloud/callback?code=personal&state=" + state,
      { headers: { Cookie: work + "; " + cookie(reauth, "login") } },
    );
    expect(callback.headers.get("Location")).toBe("/cloud/security/verify");
    expect(cookie(callback, "budget_portal")).toBe(
      "__Host-phooey_budget_portal=",
    );
    expect(
      (
        await f.request(
          app + emailPath,
          post(
            { email: "new@example.test", own: "1" },
            work + "; " + cookie(callback, "pending"),
          ),
        )
      ).status,
    ).toBe(403);
  });
});
