import { expect, it } from "vitest";
import { customer, issueSession } from "../apps/account/src/control";
import { hash } from "../apps/finance/src/server/util";
import { app, fixture, market } from "./fixtures/hosted";

const email = "owner@example.test";
const passwordSubject = "melody:" + app + "|owner";
const providers = {
  google: { name: "Google", issuer: "https://accounts.google.com" },
  apple: { name: "Apple", issuer: "https://appleid.apple.com" },
} as const;
type Provider = keyof typeof providers;
const subject = (provider: Provider) =>
  providers[provider].issuer + "|social-user";
function profile(provider: Provider | null, address = email) {
  return {
    authId: "melody-user",
    email: address,
    emailVerified: true,
    socialAccountType: provider && providers[provider].name,
    socialAccountId: provider && "social-user",
  };
}

function cookie(res: Response, name = "session") {
  const prefix = "__Host-phooey_" + name + "=";
  return (
    res.headers
      .getSetCookie()
      .find((value) => value.startsWith(prefix))
      ?.split(";")[0] || ""
  );
}

function portal(initialSubject = passwordSubject) {
  const { env, db, request } = fixture(initialSubject);
  const sql = db.raw;
  let identity = profile(null);
  env.MELODY_CLIENT = "phooey-finance";
  env.MELODY = {
    async fetch(req: Request) {
      if (req.url === "https://finance-internal.invalid/account")
        return Response.json({ sent: true });
      if (req.url === app + "/oauth2/v1/token")
        return Response.json({ access_token: "verified-token" });
      if (
        req.url === app + "/oauth2/v1/userinfo" &&
        req.headers.get("Authorization") === "Bearer verified-token"
      )
        return Response.json(identity);
      return new Response(null, { status: 404 });
    },
  } as Fetcher;
  const session = async () =>
    (await issueSession(env, "owner", app)).split(";")[0];
  const account = async (Cookie: string) => {
    const res = await request(app + "/cloud/account", { headers: { Cookie } });
    expect(res.status).toBe(200);
    return res.text();
  };
  const signedIn = async (Cookie: string) =>
    (await customer(env, new Request(app, { headers: { Cookie } })))?.id;
  const linked = (id: string) =>
    sql.prepare("SELECT customer FROM login_identities WHERE subject=?").get(id)
      ?.customer;
  const settings = (
    action: "link" | "unlink",
    provider: string,
    Cookie: string,
    Origin = app,
  ) =>
    request(app + "/cloud/security/" + action + "?provider=" + provider, {
      method: "POST",
      headers: { Cookie, Origin, Accept: "text/html" },
      body: new URLSearchParams(),
    });
  const callback = async (
    start: Response,
    user: ReturnType<typeof profile>,
    session = "",
    Accept = "application/json",
  ) => {
    expect(start.status).toBe(303);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe(
      app + "/oauth2/v1/authorize",
    );
    const state = authorize.searchParams.get("state")!;
    const Cookie = [cookie(start, "login"), session].filter(Boolean).join("; ");
    identity = user;
    return request(
      app +
        "/cloud/callback?" +
        new URLSearchParams({ state, code: "authorization-code" }),
      {
        headers: { Cookie, Accept },
      },
    );
  };
  const review = async (candidate: Response, session: string) => {
    const path = app + "/cloud/security/review";
    const headers = {
      Cookie: cookie(candidate, "review") + "; " + session,
      Origin: app,
    };
    const page = await request(path, { headers });
    expect(page.status).toBe(200);
    const html = await page.text();
    const flow = /name="flow" value="([^"]+)"/.exec(html)![1];
    expect(html).toContain("Not now");
    const decide = (decision: string, browser = headers.Cookie) =>
      request(path, {
        method: "POST",
        headers: { ...headers, Cookie: browser },
        body: new URLSearchParams({ flow, decision }),
      });
    return { html, decide };
  };
  const confirm = async (
    start: Response,
    user: ReturnType<typeof profile>,
    session: string,
  ) => {
    const pending = await callback(start, user, session, "text/html");
    expect(pending.headers.get("Location")).toBe("/cloud/security/review");
    expect(cookie(pending)).toBe("");
    const { html, decide } = await review(pending, session);
    expect(html).toContain(user.email);
    return decide("link");
  };
  const signIn = async (user: ReturnType<typeof profile>, accept?: string) =>
    callback(await request(app + "/cloud/start"), user, "", accept);
  const signUp = async (user: ReturnType<typeof profile>) => {
    const start = await signIn(user);
    expect(start.headers.get("location")).toBe("/cloud/signup/profile");
    const headers = { Cookie: cookie(start, "login"), Origin: app };
    const url = app + "/cloud/signup/profile";
    const form = await (await request(url, { headers })).text();
    return request(url, {
      method: "POST",
      headers,
      body: new URLSearchParams({
        flow: /name="flow" value="([^"]+)"/.exec(form)![1],
        displayName: "Alex",
        businessName: "Studio",
      }),
    });
  };
  return {
    env,
    sql,
    request,
    session,
    account,
    signedIn,
    linked,
    settings,
    callback,
    confirm,
    review,
    signIn,
    signUp,
  };
}

