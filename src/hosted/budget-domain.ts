import { checkOrigin } from "../server/auth";
import { assert, hash, now, randomToken, readText } from "../server/util";
import {
  challenge,
  consume,
  cookie,
  customer,
  portal,
  readCookie,
  redirect,
  type HostedEnv,
} from "./control";

// Only the portal can mint a Budget session. An invitation grants no business
// permissions, and accepting it never reserves a new workspace or starts a trial.
export async function budgetHandoff(req: Request, env: HostedEnv) {
  const nonce =
    new URL(req.url).searchParams.get("nonce") ||
    readCookie(req, "budget_nonce");
  assert(/^[A-Za-z0-9_-]{43}$/.test(nonce), 400, "Start sign-in from Budget.");
  const account = await customer(env, req);
  if (!account)
    return redirect(
      "/cloud/start?next=/cloud/budget",
      cookie("budget_nonce", nonce, 600),
    );
  const ticket = await challenge(
    env,
    "budget-login",
    {
      customer: account.id,
      nonce,
      session: await hash(readCookie(req, "session")),
    },
    90,
  );
  return redirect(
    env.BUDGET_ORIGIN + "/auth/accept?ticket=" + ticket,
    cookie("budget_nonce", "", 0),
  );
}
export async function budgetDomain(req: Request, env: HostedEnv) {
  const url = new URL(req.url);
  // Browsers omit fragments from HTTP requests. Let the app distinguish a
  // bare visit from /#demo, /#invite and other links before leaving Budget.
  const acceptsHtml = req.headers.get("Accept")?.includes("text/html");
  if (
    url.pathname === "/" &&
    env.BUDGET_PROMO_ORIGIN &&
    (req.method === "HEAD" || (req.method === "GET" && !acceptsHtml)) &&
    !(await customer(env, req))
  )
    return redirect(env.BUDGET_PROMO_ORIGIN + "/");
  assert(env.BUDGET, 503, "Budget is temporarily unavailable.");
  if (
    url.pathname === "/auth/login" &&
    (req.method === "GET" || req.method === "POST")
  ) {
    const nonce = randomToken();
    let invite = "";
    if (req.method === "POST") {
      checkOrigin(req);
      invite =
        new URLSearchParams(await readText(req, 512)).get("invite") || "";
    }
    assert(
      !invite || /^[0-9a-f]{64}$/.test(invite),
      400,
      "Open a valid invitation.",
    );
    const res = redirect(
      portal(env) + "/cloud/budget?nonce=" + nonce,
      cookie("budget_enter", nonce, 600),
    );
    res.headers.append(
      "Set-Cookie",
      cookie("budget_join", invite, invite ? 600 : 0),
    );
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
  if (url.pathname === "/auth/accept" && req.method === "GET") {
    const grant = await consume(
      env,
      "budget-login",
      url.searchParams.get("ticket") || "",
    );
    assert(
      grant.nonce && grant.nonce === readCookie(req, "budget_enter"),
      403,
      "Start sign-in again from Budget.",
    );
    const invite = readCookie(req, "budget_join");
    // Logout or a security reset can invalidate the portal session even after a handoff was issued.
    const raw = randomToken();
    const issued = await env.CONTROL.prepare(
      `INSERT INTO sessions(digest,customer,audience,expires)
 SELECT ?,customer,?,expires FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>? RETURNING expires`,
    )
      .bind(
        await hash(raw),
        url.origin,
        grant.session,
        grant.customer,
        portal(env),
        now(),
      )
      .first<{ expires: number }>();
    assert(
      issued,
      403,
      "Your session expired. Start sign-in again from Budget.",
    );
    const res = redirect(
      /^[0-9a-f]{64}$/.test(invite)
        ? "/#invite=" + invite
        : /(?:^|;\s*)budget_consent=[a-f0-9]{64}/.test(
              req.headers.get("cookie") ?? "",
            )
          ? "/#connections"
          : "/#budget",
      cookie("session", raw, issued.expires - now()),
    );
    for (const key of ["budget_join", "budget_enter"])
      res.headers.append("Set-Cookie", cookie(key, "", 0));
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
  return env.BUDGET.fetch(new Request(req, { redirect: "manual" }));
}
