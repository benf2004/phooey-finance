import { expect, it } from "vitest";
import { customer, startIdentity } from "../apps/account/src/control";
import { app, fixture, market } from "./fixtures/hosted";

const email = "new@example.test";
const names = { displayName: "Renée", businessName: "Studio & Co." };
const profileUrl = app + "/cloud/signup/profile";

function cookie(res: Response, name = "login") {
  return (
    res.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-phooey_" + name + "="))
      ?.split(";")[0] ?? ""
  );
}

async function signupProxy(path = "/cloud/signup", link = false) {
  const { env, db, request } = fixture();
  const sent: Request[] = [];
  let status = 200;
  env.MELODY_CLIENT = "phooey-finance";
  env.MELODY = {
    async fetch(req: Request) {
      if (req.url.endsWith("/token"))
        return Response.json({ access_token: "verified" });
      if (req.url.endsWith("/userinfo"))
        return Response.json({
          authId: "new-user",
          email,
          emailVerified: true,
          socialAccountType: null,
          socialAccountId: null,
          attributes: names,
        });
      sent.push(req);
      return Response.json({ code: "test" }, { status });
    },
  } as Fetcher;
  const login = link
    ? await startIdentity(env, new Request(app + path), "owner", "google")
    : await request(app + path);
  const query = new URL(login.headers.get("location")!).searchParams;
  const headers = {
    Cookie: cookie(login),
    Origin: app,
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: "secret",
  };
  const post = (fields: object, extraHeaders = {}) =>
    request(app + "/identity/v1/authorize-account", {
      method: "POST",
      headers: { ...headers, ...extraHeaders },
      body: JSON.stringify({
        clientId: query.get("client_id"),
        redirectUri: query.get("redirect_uri"),
        state: query.get("state"),
        codeChallenge: query.get("code_challenge"),
        codeChallengeMethod: query.get("code_challenge_method"),
        responseType: query.get("response_type"),
        scope: query.get("scope"),
        email,
        ...fields,
      }),
    });
  const callback = () =>
    request(app + "/cloud/callback?code=test&state=" + query.get("state"), {
      headers: { Cookie: cookie(login) },
    });
  return {
    sent,
    request,
    post,
    callback,
    sql: db.raw,
    respondWith: (code: number) => {
      status = code;
    },
  };
}

const send = { action: "send" };
const verify = {
  action: "verify",
  challenge: "challenge",
  mfaCode: "012345",
};
const confirm = {
  ...names,
  ticket: "verified",
  password: "Password1!",
};

const setupUrl = (destination: string) =>
  app + "/cloud/security/setup?next=" + encodeURIComponent(destination);

it("keeps only the two-factor preference after a successful signup confirmation", async () => {
  const f = await signupProxy("/cloud/signup?next=/invoicer/");
  const state = () =>
    JSON.parse(
      String(
        f.sql
          .prepare("SELECT payload FROM challenges WHERE audience='melody'")
          .get()?.payload,
      ),
    );
  const initial = state();
  expect((await f.post({ ...send, setupMfa: true })).status).toBe(200);
  expect(state()).toEqual(initial);
  f.respondWith(403);
  expect((await f.post({ ...confirm, setupMfa: true })).status).toBe(403);
  expect(state()).toEqual(initial);
  f.respondWith(200);
  expect(
    (
      await f.post({
        ...confirm,
        setupMfa: true,
        destination: "https://other.test",
      })
    ).status,
  ).toBe(200);
  expect(state()).toEqual({ ...initial, setupMfa: true });
  expect(await f.sent.at(-1)!.json()).not.toHaveProperty("setupMfa");
  const done = await f.callback();
  expect(cookie(done, "session")).not.toBe("");
  expect(done.headers.get("location")).toBe(setupUrl("/invoicer/"));
  expect((await f.callback()).status).toBe(400);
});

it.each([undefined, false, "true"])(
  "keeps the original destination without an explicit signup opt-in (%j)",
  async (setupMfa) => {
    const f = await signupProxy("/cloud/signup?next=/invoicer/");
    expect((await f.post({ ...confirm, setupMfa })).status).toBe(200);
    expect((await f.callback()).headers.get("location")).toBe(
      app + "/invoicer/",
    );
  },
);

