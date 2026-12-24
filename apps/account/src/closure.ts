import { bucketMarker, workspaceObject } from "../../finance/src/server/file-identity";
import { workspaceService } from "./product-routing";
import { assert, hash, id, now, randomToken, readText } from "../../finance/src/server/util";
import { rateLimit } from "../../finance/src/server/auth";
import { closeBilling } from "./billing";
import {
  challenge,
  consume,
  cookie,
  portal,
  identityNamespace,
  readCookie,
  redirect,
  type HostedEnv,
  type Customer,
  type Slot,
} from "./control";
import { escape, form, page } from "./html";
import { freshSession } from "./identities";
import { invoiceEntry } from "./invoicer-domain";

type Closure = {
  customer: string;
  workspace: string | null;
  household: string | null;
  stage: "billing" | "workspace" | "identity" | "budget" | "complete";
  lease: number;
  started: number;
};
type Household = { id: string; label: string };
const serviceOrigin = "https://closure-internal.invalid";
const receiptCookie = "closure";
const statusPath = "/cloud/closure/status";
const confirmation = "CLOSE MY ACCOUNT";

async function impact(env: HostedEnv, c: Customer) {
  const db = env.CONTROL;
  const [slot, home, others] = await Promise.all([
    db
      .prepare("SELECT * FROM workspaces WHERE owner=?")
      .bind(c.id)
      .first<Slot>(),
    db
      .prepare(
        "SELECT id,label FROM budget_households WHERE owner=? AND state IN ('active','deleting')",
      )
      .bind(c.id)
      .first<Household>(),
    db
      .prepare(
        "SELECT m.household,h.label FROM budget_members m JOIN budget_households h ON h.id=m.household WHERE m.person=? ORDER BY m.household",
      )
      .bind(c.id)
      .all<{ household: string; label: string }>(),
  ]);
  const people = home
    ? (
        await db
          .prepare(
            "SELECT person,name,role FROM budget_members WHERE household=? ORDER BY person",
          )
          .bind(home.id)
          .all<{ person: string; name: string; role: string }>()
      ).results
    : [];
  return {
    slot,
    home,
    others: others.results,
    people,
    billing: c.billing_revision,
    version: c.security_version,
  };
}
function link(url: string, label: string) {
  return '<a href="' + escape(url) + '">' + escape(label) + "</a>";
}
export async function closurePage(
  req: Request,
  env: HostedEnv,
  c: Customer,
  ctx: ExecutionContext,
) {
  assert(!(await env.CONTROL.prepare("SELECT 1 FROM suite_budget_logins WHERE sponsor=? OR personal=?").bind(c.id,c.id).first()),409,
    "Separate sign-ins need a separate account-closure review. No account data was changed.");
  const session = await hash(readCookie(req, "session"));
  const fresh = await freshSession(env, session);
  if (!fresh) {
    assert(
      req.method === "GET",
      403,
      "Sign in again before closing your account.",
    );
    return page(
      "Sign in again",
      "<p>Confirm your identity within ten minutes of closing your account.</p>" +
        (env.MELODY
          ? link("/cloud/security/reauth?next=/cloud/account", "Sign in again")
          : form("/cloud/logout", "Sign out to sign in again")),
      200,
      "security",
    );
  }
  const info = await impact(env, c);
  const digest = await hash(JSON.stringify(info));
  const { slot, home, people, others } = info;
  const unissued = await env.CONTROL.prepare(
    "SELECT 1 FROM suite_gifts WHERE buyer=? AND state='paid' AND digest IS NULL LIMIT 1",
  )
    .bind(c.id)
    .first();
  if (req.method === "POST") {
    assert(
      !unissued,
      409,
      "Issue and save the code for your purchased gift before closing.",
    );
    await rateLimit(env.CONTROL, "closure:" + c.id, 5, 300);
    const fields = new URLSearchParams(await readText(req, 1500));
    assert(
      fields.get("confirmation") === confirmation,
      400,
      "Type the confirmation exactly.",
    );
    const review = await consume(
      env,
      "close-account",
      fields.get("ticket") || "",
    );
    assert(
      review.session === session &&
        review.customer === c.id &&
        review.digest === digest,
      409,
      "Account details changed. Review closure again.",
    );
    const receipt = randomToken();
    // The INSERT and its trigger revoke access together. Recheck owner, billing,
    // session freshness and security version before queuing irreversible work.
    const job = await env.CONTROL.prepare(
      "INSERT INTO suite_closures(customer,receipt,workspace,household) SELECT c.id,?,?,? FROM customers c JOIN sessions s ON c.id=s.customer WHERE c.id=? AND c.security_version=? AND c.billing_revision=? AND s.digest=? AND s.expires>? AND (SELECT id FROM workspaces WHERE owner=c.id) IS ? AND (SELECT id FROM budget_households WHERE owner=c.id AND state IN ('active','deleting')) IS ? RETURNING customer",
    )
      .bind(
        await hash(receipt),
        slot?.id ?? null,
        home?.id ?? null,
        c.id,
        c.security_version,
        c.billing_revision,
        session,
        now() + 86400 - 600,
        slot?.id ?? null,
        home?.id ?? null,
      )
      .first();
    assert(job, 409, "Your account changed. Review closure again.");
    ctx.waitUntil(processClosure(env, c.id));
    const res = redirect(
      statusPath,
      cookie(receiptCookie, receipt, 30 * 86400),
    );
    for (const name of ["session", "dashboard", "pending", "ceremony", "login"])
      res.headers.append("Set-Cookie", cookie(name, "", 0));
    return res;
  }
  assert(req.method === "GET", 405, "Use GET or POST.");
  const ticket = await challenge(
    env,
    "close-account",
    { session, customer: c.id, digest },
    600,
  );
  const owned = slot
    ? "<li>Finance · your accounts, transactions, subscriptions to bank feeds, files, and assistant access.</li><li>Invoicer · any businesses, customers, invoices, API keys and branding stored in your workspace.</li>"
    : "";
  const shared = home
    ? "<li>Budget · " +
      escape(home.label) +
      " and its financial history. " +
      (people.length
        ? "Members losing access: " +
          people.map((p) => escape(p.name) + " (" + p.role + ")").join(", ") +
          "."
        : "No other members.") +
      "</li>"
    : "";
  const memberships = others.length
    ? "<p>Only your membership will be removed from " +
      others.map((h) => escape(h.label)).join(", ") +
      ". Other members keep their data.</p>"
    : "";
  const exports = [
    slot &&
      link(
        env.CANONICAL_APP === "true"
          ? "/api/backup"
          : slot.origin + "/api/backup",
        "Download Finance backup",
      ),
    slot &&
      link(
        invoiceEntry(env),
        "Open Invoicer to save invoices",
      ),
    home &&
      env.BUDGET_ORIGIN &&
      link(env.BUDGET_ORIGIN + "/#settings", "Budget settings · Data"),
  ]
    .filter(Boolean)
    .join(" · ");
  return page(
    "Close your account",
    "<p>This permanently closes " +
      escape(c.email) +
      " across the hosted suite and cancels your subscription. You will be signed out immediately.</p>" +
      "<h2>What will be deleted</h2><ul>" +
      owned +
      shared +
      "<li>Your hosted profile, sign-in methods and active sessions.</li></ul>" +
      memberships +
      (exports
        ? "<h2>Keep a copy</h2><p>" +
          exports +
          "</p><p>Save attachments separately. Already shared copies and records held by your payment provider may remain.</p>"
        : "") +
      (unissued
        ? '<p role="alert">You have a purchased gift without a code. ' +
          link("/cloud/gifts", "Issue and copy the gift code") +
          " before closing.</p>"
        : "") +
      "<p>You cannot undo closure. Keep the confirmation page open to check deletion progress.</p>" +
      (unissued
        ? ""
        : '<form method="post" action="/cloud/closure"><input type="hidden" name="ticket" value="' +
          escape(ticket) +
          '"><label>Type ' +
          confirmation +
          '<input required autocomplete="off" name="confirmation"></label><button>Close account permanently</button></form>'),
    200,
    "security",
  );
}

