import { z } from "zod";
import { budgetPage } from "../../budget/src/routes";
import { budgetLoginFor, dedicatedBudgetEnabled } from "./suite-identities";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import {
  assert,
  hash,
  now,
  randomToken,
  readJSON,
  readText,
} from "../../finance/src/server/util";
import {
  challenge,
  consume,
  cookie,
  customer,
  hasAccess,
  pkceChallenge,
  portal,
  readCookie,
  redirect,
  type HostedEnv,
} from "./control";

function singleParam(params: URLSearchParams, key: string) {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : "";
}

// Only the portal can mint a Budget session. An invitation grants no business
// permissions, and accepting it never reserves a new workspace or starts a trial.
export async function budgetHandoff(req: Request, env: HostedEnv) {
  const params = new URL(req.url).searchParams;
  const nonce = params.get("nonce") || readCookie(req, "budget_nonce");
  assert(/^[A-Za-z0-9_-]{43}$/.test(nonce), 400, "Start sign-in from Budget.");
  const dedicated = await customer(env, req, "budget_portal");
  const work = await customer(env, req);
  const separated = work && await budgetLoginFor(env, work.id, "sponsor");
  const dedicatedLink = dedicated && await budgetLoginFor(env, dedicated.id, "personal");
  const scoped = dedicated && dedicatedLink && dedicatedBudgetEnabled(env) &&
    dedicatedLink.state === "active" &&
    dedicatedLink.budget_audience === env.BUDGET_ORIGIN &&
    dedicatedLink.portal_audience === portal(env) + "#budget_portal";
  assert(!dedicated || scoped,403,"Restart your Budget sign-in.");
  if (separated) assert(dedicatedBudgetEnabled(env),403,"This separate Budget setup is unavailable.");
  const account = scoped ? dedicated : separated ? null : work;
  if (!account && separated)
    return redirect(
      "/cloud/start?next=/cloud/budget&budgetOnly=1",
      cookie("budget_nonce", nonce, 600),
    );
  const signup = singleParam(params, "signup") === "1";
  if (!account) {
    const response = redirect(
      signup
        ? "/cloud/signup?next=/cloud/budget"
        : "/cloud/start?next=/cloud/budget",
      cookie("budget_nonce", nonce, 600),
    );
    if (signup) response.headers.append("Set-Cookie", cookie("budget_signup", nonce, 600));
    return response;
  }
  // A signup starts on Budget's offer. Ordinary sign-ins, invitations and
  // native handoffs keep their existing destinations.
  if (!scoped && !hasAccess(account) && (signup || readCookie(req, "budget_signup") === nonce))
    return redirect("/cloud/account?plan=budget", cookie("budget_signup", "", 0));
  const ticket = await challenge(
    env,
    "budget-login",
    {
      customer: account.id,
      nonce,
      session: await hash(readCookie(req, scoped ? "budget_portal" : "session")),
      ...(scoped ? { source: "budget_portal" } : {}),
    },
    90,
  );
  return redirect(
    env.BUDGET_ORIGIN + "/auth/accept?ticket=" + ticket,
    cookie("budget_nonce", "", 0),
  );
}

const proof = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

async function budgetSession(
  env: HostedEnv,
  origin: string,
  grant: { customer: string; session: string; source?: string },
) {
  // Logout or a security reset can invalidate the portal session even after a handoff was issued.
  const raw = randomToken();
  const personal = await budgetLoginFor(env, grant.customer, "personal");
  const sponsor = await budgetLoginFor(env, grant.customer, "sponsor");
  assert(!sponsor, 403, "Use your separate Budget sign-in.");
  assert(personal
    ? grant.source === "budget_portal" && dedicatedBudgetEnabled(env) &&
      personal.state === "active" && personal.budget_audience === origin &&
      personal.portal_audience === portal(env) + "#budget_portal"
    : !grant.source, 403, "Restart Budget sign-in.");
  const digest = await hash(raw);
  const insert = env.CONTROL.prepare(
    `INSERT INTO sessions(digest,customer,audience,expires)
 SELECT ?,customer,?,expires FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>? RETURNING expires`,
  ).bind(
    digest, origin, grant.session, grant.customer,
    personal?.portal_audience ?? portal(env), now(),
  );
  const issued = personal
    ? (await env.CONTROL.batch<{ expires: number }>([
        insert,
        env.CONTROL.prepare(
          "INSERT INTO suite_budget_session_origins(digest,portal_digest) SELECT digest,? FROM sessions WHERE digest=?",
        ).bind(grant.session,digest),
      ]))[0].results[0]
    : await insert.first<{ expires: number }>();
  assert(issued, 403, "Your session expired. Start sign-in again from Budget.");
  return {
    expires: issued.expires,
    value: cookie("session", raw, issued.expires - now()),
  };
}

