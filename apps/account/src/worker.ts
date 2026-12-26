import { workspaceService } from "./product-routing";
import { budgetAssociation } from "./budget-native";
import { z } from "zod";
import legacy from "../../finance/src/server/index";
import { checkOrigin } from "../../finance/src/server/auth";
import { workspaceReturnPath } from "../../finance/src/shared/workspace-return";
import {
  AppError,
  assert,
  errorMessage,
  now,
  hash,
  randomToken,
  readJSON,
} from "../../finance/src/server/util";
import {
  hasFinance as active,
  hasAccess,
  hasBudget,
  type BusinessAccess,
  canonicalOnly,
  marketing,
  milestone,
  challenge,
  consume,
  cookie,
  customer,
  finishIdentity,
  issueHandoffSession,
  portal,
  financeOrigin,
  identityNamespace,
  accountUrl,
  readCookie,
  redirect,
  reviewCookie,
  reviewPath,
  startIdentity,
  signInDestination,
  workspace,
  type Customer,
  type HostedEnv,
  type Slot,
} from "./control";
import { beginMobile, authorizeMobile, exchangeMobile } from "./mobile";
import { resourceResponse } from "./marketing/pages";
import { productFooter } from "./marketing/footer";
import {budgetPromo} from "./budget-promo";
import {budgetDomain, budgetHandoff} from "./budget-domain";
import { invoiceAlias, invoiceDomain, invoiceEntry, invoiceHandoff, invoiceOrigin } from "./invoicer-domain";
import { forwardInvoice, publicInvoiceRead } from "./invoicer";
import { socialProviders, startSocial, finishSocial } from "./social";
import { addBudget, checkout, billingPortal, webhook, refreshCheckout } from "./billing";
import { accountPage, accountUpdate, saveHostedName } from "./account";
import { finishSignup, signupBody } from "./signup";
import { readAccountPreferences } from "../../finance/src/server/preferences";
import { operationalAlert } from "./operations";


import { escape, page } from "./html";
import { adminRoute } from "./admin";
import { securityRoute,activeSessions } from "./security";
import { giftPage } from "./gifts";
import {closurePage,closureStatus,eraseWorkspace,retryClosures} from "./closure";
import { AccountLinkRequired } from "./identities";
import { mcpGateway } from "./mcp";
import { beginFinance, financeHandoff, acceptFinance } from "./finance-handoff";
import { budgetLoginFor, dedicatedBudgetEnabled } from "./suite-identities";
import { budgetEmailPath, budgetEmailRoute } from "./budget-email-change";
import { budgetInvitesEnabled, invitePath, inviteRoute } from "./budget-invites";
import { manageSeparate, separateComplete, separateSignup, signupChoices } from "./separate-signins";
const json = (body: unknown) =>
  Response.json(body, { headers: { "Cache-Control": "no-store" } });

async function dedicatedActive(env:HostedEnv) {
  return !env.DEDICATED_FENCE || !!(await env.CONTROL.prepare(
    "SELECT 1 FROM product_routes WHERE workspace=? AND product='finance' AND state='dedicated' AND generation=0",
  ).bind(env.WORKSPACE_ID).first());
}
async function ownerSlot(env: HostedEnv) {
  return env.CONTROL.prepare(
    "SELECT w.*,c.finance_until,c.complimentary,c.is_admin FROM workspaces w LEFT JOIN hosted_accounts c ON w.owner=c.id WHERE w.id=?",
  )
    .bind(env.WORKSPACE_ID)
    .first<Slot & BusinessAccess>();
}
function workspaceLink(env: HostedEnv, slot: Slot, invoice = false) {
  if (invoice && invoiceOrigin(env)) return invoiceEntry(env);
  return canonicalOnly(slot) || workspaceService(env, slot.id)
    ? financeOrigin(env) + (invoice ? "/invoicer/" : env.ACCOUNT_ORIGIN ? "/cloud/enter" : "/")
    : slot.origin + "/cloud/enter" + (invoice ? "?view=invoicer" : "");
}
function productLinks(env: HostedEnv) {
  return {
    finance: marketing(env),
    invoicer: env.INVOICER_ORIGIN,
    portal: portal(env),
    budget: env.BUDGET_ORIGIN,
  };
}