function accountRedirect(res: Response) {
  expect(res.status).toBe(303);
  const url = new URL(res.headers.get("location")!, app);
  expect(url.origin + url.pathname).toBe(app + "/cloud/account");
  expect(url.search).not.toBe("");
  expect(url.hash).toBe("#social-accounts");
  expect(cookie(res)).toMatch(/session=.+/);
  return cookie(res);
}

it.each(["google", "apple"] as const)(
  "explains how to link %s on an email collision in both HTML and JSON",
  async (provider) => {
    const f = portal();
    for (const accept of ["text/html", "application/json"]) {
      const res = await f.signIn(
        profile(provider, email.toUpperCase()),
        accept,
      );
      expect(res.status).toBe(409);
      expect(res.headers.get("Content-Type")).toContain(accept);
      let message: string;
      if (accept === "text/html") {
        message = await res.text();
        expect(message).toContain(
          'href="/cloud/start?next=%2Fcloud%2Faccount"',
        );
      } else {
        const body = (await res.json()) as { error: string; code: string };
        expect(body.code).toBe("account_link_required");
        message = body.error;
      }
      expect(message).toMatch(/existing.*account|account.*already/i);
      expect(message).toMatch(/sign in/i);
      expect(message).toMatch(
        new RegExp("link.*" + providers[provider].name, "i"),
      );
      expect(cookie(res)).toBe("");
    }
    expect(f.linked(subject(provider))).toBeUndefined();
    expect(f.linked(passwordSubject)).toBe("owner");
    expect(f.sql.prepare("SELECT count(*) AS n FROM customers").get()?.n).toBe(
      1,
    );
  },
);

it("allows a new email and recognizes a returning social subject even if the provider now reports another customer's email", async () => {
  const f = portal();
  const first = await f.signUp(
    profile("apple", "private@privaterelay.appleid.com"),
  );
  const id = await f.signedIn(cookie(first));
  expect(id).toBeTruthy();
  expect(id).not.toBe("owner");
  expect(f.linked(subject("apple"))).toBe(id);
  const again = await f.signIn(profile("apple", email));
  expect(await f.signedIn(cookie(again))).toBe(id);
  expect(f.linked(passwordSubject)).toBe("owner");
});

it("cannot turn normal sign-in into a link by putting an owner and provider in the query", async () => {
  const f = portal();
  const session = await f.session();
  const start = await f.request(
    app + "/cloud/start?linkCustomer=owner&provider=google&linkProvider=google",
  );
  const result = await f.callback(start, profile("google"), session);
  expect(result.status).toBe(409);
  expect(f.linked(subject("google"))).toBeUndefined();
  expect(await f.signedIn(session)).toBe("owner");
});

