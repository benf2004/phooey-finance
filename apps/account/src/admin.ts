import { z } from "zod";
import { AppError, assert, hash, id, now } from "../../finance/src/server/util";
import {
  challenge,
  consume,
  portal,
  readCookie,
  redirect,
  type Customer,
  type HostedEnv,
} from "./control";
import { freshSession } from "./identities";
import { processClosure } from "./closure";
import { escape, page } from "./html";

type DirectoryEntry = Pick<
  Customer,
  "id" | "email" | "is_admin" | "paid_until" | "trial_ends_at" | "complimentary"
> & {
  pending_free: number;
  workspace: string | null;
  blocker: DeletionBlocker | null;
};
type DeletionBlocker =
  | "closing"
  | "administrator"
  | "workspace"
  | "budget"
  | "separate"
  | "billing"
  | "granted";
const deletionReasons: Record<DeletionBlocker, string> = {
  closing: "Account deletion pending",
  administrator: "Administrator protected",
  workspace: "Assigned workspace",
  budget: "Budget access or household",
  separate: "Separate Budget sign-in",
  billing: "Billing or gift history",
  granted: "Granted other accounts",
};
const deletionHelp: Record<DeletionBlocker, string> = {
  closing: "Deletion is already in progress.",
  administrator: "Administrator accounts cannot be deleted here.",
  workspace:
    "An assigned workspace may contain financial records. Ask the owner to export their data and use their account closure settings.",
  budget:
    "This account has Budget access or owns a household. Resolve that ownership or access with the account owner before deleting.",
  separate:
    "Resolve the separate Budget sign-in or invitation with the account owner before deleting.",
  billing:
    "Review existing Stripe billing or gift obligations before arranging owner-led account closure.",
  granted:
    "This account granted other accounts access. Review those grants before deleting.",
};
const deleteConfirmation = "DELETE ACCOUNT";
const deleteAudience = "admin-delete-account";

async function deletionTarget(env: HostedEnv, target: string) {
  return env.CONTROL.prepare(
    `SELECT c.id,c.email,c.security_version,c.billing_revision,e.blocker
       FROM customers c JOIN admin_deletion_eligibility e ON e.id=c.id
       WHERE c.id=?`,
  )
    .bind(target)
    .first<{
      id: string;
      email: string;
      security_version: number;
      billing_revision: number;
      blocker: DeletionBlocker | null;
    }>();
}

async function deleteReview(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  target: string,
) {
  const row = await deletionTarget(env, target);
  assert(row, 404, "Account not found.");
  const back = '<p><a href="/admin">Back to hosted accounts</a></p>';
  if (row.id === admin.id || row.blocker)
    return page(
      "Account protected",
      `<p><strong>${escape(row.email)}</strong></p><p>${escape(
        row.id === admin.id
          ? "You cannot delete the account you are signed in with."
          : deletionHelp[row.blocker!],
      )}</p>${back}`,
      409,
    );
  const session = await hash(readCookie(req, "session"));
  if (!(await freshSession(env, session)))
    return page(
      "Confirm your identity",
      "<p>Sign in again before deleting an account. Then reopen the account from the directory.</p>" +
        (env.MELODY
          ? '<p><a class="button" href="/cloud/security/reauth?next=/admin">Sign in again</a></p>'
          : '<form method="post" action="/cloud/logout"><button>Sign out to sign in again</button></form>') +
        back,
    );
  const ticket = await challenge(
    env,
    deleteAudience,
    {
      customer: admin.id,
      session,
      target: row.id,
      email: row.email,
      version: row.security_version,
      billing: row.billing_revision,
    },
    600,
  );
  return page(
    "Delete account",
    `<p>Delete the hosted profile for <strong>${escape(row.email)}</strong>?</p>
    <p>This removes the account’s sign-in methods and sessions and cannot be undone. No financial workspace, Budget records or billing data will be changed.</p>
    <form class="admin-delete-review" method="post" action="/admin">
      <input type="hidden" name="action" value="delete">
      <input type="hidden" name="target" value="${escape(row.id)}">
      <input type="hidden" name="ticket" value="${escape(ticket)}">
      <label>Type ${deleteConfirmation} to confirm<input name="confirmation" autocomplete="off" required maxlength="20"></label>
      <button class="admin-delete-button" type="submit">Delete account permanently</button>
      <a href="/admin">Cancel</a>
    </form>`,
  );
}

