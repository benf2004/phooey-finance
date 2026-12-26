import { afterEach, expect, it, vi } from "vitest";
import { post } from "../apps/finance/src/client/api";
import { issueSession, signInDestination } from "../apps/account/src/control";
import { app, gatewayFixture } from "./fixtures/hosted";

afterEach(() => vi.unstubAllGlobals());

it("resumes only the transfer view after signing in to Finance", async () => {
  const { env, request } = gatewayFixture();
  const Cookie = (await issueSession(env, "owner", app)).split(";")[0];
  for (const view of ["find", "all", "suggestions", "linked"]) {
    const path = "/transactions?transfers=" + view;
    const start = "/cloud/start?next=" + encodeURIComponent(path);
    for (const query of ["", "&account=checking&transaction_id=private&q=payee"]) {
      const response = await request(app + path + query);
      expect(response.headers.get("location")).toBe(start);
    }
    const resume = await request(app + start, { headers: { Cookie } });
    expect(resume.headers.get("location")).toBe(path);
  }
  expect(signInDestination("/transactions?transfers=find&account=private")).toBe("/cloud/open");
});

it.each([
  ["/transactions?account=private&transfers=find&q=secret", "/transactions?transfers=find"],
  ["/transactions?transfers=find%26id%3Dprivate", "/transactions"],
  ["/transactions?transfers=find&transfers=linked", "/transactions"],
  ["/transactions?transfers=unknown", "/transactions"],
  ["/accounts?transfers=find", "/accounts"],
  ["/connections", "/connections"],
  ["/settings?tab=connections&account=private", "/connections"],
  ["/connections?tab=appearance", "/settings?tab=appearance"],
  ["/settings?tab=appearance", "/settings?tab=appearance"],
])("resumes safe navigation from %s on session expiry without replaying the write", async (from, next) => {
  const replace = vi.fn();
  const { pathname, search } = new URL(from, app);
  vi.stubGlobal("location", { pathname, search, replace });
  const expired = vi.fn(async () =>
    new Response(null, { status: 401, headers: { "X-Finance-Sign-In": "required" } }),
  );
  vi.stubGlobal("fetch", expired);
  await expect(post("/transfers", { first: "one", second: "two" })).rejects.toThrow("Session expired");
  expect(expired).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledWith("/cloud/start?next=" + encodeURIComponent(next));
});