it("only lets a verified social identity claim its pending complimentary workspace", async () => {
  const f = portal();
  f.sql.exec(`
    INSERT INTO workspaces(id,origin) VALUES('two','https://two.example.test');
    INSERT INTO customers(id,subject,email,pending_free)
      VALUES('reserved','free-invite:reserved','invite@example.test',1);
    INSERT INTO free_accounts(customer,granted_by) VALUES('reserved','owner');
  `);
  const user = profile("google", "Invite@example.test");
  expect((await f.signIn({ ...user, emailVerified: false })).status).toBe(403);
  expect(f.linked("free-invite:reserved")).toBe("reserved");
  const verified = await f.signUp(user);
  expect(await f.signedIn(cookie(verified))).toBe("reserved");
  expect(f.linked(subject("google"))).toBe("reserved");
  expect(f.linked("free-invite:reserved")).toBeUndefined();
  expect(
    f.sql.prepare("SELECT owner FROM workspaces WHERE id='two'").get()?.owner,
  ).toBe("reserved");
});

it.each(["google", "apple"] as const)(
  "links and unlinks %s on the original account, rotating sessions after each change",
  async (provider) => {
    const f = portal();
    const original = await f.session();
    const name = providers[provider].name;
    const panel = await f.account(original);
    expect(panel).toContain('id="social-accounts"');
    expect(panel).toContain(`aria-label="Link ${name}"`);
    expect(panel).toContain(
      `action="/cloud/security/link?provider=${provider}"`,
    );
    const start = await f.settings("link", provider, original);
    const state = new URL(start.headers.get("location")!).searchParams.get(
      "state",
    )!;
    expect(state.startsWith("link-" + provider + ".")).toBe(true);
    const user = profile(
      provider,
      provider === "apple" ? "private@privaterelay.appleid.com" : email,
    );
    const linked = accountRedirect(await f.confirm(start, user, original));
    expect(await f.signedIn(linked)).toBe("owner");
    expect(await f.signedIn(original)).toBeUndefined();
    expect(f.linked(subject(provider))).toBe("owner");
    expect(f.linked(passwordSubject)).toBe("owner");
    const connected = await f.account(linked);
    const unlinkProvider =
      provider + "&identity=" + (await hash(subject(provider)));
    expect(connected).toContain(`aria-label="Unlink ${name}"`);
    expect(connected).toContain(
      `action="/cloud/security/unlink?provider=${unlinkProvider.replace("&", "&amp;")}"`,
    );
    expect(connected).toContain(user.email);
    expect(connected).not.toContain(subject(provider));
    expect((await f.settings("link", provider, linked)).status).toBe(409);
    expect(
      f.sql.prepare("SELECT email FROM customers WHERE id='owner'").get()
        ?.email,
    ).toBe(email);
    expect((await f.callback(start, user, original)).status).toBe(400);

    const normal = await f.signIn(user);
    expect(normal.headers.get("location")).toBe(app + "/cloud/open");
    expect(await f.signedIn(cookie(normal))).toBe("owner");
    const unlinked = accountRedirect(
      await f.settings("unlink", unlinkProvider, linked),
    );
    expect(await f.signedIn(unlinked)).toBe("owner");
    expect(await f.signedIn(linked)).toBeUndefined();
    expect(await f.signedIn(cookie(normal))).toBeUndefined();
    expect(f.linked(subject(provider))).toBeUndefined();
    expect(f.linked(passwordSubject)).toBe("owner");
    expect(await f.account(unlinked)).toContain(`aria-label="Link ${name}"`);
  },
);

