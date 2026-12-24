import { z } from "zod";
import { assert, hash, id, now, randomToken, readText } from "../../finance/src/server/util";
import { rateLimit, checkOrigin } from "../../finance/src/server/auth";
import {
  cookie,
  portal,
  readCookie,
  redirect,
  startIdentity,
  finishSession,
  signupProfile,
  type Customer,
  type HostedEnv,
} from "./control";
import { escape, page } from "./html";
import { recordLoginEmail } from "./identities";
import { canSplitNewSuite, dedicatedBudgetEnabled } from "./suite-identities";

export const invitePath = "/cloud/signup/budget-invite";
const managePath = invitePath + "/manage";
const tokenCookie = "budget_invite";
const recipientSchema = z
  .email()
  .max(254)
  .transform((s) => s.toLowerCase());
const lifetime = 24 * 3600;
type Invite = {
  sponsor: string;
  email: string;
  digest: string;
  expires: number;
  sponsor_version: number;
};

export function budgetInvitesEnabled(env: HostedEnv) {
  return (
    dedicatedBudgetEnabled(env) &&
    env.BUDGET_INVITES === "true" &&
    !!env.BUDGET_INVITE_MAIL
  );
}
export function recipientEmail(value: string) {
  return recipientSchema.safeParse(value.trim()).data;
}
export async function pendingBudgetInvite(env: HostedEnv, sponsor: string) {
  return env.CONTROL.prepare(
    "SELECT * FROM suite_budget_invites WHERE sponsor=?",
  )
    .bind(sponsor)
    .first<Invite>();
}
async function findInvite(env: HostedEnv, digest: string) {
  return env.CONTROL.prepare(
    `SELECT i.* FROM suite_budget_invites i JOIN customers c ON c.id=i.sponsor
 WHERE i.digest=? AND i.expires>? AND i.sponsor_version=c.security_version`,
  )
    .bind(digest, now())
    .first<Invite>();
}
export async function sendBudgetInvite(
  env: HostedEnv,
  owner: Customer,
  email: string,
  previous?: string,
) {
  assert(budgetInvitesEnabled(env), 404, "Not found.");
  assert(
    recipientEmail(email) && email.toLowerCase() !== owner.email.toLowerCase(),
    400,
    "Use a different email for Budget.",
  );
  assert(
    await canSplitNewSuite(env, owner.id),
    409,
    "Only a new account can set up a separate Budget login.",
  );
  await rateLimit(env.CONTROL, "budget-invite:" + owner.id, 5, 3600);
  const token = randomToken(),
    digest = await hash(token);
  const change = await env.CONTROL.prepare(
    previous
      ? `UPDATE suite_budget_invites SET digest=?,expires=?,sponsor_version=?,email=? WHERE sponsor=? AND digest=? RETURNING sponsor`
      : `INSERT INTO suite_budget_invites(digest,expires,sponsor_version,sponsor,email)
     SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customers WHERE id=? AND security_version=? AND stripe_customer IS NULL AND subscription IS NULL AND checkout_id IS NULL AND checkout_attempt IS NULL AND paid_until=0 AND trial_ends_at=0 AND gift_until=0) AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=?)
     AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=? OR personal=?)
     ON CONFLICT(sponsor) DO NOTHING RETURNING sponsor`,
  )
    .bind(
      ...(previous
        ? [
            digest,
            now() + lifetime,
            owner.security_version,
            email,
            owner.id,
            previous,
          ]
        : [
            digest,
            now() + lifetime,
            owner.security_version,
            owner.id,
            email,
            owner.id,
            owner.security_version,
            owner.id,
            owner.id,
            owner.id,
          ]),
    )
    .first();
  assert(change, 409, "Budget setup changed. Review your invitation.");
  // Explicitly configured service binding; no external transport is included
  // or enabled. Integration tests supply a synthetic sink, never an inbox.
  try {
    const sent = await env.BUDGET_INVITE_MAIL!.fetch(
      new Request("https://budget-invite.internal.invalid/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: email,
          subject: "Set up your Phooey Budget sign-in",
          url: portal(env) + invitePath + "?token=" + encodeURIComponent(token),
          expiresIn: lifetime,
        }),
      }),
    );
    return sent.ok;
  } catch {
    return false;
  }
}
const invalid = () =>
  page(
    "Invite unavailable",
    `<p>This link has expired or was replaced. Ask the account owner to resend it.</p>`,
    410,
  );

