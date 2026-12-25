import type { HostedEnv } from "./control";
import { assert, hash } from "../../finance/src/server/util";

export type Product = "finance" | "invoicer";
type Route = {
  workspace: string;
  generation: number;
  state: "shared" | "dedicated";
  target: string | null;
  resource: string;
  fingerprint: string;
  origin: string;
  owner: string | null;
  finance_until: number;
  is_admin: number;
  complimentary: number;
};
export type Group = {
  CONTROL: D1Database;
  ASSETS: Fetcher;
  PRODUCT_TARGET: string;
  PRODUCT_MODE: "shared" | "dedicated";
  MEMBERS: Record<string, number>;
  [key: `DB_${string}`]: D1Database;
  [key: `INVOICE_KEY_${string}`]: string;
};

export const unavailable = () =>
  new Response("Workspace unavailable.", {
    status: 503,
    headers: { "Cache-Control": "no-store" },
  });
export function requireBinding(condition: unknown): asserts condition {
  assert(condition, 503, "Workspace unavailable.");
}
export function suffix(id: string) {
  requireBinding(/^[a-z][a-z0-9-]{0,23}$/.test(id));
  return id.replaceAll("-", "_");
}
const internal = [
  "X-Phooey-Workspace",
  "X-Phooey-Generation",
  "X-Phooey-Operation",
];
export type Operation =
  "request" | "closure" | "external" | "assets" | "session";
export function forward(
  req: Request,
  id: string,
  generation: number,
  operation: Operation,
) {
  const copy = new Request(req, { redirect: "manual" });
  const values = [id, String(generation), operation];
  internal.forEach((key, i) => copy.headers.set(key, values[i]));
  if (operation !== "closure") copy.headers.delete("X-Closure-Owner");
  return copy;
}
export function unpack(req: Request) {
  const [id, generation, operation] = internal.map(
    (key) => req.headers.get(key) ?? "",
  );
  const clean = new Request(req, { redirect: "manual" });
  internal.forEach((key) => clean.headers.delete(key));
  return { id, generation, operation, clean };
}

// Only the gateway chooses the workspace. Never forward caller-supplied selectors.
export function workspaceService(
  env: HostedEnv,
  id: string,
  operation: "request" | "closure" = "request",
) {
  const name = suffix(id);
  if (!env.PRODUCT_ROUTES) return env[`WORKSPACE_SERVICE_${name}`];
  return {
    async fetch(req: Request) {
      const row = await env.CONTROL.prepare(
        "SELECT generation,state,target FROM product_routes WHERE workspace=? AND product='finance'",
      )
        .bind(id)
        .first<Route>();
      if (!row && req.headers.has("Authorization"))
        return new Response(null, { status: 401 });
      requireBinding(row);
      let service: Fetcher | undefined;
      if (row.state === "shared") {
        const group = /^phooey-group-finance-([a-z][a-z0-9-]{0,15})$/.exec(
          row.target ?? "",
        )?.[1];
        requireBinding(group && row.generation > 0);
        service = env[`FINANCE_GROUP_${suffix(group)}`];
      } else {
        requireBinding(
          row.state === "dedicated" &&
            (row.generation === 0
              ? row.target === null
              : row.target === "phooey-hosted-" + id),
        );
        service = env[`WORKSPACE_SERVICE_${name}`];
      }
      requireBinding(service);
      return service.fetch(forward(req, id, row.generation, operation));
    },
  };
}

export async function assignment(env: Group, id: string, product: Product) {
  suffix(id);
  requireBinding(Object.hasOwn(env.MEMBERS, id));
  const row = await env.CONTROL.prepare(
    `
    SELECT r.*,w.origin,w.owner,c.finance_until,c.complimentary,c.is_admin
    FROM product_routes r JOIN workspaces w ON w.id=r.workspace
    LEFT JOIN hosted_accounts c ON c.id=w.owner
    WHERE r.workspace=? AND r.product=? AND r.state IN ('shared','dedicated')
      AND r.target=? AND r.generation=? AND r.generation>0`,
  )
    .bind(id, product, env.PRODUCT_TARGET, env.MEMBERS[id])
    .first<Route>();
  requireBinding(row && row.state === env.PRODUCT_MODE);
  return row;
}

export async function verifyResource(
  db: D1Database,
  key: string,
  row: Route,
  product: Product,
) {
  requireBinding(
    db && key && key.length >= 32 && (await hash(key)) === row.fingerprint,
  );
  requireBinding(
    await db
      .prepare(
        "SELECT 1 FROM product_identity WHERE singleton=1 AND product=? AND workspace=? AND resource=? AND version=1",
      )
      .bind(product, row.workspace, row.resource)
      .first(),
  );
}
