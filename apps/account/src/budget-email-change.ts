import { assert, hash, now, randomToken, readText } from "../../finance/src/server/util";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import {
  cookie,
  portal,
  readCookie,
  redirect,
  startIdentity,
  customer,
  challenge,
  consume,
  afterPrimary,
  type Customer,
  type HostedEnv,
} from "./control";
import { budgetInvitesEnabled, recipientEmail } from "./budget-invites";
import { budgetLoginFor } from "./suite-identities";
import { escape, page } from "./html";

export const budgetEmailPath = "/cloud/signup/budget-email";
const acceptPath = budgetEmailPath + "/accept";
const tokenCookie = "budget_email";
const reviewCookie = "budget_email_review";
const lifetime = 1800;
type Change = {
  personal: string;
  old_subject: string;
  old_email: string;
  owner_version: number;
  new_email: string;
  digest: string;
  expires: number;
};
export type BudgetEmailProof =
  | { mode: "owner"; personal?: string; sponsor?: string; session?: string }
  | { mode: "replacement"; digest: string };

function currentChange(env: HostedEnv, personal: string) {
  return env.CONTROL.prepare(
    "SELECT * FROM suite_budget_email_changes WHERE personal=?",
  )
    .bind(personal)
    .first<Change>();
}
function verifiedChange(env: HostedEnv, digest: string) {
  return env.CONTROL.prepare(
    `SELECT ch.* FROM suite_budget_email_changes ch JOIN customers c ON c.id=ch.personal
 JOIN suite_budget_logins l ON l.personal=c.id WHERE digest=? AND expires>? AND c.security_version=ch.owner_version
 AND c.subject=ch.old_subject AND c.email=ch.old_email COLLATE NOCASE AND l.state='active'`,
  )
    .bind(digest, now())
    .first<Change>();
}
const expired = () =>
  page(
    "Change expired",
    "<p>Ask the current Budget owner to start again.</p>",
    410,
  );
