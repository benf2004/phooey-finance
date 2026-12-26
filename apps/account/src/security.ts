import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { decrypt, encrypt, rateLimit, checkOrigin } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON, readText } from "../../finance/src/server/util";
import {
  afterPrimary,
  challenge,
  consume,
  cookie,
  customer,
  finishSession,
  portal,
  readCookie,
  redirect,
  startIdentity,
  socialChangeResult,
  setupDestination,
  setupReturnDestination,
  signInDestination,
  type HostedEnv,
  type Customer,
} from "./control";
import { budgetProvider } from "./budget-native";
import { reviewLink } from "./link-review";
import { escape, page } from "./html";
import { freshSession, socialLogins } from "./identities";
import { passwordLogin } from "./account-credentials";
import { newTotpSecret, verifyTotp } from "./totp";

type Role = "primary" | "second";
type KeyRow = {
  id: string;
  customer: string;
  role: Role;
  counter: number;
  public_key: string;
  label: string;
};
type Pending = {
  customer: string;
  version: number;
  primaryKey: boolean;
  destination?: string;
};
const script =
  '<p role="status" id="auth-status"></p><script defer src="/finance-security.js"></script>';
const json = (value: unknown) =>
  Response.json(value, { headers: { "Cache-Control": "no-store" } });
const button = (action: string, label: string, value = "") =>
  `<button type="button" data-action="${action}" data-value="${escape(value)}">${escape(label)}</button>`;
const codeInput =
  '<label for="auth-code">Authenticator code<input id="auth-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="000000"></label>';
const codeForm = (action: string, label: string) =>
  `<form method="post" data-security-action="${action}">${codeInput}<button type="submit">${label}</button></form>`;

const setupButton =
  '<button type="button" data-action="setup-code" aria-expanded="false" aria-controls="setup">Show QR code</button>';
const authenticatorSetup = `
  <div id="setup" hidden>
    <div id="setup-qr" role="img" aria-label="QR code for your authenticator app"></div>
    <div>
      <p id="scan-help" tabindex="-1">Scan the QR code with your authenticator app, then enter the six-digit code.</p>
      <details><summary>Can’t scan? Show setup key</summary><code id="setup-secret"></code></details>
      ${codeForm("confirm-code", "Verify")}
      <div id="setup-status" role="status"></div>
    </div>
  </div>`;

async function pendingLogin(env: HostedEnv, req: Request): Promise<Pending | null> {
  const row = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='second' AND expires>?",
  )
    .bind(await hash(readCookie(req, "pending")), now())
    .first<{ payload: string }>();
  return row ? JSON.parse(row.payload) : null;
}
function browserResult(res: Response) {
  const response = json({ next: res.headers.get("location") });
  const factors = res.headers.get("X-Phooey-Factors");
  if (factors) response.headers.set("X-Phooey-Factors", factors);
  for (const value of res.headers.getSetCookie())
    response.headers.append("Set-Cookie", value);
  return response;
}
async function optionsResponse(
  env: HostedEnv,
  purpose: string,
  data: object,
  options: object,
) {
  const ticket = await challenge(env, "ceremony:" + purpose, data, 300);
  const res = json(options);
  res.headers.set("Set-Cookie", cookie("ceremony", ticket, 300));
  return res;
}
const getKeys = async (env: HostedEnv, owner: string) =>
  (
    await env.CONTROL.prepare(
      "SELECT * FROM login_keys WHERE customer=? ORDER BY label,id",
    )
      .bind(owner)
      .all<KeyRow>()
  ).results;

