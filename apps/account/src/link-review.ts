import { assert, hash, now, readText } from "../../finance/src/server/util";
import {
  reviewPath,
  type LinkCandidate,
  consume,
  cookie,
  customer,
  finishSession,
  readCookie,
  redirect,
  signInDestination,
  socialChangeResult,
  type HostedEnv,
} from "./control";
import { escape, page } from "./html";
import {
  freshSession,
  linkIdentity,
  providerOf,
  socialAccounts,
} from "./identities";

// Settings starts with a fresh session. A sign-in conflict starts with a
// verified provider identity and requires ordinary sign-in (including MFA)
// before we can display or accept the proposed change.
export async function reviewLink(req: Request, env: HostedEnv) {
  const ticket = readCookie(req, "review");
  const session = await hash(readCookie(req, "session"));
  const digest = await hash(ticket);
  const owner = await customer(env, req);
  const row = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='link-review' AND expires>?",
  )
    .bind(digest, now())
    .first<{ payload: string }>();
  const restart = "This link request expired. Start again in Account settings.";
  assert(row && owner, 403, restart);
  const candidate: LinkCandidate = JSON.parse(row.payload);
  const { subject, email, destination } = candidate;
  const provider = providerOf(subject);
  if (candidate.customer) {
    // Settings required fresh authentication when it started this verified
    // provider flow. A slow account chooser can cross that freshness window;
    // the short-lived, one-use candidate remains bound to the original
    // still-active session. Security changes invalidate that session and grant.
    assert(
      candidate.customer === owner.id && candidate.session === session,
      403,
      restart,
    );
  } else {
    // A collision detected while signed out does not carry the fresh
    // settings-session proof. Require an ordinary fresh sign-in here.
    assert(await freshSession(env, session), 403, restart);
    const matches =
      owner.email.toLowerCase() === email.toLowerCase() ||
      (await env.CONTROL.prepare(
        `SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject
         WHERE i.customer=? AND e.email=? COLLATE NOCASE`,
      )
        .bind(owner.id, email)
        .first());
    assert(
      provider && matches,
      403,
      "Sign in to the original account to link this method.",
    );
  }
  const method = provider
    ? socialAccounts[provider].name
    : "Email and password";
  const flow = await hash(digest + session);
  if (req.method === "GET") {
    return page(
      "Link account?",
      `<p>Allow <strong>${escape(method)} · ${escape(email)}</strong> to sign in to the Finance account for <strong>${escape(owner.email)}</strong>?</p>
       <p>Linking signs out your other devices.</p>
       <form method="post" action="${reviewPath}">
         <input type="hidden" name="flow" value="${flow}">
         <button name="decision" value="link">Link account</button>
         <button name="decision" value="cancel">Not now</button>
       </form>`,
    );
  }
  const action = new URLSearchParams(await readText(req, 2048));
  const decision = action.get("decision");
  assert(
    action.get("flow") === flow &&
      (decision === "link" || decision === "cancel"),
    403,
    restart,
  );
  await consume(env, "link-review", ticket);
  const next = destination
    ? signInDestination(destination)
    : "/cloud/account#social-accounts";
  if (decision === "cancel") return redirect(next, cookie("review", "", 0));
  await linkIdentity(env, owner, session, subject, email, provider);
  const result = provider
    ? await socialChangeResult(env, owner, provider, "linked")
    : await finishSession(
        env,
        owner.id,
        owner.security_version + 1,
        "/cloud/security",
      );
  if (destination) result.headers.set("Location", next);
  result.headers.append("Set-Cookie", cookie("review", "", 0));
  return result;
}