it("uses a safe return destination for opt-in when the original destination is external", async () => {
  const f = await signupProxy("/cloud/signup?next=https://other.test/");
  await f.post({ ...confirm, setupMfa: true });
  expect((await f.callback()).headers.get("location")).toBe(
    setupUrl("/cloud/open"),
  );
});

it.each([false, true])(
  "preserves a concurrent existing login and its second factor policy (enrolled %j)",
  async (enrolled) => {
    const f = await signupProxy("/cloud/signup?next=/invoicer/");
    await f.post({ ...confirm, setupMfa: true });
    f.sql
      .prepare(
        "INSERT INTO login_identities(subject,customer) VALUES(?,'owner')",
      )
      .run("melody:" + app + "|new-user");
    if (enrolled)
      f.sql.exec("INSERT INTO login_totp VALUES('owner','encrypted',-1)");
    const result = await f.callback();
    expect(result.headers.get("location")).toBe(
      enrolled ? "/cloud/security/verify" : app + "/invoicer/",
    );
    if (enrolled) {
      expect(cookie(result, "pending")).not.toBe("");
      expect(
        f.sql
          .prepare(
            "SELECT json_extract(payload,'$.destination') AS destination FROM challenges WHERE audience='second'",
          )
          .get()?.destination,
      ).toBe("/invoicer/");
    }
  },
);

it.each(["/cloud/signup", "/cloud/start"])(
  "forwards all signup requests from %s without consuming the browser login",
  async (path) => {
    const f = await signupProxy(path);
    for (const fields of [send, verify, confirm]) {
      expect((await f.post(fields)).status).toBe(200);
      const req = f.sent.at(-1)!;
      expect(req.headers.has("Cookie")).toBe(false);
      expect(req.headers.has("Authorization")).toBe(false);
      expect(await req.json()).toMatchObject({ email, ...fields });
    }
    expect(f.sent).toHaveLength(3);
    const pending = f.sql
      .prepare("SELECT payload FROM challenges WHERE audience='melody'")
      .all();
    expect(pending).toHaveLength(1);
    expect(JSON.stringify(pending)).not.toContain(email);
    expect(JSON.stringify(pending)).not.toContain(confirm.password);
  },
);

