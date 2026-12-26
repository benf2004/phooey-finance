import { existsSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fixture, market } from "./fixtures/hosted";
import { catalogs } from "../apps/account/src/marketing/catalog";
import { productPage } from "../apps/account/src/marketing/pages";
import { productFooter } from "../apps/account/src/marketing/footer";

const invoicer = "https://invoice.example.test";
const invoicePromo = "https://getinvoice.example.test";
const portal = "https://account.example.test";
const assets = "apps/finance/public";

it("uses the full product name throughout the feature and comparison pages", () => {
  for (const product of ["budget", "finance", "invoicer"] as const) {
    const { features, comparisons } = catalogs[product];
    for (const [section, entries] of [
      ["features", features],
      ["compare", comparisons],
    ] as const) {
      for (const slug of ["", ...entries.map((item) => item.slug + "/")]) {
        const path = "/" + section + "/" + slug;
        const html = productPage(product, path, market, {
          finance: market,
          budget: "https://budget.example.test",
          invoicer,
          portal,
        })!;
        expect(html, path).toContain(`<a href="/">phooey! ${product}</a>`);
        expect(html, path).toContain(`aria-label="phooey! ${product}"`);
        expect(html, path).not.toMatch(
          /\b(Budget|Finance|Invoicer)\b|Phooey (budget|finance|invoicer)/,
        );
      }
    }
  }
});

it("links to bank search and SimpleFIN Bridge in both bank sync guides", async () => {
  const { env, request, db } = fixture();
  env.BUDGET_ORIGIN = "https://budget.example.test";
  env.BUDGET_PROMO_ORIGIN = "https://getbudget.example.test";
  for (const origin of [env.BUDGET_PROMO_ORIGIN, market]) {
    const response = await request(origin + "/features/bank-sync/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      "SimpleFIN costs an additional $1.50 a month (or $15/yearly).",
    );
    expect(html).toContain(
      '<a href="https://beta-bridge.simplefin.org/search-institutions">Search for your bank</a>',
    );
    expect(html).toContain(
      '<a href="https://beta-bridge.simplefin.org/">SimpleFIN Bridge</a>',
    );
  }
  db.raw.close();
});

const cases = [
  {
    product: "finance",
    origin: market,
    login: portal + "/dashboard",
    demo: "/dashboard-preview",
    directory: "/business/",
    guides: [
      "import-transactions",
      "bank-sync",
      "transfers",
      "receipts",
      "payee-rules",
      "quarterly-estimates",
    ],
    comparisons: ["tiller", "quickbooks", "wave"],
  },
  {
    product: "invoicer",
    origin: invoicePromo,
    login: invoicer + "/auth/login",
    demo: "/demo/",
    directory: "/business/invoicer/",
    guides: [
      "create-invoice",
      "pdf-invoices",
      "track-payments",
      "branding",
      "customers",
      "duplicate-invoices",
    ],
    comparisons: ["square", "zoho", "quickbooks", "wave"],
  },
] as const;