it("uses a linked provider's distinct address to prevent duplicate accounts until it is unlinked", async () => {
  const f = portal();
  const original = await f.session();
  const address = "private@privaterelay.appleid.com";
  const start = await f.settings("link", "apple", original);
  const linked = accountRedirect(
    await f.confirm(start, profile("apple", address), original),
  );
  const newLogin = profile("google", address.toUpperCase());
  expect((await f.signIn(newLogin)).status).toBe(409);
  expect(f.linked(subject("google"))).toBeUndefined();
  const updated = accountRedirect(await f.settings("unlink", "apple", linked));
  expect(await f.account(updated)).not.toContain(address);
  const separate = await f.signUp(newLogin);
  const separateOwner = await f.signedIn(cookie(separate));
  expect(separateOwner).toBeTruthy();
  expect(separateOwner).not.toBe("owner");
  expect(f.linked(passwordSubject)).toBe("owner");
});

it("rechecks for a duplicate provider at the callback before attaching the new login", async () => {
  const f = portal();
  const original = await f.session();
  const start = await f.settings("link", "google", original);
  const first = providers.google.issuer + "|first";
  f.sql
    .prepare("INSERT INTO login_identities(subject,customer) VALUES(?,'owner')")
    .run(first);
  const result = await f.callback(start, profile("google"), original);
  expect(result.status).toBe(409);
  expect(f.linked(first)).toBe("owner");
  expect(f.linked(subject("google"))).toBeUndefined();
  expect(await f.signedIn(original)).toBe("owner");
});

it("requires an exact provider login for historical duplicates and never accepts the password identity", async () => {
  const f = portal();
  const first = subject("google");
  const second = providers.google.issuer + "|second";
  const add = f.sql.prepare(
    "INSERT INTO login_identities(subject,customer) VALUES(?,'owner')",
  );
  add.run(first);
  add.run(second);
  const original = await f.session();
  const html = await f.account(original);
  for (const [index, id] of [first, second].entries()) {
    expect(html).toContain(`aria-label="Unlink Google ${index + 1}"`);
    expect(html).toContain(`provider=google&amp;identity=${await hash(id)}`);
  }
  const remove = (key: string) =>
    f.settings("unlink", "google" + key, original);
  expect((await remove("")).status).toBe(404);
  expect(
    (await remove("&identity=" + (await hash(passwordSubject)))).status,
  ).toBe(404);
  const unlinked = await remove("&identity=" + (await hash(second)));
  expect(await f.signedIn(accountRedirect(unlinked))).toBe("owner");
  expect(f.linked(first)).toBe("owner");
  expect(f.linked(second)).toBeUndefined();
  expect(f.linked(passwordSubject)).toBe("owner");
});

it.each(["link", "unlink"] as const)(
  "requires a fresh same-origin POST and an allowed provider to %s",
  async (action) => {
    const f = portal();
    const session = await f.session();
    expect((await f.settings(action, "apple", "")).status).toBe(401);
    expect((await f.settings(action, "apple", session, market)).status).toBe(
      403,
    );
    const get = await f.request(
      app + "/cloud/security/" + action + "?provider=apple",
      { headers: { Cookie: session } },
    );
    expect([403, 405]).toContain(get.status);
    for (const provider of [
      "",
      "password",
      encodeURIComponent(passwordSubject),
    ])
      expect((await f.settings(action, provider, session)).status).toBe(400);
    f.sql.exec("UPDATE sessions SET expires=expires-601");
    expect((await f.settings(action, "apple", session)).status).toBe(403);
    const stale = await f.account(session);
    expect(stale).toContain(
      'href="/cloud/security/reauth?next=/cloud/account"',
    );
    expect(stale).not.toContain('action="/cloud/security/link?provider=');
    expect(f.linked(passwordSubject)).toBe("owner");
    delete f.env.MELODY;
    expect((await f.settings(action, "apple", await f.session())).status).toBe(
      404,
    );
  },
);

it("rejects a different provider, a password callback, unverified email, or a different browser session", async () => {
  const f = portal();
  const session = await f.session();
  for (const [user, browser] of [
    [profile("apple"), session],
    [profile(null), session],
    [{ ...profile("google"), emailVerified: false }, session],
    [profile("google"), await f.session()],
    [profile("google"), ""],
  ] as const) {
    const start = await f.settings("link", "google", session);
    const result = await f.callback(start, user, browser);
    expect(result.status).toBe(403);
    expect(cookie(result)).toBe("");
  }
  expect(f.sql.prepare("SELECT subject FROM login_identities").all()).toEqual([
    { subject: passwordSubject },
  ]);
});