export async function closureStatus(req: Request, env: HostedEnv) {
  const receipt = readCookie(req, receiptCookie);
  const record =
    receipt &&
    (await env.CONTROL.prepare(
      "SELECT stage FROM suite_closures WHERE receipt=?",
    )
      .bind(await hash(receipt))
      .first<{ stage: string }>());
  assert(record, 404, "This account closure receipt is unavailable.");
  return record.stage === "complete"
    ? page(
        "Account closed",
        "<p>Your hosted account has been closed and active data removed. Some provider records may remain for their retention periods.</p>",
      )
    : page(
        "Account closure pending",
        "<p>You are signed out. We will keep retrying until billing cancellation and every deletion have finished.</p>" +
          link(statusPath, "Check status"),
        202,
      );
}

// This URL can be reached only through a direct binding to one workspace.
// A request alone never authorizes erasure. The authoritative owner and a
// pending closure with a current lease must both agree with this Worker.
export async function eraseWorkspace(
  req: Request,
  env: HostedEnv & { SUITE_FILES_BUCKET?: string; SUITE_HAS_INVOICER?: string },
) {
  const slot = env.WORKSPACE_ID;
  assert(
    slot &&
      /^[a-z][a-z0-9-]{0,23}$/.test(slot) &&
      req.method === "POST" &&
      req.url === serviceOrigin + "/workspace/" + slot,
    404,
    "Unavailable.",
  );
  const owner = req.headers.get("X-Closure-Owner");
  const row =
    owner &&
    (await env.CONTROL.prepare(
      "SELECT 1 FROM suite_closures c JOIN workspaces w ON w.id=c.workspace AND c.customer=w.owner WHERE c.customer=? AND w.id=? AND c.stage='workspace' AND c.lease>?",
    )
      .bind(owner, slot, now())
      .first());
  assert(row, 403, "No active closure for this assignment.");
  assert(
    (env.SUITE_HAS_INVOICER === "true" || env.SUITE_HAS_INVOICER === "false") &&
      slot !== "budget" &&
      env.FILES &&
      env.SUITE_FILES_BUCKET === "phooey-hosted-" + slot + "-files",
    503,
    "Verify the dedicated workspace bucket.",
  );
  if (env.SUITE_HAS_INVOICER === "true")
    assert(env.INVOICER, 503, "Invoicer is missing.");
  else assert(!env.INVOICER, 503, "Verify the Invoicer assignment.");
  assert(!await env.DB.prepare("SELECT 1 FROM jobs WHERE status='running' AND lease_until>unixepoch() LIMIT 1").first(),
    503, "Workspace jobs still active.");
  if (env.INVOICER) {
    assert(
      env.INVOICER_KEY && env.INVOICER_KEY.length >= 32,
      503,
      "Invoicer is not configured.",
    );
    const res = await env.INVOICER.fetch(
      new Request(serviceOrigin + "/invoicer/" + slot, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.INVOICER_KEY },
        redirect: "manual",
      }),
    );
    assert(res.status === 204, 503, "Invoicer cleanup is pending.");
  }
  // A job that started before revocation must leave its write lease first.
  const db = env.DB;
  const tables = [
    "jobs",
    "access_tokens",
    "oauth_codes",
    "oauth_clients",
    "connections",
    "tax_payments",
    "splits",
    "transaction_attachments",
    "transactions",
    "attachment_cleanup",
    "rules",
    "balance_snapshots",
    "accounts",
    "categories",
    "imports",
    "idempotency",
    "audit",
    "settings",
    "sessions",
    "admin_credentials",
    "rate_limits",
    "write_guards",
  ];
  await db.batch([
    db
      .prepare(
        "INSERT INTO write_guards VALUES(?,NOT EXISTS(SELECT 1 FROM jobs WHERE status='running' AND lease_until>unixepoch()))",
      )
      .bind(id()),
    ...tables.map((t) => db.prepare("DELETE FROM " + t)),
  ]);
  // Never enumerate or delete a Budget bucket. Even in a verified dedicated
  // Finance bucket, refuse unknown prefixes instead of removing other data.
  for (let page = 0; page < 5; page++) {
    const list = await env.FILES.list({ limit: 500 });
    const keys = list.objects.map((o) => o.key).filter(key => key !== bucketMarker);
    assert(
      keys.every(workspaceObject),
      503,
      "Review unmatched private files.",
    );
    if (keys.length) await env.FILES.delete(keys);
    if (!list.truncated) return new Response(null, { status: 204 });
  }
  return new Response(null, { status: 202 });
}

