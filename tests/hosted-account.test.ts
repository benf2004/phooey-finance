import { expect, it } from "vitest";
import { completeSignIn, issueSession } from "../apps/account/src/control";
import { app, gatewayFixture, market, slot, sqlite } from "./fixtures/hosted";

const email = "owner@example.test";
const newEmail = "new@example.test";
const authId = "9234e1ef-6b01-4c38-a16a-702ab58c34d2";
const prefix = "melody:" + app + "|";
const socialSubject = "https://accounts.google.com|example";
const password = "New-Password-1";
const account = "/cloud/account";
const credentials = account + "/credentials";
const resetPath = "/identity/v1/reset-password";
const resetHeader = "X-Finance-Reset-Auth-Id";

async function setup(subject = prefix + authId) {
  const { request, db, env } = gatewayFixture(subject);
  const ledger = sqlite("apps/finance/migrations");
  env.DB = ledger as unknown as D1Database;
  // Stub only the private identity service. Sessions, challenges, migrations,
  // and requests through the portal and the workspace use the real handlers.
  const messages: { purpose: string; email: string; code: string }[] = [];
  const writes: Record<string, string>[] = [];
  let loginEmail = email;
  env.MELODY = {
    async fetch(req: Request) {
      if (
        req.url !== "https://finance-internal.invalid/account" ||
        req.method !== "POST" ||
        req.headers.has("Cookie") ||
        req.headers.has("Authorization")
      )
        return new Response(null, { status: 403 });
      const body = (await req.json()) as Record<string, string>;
      if (body.action === "send") {
        const code = String(123450 + messages.length);
        messages.push({ email: body.email, purpose: body.purpose, code });
        return Response.json({ code });
      }
      if (body.action !== "lookup") {
        if (body.password === "Existing-Password-1")
          return Response.json({ error: "same" }, { status: 400 });
        if (body.newEmail === "taken@example.test")
          return Response.json({ error: "taken" }, { status: 409 });
        writes.push(body);
        loginEmail = body.newEmail || body.email;
      }
      return Response.json({ authId: body.authId, email: loginEmail });
    },
  } as Fetcher;

  const session = async () =>
    (await issueSession(env, "owner", app)).split(";")[0];
  const cookie = await session();
  const get = (path: string, Cookie = cookie) =>
    request(app + path, { headers: { Cookie } });
  const post = (path: string, body: object, headers = {}) =>
    request(app + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: app,
        Cookie: cookie,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const change = (body: object, Cookie = cookie) =>
    post(credentials, body, { Cookie });
  const verify = (ticket: string, code: string, Cookie = cookie) =>
    change({ action: "verify", ticket, code }, Cookie);
  const owner = () =>
    db.raw.prepare("SELECT * FROM customers WHERE id='owner'").get()!;
  return {
    env,
    db,
    request,
    ledger,
    get,
    post,
    session,
    cookie,
    change,
    verify,
    owner,
    messages,
    writes,
  };
}

async function step(request: Promise<Response>, step: string, email: string) {
  const res = await request;
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  const body = (await res.json()) as { ticket: string };
  expect(body).toEqual({
    step,
    email,
    ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
  });
  return body.ticket;
}

function sessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-phooey_session="))!
    .split(";")[0];
}

it("requires an authenticated same-origin POST for each account change", async () => {
  const f = await setup();
  for (const [path, input] of [
    [account + "/name", { displayName: "New name" }],
    [account + "/backup-email", { value: "other@example.test" }],
    [account + "/backup-phone", { value: "415-555-0100" }],
    [credentials, { action: "password" }],
    ["/api/settings/profile", { displayName: "New name" }],
  ] as const) {
    expect((await f.post(path, input, { Cookie: "" })).status).toBe(401);
    expect((await f.post(path, input, { Origin: market })).status).toBe(403);
  }
  expect((await f.get(credentials)).status).toBe(405);
  expect(f.owner()).toMatchObject({
    display_name: "",
    backup_email: null,
    backup_phone: null,
  });
  expect(f.messages).toEqual([]);
});

