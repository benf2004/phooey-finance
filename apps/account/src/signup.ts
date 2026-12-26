import { z } from "zod";
import { checkOrigin } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON, readText } from "../../finance/src/server/util";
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
import { trialDays, annualPrices } from "./pricing";
import { escape, page } from "./html";
import {
  budgetInvitesEnabled,
  recipientEmail,
  sendBudgetInvite,
  invitePath,
} from "./budget-invites";
import { type Customer } from "./control";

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

  const {
    subject,
    email,
    destination,
    setupMfa: requestedMfa,
  } = JSON.parse(pending.payload);
  const budget = !!env.BUDGET_ORIGIN && (destination === "/cloud/budget" || destination === "/cloud/account?plan=budget");
  const bundle = !!env.BUDGET_ORIGIN && destination === "/cloud/account?plan=bundle";
  const inviteChoice = budgetInvitesEnabled(env) && bundle;
  const offer = budget ? `Budget · $${annualPrices.budget}/year` :
    bundle ? `Finance, Invoicer and Budget · $${annualPrices.bundle}/year` :
    `Finance with Invoicer · $${annualPrices.finance}/year`;
  let budgetSeparate = false,
    budgetEmail = "";
  let displayName = "";
  let businessName = "";
  let setupMfa = requestedMfa === true;
  let error = "";
  let invalidField = "";
  if (post) {
    const form = new URLSearchParams(await readText(req, 4096));
    // A second sign-in in another tab must not receive this form's names.
    if (form.get("flow") !== digest) return expired();
    displayName = form.get("displayName") ?? "";
    businessName = budget ? "" : (form.get("businessName") ?? "");
    setupMfa = form.get("setupMfa") === "on";
    budgetSeparate = inviteChoice && form.get("budgetSeparate") === "on";
    budgetEmail = budgetSeparate ? (form.get("budgetEmail") ?? "").trim() : "";
    const profile = signupProfile.safeParse({ displayName, businessName });
    if (
      budgetSeparate &&
      (!recipientEmail(budgetEmail) ||
        budgetEmail.toLowerCase() === String(email).toLowerCase())
    ) {
      invalidField = "budgetEmail";
      error = "Enter a different email for Budget.";
    } else if (profile.success) {
      const { subject, email, destination } = await consume(
        env,
        "signup",
        ticket,
      );
      const response = await completeSignIn(
        env,
        subject,
        email,
        destination,
        profile.data,
        setupMfa,
      );
      if (budgetSeparate) {
        const owner = await env.CONTROL.prepare(
          "SELECT c.* FROM hosted_accounts c JOIN login_identities i ON i.customer=c.id WHERE i.subject=?",
        )
          .bind(subject)
          .first<Customer>();
        assert(
          owner &&
            response.headers
              .getSetCookie()
              .some((c) => /^__Host-phooey_session=[^;]+;/.test(c)),
          409,
          "Sign in again before setting up Budget.",
        );
        const sent = await sendBudgetInvite(
          env,
          owner,
          recipientEmail(budgetEmail)!,
        );
        if (!setupMfa)
          response.headers.set(
            "Location",
            invitePath + "/manage" + (sent ? "?sent=1" : "?failed=1"),
          );
      }
      return response;
    } else {
      invalidField = String(profile.error.issues[0].path[0]);
      error =
        invalidField === "displayName"
          ? "Enter your name on one line, up to 80 characters."
          : "Use one line for your business name, up to 160 characters, or leave it blank.";
    }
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
    <p>${offer} after a ${trialDays}-day free trial. No card required.</p>
    <form method="post" action="/cloud/signup/profile" class="signup-profile">
      <input type="hidden" name="flow" value="${digest}">
      ${error ? `<p class="form-error" role="alert" id="profile-error">${escape(error)}</p>` : ""}
      <label><span>Your name <span class="signup-required" aria-hidden="true">*</span></span><input name="displayName" autocomplete="name" maxlength="80" required value="${escape(displayName)}"${invalid("displayName")}></label>
      ${
        budget
          ? ""
          : `<label>Business name<input name="businessName" autocomplete="organization" maxlength="160" value="${escape(businessName)}"${invalid("businessName")}></label>`
      }
      ${inviteChoice ? `<div class="signup-budget-option"><div class="signup-budget-line"><input type="checkbox" name="budgetSeparate" id="budget-separate" aria-label="Use a different login for Budget"${budgetSeparate ? " checked" : ""}><span class="signup-budget-text"><label for="budget-separate">Use a different login for</label> <a href="${escape(new URL("/", env.BUDGET_PROMO_ORIGIN || "https://getbudget.phooey.foo").href)}" target="_blank" rel="noopener noreferrer">Budget</a></span><div class="signup-budget-help"><details><summary aria-label="About separate Budget sign-in" aria-describedby="budget-separate-help" aria-controls="budget-separate-help">?</summary></details><span id="budget-separate-help" role="tooltip">Use your personal email for Budget instead of your work email.</span></div></div><div class="signup-budget-email"><label><span>Budget email <span class="signup-required" aria-hidden="true">*</span></span><input type="text" inputmode="email" aria-required="true" name="budgetEmail" autocomplete="off" maxlength="254" value="${escape(budgetEmail)}"${invalid("budgetEmail")}></label><small>We’ll send an invite to finish setup.</small></div></div>` : ""}
      <label class="signup-mfa"><input type="checkbox" name="setupMfa"${setupMfa ? " checked" : ""}><span>Set up two-factor authentication next</span></label>
      <button type="submit">Create account</button>
    </form>
    ${inviteChoice ? '<script defer src="/business/assets/signup.js"></script>' : ""}
    <p class="page-footnote">By signing up, you confirm you’re at least 18 and agree to our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/terms/">Terms of Service</a>. Read our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/privacy/">Privacy Policy</a>.</p>
    <a href="/cloud/signup?next=${next}">Use another account</a>`,
    error ? 400 : 200,
  );
}