async function removeLogins(env: HostedEnv, customer: string) {
  const prefix = "melody:" + identityNamespace(env) + "|";
  const subjects = (
    await env.CONTROL.prepare(
      "SELECT subject FROM login_identities WHERE customer=?",
    )
      .bind(customer)
      .all<{ subject: string }>()
  ).results;
  for (const { subject } of subjects) {
    if (!subject.startsWith("melody:")) continue;
    assert(
      subject.startsWith(prefix) && env.MELODY,
      503,
      "Identity service unavailable.",
    );
    const res = await env.MELODY.fetch(
      new Request("https://finance-internal.invalid/account", {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "close",
          authId: subject.slice(prefix.length),
        }),
      }),
    );
    assert(
      res.ok && (await res.json<{ removed?: boolean }>()).removed,
      503,
      "Identity removal is pending.",
    );
  }
  const db = env.CONTROL;
  await db.batch([
    ...["login_keys", "login_totp", "login_identities", "milestones"].map((t) =>
      db.prepare("DELETE FROM " + t + " WHERE customer=?").bind(customer),
    ),
    db
      .prepare(
        `DELETE FROM waitlist WHERE email=(SELECT email FROM customers WHERE id=?)
         AND NOT EXISTS(SELECT 1 FROM customers c WHERE c.id<>? AND c.email=waitlist.email COLLATE NOCASE)`,
      )
      .bind(customer, customer),
    db
      .prepare("UPDATE suite_gifts SET buyer=NULL WHERE buyer=?")
      .bind(customer),
    db
      .prepare("UPDATE suite_gifts SET recipient=NULL WHERE recipient=?")
      .bind(customer),
    // Keep a non-identifying tombstone to quarantine the retired slot and
    // reject writes and session replays from restored workspace databases.
    db
      .prepare(
        "UPDATE customers SET subject='closed:'||id,email='',display_name='',business_name=NULL,backup_email=NULL,backup_phone=NULL,stripe_customer=NULL,subscription=NULL,checkout_id=NULL,checkout_attempt=NULL,pending_free=0,security_version=security_version+1 WHERE id=?",
      )
      .bind(customer),
  ]);
}