export async function inviteRoute(
  req: Request,
  env: HostedEnv,
  owner: Customer | null,
) {
  if (!budgetInvitesEnabled(env))
    return new Response("Not found", { status: 404 });
  const url = new URL(req.url),
    post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  if (post) checkOrigin(req);
  if (url.pathname === managePath) {
    if (!owner)
      return redirect("/cloud/start?next=" + encodeURIComponent(managePath));
    const invite = await pendingBudgetInvite(env, owner.id);
    if (!invite) return redirect("/cloud/account");
    if (post) {
      const form = new URLSearchParams(await readText(req, 4096));
      assert(
        form.get("flow") === invite.digest,
        409,
        "Invitation changed. Reload.",
      );
      const session = await hash(readCookie(req, "session"));
      assert(
        await env.CONTROL.prepare(
          "SELECT 1 FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>?",
        )
          .bind(session, owner.id, portal(env), now() + 86400 - 600)
          .first(),
        403,
        "Sign in again before changing your invitation.",
      );
      if (form.get("action") === "cancel") {
        await env.CONTROL.prepare(
          "DELETE FROM suite_budget_invites WHERE sponsor=? AND digest=?",
        )
          .bind(owner.id, invite.digest)
          .run();
        return redirect("/cloud/account");
      }
      assert(
        form.get("action") === "resend" || form.get("action") === "change",
        400,
        "Unknown action.",
      );
      const nextEmail =
        form.get("action") === "change"
          ? recipientEmail(form.get("email") ?? "")
          : invite.email;
      assert(nextEmail, 400, "Enter a valid Budget email.");
      const sent = await sendBudgetInvite(env, owner, nextEmail, invite.digest);
      return redirect(managePath + (sent ? "?sent=1" : "?failed=1"));
    }
    return page(
      "Budget invitation",
      `<p>${url.searchParams.has("failed") ? "Invitation could not be sent. Try again." : url.searchParams.has("sent") ? "Invitation sent." : "Waiting for Budget sign-in."}</p><p class="security-account"><strong>${escape(invite.email)}</strong></p><p>Accept the invitation before activating the plan, or cancel to use one login.</p><form method="post" class="signup-profile"><input type="hidden" name="flow" value="${escape(invite.digest)}"><button name="action" value="resend">Resend invite</button><button name="action" value="cancel">Cancel invitation</button></form><details><summary>Change email</summary><form method="post" class="signup-profile"><input type="hidden" name="flow" value="${escape(invite.digest)}"><label>Budget email<input type="email" name="email" maxlength="254" required value="${escape(invite.email)}"></label><button name="action" value="change">Send new invite</button></form></details><a href="/cloud/account">Back to account</a>`,
    );
  }
  assert(url.pathname === invitePath, 404, "Not found.");
  const raw = url.searchParams.get("token");
  if (raw && !post) {
    if (
      !/^[A-Za-z0-9_-]{30,100}$/.test(raw) ||
      !(await findInvite(env, await hash(raw)))
    )
      return invalid();
    // Remove the sensitive URL before rendering. GET merely lands, so email
    // scanners cannot consume an invitation.
    return redirect(invitePath, cookie(tokenCookie, raw, lifetime));
  }
  const token = readCookie(req, tokenCookie);
  const invite = token && (await findInvite(env, await hash(token)));
  if (!invite) return invalid();
  if (!post)
    return page(
      "Set up your Budget sign-in",
      `<p>Continue with <strong>${escape(invite.email)}</strong>.</p><form method="post"><button>Choose a sign-in method</button></form>`,
    );
  return startIdentity(env, req, undefined, undefined, undefined, undefined, {
    digest: invite.digest,
  });
}

// Called only after the ordinary browser-bound OIDC exchange has returned
// a verified stable provider subject and the exact invited email.
export async function acceptBudgetInvite(
  env: HostedEnv,
  req: Request,
  digest: string,
  subject: string,
  email: string,
  name?: string,
  setupMfa = false,
) {
  assert(budgetInvitesEnabled(env), 404, "Not found.");
  const invite = await findInvite(env, digest);
  assert(
    invite && (await hash(readCookie(req, tokenCookie))) === digest,
    410,
    "Invitation expired. Ask the owner to resend it.",
  );
  assert(
    email.toLowerCase() === invite.email.toLowerCase(),
    403,
    "Use the email address on your Budget invitation.",
  );
  assert(
    !setupMfa,
    409,
    "Additional local factor setup is not available in this test flow.",
  );
  assert(
    await canSplitNewSuite(env, invite.sponsor),
    409,
    "This suite is no longer eligible. No account was linked.",
  );
  const personal = id();
  const [created, consumed, pair] = await env.CONTROL.batch([
    env.CONTROL.prepare(
      `INSERT INTO customers(id,subject,email,display_name)
  SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM suite_budget_invites i JOIN customers c ON i.sponsor=c.id
   WHERE i.digest=? AND i.email=? COLLATE NOCASE AND i.expires>? AND i.sponsor_version=c.security_version)
   AND NOT EXISTS(SELECT 1 FROM customers WHERE subject=? OR email=? COLLATE NOCASE)
   AND NOT EXISTS(SELECT 1 FROM login_identities WHERE subject=?)
   AND NOT EXISTS(SELECT 1 FROM login_identity_emails WHERE email=? COLLATE NOCASE)
   AND NOT EXISTS(SELECT 1 FROM retired_budget_login_subjects WHERE subject=?) RETURNING id`,
    ).bind(
      personal,
      subject,
      email,
      signupProfile.safeParse({ displayName: name }).data?.displayName ?? "",
      digest,
      email,
      now(),
      subject,
      email,
      subject,
      email,
      subject,
    ),
    env.CONTROL.prepare(
      "DELETE FROM suite_budget_invites WHERE digest=? AND EXISTS(SELECT 1 FROM customers WHERE id=?) RETURNING sponsor",
    ).bind(digest, personal),
    env.CONTROL.prepare(
      `INSERT INTO suite_budget_logins(sponsor,personal,budget_audience,portal_audience)
  SELECT ?,id,?,? FROM customers WHERE id=? RETURNING personal`,
    ).bind(
      invite.sponsor,
      env.BUDGET_ORIGIN!,
      portal(env) + "#budget_portal",
      personal,
    ),
    recordLoginEmail(env, subject, email, personal),
  ]);
  assert(
    created.results.length && consumed.results.length && pair.results.length,
    409,
    "This sign-in could not be connected. Choose the invited verified identity or ask the owner for help.",
  );
  // An email invite may be opened in a fresh browser. Start at Budget so it
  // creates its own browser-bound nonce; the portal handoff cannot begin directly.
  const response = await finishSession(env, personal, 0);
  response.headers.append("Set-Cookie", cookie(tokenCookie, "", 0));
  return response;
}