export async function securityRoute(req: Request, env: HostedEnv) {
  const url = new URL(req.url);
  const path = url.pathname.slice("/cloud/security".length);
  const reauth = url.searchParams.get("next") === "/cloud/security";
  const origin = portal(env),
    rpID = new URL(origin).hostname;
  const isPost = req.method === "POST";
  assert(isPost || req.method === "GET", 405, "Use GET or POST.");
  if (isPost) checkOrigin(req);
  const native = /^\/budget\/(apple|google)\/(options|finish)$/.exec(path);
  if (native && isPost && env.BUDGET_ORIGIN) {
    const provider = native[1] === "apple" ? "apple" : "google";
    const start = native[2] === "options";
    const result = await budgetProvider(env, req, provider, start);
    return start ? result : browserResult(result);
  }
  if (path === "/review") return reviewLink(req, env);
  if (path === "/cancel-link" && !isPost)
    return redirect("/cloud/account#social-accounts", cookie("login", "", 0));
  if (path === "/passkey" && !isPost) {
    return page(
      "Sign in with a passkey",
      button("login", "Use passkey", reauth ? "/cloud/security" : "") +
        `<p><a href="${reauth ? "/cloud/security/reauth" : "/cloud/start"}">Other sign-in methods</a></p>` +
        script,
    );
  }
  if (path === "/verify" && !isPost) {
    const pending = await pendingLogin(env, req);
    if (!pending) return page(
      "Sign-in expired",
      '<p>Start again to get a new verification request.</p><a class="button" href="/cloud/start">Sign in again</a>',
      403,
    );
    const otp = await env.CONTROL.prepare(
      "SELECT 1 FROM login_totp WHERE customer=?",
    )
      .bind(pending.customer)
      .first();
    const keys = await getKeys(env, pending.customer);
    const keyAllowed = keys.some((k) => k.role === "second") && !pending.primaryKey;
    const instruction = otp
      ? "Enter the six-digit code from your authenticator app" + (keyAllowed ? " or use an enrolled key." : ".")
      : "Use your enrolled passkey or security key for the second step.";
    return page(
      "Verify your sign-in",
      `<p class="page-lead">${instruction}</p>` +
        (otp ? codeForm("verify-code", "Verify and continue") : "") +
        (keyAllowed
          ? button("second", "Use a passkey or security key")
          : "") +
        '<p class="page-footnote">Lost a device? Try another enrolled device or <a href="https://legal.phooey.foo/contact/">contact support</a>.</p>' +
        `<p class="page-footnote"><a href="/cloud/start?next=${encodeURIComponent(signInDestination(pending.destination))}">Start sign-in again</a></p>` +
        script,
    );
  }
  if (
    isPost &&
    [
      "/login/options",
      "/login/finish",
      "/second/options",
      "/second/finish",
      "/verify-code",
    ].includes(path)
  ) {
    await rateLimit(
      env.CONTROL,
      "factor-ip:" + (req.headers.get("CF-Connecting-IP") || "local"),
      100,
      300,
    );
    const primary = path.startsWith("/login/");
    if (primary) {
      const dedicatedSetup = await env.CONTROL.prepare(
        `SELECT 1 FROM challenges WHERE digest=? AND audience='melody'
         AND expires>? AND (json_extract(payload,'$.budgetSetup') IS NOT NULL OR json_extract(payload,'$.budgetLoginExpected') IS NOT NULL OR json_extract(payload,'$.budgetInvite') IS NOT NULL OR json_extract(payload,'$.budgetEmail') IS NOT NULL)`,
      ).bind(await hash(readCookie(req,"login")), now()).first();
      assert(!dedicatedSetup,403,"Use email or a supported provider to verify the separate Budget sign-in.");
    }
    const pending = primary ? null : await pendingLogin(env, req);
    assert(primary || pending, 403, "Sign-in expired. Start again.");
    let owner = pending?.customer;
    if (owner) await rateLimit(env.CONTROL, "factor-verify:" + owner, 30, 300);
    if (path === "/verify-code") {
      const { code } = z
        .object({ code: z.string() })
        .parse(await readJSON(req, 2048));
      const otp = await env.CONTROL.prepare(
        "SELECT secret FROM login_totp WHERE customer=?",
      )
        .bind(owner)
        .first<{ secret: string }>();
      assert(otp, 403, "Authenticator codes are unavailable.");
      const step = await verifyTotp(await decrypt(env, otp.secret), code);
      assert(
        step !== null &&
          (await env.CONTROL.prepare(
            "UPDATE login_totp SET last_step=? WHERE customer=? AND last_step<? RETURNING customer",
          )
            .bind(step, owner, step)
            .first()),
        403,
        "Enter a new authenticator code.",
      );
    } else {
      assert(!pending?.primaryKey, 403, "Use your authenticator app.");
      const role = primary ? "primary" : "second";
      if (path.endsWith("/options")) {
        const allowed = owner
          ? (await getKeys(env, owner))
              .filter((k) => k.role === role)
              .map(({ id }) => ({ id }))
          : undefined;
        assert(!allowed || allowed.length, 403, "No security key enrolled.");
        const options = await generateAuthenticationOptions({
          rpID,
          allowCredentials: allowed,
          userVerification: primary ? "required" : "preferred",
        });
        return optionsResponse(
          env,
          role,
          {
            challenge: options.challenge,
            pending: readCookie(req, "pending"),
            login: await hash(readCookie(req, "login")),
          },
          options,
        );
      }
      const assertion = (await readJSON(
        req,
        65536,
      )) as AuthenticationResponseJSON;
      const attempt = await consume(
        env,
        "ceremony:" + role,
        readCookie(req, "ceremony"),
      );
      assert(
        primary ? attempt.login === await hash(readCookie(req, "login"))
          : attempt.pending === readCookie(req, "pending"),
        403,
        "Restart verification.",
      );
      const key = await env.CONTROL.prepare(
        "SELECT k.*,c.security_version FROM login_keys k JOIN customers c ON c.id=k.customer WHERE k.id=? AND k.role=?",
      )
        .bind(z.string().max(2048).parse(assertion.id), role)
        .first<KeyRow & { security_version: number }>();
      assert(
        key && (!owner || key.customer === owner),
        403,
        "Key unavailable for this sign-in.",
      );
      const handle = assertion.response?.userHandle;
      assert(
        !handle || handle === Buffer.from(key.customer).toString("base64url"),
        403,
        "Key belongs to another account.",
      );
      const verification = await verifyAuthenticationResponse({
        response: assertion,
        expectedOrigin: origin,
        expectedRPID: rpID,
        expectedChallenge: attempt.challenge,
        requireUserVerification: primary,
        credential: {
          id: key.id,
          publicKey: new Uint8Array(Buffer.from(key.public_key, "base64url")),
          counter: key.counter,
        },
      }).catch(() => null);
      assert(verification?.verified, 403, "Key verification failed.");
      assert(
        await env.CONTROL.prepare(
          "UPDATE login_keys SET counter=? WHERE id=? AND customer=? AND role=? AND counter=? RETURNING id",
        )
          .bind(
            verification.authenticationInfo.newCounter,
            key.id,
            key.customer,
            role,
            key.counter,
          )
          .first(),
        403,
        "Restart key verification.",
      );
      owner = key.customer;
      if (primary) {
        // Passkeys started on the authorization page preserve the same server-held destination.
        const login = await env.CONTROL.prepare(
          "SELECT payload FROM challenges WHERE digest=? AND audience='melody' AND expires>?",
        )
          .bind(await hash(readCookie(req, "login")), now())
          .first<{ payload: string }>();
        const destination = reauth
          ? "/cloud/security"
          : login
            ? signInDestination(JSON.parse(login.payload).destination)
            : undefined;
        return browserResult(
          await afterPrimary(
            env,
            owner,
            true,
            key.security_version,
            destination,
          ),
        );
      }
    }
    await consume(env, "second", readCookie(req, "pending"));
    return browserResult(
      await finishSession(env, owner!, pending!.version, pending!.destination),
    );
  }

  if (!isPost && path === "/reauth") {
    if (!url.searchParams.has("next"))
      url.searchParams.set("next", "/cloud/security");
    return startIdentity(env, new Request(url, req));
  }
  const c = await customer(env, req);
  const setupNext = path === "/setup" ? url.searchParams.get("next") : null;
  const resumeSetup = setupNext
    ? encodeURIComponent(setupDestination(setupNext))
    : "/cloud/security/setup";
  if (!c && !isPost)
    return redirect(
      path === "/setup"
        ? "/cloud/start?next=" + resumeSetup
        : "/cloud/start?next=/cloud/security",
    );
  assert(c, 401, "Sign in again.");
  const keys = await getKeys(env, c.id);
  const otp = await env.CONTROL.prepare(
    "SELECT 1 FROM login_totp WHERE customer=?",
  )
    .bind(c.id)
    .first();
  const session = await hash(readCookie(req, "session"));
  const fresh = await freshSession(env, session);
  if (!isPost && path === "/setup") {
    const next = setupReturnDestination(setupNext ?? "/cloud/account");
    if (otp || keys.some((key) => key.role === "second")) return redirect(next);
    const passkey = keys.some((key) => key.role === "primary")
      ? ""
      : `<section class="security-method">
           <div><h2>Passkey or security key</h2><p>Use after your password or other sign-in.</p></div>
           ${button("register", "Add second-factor passkey", "second")}
         </section>`;
    return page(
      "Two-factor authentication",
      `<p class="setup-intro">Choose an extra step to verify your sign-in for <strong>${escape(c.email)}</strong>.</p>
      ${
        fresh
          ? `<div class="security-panel">
            <section class="security-method">
              <div><h2>Authenticator app</h2><p>Get a six-digit code from your app.</p></div>
              ${setupButton}
              ${authenticatorSetup}
            </section>
            ${passkey}
          </div>`
          : `<a class="button" href="/cloud/security/reauth?next=${resumeSetup}">Sign in to set up</a>`
      }
      ${script}
      <div class="setup-footer"><a id="setup-next" href="${escape(next)}">Skip for now</a><p>You can set this up later in Sign-in and security.</p></div>`,
    );
  }
  // A password subject may be reserved while Melody is still creating it.
  // Count a linked password only after a successful lookup.
  const hasPassword = async () => Boolean((await passwordLogin(env, c)).authId);
  const isLastSignIn = async (keyId?: string) =>
    keys.length === 1 &&
    (keyId === undefined || keys[0].id === keyId) &&
    keys[0].role === "primary" &&
    (await socialLogins(env, c.id)).length === 0 &&
    !(await hasPassword());
  if (!isPost && path === "") {
    const keepKey = await isLastSignIn().catch(() => true);
    const disabled = fresh ? "" : " disabled";
    const items = keys
      .map(
        (key) =>
          `<li><div><strong>${escape(key.label)}</strong><span>${key.role === "primary" ? "Passkey sign-in" : "Two-factor passkey or security key"}</span></div><div class="security-buttons">${button("rename-key", "Rename", key.id)}${keepKey ? '<a href="/cloud/account#social-accounts">Add another sign-in to remove this passkey</a>' : button("remove-key", "Remove", key.id)}</div></li>`,
      )
      .join("");
    return page(
      "Sign-in and security",
      `<p class="security-intro">Manage how you sign in and protect your account.</p>
      <div class="security-account"><span>Signed in as</span><strong>${escape(c.email)}</strong></div>
      ${
        fresh
          ? '<p class="security-session-note">Security changes sign you out on other devices. This browser stays signed in.</p>'
          : '<section class="security-reauth" aria-labelledby="reauth-title"><div><h2 id="reauth-title">Confirm it’s you to make changes</h2><p>Your settings are locked until you sign in again.</p></div><div class="actions"><a class="button" href="/cloud/security/reauth">Sign in again</a><a href="/cloud/security/passkey?next=/cloud/security">Use a passkey</a></div></section>'
      }
      <div class="security-settings">
        <section class="security-setting" aria-labelledby="passkeys-title">
          <div class="security-setting-info"><h2 id="passkeys-title">Passkeys &amp; security keys</h2><p>Use a passkey on your device or a physical security key.</p><span class="access-badge${keys.length ? " access-active" : ""}">${keys.length ? keys.length + (keys.length === 1 ? " key added" : " keys added") : "Not set up"}</span></div>
          <fieldset class="security-controls"${disabled}><legend class="visually-hidden">Manage passkeys and security keys</legend>
            ${items ? `<ul class="security-key-list">${items}</ul>` : ""}
            <label for="key-label">Device name<input id="key-label" name="key-label" maxlength="60" placeholder="e.g. My MacBook" autocomplete="off"></label>
            <div class="security-buttons">${!keys.some((key) => key.role === "second") ? button("register", "Add passwordless passkey", "primary") : ""}${!keys.some((key) => key.role === "primary") ? button("register", "Add second-factor passkey", "second") : ""}</div>
            <p class="security-help">Choose passwordless sign-in or require a key after your password. Remove existing keys before changing how they are used.</p>
          </fieldset>
        </section>
        <section class="security-setting" aria-labelledby="authenticator-title">
          <div class="security-setting-info"><h2 id="authenticator-title">Authenticator app</h2><p>Add a six-digit code from an app like 1Password or Google Authenticator when you sign in.</p><span class="access-badge${otp ? " access-active" : ""}">${otp ? "Enabled" : "Not enabled"}</span></div>
          <fieldset class="security-controls"${disabled}><legend class="visually-hidden">Manage authenticator app</legend>${otp ? '<p class="security-control-description">Your account is protected with two-factor authentication.</p>' + button("remove-code", "Remove authenticator") : setupButton + authenticatorSetup}</fieldset>
        </section>
        <section class="security-setting" aria-labelledby="linked-title">
          <div class="security-setting-info"><h2 id="linked-title">Connected sign-in methods</h2><p>Link another sign-in or <a href="/cloud/account#social-accounts">manage Google and Apple</a> in Account settings.</p></div>
          <fieldset class="security-controls"${disabled}><legend class="visually-hidden">Connect another sign-in method</legend><form method="post" action="/cloud/security/link"><button>Connect a sign-in method</button></form></fieldset>
        </section>
      </div>${script}`,
      200,
      "security",
    );
  }
  assert(
    isPost && fresh,
    403,
    "Sign in again before changing security settings.",
  );
  await rateLimit(env.CONTROL, "security-settings:" + c.id, 40, 300);
  const activeSession =
    "EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND expires>?)";
  const bindings = [session, c.id, now()] as const;
  // Changes to keys and social logins revoke the old session. Check it again
  // in the DELETE so two requests cannot remove each other's fallback.
  const lastMethod =
    "Add another sign-in method before removing your last one.";
  if (path === "/link" || path === "/unlink") {
    const provider = url.searchParams.get("provider");
    if (path === "/link" && provider === null)
      return startIdentity(env, req, c.id);
    assert(
      provider === "google" || provider === "apple",
      400,
      "Choose Google or Apple.",
    );
    const all = await socialLogins(env, c.id);
    const accounts = all.filter((row) => row.provider === provider);
    if (path === "/link") {
      assert(
        !accounts.length,
        409,
        "This provider is already linked. Unlink it first to switch accounts.",
      );
      return startIdentity(env, req, c.id, provider);
    }
    const key = url.searchParams.get("identity");
    const login =
      key === null && accounts.length === 1
        ? accounts[0]
        : accounts.find((row) => row.key === key);
    assert(
      login,
      404,
      "This sign-in is no longer linked. Refresh your account settings.",
    );
    assert(
      all.length > 1 ||
        keys.some((key) => key.role === "primary") ||
        (await hasPassword()),
      409,
      lastMethod,
    );
    const removed = await env.CONTROL.prepare(
      `DELETE FROM login_identities WHERE subject=? AND customer=? AND ${activeSession} RETURNING customer`,
    )
      .bind(login.subject, c.id, ...bindings)
      .first();
    assert(
      removed,
      409,
      "Your sign-in methods changed. Refresh and try again.",
    );
    return socialChangeResult(env, c, provider, "unlinked");
  }
  const values = (await readJSON(req, 65536)) as Record<string, unknown>;
  if (path === "/setup-code") {
    assert(!otp, 409, "An authenticator is already enrolled.");
    const secret = newTotpSecret();
    const ticket = await challenge(
      env,
      "totp-enroll",
      { customer: c.id, session, encrypted: await encrypt(env, secret) },
      300,
    );
    const issuer = encodeURIComponent("phooey! finance");
    const uri = `otpauth://totp/${issuer}:${encodeURIComponent(c.email)}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    const response = json({ secret, uri });
    response.headers.set("Set-Cookie", cookie("ceremony", ticket, 300));
    return response;
  }
  if (path === "/confirm-code") {
    await rateLimit(env.CONTROL, "totp-enroll:" + c.id, 10, 300);
    const enrollment = await env.CONTROL.prepare(
      "SELECT payload FROM challenges WHERE digest=? AND audience='totp-enroll' AND expires>?",
    )
      .bind(await hash(readCookie(req, "ceremony")), now())
      .first<{ payload: string }>();
    assert(enrollment, 400, "Setup expired. Cancel and show a new QR code.");
    const pending = JSON.parse(enrollment.payload);
    assert(
      pending.customer === c.id && pending.session === session,
      403,
      "Restart enrollment.",
    );
    const step = await verifyTotp(
      await decrypt(env, pending.encrypted),
      z.string().parse(values.code),
    );
    assert(
      step !== null,
      400,
      "That code did not match. Try the current six-digit code from your authenticator.",
    );
    await consume(env, "totp-enroll", readCookie(req, "ceremony"));
    assert(
      await env.CONTROL.prepare(
        "INSERT INTO login_totp SELECT ?,?,? WHERE " +
          activeSession +
          " RETURNING customer",
      )
        .bind(c.id, pending.encrypted, step, ...bindings)
        .first(),
      403,
      "Sign in again.",
    );
  } else if (path === "/register/options") {
    const role = z.enum(["primary", "second"]).parse(values.role);
    assert(
      keys.every((k) => k.role === role),
      409,
      "Remove keys with the other role first.",
    );
    const options = await generateRegistrationOptions({
      rpName: "phooey! finance",
      rpID,
      userID: new TextEncoder().encode(c.id),
      userName: c.email,
      excludeCredentials: keys.map(({ id }) => ({ id })),
      authenticatorSelection: {
        residentKey: role === "primary" ? "required" : "preferred",
        userVerification: role === "primary" ? "required" : "preferred",
      },
    });
    return optionsResponse(
      env,
      "register",
      {
        customer: c.id,
        session,
        role,
        label: z.string().trim().min(1).max(60).parse(values.label),
        challenge: options.challenge,
      },
      options,
    );
  } else if (path === "/register/finish") {
    const pending = await consume(
      env,
      "ceremony:register",
      readCookie(req, "ceremony"),
    );
    assert(
      pending.customer === c.id && pending.session === session,
      403,
      "Restart registration.",
    );
    const result = await verifyRegistrationResponse({
      response: values as unknown as RegistrationResponseJSON,
      expectedOrigin: origin,
      expectedRPID: rpID,
      expectedChallenge: pending.challenge,
      requireUserVerification: pending.role === "primary",
    }).catch(() => null);
    assert(
      result?.verified && result.registrationInfo,
      403,
      "Registration failed.",
    );
    const key = result.registrationInfo.credential;
    assert(
      await env.CONTROL.prepare(
        "INSERT INTO login_keys SELECT ?,?,?,?,?,? WHERE " +
          activeSession +
          " RETURNING id",
      )
        .bind(
          key.id,
          c.id,
          pending.role,
          Buffer.from(key.publicKey).toString("base64url"),
          key.counter,
          pending.label,
          ...bindings,
        )
        .first(),
      403,
      "Sign in again.",
    );
  } else if (path === "/rename-key") {
    const id = z.string().parse(values.id);
    const label = z.string().trim().min(1).max(60).parse(values.label);
    const renamed = await env.CONTROL.prepare(
      "UPDATE login_keys SET label=? WHERE id=? AND customer=? AND " +
        activeSession + " RETURNING id",
    ).bind(label, id, c.id, ...bindings).first();
    assert(renamed, 404, "Refresh your security settings and try again.");
    return json({ next: "/cloud/security" });
  } else if (path === "/remove-key") {
    const keyId = z.string().parse(values.id);
    assert(!(await isLastSignIn(keyId)), 409, lastMethod);
    const removed = await env.CONTROL.prepare(
      "DELETE FROM login_keys WHERE id=? AND customer=? AND " +
        activeSession +
        " RETURNING id",
    )
      .bind(keyId, c.id, ...bindings)
      .first();
    assert(
      removed,
      404,
      "This key is no longer enrolled. Refresh your security settings.",
    );
  } else if (path === "/remove-code") {
    const removed = await env.CONTROL.prepare(
      "DELETE FROM login_totp WHERE customer=? AND " +
        activeSession +
        " RETURNING customer",
    )
      .bind(c.id, ...bindings)
      .first();
    assert(
      removed,
      404,
      "An authenticator is no longer enrolled. Refresh your security settings.",
    );
  } else return new Response("Not found", { status: 404 });
  // Security triggers revoke every old session. Keep this freshly authenticated
  // browser signed in with a new token after its successful security change.
  return browserResult(
    await finishSession(
      env,
      c.id,
      c.security_version + 1,
      typeof values.next === "string"
        ? setupReturnDestination(values.next)
        : "/cloud/security",
    ),
  );
}

// The browser receives neither the bearer cookie nor its stored digest.
// Revocation handles resolve only within this customer's current sessions.
export async function activeSessions(
  req: Request,
  env: HostedEnv,
  c: Customer,
) {
  const current = await hash(readCookie(req, "session"));
  const rows = (
    await env.CONTROL.prepare(
      "SELECT digest,audience,expires FROM sessions WHERE customer=? AND expires>? ORDER BY expires DESC,digest",
    )
      .bind(c.id, now())
      .all<{ digest: string; audience: string; expires: number }>()
  ).results;
  const list = await Promise.all(
    rows.map(async (r) => ({ ...r, id: await hash("revoke:" + r.digest) })),
  );
  if (req.method === "POST") {
    await rateLimit(env.CONTROL, "sessions:" + c.id, 40, 300);
    const revoke = new URLSearchParams(await readText(req, 512)).get("revoke");
    if (revoke === "others") {
      await env.CONTROL.prepare(
        "DELETE FROM sessions WHERE customer=? AND digest<>?",
      )
        .bind(c.id, current)
        .run();
    } else {
      const item = list.find((t) => t.id === revoke);
      assert(item, 404, "That session is already signed out.");
      await env.CONTROL.prepare(
        "DELETE FROM sessions WHERE customer=? AND digest=?",
      )
        .bind(c.id, item.digest)
        .run();
      if (item.digest === current)
        return redirect(
          "/cloud/start?next=/cloud/account",
          cookie("session", "", 0),
        );
    }
    return redirect("/cloud/sessions");
  }
  assert(req.method === "GET", 405, "Use GET or POST.");
  const revoke = (handle: string, label: string) =>
    '<form method="post" action="/cloud/sessions"><button name="revoke" value="' +
    escape(handle) +
    '">' +
    label +
    "</button></form>";
  return page(
    "Active sessions",
    "<p>Each product can have its own session on a device. Times are in UTC.</p>" +
      list
        .map((s) => {
          const expires = new Date(s.expires * 1000)
            .toISOString()
            .slice(0, 16)
            .replace("T", " ");
          return (
            '<section class="security-method"><div><h2>' +
            escape(s.audience) +
            (s.digest === current ? " · This session" : "") +
            "</h2><p>Expires " +
            expires +
            "</p></div>" +
            revoke(s.id, "Sign out") +
            "</section>"
          );
        })
        .join("") +
      (list.length > 1 ? revoke("others", "Sign out other sessions") : ""),
    200,
    "security",
  );
}
