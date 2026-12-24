// Run after building the Melody overlay. Intercept every request,
// including provider SDKs, so the test never contacts a real account or inbox.
import { chromium, webkit } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "vite";

// The self-hosted build replaces dist/client. Build the passkey script in memory
// so this check works regardless of which Finance bundle was built last.
const security = await build({
  configFile: false,
  logLevel: "error",
  build: {
    write: false,
    lib: {
      entry: "apps/finance/src/client/hosted-security.ts",
      name: "FinanceSecurity",
      formats: ["iife"],
    },
  },
});
const passkeyScript = (Array.isArray(security) ? security[0] : security)
  .output[0].code;

const dir = join(
  process.env.MELODY_SERVER || ".private/launch/melody-source/server",
  "dist/static",
);
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(
    engine === chromium
      ? { channel: "chrome" }
      : { executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE },
  );
  try {
    console.log(engine.name(), browser.version());
    const p = await browser.newPage({
      viewport: { width: 320, height: 390 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    let passwordAttempts = 0,
      sent = 0,
      prompts = 0;
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "credentials", {
        value: {
          get: async () => {
            throw new DOMException("Cancelled", "NotAllowedError");
          },
        },
      });
    });
    await p.route("**/*", async (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/identity/v1/view/authorize")
        return r.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/client.css"></head><body><div id="root"></div><script>window.__initialProps={enableSignUp:true,enablePasswordSignIn:true,enablePasswordReset:true,termsLink:"/terms",privacyPolicyLink:"/privacy",logoUrl:"/brand.svg"}</script><script defer src="/finance-security.js"></script><script type="module" src="/client.js"></script></body></html>',
        });
      if (path === "/client.css" || path === "/client.js")
        return r.fulfill({ path: join(dir, path.slice(1)) });
      if (path === "/finance-security.js")
        return r.fulfill({
          contentType: "text/javascript",
          body: passkeyScript,
        });
      if (path === "/cloud/security/login/options") {
        prompts++;
        return r.fulfill({
          json: {
            challenge: "dGVzdA",
            rpId: "example.test",
            userVerification: "required",
          },
        });
      }
      if (path === "/brand.svg")
        return r.fulfill({ path: "apps/finance/public/business/assets/phooey.svg" });
      if (path.endsWith(".woff2")) return r.fulfill({ path: "apps/finance/public" + path });
      if (path === "/cloud/callback") return r.fulfill({ body: "done" });
      if (r.request().method() !== "POST") return r.abort();
      const data = r.request().postDataJSON();
      if (path.endsWith("authorize-password") && ++passwordAttempts === 1)
        return r.fulfill({ status: 403, body: "No user found" });
      if (data.action === "send") {
        sent++;
        return r.fulfill({ json: { challenge: "first" } });
      }
      if (data.action === "verify")
        return r.fulfill({ json: { ticket: "ticket" } });
      if (path.includes("reset-password"))
        return r.fulfill({ json: { success: true } });
      return r.fulfill({
        json: {
          code: "test",
          state: "test",
          redirectUri: "https://example.test/cloud/callback",
        },
      });
    });
    const open = async () =>
      p.goto(
        "https://example.test/identity/v1/view/authorize?state=test&scope=openid",
      );
    const field = (name) => p.locator("input[name=" + name + "]");
    const button = (label) =>
      p.getByRole("button", { name: label, exact: true });
    const enter = () => p.keyboard.press("Enter");
    const focused = async (name) => {
      await p.waitForFunction(
        (name) => document.activeElement?.name === name,
        name,
      );
    };
    const fits = async () => {
      assert.equal(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await p.locator("button[type=submit]").scrollIntoViewIfNeeded();
    };
    await open();
    const passkey = p.locator('[data-action="login"]');
    await passkey.click();
    await p.waitForFunction(
      () => document.activeElement?.dataset?.action === "login",
    );
    await p.waitForFunction(() =>
      document.getElementById("auth-status")?.textContent.includes("cancelled"),
    );
    assert.equal(prompts, 1);
    assert.equal(await field("email").getAttribute("autocomplete"), "username");
    assert.equal(
      await field("password").getAttribute("autocomplete"),
      "current-password",
    );
    await field("email").fill("typo");
    await p.keyboard.press("Tab");
    await focused("password");
    assert(
      await field("password").evaluate(
        (el) =>
          el.matches(":focus-visible") &&
          getComputedStyle(el).outlineStyle !== "none",
      ),
    );
    await field("password").fill("incorrect");
    await enter();
    await field("email").fill("user@example.test");
    assert.equal(await field("password").inputValue(), "");
    await field("password").fill("incorrect");
    await enter();
    await p.locator("[role=alert]").waitFor();
    assert(
      !(await p.locator("[role=alert]").textContent()).includes("No user"),
    );
    await button("Show password").click();
    assert.equal(await field("password").getAttribute("type"), "text");
    await button("Hide password").click();
    await button("Forgot password?").click();
    await field("email").fill("user@example.test");
    await enter();
    await focused("mfaCode");
    await fits();
    assert.equal(
      await field("mfaCode").getAttribute("autocomplete"),
      "one-time-code",
    );
    await p.keyboard.insertText("012345");
    assert.equal(await field("mfaCode").inputValue(), "012345");
    await enter();
    await focused("password");
    assert.equal(await field("email").getAttribute("autocomplete"), "username");
    await field("password").fill("Example1!");
    await field("confirmPassword").fill("Example1!");
    await enter();
    await button("Sign in").click();
    await button("Create a new account").click();
    await field("email").fill("user@example.test");
    await enter();
    await focused("mfaCode");
    await fits();
    await p.goBack();
    await focused("email");
    await enter();
    await focused("mfaCode");
    await fits();
    assert.equal(
      await field("mfaCode").getAttribute("autocomplete"),
      "one-time-code",
    );
    await p.keyboard.insertText("012345");
    assert.equal(await field("mfaCode").inputValue(), "012345");
    await enter();
    await focused("displayName");
    await p.evaluate(() => {
      for (const element of document.querySelectorAll(
        "input, label, button, p, summary",
      )) {
        element.style.fontSize =
          1.25 * parseFloat(getComputedStyle(element).fontSize) + "px";
      }
    });
    await fits();
    await field("displayName").fill("Sam");
    await field("password").fill("Example1!");
    await enter();
    await p.waitForURL("**/cloud/callback?**", { timeout: 3000 });
    assert.equal(sent, 2);
    await p.setViewportSize({ width: 1280, height: 780 });
    await open();
    await field("email").fill("user@example.test");
    await p.keyboard.press("Tab");
    await p.keyboard.type("Example1!");
    await enter();
    await p.waitForURL("**/cloud/callback?**", { timeout: 3000 });
    assert.equal(errors.length, 0);
    console.log(
      "Sign-in, cancelled passkey, password reset and signup passed.",
    );
  } finally {
    await browser.close();
  }
}
