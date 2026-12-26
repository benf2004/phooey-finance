import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fixture, app } from "./fixtures/hosted";
import { productFooter } from "../apps/account/src/marketing/footer";
import { issueSession } from "../apps/account/src/control";

it("redirects signed-out Budget home requests without forwarding query data", async () => {
  const { env, request, db } = fixture();
  const budget = "https://budget.example.test";
  env.BUDGET_ORIGIN = budget;
  env.BUDGET_PROMO_ORIGIN = "https://getbudget.example.test";
  const service = vi.fn(async () => new Response("Budget"));
  env.BUDGET = { fetch: service } as unknown as Fetcher;
  const Cookie = (await issueSession(env, "owner", budget)).split(";")[0];
  const signedIn = await request(budget + "/", { headers: { Cookie } });
  expect(await signedIn.text()).toBe("Budget");
  db.raw.exec("UPDATE sessions SET expires=0");
  const other = (await issueSession(env, "owner", app)).split(";")[0];
  for (const init of [
    { method: "GET" },
    { method: "HEAD" },
    { headers: { Cookie } },
    { headers: { Cookie: other } },
  ]) {
    const res = await request(budget + "/?next=private", init);
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(env.BUDGET_PROMO_ORIGIN + "/");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.has("Set-Cookie")).toBe(false);
  }
  expect(service).toHaveBeenCalledOnce();
  const login = await request(budget + "/auth/login");
  expect(login.headers.get("Location")).toContain(app + "/cloud/budget?nonce=");
  delete env.BUDGET_PROMO_ORIGIN;
  expect(await (await request(budget + "/")).text()).toBe("Budget");
  db.raw.close();
});