async function mail(env: HostedEnv, data: object) {
  try {
    return (
      await env.BUDGET_INVITE_MAIL!.fetch(
        new Request("https://budget-invite.internal.invalid/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
      )
    ).ok;
  } catch {
    return false;
  }
}
async function freshOwner(env: HostedEnv, req: Request, c: Customer) {
  const digest = await hash(readCookie(req, "budget_portal"));
  return env.CONTROL.prepare(
    "SELECT 1 FROM sessions s JOIN customers c ON c.id=s.customer WHERE s.digest=? AND s.customer=? AND s.audience=? AND s.expires>? AND c.security_version=?",
  )
    .bind(
      digest,
      c.id,
      portal(env) + "#budget_portal",
      now() + 86400 - 600,
      c.security_version,
    )
    .first();
}

export async function budgetEmailRoute(
  req: Request,
  env: HostedEnv,
  work: Customer | null,
) {
  if (!budgetInvitesEnabled(env))
    return new Response("Not found", { status: 404 });
  const url = new URL(req.url),
    post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  if (post) checkOrigin(req);
  if (url.pathname === acceptPath) {
    const raw = url.searchParams.get("token");
    if (raw && !post) {
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(raw) ||
        !(await verifiedChange(env, await hash(raw)))
      )
        return expired();
      return redirect(acceptPath, cookie(tokenCookie, raw, lifetime));
    }
    const token = readCookie(req, tokenCookie);
    const change = token && (await verifiedChange(env, await hash(token)));
    if (!change) return expired();
    if (!post)
      return page(
        "Verify new Budget sign-in",
        `<p>Continue with <strong>${escape(change.new_email)}</strong>.</p><form method="post"><button>Choose a sign-in method</button></form>`,
      );
    return startIdentity(
      env,
      req,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { mode: "replacement", digest: change.digest },
    );
  }
  if (url.pathname === acceptPath + "/review") {
    const token = readCookie(req, tokenCookie);
    const change = token && (await verifiedChange(env, await hash(token)));
    if (!change) return expired();
    const raw = readCookie(req, reviewCookie),
      digest = await hash(raw);
    const pending = await env.CONTROL.prepare(
      "SELECT payload FROM challenges WHERE digest=? AND audience='budget-email-review' AND expires>?",
    )
      .bind(digest, now())
      .first<{ payload: string }>();
    if (!pending) return expired();
    const proof = JSON.parse(pending.payload) as {
      invite: string;
      subject: string;
      email: string;
    };
    if (
      proof.invite !== change.digest ||
      proof.email.toLowerCase() !== change.new_email.toLowerCase()
    )
      return expired();
    if (!post)
      return page(
        "Confirm new Budget login",
        `<p><strong>${escape(change.new_email)}</strong></p><p>This replaces the previous login and signs it out. Your budget is unchanged.</p><form method="post"><input name="flow" type="hidden" value="${digest}"><button>Confirm change</button></form>`,
      );
    const form = new URLSearchParams(await readText(req, 2048));
    assert(form.get("flow") === digest, 403, "Restart verification.");
    // One update is the transactional commit (migration 0016 also validates
    // collision, current identity, active pair and version, then revokes).
    const committed = await env.CONTROL.prepare(
      `UPDATE suite_budget_email_changes SET confirmed_subject=?
   WHERE digest=? AND expires>? AND EXISTS(SELECT 1 FROM challenges WHERE digest=? AND audience='budget-email-review' AND expires>?)
   RETURNING personal`,
    )
      .bind(proof.subject, change.digest, now(), digest, now())
      .first();
    assert(committed, 409, "Budget change expired or was cancelled.");
    await env.CONTROL.prepare(
      "DELETE FROM challenges WHERE digest=? AND audience='budget-email-review'",
    )
      .bind(digest)
      .run();
    // The old owner receives notice after committed replacement. No link,
    // password or ledger data is sent. Notification failure cannot roll back.
    await mail(env, {
      to: change.old_email,
      subject: "Your Phooey Budget sign-in changed",
      notice:
        "Your Budget sign-in email was changed. If this wasn’t you, contact support.",
    });
    const response = await afterPrimary(
      env,
      change.personal,
      false,
      change.owner_version + 1,
      "/cloud/budget",
    );
    response.headers.append("Set-Cookie", cookie(tokenCookie, "", 0));
    response.headers.append("Set-Cookie", cookie(reviewCookie, "", 0));
    return response;
  }
  assert(
    url.pathname === budgetEmailPath ||
      url.pathname === budgetEmailPath + "/reauth",
    404,
    "Not found.",
  );
  const personal = await customer(env, req, "budget_portal");
  const workLink = work && (await budgetLoginFor(env, work.id, "sponsor"));
  const link = personal && (await budgetLoginFor(env, personal.id, "personal"));
  const scoped =
    personal &&
    link?.state === "active" &&
    link.portal_audience === portal(env) + "#budget_portal" &&
    (!workLink || link.sponsor === work!.id);
  if (url.pathname.endsWith("/reauth")) {
    assert(!post, 405, "Use GET.");
    const target = scoped ? personal!.id : workLink?.personal;
    return startIdentity(
      env,
      req,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        mode: "owner",
        personal: target,
        ...(workLink
          ? {
              sponsor: work!.id,
              session: await hash(readCookie(req, "session")),
            }
          : {}),
      },
    );
  }
  if (!scoped || !(await freshOwner(env, req, personal!))) {
    assert(!post, 403, "Sign in as the current Budget owner.");
    return page(
      "Change Budget login",
      '<p>Sign in as the current Budget owner to change this email.</p><a class="button" href="' +
        budgetEmailPath +
        '/reauth">Verify Budget sign-in</a>',
    );
  }
  const existing = await currentChange(env, personal!.id);
  if (!post) {
    return page(
      "Change Budget login",
      `<p class="security-account"><strong>${escape(personal!.email)}</strong></p>${existing ? `<p>Awaiting verification at <strong>${escape(existing.new_email)}</strong>. Your current login still works.</p><form method="post"><input type="hidden" name="action" value="cancel"><input type="hidden" name="flow" value="${existing.digest}"><button>Cancel change</button></form>` : `<form class="signup-profile" method="post"><label>New email<input name="email" type="email" maxlength="254" required></label><label class="signup-mfa"><input type="checkbox" name="own" value="1" required><span>This is my email address.</span></label><button>Send verification link</button></form>`}${url.searchParams.has("failed") ? "<p role='alert'>Could not send the link. Cancel and try again.</p>" : ""}<a href="${escape(env.BUDGET_ORIGIN!)}">Back to Budget</a>`,
    );
  }
  const form = new URLSearchParams(await readText(req, 4096));
  if (form.get("action") === "cancel") {
    assert(
      existing && form.get("flow") === existing.digest,
      409,
      "Change already updated.",
    );
    await env.CONTROL.prepare(
      "DELETE FROM suite_budget_email_changes WHERE personal=? AND digest=?",
    )
      .bind(personal!.id, existing.digest)
      .run();
    return redirect(budgetEmailPath);
  }
  const email = recipientEmail(form.get("email") ?? "");
  assert(
    email && email !== personal!.email.toLowerCase() && form.get("own") === "1",
    400,
    "Enter another email you own.",
  );
  assert(!existing, 409, "Cancel the pending change first.");
  assert(
    await env.CONTROL.prepare(
      "SELECT 1 FROM login_identities WHERE customer=? AND subject=? AND (SELECT count(*) FROM login_identities WHERE customer=?)=1",
    )
      .bind(personal!.id, personal!.subject, personal!.id)
      .first(),
    409,
    "Multiple sign-in methods need a separate security review.",
  );
  await rateLimit(env.CONTROL, "budget-email:" + personal!.id, 5, 3600);
  await rateLimit(
    env.CONTROL,
    "budget-email-inbox:" + (await hash(email)),
    5,
    3600,
  );
  const raw = randomToken(),
    digest = await hash(raw);
  const session = await hash(readCookie(req, "budget_portal"));
  const inserted = await env.CONTROL.prepare(
    `INSERT INTO suite_budget_email_changes(personal,old_subject,old_email,owner_version,new_email,digest,expires)
 SELECT c.id,c.subject,c.email,c.security_version,?,?,? FROM customers c JOIN suite_budget_logins l ON l.personal=c.id
 WHERE c.id=? AND c.security_version=? AND l.state='active'
 AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=c.id AND audience=l.portal_audience AND expires>?)
 AND (SELECT count(*) FROM login_identities WHERE customer=c.id)=1
 ON CONFLICT(personal) DO NOTHING RETURNING personal`,
  )
    .bind(
      email,
      digest,
      now() + lifetime,
      personal!.id,
      personal!.security_version,
      session,
      now() + 86400 - 600,
    )
    .first();
  assert(inserted, 409, "Sign-in changed. Try again.");
  const sent = await mail(env, {
    to: email,
    subject: "Verify your new Phooey Budget login",
    url: portal(env) + acceptPath + "?token=" + encodeURIComponent(raw),
    expiresIn: lifetime,
  });
  return redirect(budgetEmailPath + (sent ? "?sent=1" : "?failed=1"));
}

