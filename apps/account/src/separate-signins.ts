import { assert, hash, id, now, readText } from "../../finance/src/server/util";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import {
  cookie,
  portal,
  readCookie,
  redirect,
  signInDestination,
  signupProfile,
  startIdentity,
  type Customer,
  type HostedEnv,
} from "./control";
import { escape, page } from "./html";
import { budgetInvitesEnabled } from "./budget-invites";
import { budgetEmailPath } from "./budget-email-change";
import { recordLoginEmail } from "./identities";
import {
  budgetLoginFor,
  canSplitNewSuite,
  dedicatedBudgetEnabled,
} from "./suite-identities";

const setupPath = "/cloud/signup/separate";
const reviewPath = setupPath + "/review";
const reviewCookie = "budget_review";
const restart = () =>
  page(
    "Setup expired",
    '<p>Start again from your work sign-in.</p><a class="button" href="/cloud/signup?signins=separate&amp;next=/cloud/signup/separate">Start again</a>',
    410,
  );

export function signupChoices(req: Request) {
  const next = signInDestination(
    new URL(req.url).searchParams.get("next") ?? undefined,
  );
  return page(
    "Choose your sign-ins",
    `
    <p class="page-lead">One subscription. Choose how you access your Phooey apps.</p>
    <div class="signup-choices">
      <a class="signup-choice" href="/cloud/signup?signins=shared&amp;next=${escape(encodeURIComponent(next))}">
        <strong>One sign-in <small>Recommended</small></strong><span>Use the same verified email and sign-in method for all three apps.</span>
        <span class="signup-products"><i>Finance</i><i>Invoicer</i><i class="budget">Budget</i></span>
      </a>
      <a class="signup-choice" href="/cloud/signup?signins=separate&amp;next=/cloud/signup/separate">
        <strong>Separate sign-ins</strong><span>Use one verified login for Finance and Invoicer, and another for Budget. The work sign-in manages your plan.</span>
        <span class="signup-products"><i>Finance</i><i>Invoicer</i><i class="budget">Budget</i></span>
      </a>
    </div><p class="page-footnote">Separate sign-ins are in local integration testing and do not create a second subscription.</p>
    <a href="/cloud/start?next=${escape(encodeURIComponent(next))}">Already have an account? Sign in.</a>`,
  );
}

async function currentWorkSession(env: HostedEnv, req: Request, c: Customer) {
  const digest = await hash(readCookie(req, "session"));
  return (await env.CONTROL.prepare(
    "SELECT 1 FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>?",
  )
    .bind(digest, c.id, portal(env), now() + 86400 - 600)
    .first())
    ? digest
    : null;
}