export async function processClosure(env: HostedEnv, customer: string) {
  const db = env.CONTROL;
  const job = await db
    .prepare(
      "UPDATE suite_closures SET lease=?,attempts=attempts+1 WHERE customer=? AND stage<>'complete' AND lease<=? RETURNING *",
    )
    .bind(now() + 180, customer, now())
    .first<Closure>();
  if (!job) return;
  const advance = async (next: Closure["stage"]) => {
    const state = await db
      .prepare(
        "UPDATE suite_closures SET stage=? WHERE customer=? AND stage=? AND lease=? RETURNING customer",
      )
      .bind(next, customer, job.stage, job.lease)
      .first();
    assert(state, 409, "Closure lease changed.");
    job.stage = next;
  };
  try {
    if (job.stage === "billing") {
      const c = await db
        .prepare("SELECT * FROM customers WHERE id=?")
        .bind(customer)
        .first<Customer>();
      assert(c, 503, "Billing assignment missing.");
      await closeBilling(env, c);
      await advance("workspace");
    }
    if (job.stage === "workspace") {
      if (job.workspace) {
        const api =
          workspaceService(env,job.workspace,"closure");
        assert(api, 503, "Workspace service unavailable.");
        const res = await api.fetch(
          new Request(
            serviceOrigin + "/workspace/" + encodeURIComponent(job.workspace),
            {
              method: "POST",
              headers: { "X-Closure-Owner": customer },
              redirect: "manual",
            },
          ),
        );
        if (res.status !== 204) return;
      }
      await advance("identity");
    }
    if (job.stage === "identity") {
      await removeLogins(env, customer);
      await advance("budget");
    }
    if (job.stage === "budget") {
      if (
        job.household &&
        !(await db
          .prepare(
            "SELECT 1 FROM budget_households WHERE id=? AND state='retired' AND owner IS NULL",
          )
          .bind(job.household)
          .first())
      )
        return;
      await db
        .prepare(
          "UPDATE suite_closures SET stage='complete',finished=?,household=NULL,workspace=NULL,lease=0 WHERE customer=? AND stage='budget' AND lease=?",
        )
        .bind(now(), customer, job.lease)
        .run();
    }
  } catch {
    // Do not log customer or provider details. The persisted stage and
    // attempts counter allow an operator to diagnose stalled work safely.
  } finally {
    await db
      .prepare("UPDATE suite_closures SET lease=0 WHERE customer=? AND lease=?")
      .bind(customer, job.lease)
      .run();
  }
}
export async function retryClosures(env: HostedEnv) {
  const db = env.CONTROL;
  const pending = await db
    .prepare(
      "SELECT customer FROM suite_closures WHERE stage<>'complete' AND lease<=? ORDER BY attempts,started LIMIT 5",
    )
    .bind(now())
    .all<{ customer: string }>();
  for (const row of pending.results) await processClosure(env, row.customer);
  await db
    .prepare(
      "UPDATE suite_closures SET receipt=NULL WHERE receipt IS NOT NULL AND finished<?",
    )
    .bind(now() - 30 * 86400)
    .run();
}