// Entry from the ordinary OIDC callback. No new identity is granted a session
// until the invitation is consumed at the explicit confirmation screen.
export async function finishBudgetEmailProof(
  env: HostedEnv,
  req: Request,
  proof: BudgetEmailProof,
  subject: string,
  email: string,
) {
  assert(budgetInvitesEnabled(env), 404, "Not found.");
  if (proof.mode === "owner") {
    const identity = await env.CONTROL.prepare(
      `SELECT c.* FROM hosted_accounts c JOIN login_identities i ON i.customer=c.id
  JOIN suite_budget_logins l ON l.personal=c.id WHERE i.subject=? AND l.state='active'`,
    )
      .bind(subject)
      .first<Customer>();
    assert(
      identity && (!proof.personal || identity.id === proof.personal),
      403,
      "Use the current Budget sign-in.",
    );
    const pair = await budgetLoginFor(env, identity.id, "personal");
    if (proof.sponsor) {
      const work = await customer(env, req);
      assert(
        work?.id === proof.sponsor &&
          pair?.sponsor === work.id &&
          proof.session === (await hash(readCookie(req, "session"))),
        403,
        "Use the linked Budget sign-in.",
      );
    }
    return afterPrimary(
      env,
      identity.id,
      false,
      identity.security_version,
      budgetEmailPath,
    );
  }
  const change = await verifiedChange(env, proof.digest);
  assert(
    change && (await hash(readCookie(req, tokenCookie))) === proof.digest,
    410,
    "Budget change expired.",
  );
  assert(
    email.toLowerCase() === change.new_email.toLowerCase(),
    403,
    "Use the new verified email.",
  );
  const collision = await env.CONTROL.prepare(
    `SELECT 1 FROM customers WHERE id<>? AND (subject=? OR email=? COLLATE NOCASE)
 UNION ALL SELECT 1 FROM login_identities WHERE customer<>? AND subject=?
 UNION ALL SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject WHERE i.customer<>? AND e.email=? COLLATE NOCASE
 UNION ALL SELECT 1 FROM retired_budget_login_subjects WHERE subject=? LIMIT 1`,
  )
    .bind(
      change.personal,
      subject,
      email,
      change.personal,
      subject,
      change.personal,
      email,
      subject,
    )
    .first();
  assert(
    !collision,
    409,
    "That identity is already used. Choose an email you own.",
  );
  const review = await challenge(
    env,
    "budget-email-review",
    { invite: change.digest, subject, email },
    600,
  );
  const response = redirect(
    acceptPath + "/review",
    cookie(reviewCookie, review, 600),
  );
  response.headers.append("Set-Cookie", cookie("login", "", 0));
  return response;
}
