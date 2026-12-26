import { escape } from "../html.ts";
import {
  catalogs,
  productActions,
  type Product,
  type ProductLinks,
  type Feature,
  type StepCopy,
  type Comparison,
} from "./catalog.ts";
import { productFooter } from "./footer.ts";

function stepCopy(copy: StepCopy) {
  if (typeof copy === "string") return escape(copy);
  return copy
    .map((part) =>
      typeof part === "string"
        ? escape(part)
        : `<a href="${escape(part.href)}">${escape(part.label)}</a>`,
    )
    .join("");
}

function guide(product: Product, feature: Feature) {
  const { features } = catalogs[product];
  const next = features.find((item) => item.slug === feature.related)!;
  const image = "/business/assets/" + feature.image;
  return `<div class="walkthrough">
    <div class="steps">${feature.steps
      .map(
        ([heading, copy], i) =>
          `<section><span aria-hidden="true">0${i + 1}</span><h2>${escape(heading)}</h2><p>${stepCopy(copy)}</p></section>`,
      )
      .join("")}
    </div>
    <figure>
      <a class="screen" href="${image}.png" aria-label="Enlarge screenshot — ${escape(feature.alt)}">
        <picture>
          <source media="(max-width: 610px)" width="390" height="796" srcset="${image}-mobile.png">
          <img src="${image}.png" alt="${escape(feature.alt)}" width="1440" height="900">
        </picture>
      </a>
      <figcaption>${escape(feature.alt)} · <a href="${image}.png">Full size</a></figcaption>
    </figure>
  </div>
  <section class="faq" id="faq"><h2>Common questions</h2>
    <div class="questions">${feature.questions
      .map(
        ([question, answer]) =>
          `<details><summary>${escape(question)}</summary><p>${escape(answer)}</p></details>`,
      )
      .join("")}</div>
  </section>
  <nav class="continue" aria-label="Related reading">
    <a href="https://docs.phooey.foo/${product}/${feature.help}">Read the setup guide</a>
    <a href="/features/${next.slug}/">Next guide · ${escape(next.name)} →</a>
  </nav>`;
}

function comparison(product: Product, item: Comparison) {
  const catalog = catalogs[product];
  const rows = [
    ["Price", catalog.price, item.price],
    ...catalog.rows.map(([label, ours], i) => [label, ours, item.details[i]]),
  ];
  return `<div class="comparison">
    <table>
      <caption>Standard prices in USD before tax and discounts · Checked <time datetime="${item.reviewed}">${item.reviewed}</time></caption>
      <thead><tr><td></td><th scope="col">Phooey ${catalog.name}</th><th scope="col">${escape(item.name)}</th></tr></thead>
      <tbody>${rows.map(([label, ours, theirs]) => `<tr><th scope="row">${label}</th><td>${escape(ours)}</td><td>${escape(theirs)}</td></tr>`).join("")}</tbody>
    </table>
    <section><h2>${escape(item.example)}</h2>
      <p>${escape(item.scenario)}</p><p>${escape(item.fit)}</p>
    </section>
    <section><h2>${catalog.trial}</h2>
      <ol>${item.move.map((step) => `<li>${escape(step)}</li>`).join("")}</ol>
      <a href="/features/${catalog.firstGuide}/">${catalog.firstGuideLabel} →</a>
    </section>
    <section class="references"><h2>Sources</h2>
      <p>Check the latest terms on each product’s site before you switch.</p>
      <ul><li><a href="/pricing/">Phooey ${catalog.name} pricing</a></li>
      ${item.sources.map(([name, url]) => `<li><a href="${escape(url)}">${escape(item.name)} · ${escape(name)}</a></li>`).join("")}</ul>
    </section>
  </div>`;
}

