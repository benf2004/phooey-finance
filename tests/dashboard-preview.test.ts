import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";
import type { Transaction } from "../apps/finance/src/shared/models";
import type { Ledger } from "../apps/finance/src/server/ledger";

type Report = Awaited<ReturnType<Ledger["report"]>>;
const period = "from=2026-01-01&to=2026-06-30";
const date = "2026-06-30";

describe("dashboard preview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("keeps drill-downs and protected actions on the public route with no API traffic", async () => {
    const location = new URL("https://example.test/dashboard-preview/");
    const fetch = vi.fn();
    const window = new EventTarget();
    const signIn = vi.fn();
    vi.stubGlobal("location", location);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", window);
    const { workspaceHref, workspaceLocation, signInEvent, privateLink } =
      await import("../apps/finance/src/client/preview");
    const { api, post } = await import("../apps/finance/src/client/api");
    window.addEventListener(signInEvent, signIn);
    location.href = new URL(
      workspaceHref("/transactions?q=Print&reviewed=0"),
      location,
    ).href;
    expect(location.pathname).toBe("/dashboard-preview");
    const route = workspaceLocation();
    expect(route.pathname + route.search).toBe(
      "/transactions?q=Print&reviewed=0",
    );
    expect(privateLink("/api/export").href).toBe("/dashboard");
    expect(await api("/session")).toMatchObject({ demo: true, hosted: true });
    await expect(post("/sync/connect", {})).rejects.toThrow("Sign in");
    expect(signIn).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the real API outside the preview, even with a view parameter", async () => {
    vi.stubGlobal(
      "location",
      new URL("https://example.test/dashboard?view=transactions"),
    );
    const fetch = vi.fn().mockResolvedValue(Response.json({ demo: true }));
    vi.stubGlobal("fetch", fetch);
    const { api } = await import("../apps/finance/src/client/api");
    await api("/session");
    expect(fetch).toHaveBeenCalledWith("/api/session", expect.anything());
  });

  it("uses the same records for filters, category totals and tax estimates", () => {
    const api = createPreviewApi(date);
    const report = () => api("/report?" + period) as Report;
    const { items } = api(
      "/transactions?" + period + "&type=expense&category=production&tag=Print",
    ) as { items: Transaction[] };
    const total = -items.reduce((sum, r) => sum + r.amount, 0);
    expect(total).toBeGreaterThan(0);
    expect(report().groups.USD.categories.production.amount).toBe(total);
    const row = items[0];
    api("/transactions/" + row.id, {
      method: "PATCH",
      body: JSON.stringify({
        revision: row.revision,
        edit: { field: "category_id", value: "software" },
      }),
    });
    expect(report().groups.USD.categories.production.amount).toBe(
      total + row.amount,
    );
    expect(api("/taxes/2026/ledger?tag=Business&asOf=" + date)).toMatchObject({
      profit: report().groups.USD.net,
    });
    expect(createPreviewApi(date)("/report?" + period)).toMatchObject({
      groups: { USD: { categories: { production: { amount: total } } } },
    });
  });
});