it("does not let another customer take or remove an existing provider login", async () => {
  const f = portal();
  f.sql.exec(
    "INSERT INTO customers(id, subject, email) VALUES('other', 'melody:other', 'other@example.test')",
  );
  f.sql
    .prepare("INSERT INTO login_identities(subject,customer) VALUES(?,'other')")
    .run(subject("google"));
  const session = await f.session();
  const start = await f.settings("link", "google", session);
  expect((await f.callback(start, profile("google"), session)).status).toBe(
    409,
  );
  const removal = await f.settings(
    "unlink",
    "google&customer=other&subject=" + encodeURIComponent(subject("google")),
    session,
  );
  expect([400, 404, 409]).toContain(removal.status);
  expect(f.linked(subject("google"))).toBe("other");
  expect(f.linked(passwordSubject)).toBe("owner");
});

it("keeps the other provider usable when a social account unlinks its original sign-in", async () => {
  const f = portal(subject("google"));
  const original = await f.session();
  const start = await f.settings("link", "apple", original);
  const linked = accountRedirect(
    await f.confirm(start, profile("apple"), original),
  );
  expect(f.linked(subject("google"))).toBe("owner");
  expect(f.linked(subject("apple"))).toBe("owner");
  const updated = accountRedirect(await f.settings("unlink", "google", linked));
  expect(f.linked(subject("google"))).toBeUndefined();
  expect(f.linked(subject("apple"))).toBe("owner");
  expect((await f.settings("unlink", "apple", updated)).status).toBe(409);
  expect((await f.signIn(profile("google"))).status).toBe(409);
  expect(await f.signedIn(cookie(await f.signIn(profile("apple"))))).toBe(
    "owner",
  );
});

it("only counts primary passkeys as an alternative login and never restores a removed original subject", async () => {
  const original = subject("google");
  const f = portal(original);
  const remove = async () => f.settings("unlink", "google", await f.session());
  const only = await f.account(await f.session());
  expect(only).toContain("Only sign-in");
  expect(only).not.toContain('aria-label="Unlink Google"');
  expect((await remove()).status).toBe(409);
  f.sql.exec(
    "INSERT INTO login_keys VALUES('key','owner','second',0,'fixture','Key')",
  );
  expect((await remove()).status).toBe(409);
  expect(f.linked(original)).toBe("owner");
  f.sql.exec(
    "DELETE FROM login_keys; INSERT INTO login_keys VALUES('key','owner','primary',0,'fixture','Key')",
  );
  const session = accountRedirect(await remove());
  expect(await f.signedIn(session)).toBe("owner");
  expect(f.linked(original)).toBeUndefined();
  expect((await f.signIn(profile("google"))).status).toBe(409);
  expect(f.linked(original)).toBeUndefined();
  const settings = await f.request(app + "/cloud/security", {
    headers: { Cookie: session },
  });
  expect(await settings.text()).not.toContain('data-action="remove-key"');
  const removal = await f.request(app + "/cloud/security/remove-key", {
    method: "POST",
    headers: {
      Cookie: session,
      Origin: app,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ id: "key" }),
  });
  expect(removal.status).toBe(409);
  expect(
    f.sql.prepare("SELECT customer FROM login_keys WHERE id='key'").get()
      ?.customer,
  ).toBe("owner");
  expect(await f.signedIn(session)).toBe("owner");
  expect(
    f.sql.prepare("SELECT owner FROM workspaces WHERE id='one'").get()?.owner,
  ).toBe("owner");
});