// Match known entries only. Build the canonical URL from the configured
// promo origin and the catalog, never the incoming query string.
export function productPage(
  product: Product,
  pathname: string,
  origin: string,
  links: ProductLinks,
) {
  const match =
    /^\/(features|compare)(?:\/([a-z-]+))?(?:\/index\.html)?\/?$/.exec(
      pathname,
    );
  if (!match) return;
  const [, section, slug] = match;
  const isGuide = section === "features";
  const catalog = catalogs[product];
  const entries = isGuide ? catalog.features : catalog.comparisons;
  const item = entries.find((entry) => entry.slug === slug);
  if (slug && !item) return;
  const path = "/" + section + "/";
  const label = isGuide ? "Features" : "Compare";
  const heading = isGuide
    ? catalog.name + " features"
    : "Compare Phooey " + catalog.name;
  const title = item
    ? "title" in item
      ? item.title
      : "Phooey " + catalog.name + " vs " + item.name
    : heading;
  const summary =
    item?.summary ?? (isGuide ? catalog.guideIntro : catalog.compareIntro);
  const canonical = escape(origin + path + (item ? item.slug + "/" : ""));
  const content = item
    ? "title" in item
      ? guide(product, item)
      : comparison(product, item)
    : `<div class="guide-index">${entries
        .map(
          (entry) =>
            `<a href="${path}${entry.slug}/"><h2>${escape(entry.name)}</h2><p>${escape(entry.summary)}</p><span aria-hidden="true">→</span></a>`,
        )
        .join("")}</div>`;
  const actions = productActions(
    product,
    links,
    item && "demo" in item ? item.demo : undefined,
  );
  return `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)} · phooey! ${product}</title>
  <meta name="description" content="${escape(summary)}">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(summary)}">
  <meta property="og:url" content="${canonical}">
  <link rel="canonical" href="${canonical}">
  <link rel="icon" href="/business/assets/icon.svg">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/business/fonts/dm-sans-latin.woff2">
  <link rel="stylesheet" href="/business/assets/promotion.css">
  <link rel="stylesheet" href="/business/assets/showcase.css">
  <link rel="stylesheet" href="/business/${catalog.styles}">
  <link rel="stylesheet" href="/business/assets/resources.css">
</head><body data-product="${product}">
  <a class="skip-link" href="#main-content">Skip to content</a>
  <header class="mast">
    <div class="identity"><a href="https://phooey.foo/" aria-label="Phooey home"><img src="/business/assets/phooey.svg" width="100" height="34" alt="phooey!"></a><a href="/">${product}</a></div>
    <nav class="mast-links" aria-label="Main"><a href="/features/">Features</a><a href="/compare/">Compare</a><a href="/pricing/">Pricing</a><a href="https://docs.phooey.foo/${product}/">Help</a></nav>
    <div class="auth"><a href="${escape(actions.login)}">Sign in</a><a class="action primary" href="${escape(actions.signup)}">Try for free</a></div>
  </header>
  <main id="main-content" tabindex="-1">
    <section class="intro">
      <nav class="trail" aria-label="Breadcrumb"><a href="/">${catalog.name}</a> / ${item ? `<a href="${path}">${label}</a>` : label}</nav>
      <h1>${escape(title)}</h1><p class="intro-copy">${escape(summary)}</p>
      <div class="launch"><a class="action primary" href="${escape(actions.demo)}">Explore live demo</a><a class="action secondary" href="/pricing/">See pricing</a></div>
      <small>Demo uses sample data. No sign-up required.</small>
    </section>
    ${content}
  </main>
  ${productFooter(product, links)}
</body></html>`;
}

export const publicContentPolicy =
  "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Only called on a configured product's public marketing host.
export function resourceResponse(
  req: Request,
  url: URL,
  product: Product,
  links: ProductLinks,
) {
  if (req.method !== "GET" && req.method !== "HEAD")
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
    });
  const html = productPage(product, url.pathname, url.origin, links);
  if (!html)
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  return new Response(req.method === "HEAD" ? null : html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": publicContentPolicy,
      "Cache-Control": "public, max-age=300",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
