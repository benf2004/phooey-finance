// Only these pages and assets are public. Keep review notes outside the site.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const local = (name) => new URL(name, import.meta.url);
const output = (name) => local("dist/" + name);
const pages = [
  [
    "privacy",
    "Privacy Policy",
    "See what we collect, who can access your records and how to delete your data.",
  ],
  [
    "terms",
    "Terms of Service",
    "Review membership, pricing, automatic renewal, cancellation and refunds.",
  ],
  [
    "contact",
    "Contact",
    "Get help with your account, a charge or a privacy request.",
  ],
];
const address = `<address>AI Prompt Genius LLC<br>788 N 700 E Apt 2<br>Provo, UT 84606<br>United States</address>`;
const email = '<a href="mailto:support@phooey.foo">support@phooey.foo</a>';
const contact = `<p>Email ${email} for help with Phooey Budget, Finance, Invoicer or your account.</p>
<section>
  <h2>What to include</h2>
  <p><strong>Product support.</strong> Tell us which app you’re using, what you tried and what happened. You can also check the <a href="https://docs.phooey.foo/">help center</a>.</p>
  <p><strong>Billing and refunds.</strong> Include your billing email and the date of the charge.</p>
  <p><strong>Privacy requests.</strong> Tell us which product and account your request concerns and what you’d like to access, correct or delete.</p>
  <p>Leave out passwords, verification codes, bank details, access keys and financial files. Cover personal and financial information in screenshots.</p>
</section>
<section><h2>Mailing address</h2>${address}</section>`;

function navigation(active) {
  return pages
    .map(
      ([slug, label]) =>
        `<a href="/${slug}/"${active === slug ? ' aria-current="page"' : ""}>${label}</a>`,
    )
    .join("\n");
}

async function render(path, title, body, policy = false) {
  const slug = path.split("/")[0];
  const sections = [
    ...body.matchAll(/<section id="([^"]+)">\s*<h2>([^<]+)<\/h2>/g),
  ];
  const toc = sections.length
    ? `<nav class="contents" aria-label="On this page">
    <strong>On this page</strong>
    ${sections.map(([, id, heading]) => `<a href="#${id}">${heading}</a>`).join("\n")}
  </nav>`
    : "";
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · Phooey</title>
  ${path === "404.html" ? "" : `<link rel="canonical" href="https://legal.phooey.foo/${path}">`}
  <link rel="icon" href="/icon.svg">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header>
    <a class="brand" href="https://phooey.foo/"><img src="/phooey.svg" width="105" height="36" alt="Phooey home"></a>
    <nav aria-label="Main">${navigation(slug)}</nav>
  </header>
  <main id="main" tabindex="-1"${toc ? ' class="document"' : ""}>
    ${toc}
    <article>
      <h1>${title}</h1>
      ${policy ? '<p class="effective">Effective <time datetime="2026-12-26">December 26, 2026</time> (UTC)</p>' : ""}
      ${body}
    </article>
  </main>
  <footer>
    <a href="/">Phooey legal</a>
    <nav aria-label="Footer">${navigation(slug)}</nav>
  </footer>
</body>
</html>\n`;
  await mkdir(output(path === "404.html" ? "" : path), { recursive: true });
  await writeFile(
    output(path === "404.html" ? path : path + "index.html"),
    html,
  );
}

await render(
  "",
  "Legal and contact",
  `<p>Find the policies and support details for Phooey Budget, Finance and Invoicer, operated by AI Prompt Genius LLC.</p>
  ${pages.map(([slug, label, summary]) => `<section><h2><a href="/${slug}/">${label} <span aria-hidden="true">→</span></a></h2><p>${summary}</p></section>`).join("\n")}`,
);
await render("contact/", "Contact Phooey", contact);
for (const [slug, title] of pages) {
  if (slug === "contact") continue;
  const content = await readFile(local(slug + ".html"), "utf8");
  await render(
    slug + "/",
    title,
    content +
      `<section id="contact">
    <h2>Contact us</h2>
    <p>Email ${email} or write to us at the address below. Please leave out passwords, verification codes, bank credentials and financial attachments.</p>
    ${address}
    <p><a href="#main">Back to top ↑</a></p>
  </section>`,
    true,
  );
}
await render(
  "404.html",
  "Page not found",
  '<p><a href="/">Find our legal documents and contact information</a>.</p>',
);
for (const asset of [
  "assets/phooey.svg",
  "assets/icon.svg",
  "fonts/dm-sans-latin.woff2",
]) {
  await copyFile(
    local("../finance/public/business/" + asset),
    output(asset.split("/")[1]),
  );
}
for (const file of ["style.css", "_headers"])
  await copyFile(local(file), output(file));
