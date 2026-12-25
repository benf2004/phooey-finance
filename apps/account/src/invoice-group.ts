import app from "../../invoicer/src/worker/index";
import { keyMatches } from "../../invoicer/src/worker/auth";
import { hasFinance } from "./control";
import {
  assignment,
  type Group,
  requireBinding,
  suffix,
  unavailable,
  unpack,
  verifyResource,
} from "./product-routing";

// Private binding only. No public routes or standalone sign-in in this build.
export default {
  async fetch(
    req: Request,
    env: Group & { INVOICER_ORIGIN?: string; APP_ORIGIN?: string },
    ctx: ExecutionContext,
  ) {
    try {
      const url = new URL(req.url);
      const read = req.method === "GET" || req.method === "HEAD";
      if (
        read &&
        /^\/(?:assets\/[\w.-]+|fonts\/[\w.-]+|phooey-wordmark\.svg|favicon\.svg|LICENSE\.txt|source\.tar\.gz)$/.test(
          url.pathname,
        )
      ) {
        return env.ASSETS.fetch(new Request(url, { method: req.method }));
      }
      const { id, generation, operation, clean } = unpack(req);
      const row = await assignment(env, id, "invoicer");
      requireBinding(row.owner && generation === String(row.generation));
      const name = suffix(id);
      const DB = env[`DB_${name}`],
        ADMIN_KEY = env[`INVOICE_KEY_${name}`];
      await verifyResource(DB, ADMIN_KEY, row, "invoicer");
      const auth = clean.headers.get("Authorization");
      if (!auth?.startsWith("Bearer "))
        return new Response(null, { status: 401 });
      const internal = await keyMatches(auth.slice(7), ADMIN_KEY);
      if (operation === "closure") {
        requireBinding(
          internal &&
            clean.method === "POST" &&
            clean.url === "https://closure-internal.invalid/invoicer/" + id,
        );
        requireBinding(
          await env.CONTROL.prepare(
            "SELECT 1 FROM suite_closures WHERE workspace=? AND customer=? AND stage='workspace' AND lease>unixepoch()",
          )
            .bind(id, row.owner)
            .first(),
        );
      } else {
        requireBinding(
          hasFinance(row) &&
            (url.origin === row.origin ||
              url.origin === env.INVOICER_ORIGIN ||
              (row.origin === "@" + id && url.origin === env.APP_ORIGIN)),
        );
        if (/^\/(?:auth|s)(?:\/|$)/.test(url.pathname))
          return new Response(null, { status: 404 });
        if (operation === "external") {
          if (
            internal ||
            !auth.startsWith("Bearer phinv_" + id + "_") ||
            !(url.pathname.startsWith("/api/") || url.pathname === "/mcp")
          )
            return new Response(null, { status: 401 });
        } else requireBinding(operation === "session" && internal);
      }
      return await app.fetch(
        clean,
        {
          DB,
          ADMIN_KEY,
          ASSETS: env.ASSETS,
          KEY_NAMESPACE: id,
          BUNDLE_PREFIX: env.INVOICER_ORIGIN ? "/w/" + id : "/invoicer",
          PUBLIC_ORIGIN: env.INVOICER_ORIGIN || "",
        },
        ctx,
      );
    } catch {
      return unavailable();
    }
  },
};