function suiteOffer(env: HostedEnv, response: Response) {
  if (!response.headers.get("content-type")?.includes("text/html")) return response;
  const links = new HTMLRewriter()
    .on('a[href="https://getfinance.phooey.foo/pricing/"]', {
      element(el) { el.setAttribute("href", marketing(env) + "/pricing/"); },
    })
    .on('.price-page a[href="https://getfinance.phooey.foo/"]', {
      element(el) { el.setAttribute("href", marketing(env) + "/"); },
    })
    .on('.price-page a[href="https://getinvoicer.phooey.foo/"]', {
      element(el) { el.setAttribute("href", (env.INVOICER_MARKETING_ORIGIN ?? "https://getinvoicer.phooey.foo") + "/"); },
    })
    .on('a[href="/cloud/signup"], [data-plan="finance"] .plan-action', {
      element(el) { el.setAttribute("href", portal(env) + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dfinance"); },
    });
  links.on("footer[data-directory]", {
    element(el) {
      const product = el.getAttribute("data-directory");
      if (product !== "finance" && product !== "invoicer") return;
      el.replace(productFooter(product, productLinks(env)), { html: true });
    },
  });
  if (!env.BUDGET_ORIGIN) return links.on(".budget-option", {
    element(el) { el.remove(); },
  }).transform(response);
  const href = escape(env.BUDGET_PROMO_ORIGIN || env.BUDGET_ORIGIN) + "/";
  const wallet = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5M21 12h-4a1.5 1.5 0 0 0 0 3h4"/></svg>';
  return links
    .on("nav.products", {
      element(el) { el.prepend(`<a href="${href}">${wallet}Budget</a>`, { html: true }); },
    })
    .on('.price-page a[href="https://getbudget.phooey.foo/"]', {
      element(el) { el.setAttribute("href", href); },
    })
    .on("a.budget-option", {
      element(el) { el.setAttribute("href", portal(env) + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbundle"); },
    })
    .on(".preview-links", {
      element(el) { el.append(` You can also <a href="${escape(env.BUDGET_ORIGIN!)}/#demo/budget">open a sample budget</a>.`, { html: true }); },
    })
    .transform(response);
}

async function marketingPage(env: HostedEnv, req: Request) {
  const res = await env.ASSETS.fetch(req);
  if (!res.headers.get("content-type")?.includes("text/html")) return res;
  return new HTMLRewriter().on('a[href="/dashboard"]', {
    element(link) { link.setAttribute("href", portal(env) + "/dashboard"); },
  }).transform(suiteOffer(env, res));
}
async function route(req: Request, env: HostedEnv, ctx: ExecutionContext) {
  const url = new URL(req.url),
    p = url.pathname,
    isPortal = !env.WORKSPACE_ID;
  if(!isPortal&&url.origin==="https://closure-internal.invalid")return eraseWorkspace(req,env);
  const read = req.method === "GET" || req.method === "HEAD";
  // Old links must not carry account query parameters to the public legal site.
  const legal = /^\/(?:business\/)?(privacy|terms)(?:\/index\.html)?\/?$/.exec(p);
  if (isPortal && read && legal && [
    marketing(env), portal(env), financeOrigin(env),
    env.BUDGET_PROMO_ORIGIN, env.INVOICER_MARKETING_ORIGIN,
  ].includes(url.origin)) {
    return new Response(null, {
      status: 301,
      headers: {
        Location: "https://legal.phooey.foo/" + legal[1] + "/",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  if (isPortal && /^\/(?:features|compare)(?:\/|$)/.test(p)) {
    if (env.BUDGET_ORIGIN && url.origin === env.BUDGET_PROMO_ORIGIN)
      return resourceResponse(req, url, "budget", { ...productLinks(env), source: env.BUDGET_SOURCE_URL });
    if (url.origin === env.INVOICER_MARKETING_ORIGIN)
      return resourceResponse(req, url, "invoicer", productLinks(env));
    if (url.origin === marketing(env))
      return resourceResponse(req, url, "finance", productLinks(env));
  }
  if (isPortal && env.BUDGET_ORIGIN && url.origin===env.BUDGET_PROMO_ORIGIN) return budgetPromo(req,env);
  if (/^\/invoicer\/s(?:\/|$)/.test(p)) return new Response("Invoice link unavailable", {status:404,headers:{"Cache-Control":"no-store"}});
  if (isPortal && env.BUDGET_ORIGIN) {
    if (url.origin === env.BUDGET_ORIGIN) return budgetDomain(req,env);
    if (url.origin === portal(env) && p === "/cloud/budget" && req.method === "GET") return budgetHandoff(req,env);
  }
  if (isPortal && p === "/business/assets/northline-0024.pdf" &&
      (req.method === "GET" || req.method === "HEAD") &&
      [marketing(env), env.INVOICER_MARKETING_ORIGIN, financeOrigin(env), portal(env)].includes(url.origin))
    return redirect((env.INVOICER_MARKETING_ORIGIN ?? "https://getinvoicer.phooey.foo") + "/demo/");
  if (isPortal && env.INVOICER_MARKETING_ORIGIN === url.origin) {
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", {status:405});
    if (p === "/") return suiteOffer(env, await env.ASSETS.fetch(new Request(new URL("/business/invoicer/",url),req)));
    if (p === "/demo" || p === "/demo/index.html") return redirect("/demo/");
    if (p === "/demo/") return env.ASSETS.fetch(new Request(new URL("/business/invoicer/demo/", url), { method: req.method }));
    if (/^\/(?:business\/)?pricing(?:\/index\.html)?\/?$/.test(p))
      return suiteOffer(env, await env.ASSETS.fetch(new Request(new URL("/business/invoicer/pricing/", url), { method: req.method })));
    if (p.startsWith("/business/")) return env.ASSETS.fetch(req);
    return new Response("Not found",{status:404});
  }
  if (isPortal && invoiceOrigin(env) && url.origin === invoiceOrigin(env)) return invoiceDomain(req,env);
  if (isPortal && url.origin === portal(env) && p === "/cloud/invoicer" && req.method === "GET" && invoiceOrigin(env)) return invoiceHandoff(req,env);
  if (url.origin === financeOrigin(env) && invoiceOrigin(env) && /^\/invoicer(?:\/|$)/.test(p) && ['GET','HEAD'].includes(req.method) && !p.startsWith('/invoicer/api/') && !p.startsWith('/invoicer/auth/')) return invoiceAlias(env, url);
  const isMarketing = isPortal && url.origin === marketing(env);
  const isApp = isPortal && url.origin === portal(env);
  const isFinance = isPortal && url.origin === financeOrigin(env);
  const splitHost = !!env.ACCOUNT_ORIGIN && portal(env) !== financeOrigin(env);
  if (isPortal && env.PRODUCT_ROUTES && !isMarketing && !isApp && !isFinance) {
    const legacyHost = await env.CONTROL.prepare(
      "SELECT w.id FROM workspaces w JOIN product_routes r ON r.workspace=w.id WHERE w.origin=? AND r.product='finance' AND r.state='shared'",
    ).bind(url.origin).first<{id:string}>();
    if (legacyHost) {
      const service = workspaceService(env,legacyHost.id);
      assert(service,503,"Workspace unavailable.");
      return service.fetch(req);
    }
  }
  const slot = isPortal ? null : await ownerSlot(env);
  const appWorkspace = !isPortal && env.CANONICAL_APP === "true" && (url.origin === financeOrigin(env) || url.origin === invoiceOrigin(env));
  if (slot) env = { ...env, mcpRouting: {
    db: env.CONTROL, workspace: slot.id, sharedClients: appWorkspace,
  } };
  assert(
    isPortal ? isMarketing || isApp || isFinance : appWorkspace || url.origin === slot?.origin,
    404,
    "Unknown workspace.",
  );
  // Browser navigation stays on the app domain; old API, mobile and OAuth
  // URLs remain valid for existing integrations.
  if (!isPortal && !appWorkspace && env.CANONICAL_APP === "true" && read &&
      !publicInvoiceRead(req, p) && !p.startsWith("/api/") &&
      !p.startsWith("/invoicer/api/") && !p.startsWith("/invoicer/auth/") &&
      !p.startsWith("/oauth/") && !p.startsWith("/.well-known/") &&
      !p.startsWith("/cloud/mobile/") && p !== "/mcp") {
    const path = p === "/cloud/enter" || p === "/cloud/accept"
      ? (url.searchParams.get("view") === "invoicer" ? "/invoicer/" : "/")
      : p + url.search;
    return redirect(financeOrigin(env) + path);
  }
  if (!isPortal && publicInvoiceRead(req, p) && slot?.owner && active(slot)) return forwardInvoice(env, req, false);
  const pagePath = p.replace(/\/$/, "");
  if (["/freelance-demo", "/foundation-preview", "/tiller-preview"].includes(pagePath))
    return redirect("/dashboard-preview");
  if (/^\/business\/(template|tiller-connect)(\/|$)/.test(p) ||
      /^\/business\/assets\/(workbook|foundation-preview|split-example)\.png$/.test(p))
    return new Response("Gone", { status: 410 });
  if (read && (p === "/business/brand.css" || p.startsWith("/business/assets/") ||
      p.startsWith("/business/fonts/") || p === "/source.tar.gz" || p === "/LICENSE.txt"))
    return env.ASSETS.fetch(req);
  if (read && pagePath === "/dashboard-preview")
    return isApp && !isMarketing ? redirect(marketing(env) + p) : env.ASSETS.fetch(req);
  if (read && (isMarketing || isApp || isFinance) && pagePath === "/cloud/contact")
    return redirect("https://legal.phooey.foo/contact/");
  if (read && /^\/business(?:\/pricing)?(?:\/index\.html)?\/?$/.test(p)) {
    if (isMarketing) return marketingPage(env, req);
    return isApp ? redirect(marketing(env) + p) : env.ASSETS.fetch(req);
  }
  if ((isMarketing || isApp) && (p === "/waitlist" || p === "/cloud/waitlist") && (read || req.method === "POST"))
    return redirect(portal(env) + "/cloud/signup");
  if (isMarketing) {
    if (read && /^\/pricing(?:\/index\.html)?\/?$/.test(p))
      return marketingPage(env, new Request(new URL("/business/pricing/", url), { method: req.method }));
    if (p === "/" && read)
      return marketingPage(env, new Request(new URL("/business/", req.url), req));
    if (p.startsWith("/assets/") && read) return env.ASSETS.fetch(req);
    if (!isApp) {
      if (read && ["/cloud/signup", "/cloud/start", "/dashboard", "/dashboard/", "/cloud/account", "/cloud/open", "/invoicer", "/invoicer/"].includes(p))
        return redirect(portal(env) + p);
      return new Response("Not found", { status: 404 });
    }
  }
  if (isApp && env.MELODY) {
    if (read && env.BUDGET_ORIGIN && p === "/.well-known/apple-app-site-association")
      return Response.json(budgetAssociation);
    if (p === "/cloud/security" || p.startsWith("/cloud/security/")) return securityRoute(req,env);
    if (p === "/finance-security.js" && read) return env.ASSETS.fetch(req);
    if (p.startsWith("/cloud/social/")) return new Response("Gone", { status: 410 });
    if (p.startsWith("/identity/v1/") || p === "/oauth2/v1/authorize" ||
        p === "/client.js" || p === "/client.css") {
      if ((p === "/oauth2/v1/authorize" || p === "/identity/v1/view/authorize") &&
          (url.searchParams.get("client_id") !== env.MELODY_CLIENT ||
           url.searchParams.get("redirect_uri") !== portal(env) + "/cloud/callback"))
        return jsonError("Unknown sign-in client.", 400);
      const signup = p === "/identity/v1/authorize-account" && req.method === "POST"
        ? await signupBody(req, env) : undefined;
      if (signup === null) return jsonError("Sign-up expired. Start again.", 410);
      const forwarded = new Request(req, { redirect: "manual", body: signup?.body });
      // Melody's browser session is disabled. Finance owns the web and iPhone sessions.
      forwarded.headers.delete("Cookie");
      forwarded.headers.delete("Authorization");
      const resetIdentity = "X-Finance-Reset-Auth-Id";
      forwarded.headers.delete(resetIdentity);
      const res = await env.MELODY.fetch(forwarded);
      if (signup?.setupMfa && res.ok) {
        await env.CONTROL.prepare(
          `UPDATE challenges SET payload=json_set(payload,'$.setupMfa',json('true'))
           WHERE digest=? AND audience='melody' AND expires>?`,
        ).bind(signup.digest, now()).run();
      }
      // Apple sends the browser back here by POST, even when the user cancels.
      // Never use the posted state to select a destination or modify an account.
      if (p === "/identity/v1/authorize-apple" && req.method === "POST" &&
          res.status >= 400 && req.headers.get("Accept")?.includes("text/html"))
        return page(
          "Apple sign-in didn’t finish",
          '<p>No sign-in method was changed.</p><div class="actions"><a class="button" href="/cloud/start">Sign in</a><a href="/cloud/account#social-accounts">Return to account settings</a></div>',
          res.status,
        );
      if (p === "/identity/v1/authorize-password" && res.status >= 400 && res.status < 500)
        return new Response("Invalid credentials", { status: 403, headers: { "Cache-Control": "no-store" } });
      const response = new Response(res.body, res);
      const resetId = response.headers.get(resetIdentity);
      response.headers.delete(resetIdentity);
      if (p === "/client.js" || p === "/client.css") return response;
      // Only the identity service knows which credential was reset. Addresses
      // may be shared by distinct social and password accounts.
      if (res.ok && req.method === "POST" && p === "/identity/v1/reset-password" && resetId) {
        await env.CONTROL.prepare(
          `UPDATE customers SET security_version=security_version+1
           WHERE id=(SELECT customer FROM login_identities WHERE subject=?)`,
        ).bind("melody:" + identityNamespace(env) + "|" + resetId).run();
      }
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "strict-origin");
      return response;
    }
  }
  if(isApp&&p==="/cloud/closure/status"&&read)return closureStatus(req,env);
  if (isPortal && p === "/cloud/webhook" && req.method === "POST")
    return webhook(env, req);
  if (p === "/sheets" || p.startsWith("/addon/") || p.startsWith("/cloud/sheets/") || p === "/cloud/google/callback")
    return jsonError("This endpoint is no longer available.", 410);
  if (isPortal && p === "/cloud/social/apple/callback" && req.method === "POST")
    return finishSocial(env, req, "apple");
  if (isPortal && p === "/cloud/mobile/start" && req.method === "GET") return splitHost && isFinance ? redirect(portal(env) + p + url.search) : isApp ? beginMobile(env, req) : jsonError("Open Phooey Account to sign in.", 404);
  if ((isApp || isFinance) && p === "/cloud/mobile/exchange" && req.method === "POST") return exchangeMobile(env, req);
  if ((slot || isFinance) && p === "/cloud/mobile/accept" && req.method === "POST") {
    const { ticket } = z.object({ ticket: z.string().length(43) }).parse(await req.json());
    const grant = await consume(env, "mobile-workspace:" + url.origin, ticket);
    if (isFinance) {
      // No workspace host to scope the ticket. Verify the server-issued
      // assignment, its entitlement and both routes before minting a cookie.
      const assigned = await env.CONTROL.prepare(
        `SELECT c.finance_until,c.complimentary,c.is_admin FROM workspaces w
         JOIN hosted_accounts c ON c.id=w.owner JOIN routable_workspaces r ON r.workspace=w.id
         WHERE w.id=? AND w.owner=? AND w.origin='@'||w.id`,
      ).bind(grant.workspace ?? null, grant.customer).first<Customer>();
      assert(assigned && active(assigned), 403, "Subscription unavailable.");
    } else {
      assert(slot && slot.owner === grant.customer && active(slot) &&
        (!grant.workspace || grant.workspace === slot.id), 403, "Subscription unavailable.");
    }
    const res = json({ ok: true });
    res.headers.set("Set-Cookie", await issueHandoffSession(env, grant, url.origin, "dashboard"));
    return res;
  }
  const externalOAuth =
    p === "/oauth/token" ||
    p === "/oauth/register" ||
    p === "/oauth/revoke" ||
    p === "/mcp" || (url.origin === invoiceOrigin(env) && req.headers.has("Authorization") && (p === "/invoicer/mcp" || p.startsWith("/invoicer/api/")));
  if (req.method !== "GET" && req.method !== "HEAD" && !externalOAuth)
    checkOrigin(req);
  if (isApp && env.MELODY && p === "/cloud/signup/profile")
    return finishSignup(req, env);
  if (!isPortal && url.origin === invoiceOrigin(env) && (p === '/invoicer/mcp' || p.startsWith('/invoicer/api/')) && req.headers.has('Authorization')) {
    assert(slot?.owner && active(slot),403,'Subscription unavailable.');
    return forwardInvoice(env,req,false,true);
  }
  // The native dashboard cookie is never an Account or OAuth session.
  const nativeAPI = url.origin === financeOrigin(env) &&
    (p.startsWith("/api/") || p.startsWith("/invoicer/api/")) &&
    readCookie(req, "dashboard") && !readCookie(req, "session");
  const c = await customer(env, req, nativeAPI || (!isPortal && !appWorkspace) ? "dashboard" : "session");
  if (isApp && (p === budgetEmailPath || p.startsWith(budgetEmailPath+"/"))) return budgetEmailRoute(req,env,c);
  if (isApp && (p === invitePath || p === invitePath+"/manage")) return inviteRoute(req,env,c);
  if (isApp && p === "/cloud/signup/separate/complete") {
    if (!c || !(await budgetLoginFor(env,c.id,"sponsor"))) return new Response("Not found",{status:404});
    return separateComplete(req,env);
  }
  if (isApp && (p === "/cloud/signup/separate/manage" || p.startsWith("/cloud/signup/separate/manage/")))
    return manageSeparate(req,env,c);
  if (isApp && (p === "/cloud/signup/separate" || p.startsWith("/cloud/signup/separate/")))
    return budgetInvitesEnabled(env) ? new Response("Use the Budget invitation during signup.",{status:404}) : separateSignup(req,env,c);
  if (p === "/cloud/logout" || p === "/api/logout" || (!isPortal && p === "/invoicer/auth/logout")) {
    assert(req.method === "POST", 405, "Use POST.");
    if (c) {
      // The security_version trigger removes all sessions and outstanding
      // account-bound challenges in one transaction. Pre-issued product and
      // native handoffs cannot silently restore access after sign-out.
      await env.CONTROL.prepare("UPDATE customers SET security_version=security_version+1 WHERE id=?")
        .bind(c.id).run();
    }
    // A native form with form-action 'self' cannot reliably redirect to the
    // marketing host. Keep confirmation on the account origin and offer a
    // clear navigation link after revocation.
    const separateBudget = c && p === "/cloud/logout" && await budgetLoginFor(env, c.id, "sponsor");
    const res = (p.startsWith("/api/") || p === "/invoicer/auth/logout")
      ? json({ ok: true })
      : page(c ? "Signed out everywhere" : "Signed out",
          (c ? '<p>All sessions for this Phooey account have ended. Sign in again to access your apps.</p>' +
            '<p>Private API keys and MCP grants are unchanged.</p>' +
            (separateBudget ? '<p>Your separate Budget sign-in is a different account.</p>' : "") :
            '<p>This browser is signed out. Sign in to manage sessions on your other devices.</p>') +
          '<div class="actions"><a class="button" href="/cloud/start?next=/cloud/account">Sign in</a><a href="https://phooey.foo/">Back to Phooey</a></div>');
    for (const name of ["session", "dashboard", "sheets", "pending", "ceremony", "login", "review", "social_google", "social_apple", "invoice_nonce", "finance_start", "mobile", "budget_nonce", "budget_signup", "budget_review", "budget_email_review"])
      res.headers.append("Set-Cookie", cookie(name, "", 0));
    return res;
  }
  if (isApp && p === "/admin") {
    if (!c) return redirect("/cloud/start?next=/admin");
    assert(c.is_admin, 403, "Administrator access required.");
    return adminRoute(env, req, c, ctx);
  }
  if (isPortal) {
    if (splitHost && isFinance) {
      if (req.method === "GET" && p === "/cloud/accept") return acceptFinance(req, env);
      if (req.method === "GET" && p === "/cloud/enter")
        return beginFinance(req, env, url.searchParams.get("next") || "/");
      if (read && p === "/cloud/start") {
        const next = url.searchParams.get("next") || "/";
        const safe = signInDestination(next);
        return safe.startsWith("/cloud/") && safe !== "/cloud/open"
          ? redirect(portal(env) + "/cloud/start?next=" + encodeURIComponent(safe))
          : beginFinance(req, env, safe);
      }
      if (read && (p === "/cloud/signup" || p === "/cloud/account" || p === "/cloud/security" || p === "/admin"))
        return redirect(portal(env) + p + url.search);
      // Existing isolated workspaces (including the reviewer) still begin at
      // the former Finance portal. Preserve their browser-bound handoff, not
      // their account session, by forwarding to the canonical account host.
      if (read && p === "/cloud/authorize-workspace")
        return redirect(portal(env) + p + url.search);
      if (read && p === "/cloud/open") return c ? redirect("/") : beginFinance(req, env, "/");
      if (p.startsWith("/cloud/")) return jsonError("Open your Phooey account to continue.", 404);
    }
    if (splitHost && isApp && req.method === "GET" && p === "/cloud/finance") return financeHandoff(req, env);
    if (isFinance && env.CANONICAL_APP === "true") {
      const mcpResponse = await mcpGateway(req, env);
      if (mcpResponse) return mcpResponse;
      if (!c && p === "/oauth/authorize")
        return splitHost ? beginFinance(req, env, p + url.search) : redirect("/cloud/start?next=" + encodeURIComponent(p + url.search));
    }
    const workspaceRequest = isFinance && (p === "/" || p === "/dashboard" || p === "/dashboard/" ||
      p === "/cloud/open" || (!p.startsWith("/cloud/") && !p.startsWith("/assets/")));
    if (workspaceRequest) {
      if (!c && (p.startsWith("/api/") || p.startsWith("/invoicer/api/") || p.startsWith("/invoicer/auth/")))
        return sessionExpired();
      if (c) {
        if (p === "/cloud/open" && !active(c)) return redirect("/cloud/account");
        const assigned = await workspace(env, c.id);
        const service = assigned && workspaceService(env, assigned.id);
        if (assigned && env.CANONICAL_APP === "true")
          assert(service, 503, "Your workspace is temporarily unavailable.");
        if (service) {
          if (p === "/cloud/open" || p === "/dashboard" || p === "/dashboard/") return redirect("/");
          // Preserve the public origin and cookie. The workspace independently
          // checks the session audience, owner and subscription before serving data.
          return service.fetch(new Request(req, { redirect: "manual" }));
        }
        if (env.CANONICAL_APP === "true") return redirect("/cloud/account");
      }
      if (!c && env.CANONICAL_APP === "true" && p !== "/" && p !== "/cloud/open") {
        if (p.startsWith("/invoicer")) return splitHost ? beginFinance(req, env, "/invoicer/") : redirect("/cloud/start?next=/invoicer/");
        const next = workspaceReturnPath(url);
        return splitHost ? beginFinance(req, env, next) : redirect(next === "/cloud/open" ? "/cloud/start" : "/cloud/start?next=" + encodeURIComponent(next));
      }
    }
    if ((p === "/invoicer" || p === "/invoicer/") && read) {
      if (!c) return redirect("/cloud/start?next=/invoicer/");
      const assigned = await workspace(env, c.id);
      return redirect(assigned && active(c) ? workspaceLink(env, assigned, true) : "/cloud/account");
    }
    if (p === "/dashboard" || p === "/dashboard/") return redirect(c ? "/cloud/open" : "/cloud/start");
    if (splitHost && isApp && p === "/" && read) return redirect("/cloud/account");
    if (p === "/cloud/open" || p === "/") {
      if (!c) return redirect(marketing(env) + "/");
      const assigned = await workspace(env, c.id);
      return redirect(assigned && active(c) ? workspaceLink(env, assigned) : "/cloud/account");
    }
    const providers = socialProviders(env);
    if (p === "/cloud/social/google/callback" && req.method === "GET") return finishSocial(env, req, "google");
    if (req.method === "GET" && (p === "/cloud/social/google" || p === "/cloud/social/apple"))
      return startSocial(env, req, p.endsWith("google") ? "google" : "apple");
    if ((p === "/cloud/start" || p === "/cloud/signup") && req.method === "GET") {
      const destination = signInDestination(url.searchParams.get("next") ?? undefined);
      const mode = url.searchParams.get("signins");
      if (dedicatedBudgetEnabled(env) && !budgetInvitesEnabled(env) && p === "/cloud/signup" && !c &&
          destination === "/cloud/account?plan=bundle" && mode !== "shared" && mode !== "separate")
        return signupChoices(req);
      const budgetOnly = dedicatedBudgetEnabled(env) && p === "/cloud/start" &&
        destination === "/cloud/budget" && url.searchParams.get("budgetOnly") === "1";
      if (c && !budgetOnly) return redirect(destination);
      if (budgetOnly && c) {
        const pair = await budgetLoginFor(env,c.id,"sponsor");
        assert(pair?.state==="active",403,"Your separate Budget sign-in is unavailable.");
        return startIdentity(env,req,undefined,undefined,undefined,{
          personal:pair.personal,sponsor:c.id,session:await hash(readCookie(req,"session")),
        });
      }
      if (env.MELODY) return startIdentity(env, req);
      if (providers.length) {
        const next = "?next=" + encodeURIComponent(destination);
        return page(destination === "/cloud/budget" ? "Sign in to phooey! budget" : "Sign in to phooey!", '<div class="actions">' + providers.map(p => '<a class="button" href="/cloud/social/' + p + next + '">Continue with ' + (p === "apple" ? "Apple" : "Google") + '</a>').join("") + '</div>');
      }
      if (!env.IDENTITY_CLIENT || !env.IDENTITY_SECRET)
        return page("Sign-up is temporarily unavailable", '<p>Please try again shortly or <a href="https://legal.phooey.foo/contact/">contact support</a>.</p>', 503);
      return startIdentity(env, req);
    }
    if (p === "/cloud/callback" && req.method === "GET")
      return finishIdentity(env, req);
    if (p.startsWith("/assets/")) return env.ASSETS.fetch(req);
    if (!p.startsWith("/cloud/"))
      return new Response("Not found", { status: 404 });
    if (p.startsWith("/cloud/account/")) {
      if (!c) return jsonError("Your session expired. Refresh to sign in again.", 401);
      return accountUpdate(req, env, c);
    }
    if (!c && p === "/cloud/account" && read) {
      const next = signInDestination(p + url.search) === p + url.search ? p + url.search : p;
      return redirect("/cloud/start?next=" + encodeURIComponent(next));
    }
    if (!c) return redirect("/cloud/start");
    if(isApp&&p==="/cloud/sessions")return activeSessions(req,env,c);
    if(isApp&&(p==="/cloud/gifts"||p.startsWith("/cloud/gifts/")))return giftPage(req,env,c);
    if(isApp&&p==="/cloud/closure")return closurePage(req,env,c,ctx);
    if (p === "/cloud/mobile/authorize" && req.method === "POST") return authorizeMobile(env, req, c);
    if (p === "/cloud/checkout" && req.method === "POST") {
      const plan = url.searchParams.size === 1 ? url.searchParams.get("plan") : null;
      return redirect(c.is_admin ? "/cloud/open" : await checkout(env, c, plan));
    }
    if (p === "/cloud/add-budget" && req.method === "POST")
      return redirect(await addBudget(env, c));
    if (p === "/cloud/billing" && req.method === "POST")
      return redirect(await billingPortal(env, c));
    const slot = await workspace(env, c.id);
    if (p === "/cloud/authorize-workspace") {
      assert(
        slot && !canonicalOnly(slot) && url.searchParams.get("slot") === slot.id,
        403,
        "This workspace belongs to another account.",
      );
      const nonce = z.string().length(43).parse(url.searchParams.get("nonce"));
      const ticket = await challenge(
        env,
        "enter:" + slot.origin,
        {
          customer: c.id,
          session: await hash(readCookie(req, "session")),
          nonce,
          view: url.searchParams.get("view") === "invoicer" ? "/invoicer/" : "/",
        },
        90,
      );
      return redirect(slot.origin + "/cloud/accept?ticket=" + ticket);
    }
    if (p === "/cloud/account") {
      assert(read, 405, "Use GET.");
      if (url.searchParams.get("checkout") === "complete" && !hasAccess(c) && c.checkout_id) {
        await refreshCheckout(env, c);
        return redirect("/cloud/account");
      }
      // An existing dashboard may already have a name from before hosted profiles.
      const service = slot && workspaceService(env, slot.id);
      if (!splitHost && c.display_name === null && active(c) && service) {
        const session = await service.fetch(new Request(new URL("/api/session", url), {
          headers: { Cookie: req.headers.get("Cookie") || "" }, redirect: "manual",
        })).catch(() => null);
        if (session?.ok) {
          const data = await session.json<{ displayName?: string }>().catch(() => null);
          c.display_name = data?.displayName ?? null;
        }
      }
      const links = slot && (active(c) || c.finance_until > now() - 30 * 86400)
        ? { dashboard: workspaceLink(env, slot), invoicer: workspaceLink(env, slot, true) }
        : null;
      return accountPage(req, env, c, links);
    }
    return new Response("Not found", { status: 404 });
  }
  assert(slot, 404, "Workspace unavailable.");
  if (p === "/cloud/enter") {
    const nonce = randomToken();
    return redirect(
      portal(env) +
        "/cloud/authorize-workspace?" +
        new URLSearchParams({ slot: slot.id, nonce, view: url.searchParams.get("view") === "invoicer" ? "invoicer" : "dashboard" }),
      cookie("enter", nonce, 300),
    );
  }
  if (p === "/cloud/accept") {
    const data = await consume(
      env,
      "enter:" + url.origin,
      url.searchParams.get("ticket") ?? "",
    );
    assert(
      data.customer === slot.owner && readCookie(req, "enter") === data.nonce,
      403,
      "Open your workspace from your Phooey account.",
    );
    return redirect(
      data.view === "/invoicer/" ? "/invoicer/" : "/",
      await issueHandoffSession(
        env,
        data,
        url.origin,
        "dashboard",
      ),
    );
  }
  if (p.startsWith("/assets/") || p === "/phooey-transactions-template.csv")
    return env.ASSETS.fetch(req);
  if (
    externalOAuth ||
    p.startsWith("/.well-known/") ||
    (p.startsWith("/api/files/") && req.headers.has("Authorization"))
  ) {
    assert(slot.owner && active(slot), 403, "Subscription expired.");
    return legacy.fetch(req as Parameters<typeof legacy.fetch>[0], env, ctx);
  }
  if (p === "/cloud/account") return redirect(portal(env) + "/cloud/account");
  if (!c || c.id !== slot.owner) {
    if (p.startsWith("/api/") || p.startsWith("/invoicer/api/") || p.startsWith("/invoicer/auth/")) return sessionExpired();
    return redirect(marketing(env) + "/");
  }
  if (!active(c)) {
    if (hasAccess(c)) {
      const reason = "Your Budget plan does not include Finance or Invoicer.";
      return p.startsWith("/api/") || p.startsWith("/invoicer/api/")
        ? jsonError(reason, 402)
        : page("Finance subscription required", `<p>${reason}</p><a href="${escape(accountUrl(env))}">Open your account</a>`, 402);
    }
    const canExport = c.finance_until > now() - 30 * 86400;
    if (!(
      canExport &&
      req.method === "GET" &&
      ["/api/export", "/api/backup"].includes(p)
    )) {
      if (p.startsWith("/api/") )
        return jsonError(
          "Your paid term has ended. Open your Phooey account to renew or export your ledger.",
          402,
        );
      return page(
        "Subscription ended",
        (canExport
          ? '<p>Download your ledger within 30 days of expiry.</p><div class="actions"><a href="/api/export">Export CSV</a><a href="/api/backup">Download JSON backup</a></div>'
          : "") +
          '<a href="' +
          portal(env) +
          '/cloud/account">Manage subscription</a>',
        402,
      );
    }
  }
  if (p === "/invoicer") return redirect("/invoicer/");
  if (p.startsWith("/invoicer/")) {
    // Preserve the workspace origin when forwarding bundled app requests.
    const invoiceRequest = appWorkspace && !canonicalOnly(slot) && url.origin !== invoiceOrigin(env)
      ? new Request(new URL(p + url.search, slot.origin), req)
      : req;
    return forwardInvoice(env, invoiceRequest, true, false, hasBudget(c));
  }
  if (p === "/api/settings/profile" && req.method === "POST")
    return json(await saveHostedName(env, c, await readJSON(req, 2000)));
  if (p === "/api/session") {
    if (c.display_name === null) {
      const { displayName } = await readAccountPreferences(env.DB);
      const current = await env.CONTROL.prepare(
        "UPDATE customers SET display_name=COALESCE(display_name,?) WHERE id=? RETURNING display_name",
      ).bind(displayName, c.id).first<{ display_name: string }>();
      c.display_name = current?.display_name ?? displayName;
    }
    ctx.waitUntil(milestone(env, c.id, "workspace_visit"));
  }
  assert(
    !["/api/login", "/api/settings/password"].includes(p),
    403,
    "Manage sign-in through your Phooey account.",
  );
  return legacy.fetch(
    req as Parameters<typeof legacy.fetch>[0],
    { ...env, hostedCustomer: c.id, budgetUrl: env.BUDGET_ORIGIN && hasBudget(c) ? env.BUDGET_ORIGIN + "/auth/login" : undefined, hostedDisplayName: c.display_name ?? undefined, invoicerUrl: env.INVOICER ? invoiceEntry(env) : undefined, accountUrl: accountUrl(env), mcpUrl: (env.CANONICAL_APP === "true" ? financeOrigin(env) : slot.origin) + "/mcp", ADMIN_USERNAME: c.email },
    ctx,
  );
}
function sessionExpired() {
  const response = jsonError("Please sign in", 401);
  response.headers.set("X-Finance-Sign-In", "required");
  return response;
}
function jsonError(error: string, status: number) {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
export default {
  async fetch(req: Request, env: HostedEnv, ctx: ExecutionContext) {
    try {
      if (env.WORKSPACE_ID) assert(await dedicatedActive(env),503,"Workspace unavailable.");
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof AccountLinkRequired) {
        const next = e.destination === "/cloud/open" || e.destination === reviewPath ? "/cloud/account" : e.destination;
        const offer = env.MELODY && req.headers.get("Accept")?.includes("text/html");
        const res = req.headers.get("Accept")?.includes("text/html")
          ? page(
              "Sign in to your existing account",
              `<p role="alert">${escape(e.message)}</p>${offer ? `<a class="button" href="/cloud/start?next=${encodeURIComponent(reviewPath)}">Sign in to review</a>` : ""}
               <a href="/cloud/start?next=${encodeURIComponent(next)}">Sign in without linking</a>`,
              e.status,
            )
          : Response.json({ error: e.message, code: "account_link_required" },
              { status: e.status, headers: { "Cache-Control": "no-store" } });
        if (offer) res.headers.append("Set-Cookie", await reviewCookie(env, {
          subject: e.subject, email: e.email, destination: e.destination === reviewPath ? next : e.destination,
        }));
        res.headers.append("Set-Cookie", cookie("login", "", 0));
        return res;
      }
      const conflict = /CHECK constraint|UNIQUE constraint/.test(String(e));
      const status =
        e instanceof AppError
          ? e.status
          : e instanceof z.ZodError
            ? 400
            : conflict
              ? 409
              : 500;
      if (status >= 500 && new URL(req.url).pathname === "/cloud/webhook")
        ctx.waitUntil(operationalAlert(env, "billing_webhook_failed"));
      const message = conflict
        ? "This record changed. Review its current values before saving."
        : errorMessage(e);
      return req.headers.get("Accept")?.includes("text/html")
        ? page(
            "Unable to continue",
            `<p>${escape(message)}</p>` + (new URL(req.url).pathname === "/admin" && status !== 403
              ? '<a href="/admin">Return to hosted accounts</a>'
              : '<a href="/cloud/account">Return to account</a>'),
            status,
          )
        : jsonError(message, status);
    }
  },
  async scheduled(event: ScheduledController, env: HostedEnv) {
    if (!env.WORKSPACE_ID) {
      await retryClosures(env);
      if (
        !(await env.CONTROL.prepare(
          "SELECT id FROM workspaces WHERE owner IS NULL AND id IN (SELECT workspace FROM routable_workspaces) LIMIT 1",
        ).first())
      )
        await operationalAlert(env, "workspace_capacity");
      if (env.BUDGET_ORIGIN) {
        const spare = await env.CONTROL.prepare(
          `SELECT 1 FROM workspaces w JOIN budget_households h ON w.id=h.id
           WHERE w.owner IS NULL AND w.id IN (SELECT workspace FROM routable_workspaces) AND h.owner IS NULL AND h.state='ready' LIMIT 1`,
        ).first();
        if (!spare) await operationalAlert(env, "budget_capacity");
        const badMapping = await env.CONTROL.prepare(
          `SELECT 1 FROM workspaces w LEFT JOIN budget_households h ON w.id=h.id
           WHERE h.id IS NULL OR h.binding<>'BUDGET_DB_'||replace(w.id,'-','_')
              OR (h.state='active' AND h.owner IS NOT (SELECT storage_owner FROM budget_entitlements e WHERE e.household=w.id)) LIMIT 1`,
        ).first();
        if (badMapping) await operationalAlert(env, "budget_storage_failed");
      }
      await env.CONTROL.batch(
        ["sessions", "challenges", "rate_limits", "mcp_routes"].map((t) =>
          env.CONTROL.prepare(
            "DELETE FROM " +
              t +
              " WHERE " +
              (t === "rate_limits" ? "expires_at" : "expires") +
              "<?",
          ).bind(now()),
        ),
      );
      return;
    }
    if (!await dedicatedActive(env)) return;
    const slot = await ownerSlot(env);
    if (!slot?.owner || !active(slot)) return;
    if (event.cron === "47 6,18 * * *") {
      const delayed = await env.DB.prepare(
        "SELECT 1 FROM connections WHERE selection_ready=1 AND json_array_length(selected_accounts)>0 AND (status='attention' OR unixepoch(last_success) < ?)",
      )
        .bind(now() - 86400)
        .first();
      if (delayed) await operationalAlert(env, "feed_delayed");
    } else await legacy.scheduled(event, env);
  },
  async queue(batch: MessageBatch<{ jobId: string }>, env: HostedEnv) {
    if (!await dedicatedActive(env)) return batch.retryAll({delaySeconds:60});
    const slot = await ownerSlot(env);
    if (slot?.owner && active(slot)) {
      await legacy.queue(batch, env);
      const imported = await env.DB.prepare(
        "SELECT 1 AS present FROM transactions WHERE source IN ('csv','simplefin') AND deleted=0 LIMIT 1",
      ).first();
      if (imported) await milestone(env, slot.owner, "ledger_loaded");
    } else batch.ackAll();
  },
} satisfies ExportedHandler<HostedEnv, { jobId: string }>;