it("imports the previous workspace name once, escapes it, and keeps both settings screens in sync", async () => {
  const f = await setup();
  f.db.raw.exec("UPDATE customers SET display_name=NULL");
  f.ledger.raw
    .prepare("INSERT INTO settings(key,value) VALUES('preferences',?)")
    .run(
      JSON.stringify({
        displayName: "Before migration",
        transactionAppearance: { showNegativeSign: false },
      }),
    );
  expect(await (await f.get(account)).text()).toContain("Before migration");
  expect(f.owner().display_name).toBe("Before migration");

  const name = '<Taylor & "Jo">';
  const saved = await f.post(account + "/name", {
    displayName: "  " + name + "  ",
  });
  expect(await saved.json()).toEqual({ saved: "name" });
  const html = await (await f.get(account)).text();
  expect(html).not.toContain(name);
  expect(html).toContain('data-name="&lt;Taylor &amp; &quot;Jo&quot;&gt;"');
  expect(await (await f.get("/api/session")).json()).toMatchObject({
    displayName: name,
    transactionAppearance: { showNegativeSign: false },
  });
  for (const displayName of ["Edited in Finance", ""]) {
    const updated = await f.post("/api/settings/profile", { displayName });
    expect(await updated.json()).toEqual({ displayName });
    expect(await (await f.get(account)).text()).toContain(
      `data-name="${displayName}"`,
    );
    expect(await (await f.get("/api/session")).json()).toMatchObject({
      displayName,
    });
  }
});

it("saves and removes unverified contacts without sending codes or changing the login", async () => {
  const f = await setup();
  const backup = account + "/backup-";
  expect(
    (await f.post(backup + "email", { value: "  Backup@Example.test " }))
      .status,
  ).toBe(200);
  expect(
    (await f.post(backup + "phone", { value: " +1 (415) 555-0100 " })).status,
  ).toBe(200);
  expect(f.owner()).toMatchObject({
    email,
    backup_email: "backup@example.test",
    backup_phone: "+1 (415) 555-0100",
    security_version: 0,
  });
  const html = await (await f.get(account)).text();
  expect(html).toContain("backup@example.test");
  expect(html).toContain("+1 (415) 555-0100");
  expect(html.match(/Unverified/g)).toHaveLength(2);
  expect(html).not.toContain("Optional and unverified");
  for (const [field, value] of [
    ["email", "invalid"],
    ["email", email.toUpperCase()],
    ["phone", "call 4155550100"],
    ["phone", "1234"],
  ])
    expect((await f.post(backup + field, { value })).status).toBe(400);
  for (const displayName of ["a\nb", "x".repeat(81)])
    expect((await f.post(account + "/name", { displayName })).status).toBe(400);
  expect(
    (await f.change({ action: "email", email: "backup@example.test" })).status,
  ).toBe(400);
  for (const field of ["email", "phone"])
    expect((await f.post(backup + field, { value: "" })).status).toBe(200);
  expect(f.owner()).toMatchObject({
    email,
    backup_email: null,
    backup_phone: null,
    security_version: 0,
  });
  expect(f.messages).toEqual([]);
  expect(f.writes).toEqual([]);
});

it("binds codes to the requesting browser and invalidates superseded and expired tickets", async () => {
  const f = await setup();
  const first = await step(f.change({ action: "password" }), "current", email);
  const code = f.messages[0].code;
  expect((await f.verify(first, code, await f.session())).status).toBe(410);
  const retry = await step(
    f.change({ action: "resend", ticket: first }),
    "current",
    email,
  );
  expect(retry).not.toBe(first);
  expect((await f.verify(first, code)).status).toBe(410);
  expect((await f.verify(retry, code)).status).toBe(400);
  f.db.raw.exec("UPDATE challenges SET expires=0");
  expect((await f.verify(retry, f.messages[1].code)).status).toBe(410);
  expect(f.writes).toEqual([]);
});

it("accepts only one password update when the same verified ticket is submitted twice", async () => {
  const f = await setup();
  const current = await step(
    f.change({ action: "password" }),
    "current",
    email,
  );
  const ticket = await step(
    f.verify(current, f.messages[0].code),
    "password",
    email,
  );
  const save = () => f.change({ action: "save", ticket, password });
  const responses = await Promise.all([save(), save()]);
  expect(responses.map((res) => res.status).sort()).toEqual([200, 410]);
  expect(f.writes).toHaveLength(1);
  expect(f.owner().security_version).toBe(1);
});