it.each(cases)(
  "serves the $product catalog independently of Budget",
  async ({ product, origin, login, demo, directory, guides, comparisons }) => {
    const { env, request, db, service } = fixture();
    env.INVOICER_MARKETING_ORIGIN = invoicePromo;
    env.INVOICER_ORIGIN = invoicer;
    env.ACCOUNT_ORIGIN = portal;
    const fetchAsset = vi.fn();
    env.ASSETS = { fetch: fetchAsset } as unknown as Fetcher;
    const footer = productFooter(product, {
      finance: market,
      invoicer,
      portal,
    });
    const paths = [
      "/features/",
      "/compare/",
      ...guides.map((slug) => "/features/" + slug + "/"),
      ...comparisons.map((slug) => "/compare/" + slug + "/"),
    ];
    const titles = new Set<string>();
    for (const file of ["index.html", "pricing/index.html"]) {
      const template = readFileSync(assets + directory + file, "utf8");
      expect(template).toContain('<footer data-directory="' + product + '">');
    }
    expect(footer).toContain('href="' + login + '"');
    expect(footer).toContain('href="' + demo + '"');
    expect(footer).not.toMatch(/Compare Budget|\/compare\/ynab|undefined/);
    expect(footer).toContain(
      'href="https://legal.phooey.foo/contact/">Contact</a>',
    );
    for (const slug of ["privacy", "terms"])
      expect(footer).toContain('href="https://legal.phooey.foo/' + slug + '/"');
    expect(footer).toContain("https://docs.phooey.foo/" + product + "/");
    for (const path of paths) {
      expect(footer).toContain('href="' + path + '"');
      const response = await request(origin + path + "?token=private", {
        headers: { Cookie: "private", Authorization: "Bearer private" },
      });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("Content-Security-Policy")).toContain(
        "default-src 'none'",
      );
      expect(response.headers.get("Cache-Control")).toContain("public");
      expect(response.headers.has("Set-Cookie")).toBe(false);
      const html = await response.text();
      expect(html).toContain('rel="canonical" href="' + origin + path + '"');
      expect(html).toContain(footer);
      expect(html).toContain(
        portal + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dfinance",
      );
      expect(html).not.toMatch(
        /\{\{|token=private|<script|<iframe|<form|\son\w+=/i,
      );
      expect(html.match(/<h1>/g)).toHaveLength(1);
      titles.add(html.match(/<title>(.+?)<\/title>/)![1]);
      for (const [, link] of html.matchAll(
        /(?:href|src|srcset)="(\/(?:business|features|compare)\/[^"]*)"/g,
      )) {
        if (link.startsWith("/business/")) {
          expect(existsSync(assets + link), link).toBe(true);
        } else expect(paths, path).toContain(link);
      }
      if (path.startsWith("/compare/") && path !== "/compare/") {
        expect(html).toContain('<th scope="col">phooey! ' + product + "</th>");
        expect(html).toContain("datetime=");
        expect(html).toContain("Sources</h2>");
      }
      if (path.startsWith("/features/") && path !== "/features/") {
        expect(html).toContain("<picture>");
        expect(html).toMatch(/<figcaption>[^<]+<\/figcaption>/);
        expect(html).not.toContain("Full size");
        expect(html).toContain("<details>");
      }
      const head = await request(origin + path + "index.html", {
        method: "HEAD",
      });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
    }
    expect(titles.size).toBe(paths.length);
    expect((await request(origin + "/compare/quickbooks")).status).toBe(200);
    for (const bad of [
      "/compare/ynab/",
      "/features/missing/",
      "/features/bank-sync/private",
      product === "finance" ? "/compare/square/" : "/compare/tiller/",
    ])
      expect((await request(origin + bad)).status).toBe(404);
    expect(
      (await request(origin + "/features/", { method: "POST" })).status,
    ).toBe(405);
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(service).not.toHaveBeenCalled();
    db.raw.close();
  },
);

it("permanently redirects old policy links without passing account query strings", async () => {
  const { env, request, db } = fixture();
  env.ACCOUNT_ORIGIN = portal;
  env.INVOICER_MARKETING_ORIGIN = invoicePromo;
  env.BUDGET_PROMO_ORIGIN = "https://getbudget.example.test";
  env.BUDGET_ORIGIN = "https://budget.example.test";
  const staticRules = readFileSync(assets + "/_redirects", "utf8").split("\n");
  for (const page of ["privacy", "terms"]) {
    const destination = "https://legal.phooey.foo/" + page + "/";
    for (const suffix of ["", "/", "/index.html"]) {
      const path = "/business/" + page + suffix;
      expect(staticRules).toContain(path + " " + destination + " 301");
      for (const host of [
        market,
        portal,
        env.APP_ORIGIN,
        invoicePromo,
        env.BUDGET_PROMO_ORIGIN,
      ]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await request(host + path + "?token=private", {
            method,
          });
          expect(response.status).toBe(301);
          expect(response.headers.get("Location")).toBe(destination);
          expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
        }
      }
    }
    expect((await request(portal + "/" + page)).headers.get("Location")).toBe(
      destination,
    );
  }
  expect((await request(market + "/business/privacy/extra")).status).toBe(404);
  expect(
    (
      await request(market + "/business/terms/", { method: "POST" })
    ).headers.has("Location"),
  ).toBe(false);
  db.raw.close();
});

it("retains the contact redirect on Finance and Account", async () => {
  const { env, request, db } = fixture();
  env.ACCOUNT_ORIGIN = portal;
  for (const host of [market, portal, env.APP_ORIGIN]) {
    const response = await request(host + "/cloud/contact?token=private");
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "https://legal.phooey.foo/contact/",
    );
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  }
  db.raw.close();
});
