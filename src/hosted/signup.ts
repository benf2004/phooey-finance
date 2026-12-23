import { z } from "zod";
import { checkOrigin } from "../server/auth";
import { assert, hash, now, readJSON, readText } from "../server/util";
import {
  completeSignIn,
  consume,
  pkceChallenge,
  portal,
  readCookie,
  signupProfile,
  signInDestination,
  type HostedEnv,
} from "./control";
import { providerOf, socialAccounts } from "./identities";
import { escape, page } from "./html";

// Check code requests, verification and account creation before forwarding to Melody.
// Only the callback consumes the state. Keep credentials and profile data out
// of the login challenge and the setup preference out of Melody.
export async function signupBody(req: Request, env: HostedEnv) {
  checkOrigin(req);
  const state = readCookie(req, "login");
  if (!state || !env.MELODY_CLIENT) return null;
  const data = await readJSON(req, 8192);
  const body = z
    .looseObject({
      state: z.literal(state),
      clientId: z.literal(env.MELODY_CLIENT),
      redirectUri: z.literal(portal(env) + "/cloud/callback"),
      codeChallengeMethod: z.enum(["S256", "s256"]),
      codeChallenge: z.string(),
      email: z.unknown().optional(),
    })
    .safeParse(data).data;
  if (!body) return null;
  const digest = await hash(state);
  const pending = await env.CONTROL.prepare(
    `SELECT json_extract(payload,'$.verifier') AS verifier FROM challenges
     WHERE digest=? AND audience='melody' AND expires>?
       AND json_extract(payload,'$.linkCustomer') IS NULL`,
  )
    .bind(digest, now())
    .first<{ verifier: string }>();
  if (
    !pending?.verifier ||
    body.codeChallenge !== (await pkceChallenge(pending.verifier))
  )
    return null;
  const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
  assert(email.safeParse(body.email).success, 400, "isEmail");
  const { setupMfa, ...payload } = body;
  // The service uses this flag only after it verifies the code or ticket.
  // A social-only customer must add a password from authenticated settings.
  delete payload.financeExisting;
  if (payload.action !== "send") {
    const address = email.parse(body.email);
    const existing = await env.CONTROL.prepare(
      `SELECT 1 FROM customers WHERE pending_free=0 AND email=? COLLATE NOCASE
       UNION ALL SELECT 1 FROM login_identity_emails WHERE email=? COLLATE NOCASE LIMIT 1`,
    )
      .bind(address, address)
      .first();
    if (existing) payload.financeExisting = true;
  }
  return {
    body: JSON.stringify(payload),
    digest,
    setupMfa:
      setupMfa === true &&
      payload.action === undefined &&
      typeof payload.ticket === "string" &&
      !payload.financeExisting,
  };
}

// The browser has already proven ownership of this email through Melody.
// The identity and destination always come from the signup challenge.
export async function finishSignup(req: Request, env: HostedEnv) {
  const post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  const expired = () =>
    page(
      "Sign-up expired",
      '<p>Sign in again to verify your email and finish creating your account.</p><a class="button" href="/cloud/start">Sign in</a>',
      410,
    );
  const ticket = readCookie(req, "login");
  if (!ticket) return expired();
  const digest = await hash(ticket);
  const pending = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='signup' AND expires>?",
  )
    .bind(digest, now())
    .first<{ payload: string }>();
  if (!pending) return expired();

  const { subject, email, destination } = JSON.parse(pending.payload);
  const budget = destination === "/cloud/budget" && !!env.BUDGET_ORIGIN;
  let displayName = "";
  let businessName = "";
  let setupMfa = false;
  let error = "";
  let invalidField = "";
  if (post) {
    const form = new URLSearchParams(await readText(req, 4096));
    // A second sign-in in another tab must not receive this form's names.
    if (form.get("flow") !== digest) return expired();
    displayName = form.get("displayName") ?? "";
    businessName = budget ? "" : form.get("businessName") ?? "";
    setupMfa = form.get("setupMfa") === "on";
    const profile = signupProfile.safeParse({ displayName, businessName });
    if (profile.success) {
      const { subject, email, destination } = await consume(
        env,
        "signup",
        ticket,
      );
      return completeSignIn(
        env,
        subject,
        email,
        destination,
        profile.data,
        setupMfa,
      );
    }
    invalidField = String(profile.error.issues[0].path[0]);
    error =
      invalidField === "displayName"
        ? "Enter your name on one line, up to 80 characters."
        : "Use one line for your business name, up to 160 characters, or leave it blank.";
  }
  const provider = providerOf(subject);
  const next = encodeURIComponent(signInDestination(destination));
  const invalid = (name: string) =>
    invalidField === name
      ? ' aria-invalid="true" aria-describedby="profile-error"'
      : "";
  return page(
    "Finish creating your account",
    `<p class="security-account"><span>${provider ? socialAccounts[provider].name : "Verified email"}</span> <strong>${escape(email)}</strong></p>
    <form method="post" action="/cloud/signup/profile" class="signup-profile">
      <input type="hidden" name="flow" value="${digest}">
      ${error ? `<p class="form-error" role="alert" id="profile-error">${escape(error)}</p>` : ""}
      <label>Your name<input name="displayName" autocomplete="name" maxlength="80" required value="${escape(displayName)}"${invalid("displayName")}></label>
      ${budget ? "" : `<details${businessName || invalidField === "businessName" ? " open" : ""}>
        <summary>Business name (optional)</summary>
        <label>Business name<input name="businessName" autocomplete="organization" maxlength="160" value="${escape(businessName)}"${invalid("businessName")}></label>
      </details>`}
      <label class="signup-mfa"><input type="checkbox" name="setupMfa"${setupMfa ? " checked" : ""}><span>Set up two-factor authentication next</span></label>
      <button type="submit">Create account</button>
    </form>
    <p class="page-footnote">By signing up, you agree to our <a target="_blank" rel="noreferrer" href="/business/terms/">Terms of Service</a> and <a target="_blank" rel="noreferrer" href="/business/privacy/">Privacy Policy</a>.</p>
    <a href="/cloud/signup?next=${next}">Use another account</a>`,
    error ? 400 : 200,
  );
}