it("verifies both inboxes before changing the email and replaces all previous sessions", async () => {
  const f = await setup();
  const otherBrowser = await f.session();
  const current = await step(
    f.change({ action: "email", email: " New@Example.test " }),
    "current",
    email,
  );
  expect(f.messages).toEqual([
    { email, purpose: "current", code: expect.any(String) },
  ]);
  expect((await f.verify(current, "000000")).status).toBe(400);
  const next = await step(
    f.verify(current, f.messages[0].code),
    "new",
    newEmail,
  );
  expect((await f.verify(current, f.messages[0].code)).status).toBe(410);
  expect(f.messages[1]).toMatchObject({ email: newEmail, purpose: "new" });
  expect((await f.verify(next, f.messages[0].code)).status).toBe(400);
  expect(f.owner().email).toBe(email);
  expect(f.writes).toEqual([]);

  const saved = await f.verify(next, f.messages[1].code);
  expect(await saved.json()).toEqual({ saved: "email" });
  expect(f.writes).toEqual([{ action: "email", authId, email, newEmail }]);
  expect(f.owner()).toMatchObject({ email: newEmail, security_version: 1 });
  const fresh = sessionCookie(saved);
  expect(fresh).not.toBe(f.cookie);
  expect((await f.get("/api/session")).status).toBe(401);
  expect((await f.get("/api/session", otherBrowser)).status).toBe(401);
  expect(await (await f.get("/api/session", fresh)).json()).toMatchObject({
    username: newEmail,
  });
  expect((await f.verify(next, f.messages[1].code, fresh)).status).toBe(410);
  expect(f.writes).toHaveLength(1);
});

it("does not change the account or sign the user out if the new address is already taken", async () => {
  const f = await setup();
  const taken = "taken@example.test";
  const current = await step(
    f.change({ action: "email", email: taken }),
    "current",
    email,
  );
  const next = await step(f.verify(current, f.messages[0].code), "new", taken);
  const res = await f.verify(next, f.messages[1].code);
  expect(res.status).toBe(409);
  expect(f.owner()).toMatchObject({ email, security_version: 0 });
  expect((await f.get(account)).status).toBe(200);
});

it("requires a verified code before accepting a new password and rotates the browser session", async () => {
  const f = await setup();
  const ticket = await step(f.change({ action: "password" }), "current", email);
  expect(f.messages[0]).toMatchObject({ email, purpose: "password" });
  expect((await f.change({ action: "save", ticket, password })).status).toBe(
    403,
  );
  const verified = await step(
    f.verify(ticket, f.messages[0].code),
    "password",
    email,
  );
  expect((await f.verify(ticket, f.messages[0].code)).status).toBe(410);
  for (const invalid of ["weak", "New-1" + "é".repeat(35)])
    expect(
      (await f.change({ action: "save", ticket: verified, password: invalid }))
        .status,
    ).toBe(400);
  const same = await f.change({
    action: "save",
    ticket: verified,
    password: "Existing-Password-1",
  });
  expect(same.status).toBe(400);
  const retry = ((await same.json()) as { ticket: string }).ticket;
  expect(retry).not.toBe(verified);
  expect(
    (await f.change({ action: "save", ticket: verified, password })).status,
  ).toBe(410);
  expect(f.writes).toEqual([]);
  const saved = await f.change({ action: "save", ticket: retry, password });
  expect(await saved.json()).toEqual({ saved: "password" });
  expect(f.messages).toHaveLength(1);
  expect(f.writes).toEqual([{ action: "password", authId, email, password }]);
  expect(f.owner()).toMatchObject({ email, security_version: 1 });
  expect((await f.get("/api/session")).status).toBe(401);
  expect((await f.get("/api/session", sessionCookie(saved))).status).toBe(200);
});

it("releases a reserved login when a social account's first password is rejected", async () => {
  const f = await setup(socialSubject);
  const current = await step(f.change({ action: "password" }), "current", email);
  const ticket = await step(
    f.verify(current, f.messages[0].code),
    "password",
    email,
  );
  const failed = await f.change({
    action: "save",
    ticket,
    password: "Existing-Password-1",
  });
  expect(failed.status).toBe(400);
  expect(
    f.db.raw.prepare("SELECT subject FROM login_identities").all(),
  ).toEqual([{ subject: socialSubject }]);
  const retry = ((await failed.json()) as { ticket: string }).ticket;
  const result = await f.change({ action: "save", ticket: retry, password });
  expect(result.status).toBe(200);
  expect(f.writes).toEqual([
    { action: "create", authId: expect.any(String), email, password },
  ]);
  expect(f.owner().subject).toBe(socialSubject);
});

