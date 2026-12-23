import { z } from "zod";
import { registry, type Env } from "./access";
import { body, check, hash, now, token } from "./helpers";
import type { JobContext } from "./jobs-common";
export const scopes = [
  "budget:read",
  "transactions:write",
  "rules:write",
  "targets:write",
  "schedules:write",
] as const;
export type Grant = {
  id: string;
  person: string;
  client: string;
  household: string;
  label: string;
  scopes: string;
  digest: string;
  expires: number;
};
type Consent = {
  client: string;
  label: string;
  redirect: string;
  challenge: string;
  state: string;
  resource: string;
  requested: string[];
};
const url = z
  .string()
  .url()
  .max(1024)
  .refine((s) => {
    const u = new URL(s);
    return (
      !u.username &&
      !u.password &&
      !u.hash &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname)))
    );
  });
function cookie(req: Request) {
  return (
    /(?:^|;\s*)budget_consent=([0-9a-f]{64})(?:;|$)/.exec(
      req.headers.get("cookie") ?? "",
    )?.[1] ?? ""
  );
}
function setConsent(req: Request, id: string, prefix: string) {
  return (
    "budget_consent=" +
    id +
    "; Path=" +
    prefix +
    "/; Max-Age=" +
    (id ? 600 : 0) +
    "; HttpOnly; SameSite=Lax" +
    (req.url.startsWith("https:") ? "; Secure" : "")
  );
}
export async function oauth(req: Request, env: Env, prefix: string) {
  const u = new URL(req.url),
    db = registry(env),
    issuer = u.origin + prefix,
    resource = issuer + "/mcp";
  const path = u.pathname.slice(prefix.length);
  const json = (value: unknown, status = 200) =>
    Response.json(value, {
      status,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  if (req.method === "OPTIONS")
    return new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, MCP-Protocol-Version",
      },
    });
  if (
    path === "/.well-known/oauth-protected-resource/mcp" ||
    path === "/.well-known/oauth-protected-resource"
  )
    return json({
      resource,
      authorization_servers: [issuer],
      scopes_supported: scopes,
      bearer_methods_supported: ["header"],
    });
  if (path === "/.well-known/oauth-authorization-server")
    return json({
      issuer,
      authorization_endpoint: issuer + "/oauth/authorize",
      token_endpoint: issuer + "/oauth/token",
      registration_endpoint: issuer + "/oauth/register",
      scopes_supported: scopes,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
    });
  if (path === "/oauth/register" && req.method === "POST") {
    const i = await body(req, 16384),
      client_id = crypto.randomUUID(),
      client_name = z
        .string()
        .trim()
        .min(1)
        .max(80)
        .default("MCP client")
        .parse(i.client_name),
      redirect_uris = z.array(url).min(1).max(10).parse(i.redirect_uris);
    await db
      .prepare("INSERT INTO budget_clients(id,label,redirects) VALUES(?,?,?)")
      .bind(client_id, client_name, JSON.stringify(redirect_uris))
      .run();
    return json(
      {
        client_id,
        client_name,
        redirect_uris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
      },
      201,
    );
  }
  if (path === "/oauth/authorize" && req.method === "GET") {
    const p = Object.fromEntries(u.searchParams);
    const client = await db
      .prepare("SELECT label,redirects FROM budget_clients WHERE id=?")
      .bind(p.client_id ?? "")
      .first<{ label: string; redirects: string }>();
    check(
      client &&
        JSON.parse(client.redirects).includes(p.redirect_uri) &&
        p.response_type === "code" &&
        p.resource === resource &&
        p.code_challenge_method === "S256" &&
        /^[\w-]{43}$/.test(p.code_challenge ?? "") &&
        (p.state?.length ?? 0) <= 2048,
      400,
      "Invalid authorization request.",
    );
    const requested = (p.scope || scopes[0]).split(" ");
    check(
      requested.every((s) => scopes.some((k) => k === s)),
      400,
      "Unknown scope.",
    );
    const id = token(),
      payload: Consent = {
        client: p.client_id,
        label: client.label,
        redirect: p.redirect_uri,
        challenge: p.code_challenge,
        state: p.state ?? "",
        resource,
        requested,
      };
    await db
      .prepare("INSERT INTO budget_consent VALUES(?,?,?)")
      .bind(await hash(id), JSON.stringify(payload), now() + 600)
      .run();
    return new Response(null, {
      status: 302,
      headers: {
        "Set-Cookie": setConsent(req, id, prefix),
        Location: prefix + "/#connections",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  if (path === "/oauth/token" && req.method === "POST") {
    check(
      (req.headers.get("content-type") ?? "").startsWith(
        "application/x-www-form-urlencoded",
      ),
      400,
      "Expected a form.",
    );
    const length = Number(req.headers.get("content-length") ?? 0);
    check(length >= 0 && length <= 16384, 413, "Token request too large.");
    const p = new URLSearchParams(await req.text());
    const verifier = p.get("code_verifier") ?? "";
    if (
      p.get("grant_type") !== "authorization_code" ||
      p.get("resource") !== resource ||
      !/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier)
    )
      return json({ error: "invalid_request" }, 400);
    const challenge = btoa(
      String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier),
          ),
        ),
      ),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    const raw = "pbudget_" + token(),
      digest = await hash(raw),
      code = await hash(p.get("code") ?? "");
    const result = await db
      .prepare(
        "UPDATE budget_grants SET digest=? WHERE digest IS NULL AND client=? AND expires>unixepoch() AND id=(SELECT grant_id FROM budget_codes WHERE digest=? AND redirect=? AND resource=? AND challenge=? AND expires>unixepoch()) RETURNING scopes,expires",
      )
      .bind(
        digest,
        p.get("client_id") ?? "",
        code,
        p.get("redirect_uri") ?? "",
        resource,
        challenge,
      )
      .first<{ scopes: string; expires: number }>();
    if (!result) return json({ error: "invalid_grant" }, 400);
    return json({
      access_token: raw,
      expires_in: result.expires - now(),
      scope: result.scopes,
      token_type: "Bearer",
    });
  }
  return json({ error: "invalid_request" }, 404);
}
export async function connections(
  req: Request,
  env: Env,
  ctx: JobContext,
  prefix: string,
) {
  const db = registry(env),
    h = ctx.householdId,
    user = ctx.actorId,
    nonce = await hash(cookie(req));
  const pending = await db
    .prepare(
      "SELECT payload FROM budget_consent WHERE id=? AND expires>unixepoch()",
    )
    .bind(nonce)
    .first<string>("payload");
  const consent: Consent | null = pending ? JSON.parse(pending) : null;
  if (req.method === "GET") {
    const grants = await db
      .prepare(
        "SELECT id,label,scopes,expires,last_used FROM budget_grants WHERE household=? AND person=? AND expires>unixepoch() ORDER BY created DESC",
      )
      .bind(h, user)
      .all<{ id: string }>();
    const audit = await db
      .prepare(
        "SELECT label,operation,occurred FROM budget_access_log WHERE household=? AND person=? ORDER BY id DESC LIMIT 30",
      )
      .bind(h, user)
      .all();
    const approvals = await ctx.db
      .prepare(
        "SELECT id,grant_id,revision,payload,expires FROM budget_approvals WHERE person=? AND approved IS NULL AND expires>unixepoch()",
      )
      .bind(user)
      .all<{ grant_id: string }>();
    return Response.json({
      grants: grants.results,
      audit: audit.results,
      approvals: approvals.results.filter((a) =>
        grants.results.some((g) => g.id === a.grant_id),
      ),
      consent,
    });
  }
  check(req.method === "POST", 405, "Use POST.");
  const v = await body(req);
  if (v.action === "revoke") {
    await db
      .prepare(
        "DELETE FROM budget_grants WHERE household=? AND person=? AND id=?",
      )
      .bind(h, user, String(v.id))
      .run();
    return Response.json({ ok: true });
  }
  if (v.action === "approve" || v.action === "reject") {
    const id = String(v.id);
    if (v.action === "reject")
      await ctx.db
        .prepare("DELETE FROM budget_approvals WHERE id=? AND person=?")
        .bind(id, user)
        .run();
    else {
      check(ctx.role !== "viewer", 403, "Write access required.");
      const result = await ctx.db
        .prepare(
          "UPDATE budget_approvals SET approved=unixepoch() WHERE id=? AND person=? AND expires>unixepoch() AND approved IS NULL AND revision=coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)",
        )
        .bind(id, user)
        .run();
      check(result.meta.changes, 409, "Preview expired or records changed.");
    }
    return Response.json({ ok: true });
  }
  const oauth = v.action === "consent" || v.action === "deny";
  if (oauth)
    check(
      consent && v.client === consent.client,
      409,
      "Authorization expired.",
    );
  const allowed = z
    .array(z.enum(scopes))
    .max(5)
    .parse(v.scopes ?? []);
  const requested = [...new Set([scopes[0], ...allowed])];
  check(
    requested.length === 1 || ctx.role !== "viewer",
    403,
    "Viewers have read access only.",
  );
  const id = crypto.randomUUID(),
    raw = "pbudget_" + token(),
    days = z.number().int().min(1).max(90).default(30).parse(v.days);
  const label = oauth
    ? consent!.label
    : z.string().trim().min(1).max(80).parse(v.label);
  const insert = db
    .prepare(
      "INSERT INTO budget_grants(id,household,person,client,label,scopes,digest,expires) VALUES(?,?,?,?,?,?,?,?)",
    )
    .bind(
      id,
      h,
      user,
      oauth ? consent!.client : "personal",
      label,
      requested.join(" "),
      oauth ? null : await hash(raw),
      now() + 86400 * days,
    );
  if (oauth && consent) {
    check(
      requested.every((s) => s === scopes[0] || consent.requested.includes(s)),
      400,
      "Unrequested permission.",
    );
    const used = await db
      .prepare("DELETE FROM budget_consent WHERE id=? AND expires>unixepoch()")
      .bind(nonce)
      .run();
    check(used.meta.changes, 409, "Authorization expired.");
    const destination = new URL(consent.redirect);
    if (v.action === "deny")
      destination.searchParams.set("error", "access_denied");
    else {
      const code = token();
      await db.batch([
        insert,
        db
          .prepare("INSERT INTO budget_codes VALUES(?,?,?,?,?,?)")
          .bind(
            await hash(code),
            id,
            consent.challenge,
            consent.redirect,
            consent.resource,
            now() + 90,
          ),
      ]);
      destination.searchParams.set("code", code);
    }
    if (consent.state) destination.searchParams.set("state", consent.state);
    return Response.json(
      { redirect: String(destination) },
      { headers: { "Set-Cookie": setConsent(req, "", prefix) } },
    );
  }
  check(v.action === "create", 400, "Unknown connection request.");
  await insert.run();
  return Response.json({ token: raw });
}