export async function separateSignup(
  req: Request,
  env: HostedEnv,
  owner: Customer | null,
) {
  if (!dedicatedBudgetEnabled(env))
    return new Response("Not found", { status: 404 });
  const path = new URL(req.url).pathname;
  const post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  if (post) checkOrigin(req);
  if (!owner)
    return redirect("/cloud/start?next=" + encodeURIComponent(setupPath));
  assert(
    await canSplitNewSuite(env, owner.id),
    409,
    "Separate sign-ins are available in this test only for new accounts. Existing budgets and subscriptions are unchanged.",
  );
  const session = await currentWorkSession(env, req, owner);
  if (!session) return restart();

  if (path === setupPath && !post) {
    return page(
      "Set up your Budget sign-in",
      `
      <p class="page-lead">Choose a different verified email or provider sign-in for your personal budget.</p>
      <section class="signup-identity"><strong>Finance + Invoicer</strong><span>${escape(owner.email)}</span><small>Verified · manages your subscription</small></section>
      <p>We'll verify the second identity before you confirm. There is still one subscription, and the Budget login cannot access business records.</p>
      <form method="post" action="${setupPath}/start"><button type="submit">Verify Budget sign-in</button></form>
      <a href="/cloud/account">Skip for now — keep one sign-in</a>`,
    );
  }
  if (path === setupPath + "/start" && post) {
    await rateLimit(env.CONTROL, "separate-budget:" + owner.id, 10, 600);
    const url = new URL(req.url);
    url.searchParams.set("next", setupPath);
    return startIdentity(
      env,
      new Request(url, { headers: req.headers }),
      undefined,
      undefined,
      {
        owner: owner.id,
        version: owner.security_version,
        session,
      },
    );
  }
  assert(path === reviewPath, 404, "Not found.");
  const raw = readCookie(req, reviewCookie);
  const flow = await hash(raw);
  const pending = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='budget-separate-review' AND expires>?",
  )
    .bind(flow, now())
    .first<{ payload: string }>();
  if (!pending) return restart();
  const second = JSON.parse(pending.payload) as {
    customer: string;
    version: number;
    session: string;
    subject: string;
    email: string;
    name?: string;
  };
  if (
    second.customer !== owner.id ||
    second.version !== owner.security_version ||
    second.session !== session
  )
    return restart();
  const form = post ? new URLSearchParams(await readText(req, 4096)) : null;
  if (post && form?.get("flow") !== flow) return restart();
  if (form?.get("cancel") === "1") {
    // Cancellation removes only this browser-bound pending proof.
    await env.CONTROL.prepare(
      "DELETE FROM challenges WHERE digest=? AND audience='budget-separate-review'",
    )
      .bind(flow)
      .run();
    return redirect("/cloud/account", cookie(reviewCookie, "", 0));
  }
  const name = form?.get("name") ?? second.name ?? "";
  const data = signupProfile.safeParse({ displayName: name });
  if (!post || !data.success) {
    return page(
      "Review separate sign-ins",
      `
      <section class="signup-identity"><strong>Finance + Invoicer</strong><span>${escape(owner.email)}</span><small>Verified · manages your subscription</small></section>
      <section class="signup-identity"><strong>Budget</strong><span>${escape(second.email)}</span><small>Verified · personal budget only</small></section>
      <p>One subscription. These two sign-ins will open their designated products only.</p>
      <form class="signup-profile" method="post" action="${reviewPath}">
        <input type="hidden" name="flow" value="${flow}">
        ${post ? '<p role="alert">Enter your name using up to 80 characters.</p>' : ""}
        <label>Budget profile name<input name="name" autocomplete="name" maxlength="80" required value="${escape(name)}"></label>
        <p class="page-footnote">By setting up separate sign-ins, you confirm you’re at least 18 and agree to our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/terms/">Terms of Service</a>. Read our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/privacy/">Privacy Policy</a>.</p>
        <button type="submit">Confirm separate sign-ins</button>
      </form>
      <form method="post" action="${reviewPath}"><input type="hidden" name="flow" value="${flow}"><button name="cancel" value="1" type="submit">Cancel setup</button></form>`,
      post ? 400 : 200,
    );
  }

  // This is a LOCAL-ONLY gated experiment. The insertion that creates the
  // principal also checks the current primary session, proof, and all identity
  // collisions. The pair trigger rechecks eligibility against the current DB.
  // D1 batch runs as one transaction; a failure in the pair/record rolls back
  // the customer insert as well. Never activate a link based on a typed email.
  const personal = id();
  const [person, pair] = await env.CONTROL.batch([
    env.CONTROL.prepare(
      `INSERT INTO customers(id,subject,email,display_name)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM customers WHERE id=? AND security_version=?)
       AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>?)
       AND EXISTS(SELECT 1 FROM challenges WHERE digest=? AND audience='budget-separate-review' AND expires>?)
       AND NOT EXISTS(SELECT 1 FROM customers WHERE subject=? OR email=? COLLATE NOCASE)
       AND NOT EXISTS(SELECT 1 FROM login_identities WHERE subject=?)
       AND NOT EXISTS(SELECT 1 FROM login_identity_emails WHERE email=? COLLATE NOCASE)
       RETURNING id`,
    ).bind(
      personal,
      second.subject,
      second.email,
      data.data.displayName,
      owner.id,
      owner.security_version,
      session,
      owner.id,
      portal(env),
      now() + 86400 - 600,
      flow,
      now(),
      second.subject,
      second.email,
      second.subject,
      second.email,
    ),
    env.CONTROL.prepare(
      `INSERT INTO suite_budget_logins(sponsor,personal,budget_audience,portal_audience)
     SELECT ?,id,?,? FROM customers WHERE id=? RETURNING personal`,
    ).bind(
      owner.id,
      env.BUDGET_ORIGIN!,
      portal(env) + "#budget_portal",
      personal,
    ),
    recordLoginEmail(env, second.subject, second.email, personal),
    env.CONTROL.prepare(
      "DELETE FROM challenges WHERE digest=? AND audience='budget-separate-review'",
    ).bind(flow),
  ]);
  assert(
    person.results.length && pair.results.length,
    409,
    "That sign-in could not be connected. Start again.",
  );
  return redirect(
    "/cloud/signup/separate/complete",
    cookie(reviewCookie, "", 0),
  );
}