// Native sign-in uses the normal portal handoff. Only the app holding the
// original verifier can exchange the returned code for a Budget session.
export async function beginNativeBudget(req: Request, env: HostedEnv, input: unknown) {
  assert(env.BUDGET && env.BUDGET_ORIGIN, 503, "Budget is temporarily unavailable.");
  const params = z.object({ challenge: proof, state: proof }).parse(input);
  await rateLimit(
    env.CONTROL,
    "budget-ios:" + (req.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  return challenge(env, "budget-native-start:" + env.BUDGET_ORIGIN, params);
}

async function startNative(req: Request, url: URL, env: HostedEnv) {
  const nonce = await beginNativeBudget(req, env, {
    challenge: url.searchParams.get("challenge"),
    state: url.searchParams.get("state"),
  });
  return redirect(
    portal(env) + "/cloud/budget?nonce=" + nonce,
    cookie("budget_enter", "ios." + nonce, 600),
  );
}

async function exchangeNative(req: Request, url: URL, env: HostedEnv) {
  checkOrigin(req);
  const { code, verifier } = z
    .object({ code: proof, verifier: proof })
    .parse(await readJSON(req, 1024));
  const grant = await consume(
    env,
    "budget-native-code:" + url.origin + ":" + (await pkceChallenge(verifier)),
    code,
  );
  const { expires, value } = await budgetSession(env, url.origin, grant);
  return Response.json(
    { expires },
    {
      headers: { "Cache-Control": "private, no-store", "Set-Cookie": value },
    },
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
  if (url.pathname.startsWith("/auth/mobile/")) {
    assert(url.origin === env.BUDGET_ORIGIN, 403, "Use the Budget domain.");
    if (url.pathname === "/auth/mobile/start" && req.method === "GET")
      return startNative(req, url, env);
    if (url.pathname === "/auth/mobile/exchange" && req.method === "POST")
      return exchangeNative(req, url, env);
    return new Response(null, { status: 405 });
  }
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
    // Keep the page on the Budget host. The portal needs only the nonce
    // and whether to start at the sign-up screen.
    const next = singleParam(url.searchParams, "next");
    const signup = singleParam(url.searchParams, "signup") === "1";
    const entry = budgetPage(next) ? nonce + "." + next : nonce;
    const res = redirect(
      portal(env) +
        "/cloud/budget?nonce=" +
        nonce +
        (signup ? "&signup=1" : ""),
      cookie("budget_enter", entry, 600),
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
    const entry = readCookie(req, "budget_enter");
    if (entry === "ios." + grant.nonce) {
      const pending = await consume(
        env,
        "budget-native-start:" + url.origin,
        grant.nonce,
      );
      const code = await challenge(
        env,
        "budget-native-code:" + url.origin + ":" + pending.challenge,
        { customer: grant.customer, session: grant.session, ...(grant.source ? { source: grant.source } : {}) },
        90,
      );
      return redirect(
        "phooeybudget://signin?" +
          new URLSearchParams({ code, state: pending.state }),
        cookie("budget_enter", "", 0),
      );
    }
    const nonce = entry.split(".", 1)[0];
    assert(
      grant.nonce && grant.nonce === nonce,
      403,
      "Start sign-in again from Budget.",
    );
    const next = entry.slice(nonce.length + 1);
    const invite = readCookie(req, "budget_join");
    const { value } = await budgetSession(env, url.origin, grant);
    const res = redirect(
      /^[0-9a-f]{64}$/.test(invite)
        ? "/#invite=" + invite
        : /(?:^|;\s*)budget_consent=[a-f0-9]{64}/.test(
              req.headers.get("cookie") ?? "",
            )
          ? "/#connections"
          : "/#" + (budgetPage(next) ? next : "budget"),
      value,
    );
    for (const key of ["budget_join", "budget_enter"])
      res.headers.append("Set-Cookie", cookie(key, "", 0));
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
  return env.BUDGET.fetch(new Request(req, { redirect: "manual" }));
}