async function deleteAccount(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  fields: URLSearchParams,
  ctx: ExecutionContext,
) {
  const session = await hash(readCookie(req, "session"));
  assert(
    await freshSession(env, session),
    403,
    "Sign in again before deleting an account.",
  );
  assert(
    fields.get("confirmation") === deleteConfirmation,
    400,
    "Type the confirmation exactly.",
  );
  const ticket = await consume(env, deleteAudience, fields.get("ticket") || "");
  const target = fields.get("target");
  assert(
    typeof target === "string" &&
      target !== admin.id &&
      ticket.customer === admin.id &&
      ticket.session === session &&
      ticket.target === target,
    403,
    "Review this account again.",
  );
  // The same statement checks the live admin session, review snapshot and
  // current ownership/billing state. The DB trigger also rejects unsafe
  // assignments and the closure trigger immediately revokes target access.
  const job = await env.CONTROL.prepare(
    `INSERT INTO suite_closures(customer,stage,admin_actor)
     SELECT c.id,'identity',? FROM customers c
     JOIN admin_deletion_eligibility e ON e.id=c.id
     WHERE c.id=? AND e.blocker IS NULL AND c.email=? AND c.security_version=? AND c.billing_revision=?
       AND EXISTS(SELECT 1 FROM sessions s JOIN account_admins a ON a.customer=s.customer
         WHERE s.digest=? AND s.customer=? AND s.audience=? AND s.expires>?)
     RETURNING customer`,
  )
    .bind(
      admin.id,
      target,
      ticket.email,
      ticket.version,
      ticket.billing,
      session,
      admin.id,
      portal(env),
      now() + 86400 - 600,
    )
    .first();
  assert(
    job,
    409,
    "Account details or your session changed. Review the account again.",
  );
  ctx.waitUntil(processClosure(env, target));
  return redirect("/admin?deleted=1");
}

function accessLabel(user: DirectoryEntry) {
  if (user.is_admin) return "Admin access";
  if (user.pending_free) return "Awaiting signup";
  if (user.complimentary) return "Complimentary";
  if (user.trial_ends_at > now() && user.paid_until > now())
    return "Free trial";
  if (user.paid_until > now()) return "Subscribed";
  return user.paid_until ? "Expired" : "No subscription";
}

async function grantFreeAccount(
  env: HostedEnv,
  admin: Customer,
  email: string,
) {
  const db = env.CONTROL;
  const reserved = id();
  try {
    const [, , lookup] = await db.batch<{ complimentary: number }>([
      db
        .prepare(
          `INSERT INTO customers(id,subject,email,pending_free)
        SELECT ?,?,?,1 WHERE NOT EXISTS(SELECT 1 FROM customers WHERE email=? COLLATE NOCASE)`,
        )
        .bind(reserved, "free-invite:" + reserved, email, email),
      db
        .prepare(
          `INSERT INTO free_accounts(customer,granted_by)
        SELECT id,? FROM customers WHERE email=? COLLATE NOCASE
        AND (SELECT count(*) FROM customers WHERE email=? COLLATE NOCASE)=1
        AND paid_until<=? AND subscription IS NULL AND checkout_id IS NULL AND checkout_attempt IS NULL
        ON CONFLICT(customer) DO NOTHING`,
        )
        .bind(admin.id, email, email, now()),
      db
        .prepare(
          "SELECT complimentary FROM hosted_accounts WHERE email=? COLLATE NOCASE LIMIT 2",
        )
        .bind(email),
    ]);
    assert(
      lookup.results.length === 1,
      409,
      "Several accounts use this email. Use a distinct verified email for a free account.",
    );
    assert(
      lookup.results[0].complimentary,
      409,
      "This account already has billing activity. Manage its existing subscription in Stripe.",
    );
  } catch (error) {
    if (String(error).includes("No available hosted workspace"))
      throw new AppError(
        409,
        "Every workspace is assigned. Add an empty hosted workspace and try again.",
      );
    throw error;
  }
}

