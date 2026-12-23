import { expect, it, describe } from "vitest";
import { fixture, app } from "./fixtures/hosted";
import { hash, now } from "../src/server/util";
import { writeFileSync } from "node:fs";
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
  f.env.SEPARATE_SIGNINS = "true";
  f.env.BUDGET_INVITES = "true";
  f.env.BUDGET_ORIGIN = "https://budget.example.test";
  f.env.MELODY_CLIENT = "test";
  const messages: any[] = [];
  let address = "personal@example.test",
    verified = true,
    provider: null | "Google" | "Apple" = null;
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
          authId: personal ? "personal-id" : "work-id",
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
  async function signup(preview = false) {
    const initial = await f.request(app + "/cloud/signup");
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
    expect(html).toContain(
      'name="budgetSeparate" id="budget-separate">Use a different login for Budget',
    );
    expect(html).not.toContain("Choose your sign-ins");
    if (process.env.PHOOEY_INVITE_PREVIEW_DIR)
      writeFileSync(
        process.env.PHOOEY_INVITE_PREVIEW_DIR + "/signup.html",
        html,
      );
    const confirm = async (extra: Record<string, string> = {}) =>
      f.request(
        app + "/cloud/signup/profile",
        post({ displayName: "Work", flow, ...extra }, proof),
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
    signup,
    invited,
    open,
    setAddress: (v: string) => (address = v),
    setVerified: (v: boolean) => (verified = v),
    setProvider: (v: "Google" | "Apple") => (provider = v),
  };
}
describe("optional signup invitation", () => {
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
