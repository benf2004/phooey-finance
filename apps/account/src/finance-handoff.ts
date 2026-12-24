import { assert, hash, now, randomToken } from "../../finance/src/server/util";
import { rateLimit } from "../../finance/src/server/auth";
import { workspaceReturnPath } from "../../finance/src/shared/workspace-return";
import { challenge, consume, cookie, customer, financeOrigin, portal, readCookie, redirect, signInDestination, type HostedEnv } from "./control";

const proof = /^[A-Za-z0-9_-]{43}$/;
function destination(value: string) {
  if (value === "/" || value === "/cloud/open") return "/";
  if (value === "/invoicer/") return value;
  if (value.startsWith("/oauth/authorize?") && signInDestination(value) === value) return value;
  const url = new URL(value, "https://return.invalid");
  assert(url.origin === "https://return.invalid" && !url.hash, 400, "Invalid Finance destination.");
  const path = workspaceReturnPath(url);
  return path === "/cloud/open" ? "/" : path;
}
// Finance never receives an account-host cookie. A one-use browser-bound
// handoff creates a Finance-audience session with the source session's expiry.
export async function beginFinance(req: Request, env: HostedEnv, next: string) {
  await rateLimit(env.CONTROL, "finance-start:" + (req.headers.get("CF-Connecting-IP") || "local"), 40, 900);
  const nonce = randomToken();
  const ticket = await challenge(env, "finance-start", { nonce, next: destination(next) }, 600);
  return redirect(portal(env) + "/cloud/finance?ticket=" + ticket, cookie("finance_enter", nonce, 600));
}
export async function financeHandoff(req: Request, env: HostedEnv) {
  const ticket = new URL(req.url).searchParams.get("ticket") || readCookie(req, "finance_start");
  assert(proof.test(ticket), 400, "Open Finance to begin sign-in.");
  const owner = await customer(env, req);
  if (!owner) return redirect("/cloud/start?next=/cloud/finance", cookie("finance_start", ticket, 600));
  const pending = await consume(env, "finance-start", ticket);
  const grant = await challenge(env, "finance-login", {
    nonce: pending.nonce, next: destination(pending.next), customer: owner.id,
    session: await hash(readCookie(req, "session")),
  }, 90);
  return redirect(financeOrigin(env) + "/cloud/accept?ticket=" + grant, cookie("finance_start", "", 0));
}
export async function acceptFinance(req: Request, env: HostedEnv) {
  const grant = await consume(env, "finance-login", new URL(req.url).searchParams.get("ticket") || "");
  assert(proof.test(grant.nonce) && grant.nonce === readCookie(req, "finance_enter"), 403, "Start sign-in again from Finance.");
  const token = randomToken();
  const session = await env.CONTROL.prepare(`INSERT INTO sessions(digest,customer,audience,expires)
    SELECT ?,customer,?,expires FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>? RETURNING expires`)
    .bind(await hash(token), financeOrigin(env), grant.session, grant.customer, portal(env), now()).first<{ expires: number }>();
  assert(session, 403, "Sign-in expired. Start again from Finance.");
  const res = redirect(destination(grant.next), cookie("session", token, session.expires - now()));
  res.headers.append("Set-Cookie", cookie("finance_enter", "", 0));
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