export function separateComplete(req: Request, env: HostedEnv) {
  if (!dedicatedBudgetEnabled(env) || req.method !== "GET")
    return new Response("Not found", { status: 404 });
  return page(
    "Your sign-ins are separate",
    `<p>Your work sign-in manages Finance, Invoicer and the shared plan. Sign in independently to Budget with your verified Budget identity.</p><div class="actions"><a class="button" href="/cloud/account">Continue to subscription</a><a href="${escape(env.BUDGET_ORIGIN! + "/auth/login")}">Open Budget</a></div><p class="page-footnote">Local integration preview. Before release, add separate security settings, recovery and closure support.</p>`,
  );
}

const managePath = setupPath + "/manage";
const manageReview = managePath + "/review";

/** Sponsor controls availability, but never acquires the personal household.
 * Reconnect requires the exact independently verified original principal. */
export async function manageSeparate(
  req: Request,
  env: HostedEnv,
  owner: Customer | null,
) {
  if (!dedicatedBudgetEnabled(env))
    return new Response("Not found", { status: 404 });
  if (!owner)
    return redirect("/cloud/start?next=" + encodeURIComponent(managePath));
  const link = await budgetLoginFor(env, owner.id, "sponsor");
  assert(link, 404, "No separate Budget sign-in.");
  const path = new URL(req.url).pathname,
    post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  if (post) checkOrigin(req);
  const session = await currentWorkSession(env, req, owner);
  if (!session) {
    assert(!post, 403, "Sign in again before changing the Budget login.");
    return page(
      "Confirm your work sign-in",
      '<p>Sign in again before managing the separate Budget login.</p><a class="button" href="/cloud/security/reauth?next=/cloud/signup/separate/manage">Sign in again</a>',
    );
  }
  if (path === managePath && !post) {
    return page(
      "Manage Budget sign-in",
      `
      <p>Budget access is ${link.state === "active" ? "active" : "suspended"}.</p>
      ${budgetInvitesEnabled(env)&&link.state==="active"?`<p><a href="${budgetEmailPath}">Change email</a></p>`:""}
      <form method="post" action="${managePath}">${
        link.state === "active"
          ? '<p>Suspending signs the personal identity out of Budget. It does not delete the budget or give the work sign-in access.</p><label><input name="confirm" type="checkbox" value="1" required> Suspend Budget access and revoke its sessions</label><button name="action" value="suspend">Suspend Budget sign-in</button>'
          : '<p>To restore access, independently verify the original Budget sign-in. Existing personal records are preserved.</p><button name="action" value="reconnect">Verify Budget sign-in</button>'
      }</form>
      <a href="/cloud/account">Back to account settings</a>`,
    );
  }
  if (path === managePath && post) {
    const form = new URLSearchParams(await readText(req, 1024));
    if (form.get("action") === "suspend") {
      assert(
        link.state === "active" && form.get("confirm") === "1",
        400,
        "Confirm suspension.",
      );
      const row = await env.CONTROL.prepare(
        `UPDATE suite_budget_logins SET state='suspended' WHERE sponsor=? AND personal=? AND state='active'
         AND EXISTS(SELECT 1 FROM customers WHERE id=? AND security_version=?)
         AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>?) RETURNING personal`,
      )
        .bind(
          owner.id,
          link.personal,
          owner.id,
          owner.security_version,
          session,
          owner.id,
          portal(env),
          now() + 86400 - 600,
        )
        .first();
      assert(row, 409, "Budget sign-in changed. Review it again.");
      return redirect(managePath);
    }
    assert(
      form.get("action") === "reconnect" && link.state === "suspended",
      409,
      "Budget sign-in changed.",
    );
    await rateLimit(env.CONTROL, "separate-budget:" + owner.id, 10, 600);
    const personal = await env.CONTROL.prepare(
      "SELECT security_version FROM customers WHERE id=?",
    )
      .bind(link.personal)
      .first<{ security_version: number }>();
    assert(personal, 409, "Budget identity unavailable.");
    const url = new URL(req.url);
    url.searchParams.set("next", managePath);
    return startIdentity(
      env,
      new Request(url, { headers: req.headers }),
      undefined,
      undefined,
      {
        owner: owner.id,
        version: owner.security_version,
        session,
        reconnect: {
          personal: link.personal,
          version: personal.security_version,
        },
      },
    );
  }
  assert(path === manageReview, 404, "Not found.");
  const flow = await hash(readCookie(req, reviewCookie));
  const pending = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='budget-separate-reconnect' AND expires>?",
  )
    .bind(flow, now())
    .first<{ payload: string }>();
  if (!pending) return restart();
  const proof = JSON.parse(pending.payload) as {
    customer: string;
    version: number;
    session: string;
    personal: string;
    personalVersion: number;
    subject: string;
    email: string;
  };
  assert(
    link.state === "suspended" &&
      proof.customer === owner.id &&
      proof.version === owner.security_version &&
      proof.session === session &&
      proof.personal === link.personal,
    409,
    "Budget sign-in changed.",
  );
  if (!post)
    return page(
      "Restore Budget access",
      `
    <section class="signup-identity"><strong>Budget</strong><span>${escape(proof.email)}</span><small>Original sign-in verified</small></section>
    <p>Restore access to the existing personal budget. No new account, payment or data transfer is made.</p>
    <form method="post" action="${manageReview}"><input type="hidden" name="flow" value="${flow}"><button name="action" value="restore" type="submit">Restore Budget sign-in</button><button name="action" value="cancel" type="submit">Cancel</button></form>`,
    );
  const form = new URLSearchParams(await readText(req, 1024));
  if (form.get("flow") !== flow) return restart();
  if (form.get("action") === "cancel") {
    await env.CONTROL.prepare(
      "DELETE FROM challenges WHERE digest=? AND audience='budget-separate-reconnect'",
    )
      .bind(flow)
      .run();
    return redirect(managePath, cookie(reviewCookie, "", 0));
  }
  assert(form.get("action") === "restore", 400, "Confirm restoration.");
  const [restored] = await env.CONTROL.batch([
    env.CONTROL.prepare(
      `UPDATE suite_budget_logins SET state='active' WHERE sponsor=? AND personal=? AND state='suspended'
      AND EXISTS(SELECT 1 FROM challenges WHERE digest=? AND audience='budget-separate-reconnect' AND expires>?)
      AND EXISTS(SELECT 1 FROM customers WHERE id=? AND security_version=?)
      AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>?)
      AND EXISTS(SELECT 1 FROM customers c JOIN login_identities i ON i.customer=c.id
        WHERE c.id=? AND c.security_version=? AND i.subject=?
        AND NOT EXISTS(SELECT 1 FROM login_totp WHERE customer=c.id)
        AND NOT EXISTS(SELECT 1 FROM login_keys WHERE customer=c.id AND role='second'))
      RETURNING personal`,
    ).bind(
      owner.id,
      proof.personal,
      flow,
      now(),
      owner.id,
      owner.security_version,
      session,
      owner.id,
      portal(env),
      now() + 86400 - 600,
      proof.personal,
      proof.personalVersion,
      proof.subject,
    ),
    env.CONTROL.prepare(
      "DELETE FROM challenges WHERE digest=? AND audience='budget-separate-reconnect'",
    ).bind(flow),
  ]);
  assert(restored.results.length, 409, "Budget identity changed. Start again.");
  return redirect(managePath, cookie(reviewCookie, "", 0));
}
