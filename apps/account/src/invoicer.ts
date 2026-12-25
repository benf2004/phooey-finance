import { assert } from "../../finance/src/server/util";
import { accountUrl, type HostedEnv } from "./control";

export function publicInvoiceRead(req: Request, path: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  return /^\/invoicer\/(?:assets\/[\w.-]+|fonts\/[\w.-]+|source\.tar\.gz|LICENSE\.txt)$/.test(
    path,
  );

}
export async function forwardInvoice(
  env: HostedEnv,
  req: Request,
  authenticated: boolean,
  externalKey = false,
  budgetAccess = false,
) {
  assert(env.INVOICER, 404, "Invoicer is unavailable.");
  const url = new URL(req.url);
  url.pathname = url.pathname.slice("/invoicer".length) || "/";
  const headers = new Headers();
  for (const name of [
    "Content-Type",
    "Accept",
    "Idempotency-Key",
    "If-None-Match",
    "Range",
    "X-Business-Id",
    "MCP-Protocol-Version",
    "Mcp-Session-Id",
    "Origin",
  ]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (externalKey) {
    const auth = req.headers.get("Authorization") || "";
    assert(/^Bearer phinv_[a-z][a-z0-9-]{0,23}_[0-9a-f]{64}$/.test(auth) &&
      auth !== "Bearer " + env.INVOICER_KEY, 401, "Invalid Invoicer API key.");
    headers.set("Authorization",auth);
  }
  if (authenticated) {
    assert(
      env.INVOICER_KEY && env.INVOICER_KEY.length >= 32,
      503,
      "Invoicer is awaiting configuration.",
    );
    if (url.pathname === "/auth/session")
      return Response.json(
        { csrfToken: "", accountUrl: accountUrl(env), budgetAccess },
        { headers: { "Cache-Control": "no-store" } },
      );
    assert(
      !url.pathname.startsWith("/auth/"),
      403,
      "Manage sign-in through Finance.",
    );
    headers.set("Authorization", "Bearer " + env.INVOICER_KEY);
  }
  const response = await env.INVOICER.fetch(
    new Request(new Request(url, req), {
      headers,
      redirect: "manual",
    }),
  );
  if (new URL(req.url).origin !== env.INVOICER_ORIGIN && response.headers.get("Content-Type")?.includes("text/html")) {
    return new HTMLRewriter().on('[src], [href]', { element(el) {
      for (const attr of ['src','href']) { const value = el.getAttribute(attr); if (value?.startsWith('/assets/') || value?.startsWith('/fonts/')) el.setAttribute(attr,'/invoicer'+value); }
    }}).transform(response);
  }
  return response;
}