it("recovers from a cancelled Apple browser handoff without linking or signing in", async () => {
  const f = portal();
  const session = await f.session();
  const start = await f.settings("link", "apple", session);
  const state = new URL(start.headers.get("location")!).searchParams.get(
    "state",
  )!;
  const failure = await f.request(app + "/identity/v1/authorize-apple", {
    method: "POST",
    headers: { Accept: "text/html", Origin: providers.apple.issuer },
    body: new URLSearchParams({
      error: "user_cancelled_authorize",
      state: JSON.stringify({ state }),
    }),
  });
  expect(failure.status).toBeGreaterThanOrEqual(400);
  expect(await failure.text()).toContain(
    'href="/cloud/account#social-accounts"',
  );
  expect(cookie(failure)).toBe("");
  expect(f.linked(subject("apple"))).toBeUndefined();
  expect(await f.signedIn(session)).toBe("owner");
});

it("keeps a working login when two browsers try to unlink the final pair together", async () => {
  const f = portal(subject("google"));
  const first = await f.session();
  const start = await f.settings("link", "apple", first);
  const linked = accountRedirect(
    await f.confirm(start, profile("apple"), first),
  );
  const second = await f.session();
  const responses = await Promise.all([
    f.settings("unlink", "google", linked),
    f.settings("unlink", "apple", second),
  ]);
  expect(responses.filter((res) => res.status === 303)).toHaveLength(1);
  const left = (["google", "apple"] as const).filter(
    (p) => f.linked(subject(p)) === "owner",
  );
  expect(left).toHaveLength(1);
  expect(await f.signedIn(cookie(await f.signIn(profile(left[0]))))).toBe(
    "owner",
  );
});

it("keeps two-factor verification on the linked social sign-in and invalidates pending attempts on unlink", async () => {
  const f = portal();
  f.sql.exec("INSERT INTO login_totp VALUES('owner','encrypted',-1)");
  const session = await f.session();
  const start = await f.settings("link", "google", session);
  const linked = accountRedirect(
    await f.confirm(start, profile("google"), session),
  );
  const pending = await f.signIn(profile("google"));
  expect(pending.headers.get("location")).toBe("/cloud/security/verify");
  expect(cookie(pending, "pending")).toMatch(/pending=.+/);
  expect(await f.signedIn(cookie(pending))).toBeUndefined();
  const count = () =>
    f.sql
      .prepare("SELECT count(*) AS n FROM challenges WHERE audience='second'")
      .get()?.n;
  expect(count()).toBe(1);
  accountRedirect(await f.settings("unlink", "google", linked));
  expect(count()).toBe(0);
});

it("requires explicit confirmation after a conflict and a fresh existing-account sign-in", async () => {
  const f = portal();
  const conflict = await f.signIn(profile("google"), "text/html");
  expect(await conflict.text()).toContain("Sign in to review");
  const existing = await f.request(
    app + "/cloud/start?next=/cloud/security/review",
  );
  const login = await f.callback(existing, {
    ...profile(null),
    authId: "owner",
  });
  expect(login.headers.get("Location")).toBe(app + "/cloud/security/review");
  const { decide } = await f.review(conflict, cookie(login));
  expect(f.linked(subject("google"))).toBeUndefined();
  const done = await decide("link");
  expect(done.headers.get("Location")).toBe("/cloud/open");
  expect(await f.signedIn(cookie(done))).toBe("owner");
  expect(f.linked(subject("google"))).toBe("owner");
  expect((await decide("link")).status).toBe(403);
});

it("declining or changing sessions during review leaves the sign-in methods unchanged", async () => {
  const f = portal();
  const session = await f.session();
  const start = await f.settings("link", "apple", session);
  const pending = await f.callback(start, profile("apple"), session);
  const { decide } = await f.review(pending, session);
  const other = cookie(pending, "review") + "; " + (await f.session());
  expect((await decide("link", other)).status).toBe(403);
  expect((await decide("cancel")).status).toBe(303);
  expect((await decide("link")).status).toBe(403);
  expect(await f.signedIn(session)).toBe("owner");
  expect(f.linked(subject("apple"))).toBeUndefined();
});
