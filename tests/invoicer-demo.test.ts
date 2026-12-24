import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fixture } from "./fixtures/hosted";

it("serves the standalone demo on the marketing host without an app session", async () => {
  const { env, request, service, db } = fixture();
  const origin = "https://getinvoicer.example.test";
  env.INVOICER_MARKETING_ORIGIN = origin;
  const load = vi.fn(async (req: Request) => {
    const url = new URL(req.url);
    expect(url.pathname).toBe("/business/invoicer/demo/");
    expect(url.search).toBe("");
    expect(req.headers.has("cookie")).toBe(false);
    return new Response(
      req.method === "HEAD"
        ? null
        : readFileSync("apps/finance/public/business/invoicer/demo/index.html", "utf8"),
    );
  });
  env.ASSETS = { fetch: load } as unknown as Fetcher;
  try {
    for (const path of ["/demo", "/demo/index.html"]) {
      const res = await request(origin + path);
      expect(res.headers.get("Location")).toBe("/demo/");
    }
    for (const method of ["GET", "HEAD"]) {
      const response = await request(origin + "/demo/?ref=test", {
        method,
        headers: { Cookie: "session=private" },
      });
      expect(response.status).toBe(200);
      expect(response.headers.has("set-cookie")).toBe(false);
      const body = await response.text();
      if (method === "GET") expect(body).toContain('id="invoice-demo"');
      else expect(body).toBe("");
    }
    expect((await request(origin + "/demo/", { method: "POST" })).status).toBe(
      405,
    );
    expect(load).toHaveBeenCalledTimes(2);
    expect(service).not.toHaveBeenCalled();
  } finally {
    db.raw.close();
  }
});

it("preserves the approved standalone demo after the account host is enabled", async () => {
  const { env, request, db } = fixture();
  env.ACCOUNT_ORIGIN = "https://account.phooey.foo";
  const origin = "https://getinvoicer.example.test";
  env.INVOICER_MARKETING_ORIGIN = origin;
  env.ASSETS = { fetch: async (req: Request) => {
    expect(new URL(req.url).pathname).toBe("/business/invoicer/demo/");
    expect(req.headers.has("cookie")).toBe(false);
    return new Response(readFileSync("apps/finance/public/business/invoicer/demo/index.html", "utf8"));
  }} as unknown as Fetcher;
  try {
    for (const host of [env.APP_ORIGIN, env.ACCOUNT_ORIGIN, origin, env.PORTAL_ORIGIN]) {
      const oldPdf = await request(host + "/business/assets/northline-0024.pdf");
      expect(oldPdf.headers.get("Location")).toBe(origin + "/demo/");
    }
    const demo = await request(origin + "/demo/", {headers:{Cookie:"session=private"}});
    expect(demo.status).toBe(200);
    expect(await demo.text()).toContain('id="invoice-demo"');
    expect(demo.headers.has("Set-Cookie")).toBe(false);
  } finally { db.raw.close(); }
});