it("adds a verified password login to the original social account without creating a second customer", async () => {
  const f = await setup(socialSubject);
  expect(await (await f.get(account)).text()).toContain("Set password");
  const current = await step(
    f.change({ action: "email", email: newEmail }),
    "current",
    email,
  );
  const next = await step(
    f.verify(current, f.messages[0].code),
    "new",
    newEmail,
  );
  const verified = await step(
    f.verify(next, f.messages[1].code),
    "password",
    newEmail,
  );
  expect(f.writes).toEqual([]);
  expect(f.owner().email).toBe(email);
  const saved = await f.change({ action: "save", ticket: verified, password });
  expect(await saved.json()).toEqual({ saved: "email" });
  expect(f.writes).toEqual([
    { action: "create", authId: expect.any(String), email: newEmail, password },
  ]);
  const linked = prefix + f.writes[0].authId;
  for (const [subject, address] of [
    [socialSubject, email],
    [linked, newEmail],
  ]) {
    const signedIn = await completeSignIn(f.env, subject, address);
    const html = await (await f.get(account, sessionCookie(signedIn))).text();
    expect(html).toContain("Change password");
    expect(html).toContain(newEmail);
    expect(f.owner()).toMatchObject({
      subject: socialSubject,
      email: newEmail,
    });
  }
  expect(
    f.db.raw.prepare("SELECT COUNT(*) AS total FROM customers").get()?.total,
  ).toBe(1);
});

it.each(["primary", "linked"])(
  "revokes the %s password identity's sessions after reset, leaving a same-email social account signed in",
  async (kind) => {
    const f = await setup(kind === "primary" ? prefix + authId : socialSubject);
    if (kind === "linked") {
      f.db.raw
        .prepare(
          "INSERT INTO login_identities(subject,customer) VALUES(?,'owner')",
        )
        .run(prefix + authId);
    }
    f.db.raw
      .prepare(
        "INSERT INTO customers(id,subject,email) VALUES('other','https://appleid.apple.com|other',?)",
      )
      .run(email);
    const socialCookie = await issueSession(f.env, "other", app);
    await issueSession(f.env, "owner", slot, "dashboard");
    await step(f.change({ action: "password" }), "current", email);
    f.env.MELODY = {
      async fetch(req: Request) {
        if (req.url !== app + resetPath || req.method !== "POST")
          return new Response(null, { status: 404 });
        return Response.json(
          { success: true },
          { headers: { [resetHeader]: authId } },
        );
      },
    } as Fetcher;
    const result = await f.post(
      resetPath,
      { email, code: "012345", password },
      { Cookie: "" },
    );
    expect(result.status).toBe(200);
    expect(result.headers.has(resetHeader)).toBe(false);
    expect(await result.json()).toEqual({ success: true });
    expect((await f.get("/api/session")).status).toBe(401);
    expect(
      f.db.raw.prepare("SELECT 1 FROM sessions WHERE customer='owner'").get(),
    ).toBeUndefined();
    expect(
      f.db.raw
        .prepare(
          "SELECT 1 FROM challenges WHERE json_extract(payload,'$.customer')='owner'",
        )
        .get(),
    ).toBeUndefined();
    expect((await f.get(account, socialCookie.split(";")[0])).status).toBe(200);
  },
);

it.each([
  ["POST", resetPath, 400, authId],
  ["POST", "/identity/v1/verify-reset-password-code", 200, authId],
  ["GET", resetPath, 200, authId],
  ["POST", resetPath, 200, ""],
] as const)(
  "keeps sessions on %s %s (%i) unless Melody confirms a completed reset",
  async (method, path, status, confirmedId) => {
    const f = await setup();
    f.env.MELODY = {
      async fetch(req: Request) {
        expect(req.headers.has(resetHeader)).toBe(false);
        return Response.json(
          { success: status === 200 },
          {
            status,
            headers: confirmedId ? { [resetHeader]: confirmedId } : {},
          },
        );
      },
    } as Fetcher;
    const result = await f.request(app + path, {
      method,
      headers: { Origin: app, [resetHeader]: authId },
    });
    expect(result.status).toBe(status);
    expect(result.headers.has(resetHeader)).toBe(false);
    expect((await f.get("/api/session")).status).toBe(200);
    expect(f.owner().security_version).toBe(0);
  },
);
