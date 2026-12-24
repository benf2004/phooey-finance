// Run after npm --prefix apps/budget run build:hosted. No external requests.
import { chromium, expect } from "@playwright/test";

const app = "https://budget.example.test";
const promo = "https://getbudget.example.test/";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let signedIn = false;
  let promoUrl = promo;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.href === promo) return route.fulfill({ body: "Budget home" });
    if (url.origin !== app) return route.abort();
    if (url.pathname === "/api/bootstrap")
      return route.fulfill({
        json: { hosted: true, loginUrl: "/auth/login", promoUrl },
      });
    if (url.pathname === "/api/session")
      return signedIn
        ? route.fulfill({
            json: { hosted: true, name: "Guest", households: [] },
          })
        : route.fulfill({ status: 401, json: { error: "Please sign in." } });
    if (url.pathname === "/api/logout") {
      signedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      path:
        "apps/budget/dist-hosted" +
        (url.pathname === "/" ? "/index.html" : url.pathname),
    });
  });

  await page.goto(app + "/?next=private");
  await expect(page).toHaveURL(promo);
  await page.goto(app + "/#demo/budget");
  await expect(page.getByRole("button", { name: "Exit sample" })).toBeVisible();
  await page.getByRole("button", { name: "Exit sample" }).click();
  await expect(page).toHaveURL(promo);
  await page.goto(app + "/#invite=" + "a".repeat(64));
  await expect(
    page.getByRole("heading", { name: "Join a household" }),
  ).toBeVisible();
  await expect(page.locator("form")).toHaveAttribute("action", "/auth/login");
  await page.goto(app + "/#connections");
  await expect(
    page.getByRole("heading", { name: "Sign in to Budget" }),
  ).toBeVisible();

  signedIn = true;
  await page.goto(app + "/");
  await expect(
    page.getByRole("heading", { name: "No active household" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(promo);

  promoUrl = undefined;
  await page.goto(app + "/");
  await expect(
    page.getByRole("heading", { name: "What’s left to spend?" }),
  ).toBeVisible();
} finally {
  await browser.close();
}