export async function adminRoute(
  env: HostedEnv,
  request: Request,
  admin: Customer,
  ctx: ExecutionContext,
) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.searchParams.has("delete"))
    return deleteReview(
      env,
      request,
      admin,
      url.searchParams.get("delete") || "",
    );
  let enteredEmail = "";
  let formError = "";
  let responseStatus = 200;
  if (request.method === "POST") {
    const fields = await request.formData();
    if (fields.get("action") === "delete") {
      const deletion = new URLSearchParams();
      for (const key of ["target", "ticket", "confirmation"])
        deletion.set(key, String(fields.get(key) ?? ""));
      return deleteAccount(env, request, admin, deletion, ctx);
    }
    enteredEmail = String(fields.get("email") ?? "")
      .trim()
      .toLowerCase();
    try {
      const email = z.email().max(254).safeParse(enteredEmail);
      assert(email.success, 400, "Enter a valid email address.");
      await grantFreeAccount(env, admin, email.data);
      return redirect("/admin?saved=1");
    } catch (error) {
      if (!(error instanceof AppError) || ![400, 409].includes(error.status))
        throw error;
      formError = error.message;
      responseStatus = error.status;
    }
  }
  assert(
    request.method === "GET" ||
      request.method === "HEAD" ||
      request.method === "POST",
    405,
    "Use GET or POST.",
  );
  const pageNumber = z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .safeParse(url.searchParams.get("page") ?? 1);
  const current = pageNumber.success ? pageNumber.data : 1;
  const counts = await env.CONTROL.prepare(
    `SELECT
    (SELECT count(*) FROM customers c WHERE NOT EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=c.id AND sc.stage='complete')) AS accounts,
    (SELECT count(*) FROM free_accounts) AS free,
    (SELECT count(*) FROM workspaces WHERE owner IS NULL AND id IN (SELECT workspace FROM routable_workspaces)) AS available`,
  ).first<{ accounts: number; free: number; available: number }>();
  const size = 50;
  const { results } = await env.CONTROL.prepare(
    `SELECT a.id,a.email,a.is_admin,a.paid_until,a.trial_ends_at,a.complimentary,a.pending_free,w.id AS workspace,e.blocker
    FROM hosted_accounts a JOIN admin_deletion_eligibility e ON e.id=a.id
    LEFT JOIN workspaces w ON w.owner=a.id
    WHERE NOT EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=a.id AND sc.stage='complete')
    ORDER BY a.email COLLATE NOCASE,a.id LIMIT ? OFFSET ?`,
  )
    .bind(size + 1, (current - 1) * size)
    .all<DirectoryEntry>();
  const rows = results
    .slice(0, size)
    .map(
      (user) =>
        `<tr><th scope="row">${escape(user.email)}${user.is_admin ? "<small>Administrator</small>" : ""}</th><td><span class="access-badge${user.is_admin || user.complimentary || user.paid_until > now() ? " access-active" : ""}">${accessLabel(user)}</span></td><td>${escape(user.workspace ?? "Unassigned")}</td><td>${
          user.blocker
            ? `<a class="admin-deletion-protected" href="/admin?delete=${encodeURIComponent(user.id)}" title="${escape(deletionHelp[user.blocker])}">${escape(deletionReasons[user.blocker])}</a>`
            : `<a class="admin-delete-link" href="/admin?delete=${encodeURIComponent(user.id)}" aria-label="Delete account ${escape(user.email)}">Delete</a>`
        }</td></tr>`,
    )
    .join("");
  return page(
    "Hosted accounts",
    `<div class="admin-directory"><div class="admin-toolbar"><p>Manage access to Finance and Invoicer.</p><div class="actions"><a href="/cloud/open">Open dashboard</a><a href="/cloud/account">Your account</a></div></div>
    <dl class="admin-stats"><div><dt>Total accounts</dt><dd>${counts?.accounts ?? 0}</dd></div><div><dt>Free accounts</dt><dd>${counts?.free ?? 0}</dd></div><div><dt>Available workspaces</dt><dd>${counts?.available ?? 0}</dd></div></dl>
    <section class="admin-grant"><h2>Create a free account</h2>
    <p>Give someone access to Finance and Invoicer. They can sign up with this email and open their workspace without a card.</p>
    <form method="post" action="/admin"><label for="grant-email">Email address<input id="grant-email" type="email" name="email" required maxlength="254" autocomplete="off" placeholder="name@example.com" value="${escape(enteredEmail)}" ${formError ? 'aria-invalid="true" aria-describedby="grant-error"' : ""}></label><button>Create free account</button></form>
    ${formError ? `<p class="form-error" id="grant-error" role="alert">${escape(formError)}</p>` : ""}
    ${url.searchParams.get("saved") === "1" ? `<p class="form-success" role="status">Free access is ready. Share the <a href="${escape(portal(env))}/cloud/signup">signup link</a> with the account owner.</p>` : ""}</section>
    <section><h2>User directory</h2>
    ${url.searchParams.get("deleted") === "1" ? '<p class="form-success" role="status">Account deletion started. Access is revoked immediately. The account disappears when credential removal finishes.</p>' : ""}
    <div class="directory-table" role="region" aria-label="User directory" tabindex="0"><table aria-label="Hosted user directory"><thead><tr><th scope="col">Email address</th><th scope="col">Access</th><th scope="col">Workspace</th><th scope="col">Actions</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${!rows ? "<p>No accounts on this page.</p>" : ""}
    <nav aria-label="Directory pages"><span>Page ${current}</span>${current > 1 ? `<a href="/admin?page=${current - 1}">Previous page</a>` : ""}${results.length > size ? `<a href="/admin?page=${current + 1}">Next page</a>` : ""}</nav>
    </section></div>`,
    responseStatus,
  );
}
