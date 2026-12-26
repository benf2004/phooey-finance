// Run with node tests/connections.browser.mjs. Only synthetic household data.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
});
const warning = "Some bank history could not be refreshed. Retry the feed.";
const now = Math.floor(Date.now() / 1000);
const latest = {
  kind: "sync",
  status: "complete",
  processed: 315,
  total: 315,
  updated: now - 3600,
};
const assistant = {
  id: "assistant",
  label: "ChatGPT",
  scopes:
    "budget:read transactions:write targets:write rules:write schedules:write",
  last_used: now,
  expires: now + 90 * 86400,
};

let browser;
try {
  await server.listen();
  const url =
    "http://127.0.0.1:" + server.httpServer.address().port + "/#connections";
  const { demo } = await server.ssrLoadModule("/src/demo.ts");
  const data = demo();
  const output = fileURLToPath(new URL("../test-results/", import.meta.url));
  if (process.env.SAVE_SHOTS) await mkdir(output, { recursive: true });
  browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch({ executablePath: process.env.BUDGET_WEBKIT_PATH })
    : await chromium.launch({ channel: "chrome" });

  for (const [width, dark] of [
    [1360, false],
    [768, false],
    [390, true],
    [390, false],
    [320, false],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 1120 : 910 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (dark)
      await page.addInitScript(() =>
        localStorage.setItem("budget-theme:home:owner", "dark"),
      );

    const status = {
      grants: [assistant],
      audit: [
        { label: assistant.label, operation: "budget_accounts", occurred: now },
      ],
      consent: null,
    };
    const fixtures = {
      bootstrap: { hosted: false },
      session: {
        hosted: false,
        name: "Alex",
        userId: "owner",
        households: [{ name: data.settings.name, id: "home", role: "owner" }],
      },
      data,
      connections: status,
      connection: {
        connected: true,
        generation: "test",
        syncHoursUtc: [6, 18],
        status: "attention",
        selected: Array.from({ length: 7 }, (_, i) => String(i)),
        error: warning,
      },
      jobs: {
        jobs: [
          { ...latest, id: "latest", error: warning },
          { ...latest, id: "previous", updated: now - 86400 },
        ],
      },
    };
    const submissions = [];
    await page.route("**/api/**", (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace(
        /^\/api\/(households\/home\/)?/,
        "",
      );
      if (path === "connection/schedule" && req.method() === "POST") {
        const body = req.postDataJSON();
        assert.deepEqual(body, { generation: "test", syncHoursUtc: [10, 18] });
        fixtures.connection.syncHoursUtc = body.syncHoursUtc;
        return route.fulfill({ json: fixtures.connection });
      }
      if (path === "connections" && req.method() === "POST") {
        const body = req.postDataJSON();
        submissions.push(body);
        if (body.action === "consent") {
          status.consent = null;
          return route.fulfill({ json: { redirect: "/#settings" } });
        }
        return route.fulfill({ json: { token: "synthetic-test-token" } });
      }
      if (!Object.hasOwn(fixtures, path)) {
        errors.push("Unexpected API request " + path);
        return route.abort();
      }
      return route.fulfill({ json: fixtures[path] });
    });

    const check = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      assert.deepEqual(errors, []);
      const overflow = await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll("dialog[open]"),
        ].some((el) => el.scrollWidth > el.clientWidth + 1),
      );
      assert(!overflow, name + " overflowed at " + width);
      if (process.env.SAVE_SHOTS)
        await page.screenshot({
          path: output + width + (dark ? "-dark-" : "-") + name + ".png",
          fullPage: true,
        });
    };
    const button = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const days = dialog.getByRole("spinbutton");
    try {
      await page.goto(url);
      await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
      assert.equal(await page.locator('#navigation [aria-current="page"]').getAttribute("data-page"), "connections");
      assert.equal(await page.getByRole("group", { name: "Settings sections" }).count(), 0);
      await page.getByText(/315/).first().waitFor();
      await page.getByText(warning).first().waitFor();
      await page.getByText(assistant.label, { exact: true }).first().waitFor();
      assert.equal(
        (await page.locator("main").innerText()).split(warning).length - 1,
        1,
      );
      await check("connections");
      const timeZone = await page.evaluate(() =>
        new Intl.DateTimeFormat(undefined, { timeZoneName: "long" })
          .formatToParts().find((part) => part.type === "timeZoneName").value,
      );
      assert.equal(await page.locator(".bank-schedule small").innerText(), timeZone);
      await page.getByText("Sync a date range", { exact: true }).click();
      const range = page.locator(".sync-date-range");
      await range.getByLabel("Start date").fill("2025-05-01");
      await range.getByLabel("End date").fill("2025-04-30");
      assert.equal(await range.locator("form").evaluate((form) => form.checkValidity()), false);
      await range.getByLabel("End date").fill("2025-05-01");
      assert.equal(await range.locator("form").evaluate((form) => form.checkValidity()), true);
      await check("sync-range");
      const firstSync = page.getByLabel("First sync time");
      assert.equal(await firstSync.inputValue(), "6");
      await firstSync.selectOption("10");
      await page
        .locator('select[aria-label="First sync time"]:enabled')
        .waitFor();
      assert.equal(await firstSync.inputValue(), "10");
      assert.equal(
        await page.getByLabel("Second sync time").inputValue(),
        "18",
      );
      await page.getByText("Earlier syncs (1)").click();
      await page.getByText("Bank sync · Complete").waitFor();
      await page.getByText("Recent activity").click();
      await page.getByText(/budget_accounts/).waitFor();
      await page.getByText("Recent activity").click();
      const connected = fixtures.connection;
      fixtures.connection = { connected: false, status: "disconnected" };
      await page.reload();
      await page.getByLabel("SimpleFIN setup token").waitFor();
      assert.equal(await page.getByText(warning).count(), 0);
      await check("bank-setup");
      fixtures.jobs.jobs[0].error = "A different problem with this sync.";
      fixtures.connection = connected;
      await page.reload();
      await page.getByText(warning).first().waitFor();
      await page.getByText(fixtures.jobs.jobs[0].error).waitFor();
      fixtures.jobs.jobs[0].error = warning;

      const previous = fixtures.jobs.jobs[0];
      fixtures.connection = { ...connected, status: "syncing", error: null };
      fixtures.jobs.jobs[0] = {
        ...previous,
        status: "queued",
        error: "Budget reached its daily SimpleFIN request limit.",
        retryAt: now + 3600,
        completedBatches: 1,
        totalBatches: 4,
      };
      await page.reload();
      await page.getByText("Latest sync · Waiting").waitFor();
      await page.getByText(/retry automatically/).waitFor();
      await page.getByText(/1 of 4 batches complete/).waitFor();
      assert.equal(await button("Refresh now").isDisabled(), true);
      assert.equal(await button("Resume sync").count(), 0);
      assert.equal(
        await page
          .getByRole("progressbar", { name: "Bank sync progress" })
          .getAttribute("max"),
        "4",
      );
      await check("waiting");
      fixtures.jobs.jobs[0] = previous;
      fixtures.connection = connected;
      await page.reload();

      await button("New token").click();
      assert.equal(await days.inputValue(), "90");
      assert.equal(await days.getAttribute("min"), "1");
      assert.equal(await days.getAttribute("max"), "365");
      await dialog.getByLabel("Connection name").fill("Test assistant");
      await days.fill("366");
      await button("Create token").click();
      assert(await days.evaluate((el) => el.validity.rangeOverflow));
      assert.equal(submissions.length, 0);
      await button("Cancel").click();
      await button("New token").click();
      assert.equal(await days.inputValue(), "90");
      await dialog.getByLabel("Connection name").fill("Test assistant");
      await days.fill("365");
      const categoryAccess = dialog.getByRole("checkbox", {
        name: "Edit categories",
      });
      assert.equal(await categoryAccess.isChecked(), false);
      await categoryAccess.check();
      await check("new-token");
      await button("Create token").click();
      await button("Done").click();
      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].action, "create");
      assert.equal(submissions[0].days, 365);
      assert.deepEqual(submissions[0].scopes, ["categories:write"]);

      status.consent = {
        label: "Test client",
        client: "test",
        requested: ["budget:read", "transactions:write"],
        redirect: "https://example.org/callback",
      };
      await page.reload();
      assert.equal(await days.inputValue(), "90");
      assert.equal(await days.getAttribute("max"), "365");
      assert.equal(await dialog.getByRole("checkbox").count(), 1);
      await check("oauth-consent");
      await dialog.getByRole("checkbox").check();
      await button("Allow access").click();
      await page.waitForURL("**/#settings");
      assert.equal(submissions[1].action, "consent");
      assert.equal(submissions[1].days, 90);
      assert.deepEqual(submissions[1].scopes, ["transactions:write"]);
      console.log(
        "Budget connections checks passed at",
        width,
        dark ? "dark" : "light",
      );
    } catch (error) {
      console.error(
        errors,
        (await page.locator("body").innerText()).slice(-1200),
      );
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