it("serves only public Budget assets on the promo domain without cookies or app requests", async () => {
  const { env, request, db } = fixture();
  const promo = "https://getbudget.example.test",
    budget = "https://budget.example.test",
    source = "https://github.com/owner/suite/tree/" + "a".repeat(40);
  env.BUDGET_PROMO_ORIGIN = promo;
  env.BUDGET_ORIGIN = budget;
  env.BUDGET_SOURCE_URL = source;
  env.INVOICER_MARKETING_ORIGIN = "https://getinvoicer.example.test";
  const service = vi.fn(async () => new Response("Private app"));
  env.BUDGET = { fetch: service } as unknown as Fetcher;
  const asset = vi.fn(async (req: Request) => {
    expect(req.headers.get("cookie")).toBeNull();
    expect(req.headers.get("authorization")).toBeNull();
    expect(new URL(req.url).search).toBe("");
    const path = new URL(req.url).pathname;
    const body = new Uint8Array(
      readFileSync("apps/finance/public" + path + (path.endsWith("/") ? "index.html" : "")),
    );
    return new Response(body, { headers: { "set-cookie": "bad=1" } });
  });
  env.ASSETS = { fetch: asset } as unknown as Fetcher;
  for (const host of [env.INVOICER_MARKETING_ORIGIN, app]) {
    const redirect = await request(
      host + "/business/assets/northline-0024.pdf",
    );
    expect(redirect.headers.get("Location")).toBe(
      env.INVOICER_MARKETING_ORIGIN + "/demo/",
    );
  }
  const res = await request(promo + "/?token=sensitive", {
    headers: { Cookie: "session=private", Authorization: "Bearer private" },
  });
  expect(res.status).toBe(200);
  const html = await res.text();
  for (const link of [
    budget + "/#demo/budget",
    ...[
      "plan",
      "transactions",
      "reports",
      "wealth",
      "scheduled",
      "organize/rules",
    ].map((route) => budget + "/#demo/" + route),
    `href="${budget}/auth/login"`,
    env.INVOICER_MARKETING_ORIGIN + "/",
    source,
    "$10 a year",
    "SimpleFIN bank sync <strong>+$1.50/month",
    "https://docs.phooey.foo/budget/mcp/",
  ])
    expect(html).toContain(link);
  const links = Array.from(html.matchAll(/href="([^"]+)"/g), (m) => m[1]);
  expect(
    links.filter((href) => href === budget + "/auth/login?signup=1"),
  ).toHaveLength(3);
  expect(html).not.toContain(app + "/cloud/signup");
  expect(html).not.toMatch(/\$19|all three apps|Add Budget/);
  expect(html).not.toContain("{{");
  expect(html).not.toContain("source.tar.gz");
  expect(html).not.toMatch(/<script|<iframe|<form|\son\w+=/i);
  for (const path of ["/pricing", "/pricing/", "/pricing/index.html"]) {
    const pricing = await request(promo + path + "?private=1", {headers: {Cookie: "session=private"}});
    expect(pricing.status).toBe(200);
    expect(pricing.headers.has("Set-Cookie")).toBe(false);
    const body = await pricing.text();
    expect(body).toContain("Budget pricing");
    expect(body).toContain("<b>$10</b>");
    expect(body).toContain("<b>$19</b>");
    expect(body).toContain(app + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbundle");
    expect(body).toContain("SimpleFIN</a> bank sync");
    expect(body).toContain("+$1.50/month");
    expect(body).toContain("https://docs.phooey.foo/budget/mcp/");
    expect(body).toContain(budget + "/auth/login?signup=1");
    expect(body).not.toMatch(/\$15|\{\{|<script|<form/);
  }
  expect((await request(promo + "/pricing/", {method:"POST"})).status).toBe(405);
  for (const name of ["preview", "tool", "sorting"])
    expect(html).toContain('name="' + name + '"');
  expect(html).toContain("/business/assets/household.png");
  expect(res.headers.get("content-security-policy")).toContain(
    "default-src 'none'",
  );
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(res.headers.get("cache-control")).toContain("public");
  for (const path of [
    "/business/budget/style.css",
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
    "/business/assets/phooey.svg",
    "/business/assets/icon.svg",
    "/business/fonts/dm-sans-latin.woff2",
  ]) {
    if (path.endsWith(".png")) expect(html).toContain(path);
    const publicAsset = await request(promo + path);
    expect(publicAsset.status).toBe(200);
    expect(publicAsset.headers.has("set-cookie")).toBe(false);
  }
  for (const p of [
    "/api/session",
    "/auth/login",
    "/source.tar.gz",
    "/cloud/account",
    "/mcp",
    "/business/pricing/",
    "/business/assets/account.js",
    "/business/assets/office-supplies.png",
    "/business/assets/northline-0024.pdf",
  ])
    expect((await request(promo + p)).status).toBe(404);
  expect((await request(promo + "/", { method: "POST" })).status).toBe(405);
  expect(service).not.toHaveBeenCalled();
  // HTML navigations decide between a bare visit and a deep link in the browser.
  const navigation = await request(budget + "/", {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  expect(await navigation.text()).toBe("Private app");
  db.raw.close();
});

it("serves linked guides and comparisons only on the public Budget host", async () => {
  const { env, request, db } = fixture();
  const promo = "https://getbudget.example.test";
  env.BUDGET_ORIGIN = "https://budget.example.test";
  env.BUDGET_PROMO_ORIGIN = promo;
  env.BUDGET_SOURCE_URL = "https://github.com/example/budget";
  const asset = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    return new Response(
      new Uint8Array(
        readFileSync(
          "apps/finance/public" +
            path +
            (path.endsWith("/") ? "index.html" : ""),
        ),
      ),
    );
  });
  env.ASSETS = { fetch: asset } as unknown as Fetcher;
  const paths = [
    "/features/",
    "/features/import-transactions/",
    "/features/bank-sync/",
    "/features/spending-limits/",
    "/features/shared-expenses/",
    "/features/household-sharing/",
    "/compare/",
    "/compare/ynab/",
    "/compare/wallet/",
    "/compare/monarch/",
  ];
  const titles = new Set<string>();
  const links = new Set<string>();
  for (const path of ["/", "/pricing/", ...paths]) {
    const res = await request(promo + path + "?token=private", {
      headers: { Cookie: "session=private", Authorization: "Bearer private" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
    expect(res.headers.has("Set-Cookie")).toBe(false);
    const html = await res.text();
    expect(html).not.toMatch(
      /\{\{|token=private|session=private|<script|<iframe|<form|\son\w+=/i,
    );
    const footer = html.match(/<footer[\s\S]+?<\/footer>/)?.[0] ?? "";
    expect(footer).toContain(env.BUDGET_SOURCE_URL);
    for (const target of paths)
      expect(footer).toContain('href="' + target + '"');
    if (paths.includes(path)) {
      expect(html).toContain('rel="canonical" href="' + promo + path + '"');
      expect(html).toContain(env.BUDGET_ORIGIN + "/auth/login?signup=1");
      expect(html.match(/<h1>/g)).toHaveLength(1);
      titles.add(html.match(/<title>(.+?)<\/title>/)![1]);
      if (path.startsWith("/compare/") && path !== "/compare/") {
        expect(html).toContain('<th scope="col">Phooey Budget</th>');
        expect(html).toContain("<time datetime=");
        expect(html).toContain("Sources</h2>");
      }
    }
    for (const [, href] of html.matchAll(/(?:src|srcset|href)="(\/[^"#]*)"/g))
      links.add(href);
  }
  expect(titles.size).toBe(paths.length);
  for (const href of links) {
    const res = await request(promo + href, { method: "HEAD" });
    expect(res.status, href).toBe(200);
    expect(await res.text()).toBe("");
  }
  for (const path of [
    "/compare",
    "/compare/ynab/index.html",
    "/features/import-transactions",
  ])
    expect((await request(promo + path)).status).toBe(200);
  for (const path of [
    "/compare/missing/",
    "/features/other/",
    "/features/bank-sync/extra",
    "/business/budget/resources.html",
  ])
    expect((await request(promo + path)).status).toBe(404);
  expect((await request(promo + "/compare/", { method: "POST" })).status).toBe(
    405,
  );
  db.raw.close();
});

it.each(["finance", "invoicer"] as const)(
  "links the %s footer to Budget only when its public host is configured",
  (product) => {
    const finance = "https://finance-promo.example.test";
    const budgetPromo = "https://budget-promo.example.test";
    const links = { finance, invoicer: "https://invoice.example.test" };
    const standalone = productFooter(product, links);
    expect(standalone).not.toMatch(/Compare Budget|\/compare\/|undefined/);
    const footer = productFooter(product, { ...links, budgetPromo });
    expect(footer).toContain('href="' + budgetPromo + '/compare/ynab/"');
    expect(footer).toContain("https://docs.phooey.foo/" + product + "/");
    expect(footer).toContain(
      product === "finance" ? 'href="/dashboard"' : links.invoicer + "/auth/login",
    );
    const directory = "apps/finance/public/business/" + (product === "finance" ? "" : "invoicer/");
    const home = readFileSync(directory + "index.html", "utf8");
    const pricing = readFileSync(directory + "pricing/index.html", "utf8");
    for (const page of [home, pricing])
      expect(page).toContain('<footer data-directory="' + product + '">');
    for (const [, anchor] of footer.matchAll(/href="\/#([^"]+)"/g))
      expect(home).toContain('id="' + anchor + '"');
  },
);