it.each([send, verify, confirm])(
  "blocks signup outside the live browser flow (%#)",
  async (fields) => {
    const f = await signupProxy();
    const newer = await f.request(app + "/cloud/start");
    for (const response of [
      await f.post(fields, { Cookie: "" }),
      await f.post(fields, { Cookie: cookie(newer) }),
      await f.post({ ...fields, state: "other" }),
      await f.post({ ...fields, clientId: "other" }),
      await f.post({ ...fields, redirectUri: market + "/cloud/callback" }),
      await f.post({ ...fields, codeChallenge: "other" }),
      await f.post({ ...fields, codeChallengeMethod: "plain" }),
    ]) {
      expect(response.status).toBe(410);
      expect(response.headers.get("Content-Type")).toContain(
        "application/json",
      );
    }
    expect((await f.post(fields, { Origin: market })).status).toBe(403);
    const invalid = await f.post({ ...fields, email: "a..b@example.test" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain("isEmail");
    f.sql.exec("UPDATE challenges SET expires=0");
    expect((await f.post(fields)).status).toBe(410);
    expect(f.sent).toHaveLength(0);
  },
);

it("rejects link, unrelated and consumed challenges before contacting Melody", async () => {
  const link = await signupProxy("/cloud/start", true);
  expect((await link.post(send)).status).toBe(410);
  expect(link.sent).toHaveLength(0);
  const f = await signupProxy();
  f.sql.exec("UPDATE challenges SET audience='signup'");
  expect((await f.post(confirm)).status).toBe(410);
  f.sql.exec("DELETE FROM challenges");
  expect((await f.post(confirm)).status).toBe(410);
  expect(f.sent).toHaveLength(0);
});

it("preserves the request body for other identity routes", async () => {
  const f = await signupProxy();
  const res = await f.request(app + "/identity/v1/authorize-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  expect(await f.sent[0].json()).toEqual({ email });
});

function setup() {
  const { db, env, request } = fixture();
  const sql = db.raw;
  const account = () =>
    sql
      .prepare("SELECT * FROM customers WHERE email=? COLLATE NOCASE")
      .get(email);
  env.MELODY_CLIENT = "phooey-finance";
  const start = async (
    attributes?: object,
    provider: "Google" | "Apple" | null = null,
    verified = true,
  ) => {
    env.MELODY = {
      async fetch(req: Request) {
        return Response.json(
          req.url.endsWith("/token")
            ? { access_token: "verified" }
            : {
                authId: "new-user",
                email,
                emailVerified: verified,
                socialAccountType: provider,
                socialAccountId: provider && "provider-id",
                attributes,
              },
        );
      },
    } as Fetcher;
    const login = await request(app + "/cloud/signup?next=/invoicer/");
    const state = new URL(login.headers.get("location")!).searchParams.get(
      "state",
    );
    return request(app + "/cloud/callback?state=" + state + "&code=test", {
      headers: { Cookie: cookie(login) },
    });
  };
  const form = async (pending: Response) => {
    expect(pending.headers.get("location")).toBe("/cloud/signup/profile");
    expect(cookie(pending, "session")).toBe("");
    const Cookie = cookie(pending);
    const res = await request(profileUrl, { headers: { Cookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    const flow = /name="flow" value="([^"]+)"/.exec(html)![1];
    const submit = (data: Record<string, string>, Origin = app) =>
      request(profileUrl, {
        method: "POST",
        headers: { Cookie, Origin, Accept: "text/html" },
        body: new URLSearchParams({ flow, ...data }),
      });
    return { html, flow, submit };
  };
  return { env, sql, request, account, start, form };
}

it("seeds both names only at verified account creation and respects later edits", async () => {
  const f = setup();
  expect((await f.start(names, null, false)).status).toBe(403);
  expect(f.account()).toBeUndefined();
  const first = await f.start({
    displayName: "  Renée ",
    businessName: " Studio & Co. ",
  });
  expect(first.headers.get("location")).toBe(app + "/invoicer/");
  const session = await customer(
    f.env,
    new Request(app, {
      headers: { Cookie: cookie(first, "session") },
    }),
  );
  expect(session).toMatchObject({
    display_name: names.displayName,
    business_name: names.businessName,
  });
  f.sql
    .prepare(
      "UPDATE customers SET display_name='', business_name='Updated' WHERE email=?",
    )
    .run(email);
  for (const attrs of [names, undefined]) {
    expect((await f.start(attrs)).headers.get("location")).toBe(
      app + "/invoicer/",
    );
    expect(f.account()).toMatchObject({
      display_name: "",
      business_name: "Updated",
    });
  }
});

it.each([undefined, "", "   ", null])(
  "accepts a verified email signup without a business name (%j) and skips the profile prompt",
  async (businessName) => {
    const f = setup();
    const done = await f.start({ displayName: " Renée ", businessName });
    expect(done.headers.get("location")).toBe(app + "/invoicer/");
    expect(f.account()).toMatchObject({
      display_name: "Renée",
      business_name: null,
    });
  },
);

it.each(["Google", "Apple"] as const)(
  "lets a new %s user finish with just their name",
  async (provider) => {
    const f = setup();
    const { html, submit } = await f.form(await f.start(undefined, provider));
    expect(html).toContain("<label>Business name<input");
    expect(html).not.toContain("Business name (optional)");
    expect(html).toContain(
      'Your name <span class="signup-required" aria-hidden="true">*</span>',
    );
    expect(html).not.toMatch(/name="businessName"[^>]*required/);
    expect(html).toMatch(/name="displayName"[^>]*required/);
    expect((await submit({})).status).toBe(400);
    expect((await submit({ displayName: "   " })).status).toBe(400);
    const done = await submit(
      provider === "Apple"
        ? { displayName: " Renée ", businessName: "  " }
        : { displayName: " Renée " },
    );
    expect(done.headers.get("location")).toBe(app + "/invoicer/");
    expect(f.account()).toMatchObject({
      display_name: "Renée",
      business_name: null,
    });
  },
);

it("uses both names when a previously reserved customer claims an invitation", async () => {
  const f = setup();
  f.sql
    .prepare(
      "INSERT INTO customers(id,subject,email,pending_free) VALUES('invited','free-invite:invited',?,1)",
    )
    .run(email.toUpperCase());
  const { submit } = await f.form(await f.start(undefined, "Google"));
  expect(f.account()).toMatchObject({ pending_free: 1, business_name: null });
  const claim = await submit({ ...names, setupMfa: "on" });
  expect(claim.status).toBe(303);
  expect(claim.headers.get("location")).toBe(setupUrl("/invoicer/"));
  expect(f.account()).toMatchObject({
    id: "invited",
    pending_free: 0,
    display_name: names.displayName,
    business_name: names.businessName,
  });
});

it("retains an optional two-factor choice across social profile validation errors", async () => {
  const f = setup();
  const { html, submit } = await f.form(await f.start(undefined, "Apple"));
  expect(html).toContain(
    '<input type="checkbox" name="setupMfa"><span>Set up two-factor authentication next</span>',
  );
  const retry = await submit({ setupMfa: "on" });
  expect(retry.status).toBe(400);
  expect(await retry.text()).toContain('name="setupMfa" checked');
  const done = await submit({
    displayName: "Renée",
    setupMfa: "on",
    next: "https://other.test/",
  });
  expect(cookie(done, "session")).not.toBe("");
  expect(done.headers.get("location")).toBe(setupUrl("/invoicer/"));
});

it("creates nothing before a valid profile and binds the form to the verified social identity", async () => {
  const f = setup();
  const { html, submit } = await f.form(await f.start(undefined, "Apple"));
  expect(html).toContain(email);
  expect(html).toContain('autocomplete="name"');
  expect(html).toContain('autocomplete="organization"');
  expect(html).not.toContain("provider-id");
  expect((await f.request(profileUrl)).status).toBe(410);
  expect((await submit(names, market)).status).toBe(403);
  for (const field of ["displayName", "businessName"]) {
    for (const value of [
      "before\nafter",
      "x".repeat(field === "displayName" ? 81 : 161),
    ]) {
      const error = await submit({ ...names, [field]: value });
      expect(error.status).toBe(400);
      expect(await error.text()).toContain('role="alert"');
    }
  }
  expect(f.account()).toBeUndefined();
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toHaveLength(0);
  expect(f.sql.prepare("SELECT * FROM milestones").all()).toHaveLength(0);
  const done = await submit({
    displayName: " Renée ",
    businessName: " Studio & Co. ",
    subject: "forged",
    email: "owner@example.test",
    destination: "https://other.test/",
  });
  expect(done.headers.get("location")).toBe(app + "/invoicer/");
  expect(f.account()).toMatchObject({
    subject: "https://appleid.apple.com|provider-id",
    display_name: names.displayName,
    business_name: names.businessName,
  });
  expect((await submit(names)).status).toBe(410);
  expect((await f.start(undefined, "Apple")).headers.get("location")).toBe(
    app + "/invoicer/",
  );
});

it("rejects invalid provider attributes, stale forms and expired challenges", async () => {
  const f = setup();
  const previous = await f.form(await f.start({ ...names, displayName: " " }));
  const next = await f.form(
    await f.start({ ...names, businessName: "new\u0000name" }),
  );
  expect((await next.submit({ ...names, flow: previous.flow })).status).toBe(
    410,
  );
  f.sql.exec("UPDATE challenges SET expires=0");
  expect((await next.submit(names)).status).toBe(410);
  expect(f.account()).toBeUndefined();
});

it("rechecks whether a provider email is taken after the form was opened", async () => {
  const f = setup();
  const { submit } = await f.form(await f.start(undefined, "Google"));
  f.sql.prepare("UPDATE customers SET email=? WHERE id='owner'").run(email);
  expect((await submit(names)).status).toBe(409);
  expect(f.account()).toMatchObject({
    id: "owner",
    display_name: "",
    business_name: null,
  });
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toHaveLength(0);
});

it("keeps a social-first email private until verification and rejects a forged availability flag", async () => {
  const f = await signupProxy();
  const email = "owner@example.test";
  await f.post({ ...send, email });
  expect(await f.sent[0].json()).not.toHaveProperty("financeExisting");
  for (const action of [verify, confirm]) {
    await f.post({ ...action, email, financeExisting: false });
    expect(await f.sent.at(-1)!.json()).toMatchObject({
      financeExisting: true,
    });
  }
});
