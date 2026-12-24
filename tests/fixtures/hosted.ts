import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { vi } from "vitest";
import worker from "../../apps/account/src/worker";
import type { HostedEnv } from "../../apps/account/src/control";

export const market = "https://getfinance.phooey.foo";
export const app = "https://finance.phooey.foo";
export const slot = "https://slot.example.test";

export function sqlite(directory: string) {
  const raw = new DatabaseSync(":memory:");
  for (const file of readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .sort())
    raw.exec(readFileSync(directory + "/" + file, "utf8"));
  return {
    raw,
    async batch(statements: { all(): Promise<unknown> }[]) {
      raw.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
    prepare(query: string) {
      const stmt = raw.prepare(query);
      const bound = (...values: (string | number | null)[]) => ({
        first: async (column?: string) => {
          const row = stmt.get(...values);
          return (column ? row?.[column] : row) ?? null;
        },
        all: async () => ({ results: stmt.all(...values) }),
        run: async () => ({ meta: stmt.run(...values) }),
      });
      return { ...bound(), bind: bound };
    },
  };
}

export function database(subject = "subject") {
  const db = sqlite("apps/account/hosted/migrations");
  const { raw } = db;
  raw
    .prepare(
      "INSERT INTO customers(id,email,subject,paid_until) VALUES(?,?,?,?)",
    )
    .run(
      "owner",
      "owner@example.test",
      subject,
      Math.floor(Date.now() / 1000) + 5000,
    );
  raw.prepare("INSERT INTO workspaces VALUES(?,?,?)").run("one", slot, "owner");

  return db;
}

export function fixture(subject?: string) {
  const db = database(subject);
  const service = vi.fn(async (_req: Request) => Response.json({ ok: true }));
  const env = {
    CONTROL: db,
    PORTAL_ORIGIN: market,
    APP_ORIGIN: app,
    ASSETS: { fetch: () => new Response("Marketing") },
    INVOICER: { fetch: service },
    INVOICER_KEY: "i".repeat(32),
    GOOGLE_LOGIN_CLIENT: "Google client",
    GOOGLE_LOGIN_SECRET: "Google secret",
    APPLE_LOGIN_CLIENT: "Apple client",
    APPLE_LOGIN_SECRET: "Apple secret",
  } as unknown as HostedEnv;
  const request = (path: string, init?: RequestInit) =>
    worker.fetch(
      new Request(path, init),
      path.startsWith(slot) ? { ...env, WORKSPACE_ID: "one" } : env,
      { waitUntil: () => {} } as unknown as ExecutionContext,
    );
  return { db, env, service, request };
}

export function gatewayFixture(subject?: string) {
  const f = fixture(subject);
  f.env.CANONICAL_APP = "true";
  const gateway = vi.fn((req: Request) =>
    worker.fetch(req, { ...f.env, WORKSPACE_ID: "one" }, {
      waitUntil: () => {},
    } as unknown as ExecutionContext),
  );
  f.env.WORKSPACE_SERVICE_one = { fetch: gateway } as unknown as Fetcher;
  return { ...f, gateway };
}
