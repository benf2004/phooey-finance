import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import "./build.mjs";

const dist = new URL("./dist/", import.meta.url);
const files = await readdir(dist, { recursive: true });
test("the public site excludes review notes and source files", () => {
  assert.ok(files.every((path) => !/\.(md|mjs|jsonc)$/.test(path)));
});

for (const file of [
  "index.html",
  "privacy/index.html",
  "terms/index.html",
  "contact/index.html",
  "404.html",
]) {
  test(file + " has valid navigation and public contact details", async () => {
    const html = await readFile(new URL(file, dist), "utf8");
    assert.equal(html.match(/<h1>/g)?.length, 1);
    const footer = html.match(/<footer>[\s\S]*?<\/footer>/)?.[0];
    for (const slug of ["contact", "privacy", "terms"])
      assert.ok(footer?.includes('href="/' + slug + '/"'));
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (url.startsWith("#"))
        assert.ok(html.includes('id="' + url.slice(1) + '"'), url);
      if (url.startsWith("/"))
        assert.ok(
          files.includes(
            url.slice(1) + (url.endsWith("/") ? "index.html" : ""),
          ),
          url,
        );
    }
    if (file === "privacy/index.html" || file === "terms/index.html") {
      assert.match(html, /Effective <time datetime="2026-12-26">December 26, 2026/);
      assert.doesNotMatch(html, /Draft for review|Not yet in effect/i);
    }
    if (file.includes("/")) {
      assert.match(html, /mailto:support@phooey\.foo/);
      assert.match(
        html,
        /AI Prompt Genius LLC<br>788 N 700 E Apt 2<br>Provo, UT 84606<br>United States/,
      );
    }
  });
}

test("the Terms explain the limits of legal advice and tax estimates", async () => {
  const html = await readFile(new URL("terms/index.html", dist), "utf8");
  assert.match(html, /href="#advice"/);
  assert.match(html, /<h2>No legal or tax advice<\/h2>/);
  assert.match(html, /does not file returns or send tax payments/);
});
