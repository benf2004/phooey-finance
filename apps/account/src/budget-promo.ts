import { marketing, portal, type HostedEnv } from "./control";
import { budgetPage } from "./marketing/budget-pages";
import { productFooter } from "./marketing/footer";
import { escape } from "./html";

const permitted = new Set([
  "/business/assets/icon.svg",
  "/business/assets/phooey.svg",
  "/business/assets/promotion.css",
  "/business/assets/pricing.css",
  "/business/assets/showcase.css",
  "/business/assets/household.png",
  "/business/assets/household-mobile.png",
  "/business/assets/budget-plan.png",
  "/business/assets/budget-transactions.png",
  "/business/assets/budget-reports.png",
  "/business/assets/budget-wealth.png",
  "/business/assets/budget-plan-mobile.png",
  "/business/assets/budget-transactions-mobile.png",
  "/business/assets/budget-reports-mobile.png",
  "/business/assets/budget-wealth-mobile.png",
  "/business/fonts/dm-sans-latin.woff2",
  "/business/budget/style.css",
  "/business/budget/resources.css",
]);

// Public, allowlisted assets only. Construct a new request without session
// cookies, authentication or query data. Never fall through to the app SPA.
export async function budgetPromo(req: Request, env: HostedEnv) {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "HEAD")
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
    });
  const pricing = /^\/pricing(?:\/index\.html)?\/?$/.test(url.pathname);
  const resource = budgetPage(url.pathname, url.origin);
  const landing =
    resource !== undefined ||
    pricing ||
    url.pathname === "/" ||
    url.pathname === "/index.html";
  if (!landing && !permitted.has(url.pathname))
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  const path = pricing
    ? "/business/budget/pricing/"
    : landing
      ? "/business/budget/"
      : url.pathname;
  const file =
    resource === undefined
      ? await env.ASSETS.fetch(new Request(new URL(path, url.origin)))
      : new Response(resource);
  if (!file.ok)
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  const headers = new Headers(file.headers);
  for (const h of [
    "Set-Cookie",
    "Content-Length",
    "ETag",
    "Last-Modified",
    "Vary",
  ])
    headers.delete(h);
  headers.set(
    "Cache-Control",
    landing ? "public, max-age=300" : "public, max-age=86400",
  );
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  if (!landing)
    return new Response(req.method === "HEAD" ? null : file.body, { headers });
  const tokens: Record<string, string> = {
    invoicer: env.INVOICER_MARKETING_ORIGIN ?? "https://getinvoicer.phooey.foo",
    source:
      env.BUDGET_SOURCE_URL ?? "https://github.com/benf2004/phooey-finance",
    budget: env.BUDGET_ORIGIN!,
    portal: portal(env),
    marketing: marketing(env),
  };
  const html = await file.text();
  if (!html.includes("{{budget}}"))
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.delete("Content-Encoding");
  return new Response(
    req.method === "HEAD"
      ? null
      : html.replace(/\{\{(\w+)\}\}/g, (_, name) =>
          name === "footer"
            ? productFooter("budget", {
                finance: tokens.marketing,
                budget: tokens.budget,
                source: tokens.source,
              })
            : escape(tokens[name] ?? ""),
        ),
    { headers },
  );
}
