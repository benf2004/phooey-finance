import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issueSession, pkceChallenge } from "../apps/account/src/control";
import { socialAccounts, type Provider } from "../apps/account/src/identities";
import { now } from "../apps/finance/src/server/util";
import { authenticator } from "./finance-authenticator";
import { fixture, app } from "./fixtures/hosted";

const portal = "https://account.phooey.foo";
const budget = "https://budget.phooey.foo";
const bundle = "foo.phooey.budget";
const google = "ios.apps.googleusercontent.com";
const web = "web.apps.googleusercontent.com";
const keys = await generateKeyPair("RS256");
const jwk = await exportJWK(keys.publicKey);
beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    expect([
      "https://appleid.apple.com/auth/keys",
      "https://www.googleapis.com/oauth2/v3/certs",
    ]).toContain(String(url));
    return Response.json({ keys: [{ ...jwk, kid: "test" }] });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function cookie(res: Response) {
  return res.headers.getSetCookie()[0].split(";")[0];
}

async function native() {
  const { env, db, request } = fixture("melody:" + portal + "|owner");
  const sql = db.raw;
  for (const { issuer } of Object.values(socialAccounts))
    sql
      .prepare("INSERT INTO login_identities VALUES(?, 'owner')")
      .run(issuer + "|linked");
  const melody = vi.fn(async (req: Request) => {
    expect(req.url).toBe("https://finance-internal.invalid/account");
    expect(req.redirect).toBe("manual");
    const info = (await req.json()) as { subject: string };
    expect(info).toEqual({
      action: "provider-login",
      provider: expect.stringMatching(/^(apple|google)$/),
      subject: info.subject,
    });
    return Response.json({ subject: info.subject });
  });
  Object.assign(env, {
    ACCOUNT_ORIGIN: portal,
    BUDGET_ORIGIN: budget,
    BUDGET: {},
    MELODY_CLIENT: "test",
    MELODY: { fetch: melody },
    BUDGET_GOOGLE_IOS_CLIENT: google,
    BUDGET_GOOGLE_SERVER_CLIENT: web,
  });
  const post = (path: string, Cookie = "", body: object = {}) =>
    request(portal + "/cloud/security/" + path, {
      method: "POST",
      headers: { Origin: portal, Cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const verifier = "v".repeat(43),
    state = "s".repeat(43);
  const params = new URLSearchParams({
    state,
    challenge: await pkceChallenge(verifier),
  });
  const start = await request(budget + "/auth/mobile/start?" + params);
  expect(start.status).toBe(303);
  const enter = await request(start.headers.get("location")!);
  expect(enter.status).toBe(303);
  const nonce = cookie(enter);
  const provider = async (
    name: Provider,
    changes = {},
    signingKey = keys.privateKey,
  ) => {
    const options = await post("budget/" + name + "/options", nonce);
    expect(options.status).toBe(200);
    const values = (await options.json()) as { nonce: string };
    if (name === "google")
      expect(values).toMatchObject({ clientID: google, serverClientID: web });
    const identityToken = await new SignJWT({
      iss: socialAccounts[name].issuer,
      sub: "linked",
      ...(name === "apple" ? { aud: bundle } : { aud: web, azp: google }),
      nonce: values.nonce,
      iat: now(),
      exp: now() + 300,
      ...changes,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(signingKey);
    return (entry = nonce) =>
      post("budget/" + name + "/finish", entry + "; " + cookie(options), {
        identityToken,
      });
  };
  const enroll = async (role: "primary" | "second") => {
    const key = authenticator(portal);
    const session = (await issueSession(env, "owner", portal)).split(";")[0];
    const start = await post("register/options", session, {
      role,
      label: "iPhone",
    });
    const { challenge } = (await start.json()) as { challenge: string };
    const finish = await post(
      "register/finish",
      session + "; " + cookie(start),
      key.register(challenge),
    );
    expect(finish.status).toBe(200);
    sql.exec("DELETE FROM sessions");
    return key;
  };
  const exchange = async (res: Response) => {
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ next: portal + "/cloud/budget" });
    const handoff = await request(portal + "/cloud/budget", {
      headers: { Cookie: nonce + "; " + cookie(res) },
    });
    const accepted = await request(handoff.headers.get("location")!, {
      headers: { Cookie: cookie(start) },
    });
    const callback = new URL(accepted.headers.get("location")!);
    expect(callback.searchParams.get("state")).toBe(state);
    const code = callback.searchParams.get("code");
    const redeem = () =>
      request(budget + "/auth/mobile/exchange", {
        method: "POST",
        headers: { Origin: budget, "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier }),
      });
    expect((await redeem()).status).toBe(200);
    expect((await redeem()).status).toBe(400);
    expect(
      sql.prepare("SELECT customer FROM sessions WHERE audience=?").all(budget),
    ).toEqual([{ customer: "owner" }]);
  };
  return { env, sql, request, nonce, provider, melody, post, enroll, exchange };
}

it("associates the signed Budget app with the passkey RP only", async () => {
  const { request } = await native();
  const path = "/.well-known/apple-app-site-association";
  expect(await (await request(portal + path)).json()).toEqual({
    webcredentials: { apps: ["BCU8ZR2922." + bundle] },
  });
  expect((await request(app + path)).status).not.toBe(200);
});
it.each(["apple", "google"] as const)(
  "checks a linked %s identity and exchanges the Budget proof once",
  async (name) => {
    const { provider, melody, exchange } = await native();
    const finish = await provider(name);
    await exchange(await finish());
    expect((await finish()).status).toBe(400);
    expect(melody).toHaveBeenCalledTimes(1);
  },
);
it("requires an app start, a matching attempt and a verified provider token", async () => {
  const { provider, post, melody, sql } = await native();
  expect((await post("budget/apple/options")).status).toBe(400);
  expect((await (await provider("apple"))("")).status).toBe(403);
  for (const overrides of [
    { nonce: "bad" },
    { aud: "other" },
    { iss: portal },
    { exp: now() - 1 },
  ]) {
    expect((await (await provider("apple", overrides))()).status).toBe(401);
  }
  const other = await generateKeyPair("RS256");
  expect((await (await provider("apple", {}, other.privateKey))()).status).toBe(
    401,
  );
  expect((await (await provider("google", { azp: web }))()).status).toBe(401);
  expect(melody).not.toHaveBeenCalled();
  expect(
    (
      await (
        await provider("google", {
          sub: "unknown",
          email: "owner@example.test",
        })
      )()
    ).status,
  ).toBe(403);
  melody.mockResolvedValueOnce(new Response(null, { status: 409 }));
  expect((await (await provider("apple"))()).status).toBe(403);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});
it("never follows redirects or creates a session on a failed identity lookup", async () => {
  const { provider, melody, sql } = await native();
  melody.mockResolvedValueOnce(Response.redirect("https://other.example.test"));
  const redirected = await provider("google");
  expect((await redirected()).status).toBe(503);
  melody.mockRejectedValueOnce(new Error("private service unavailable"));
  const unavailable = await provider("google");
  expect((await unavailable()).status).toBe(503);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("requires valid PKCE and state when starting directly at the provider", async () => {
  const { post, sql } = await native();
  const path = "budget/google/options";
  const proof = { state: "s".repeat(43), challenge: "c".repeat(43) };
  expect((await post(path, "", { ...proof, state: "bad" })).status).toBe(400);
  expect((await post(path, "", { ...proof, challenge: "" })).status).toBe(400);
  const start = await post(path, "", proof);
  expect(start.status).toBe(200);
  expect(start.headers.getSetCookie()).toHaveLength(2);
  const finish = await post("budget/google/finish", cookie(start), {
    identityToken: "unused",
  });
  expect(finish.status).toBe(403);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("finishes an existing passkey with the Budget destination", async () => {
  const { enroll, request, post, nonce, exchange } = await native();
  const key = await enroll("primary");
  const login = await request(portal + "/cloud/start?next=/cloud/budget", {
    headers: { Cookie: nonce },
  });
  const options = await post("login/options", cookie(login));
  const values = (await options.json()) as { challenge: string };
  expect(values).toMatchObject({
    rpId: "account.phooey.foo",
    userVerification: "required",
  });
  await exchange(
    await post(
      "login/finish",
      cookie(login) + "; " + cookie(options),
      key.authenticate(values.challenge, "owner"),
    ),
  );
});
it("requires the enrolled second key before issuing a session", async () => {
  const { provider, post, enroll, exchange, sql } = await native();
  const key = await enroll("second");
  const pending = await (await provider("apple"))();
  expect(pending.headers.get("X-Phooey-Factors")).toBe("key");
  expect(await pending.json()).toEqual({ next: "/cloud/security/verify" });
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
  const options = await post("second/options", cookie(pending));
  const { challenge } = (await options.json()) as { challenge: string };
  await exchange(
    await post(
      "second/finish",
      cookie(pending) + "; " + cookie(options),
      key.authenticate(challenge, "owner"),
    ),
  );
});
