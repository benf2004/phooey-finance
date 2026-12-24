import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { expect, it, vi, afterEach } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { app, market, sqlite } from "./fixtures/hosted";
import portal from "../apps/account/src/worker";
import finance, { type FinanceGroup } from "../apps/account/src/finance-group";
import invoicer from "../apps/account/src/invoice-group";
import {
  workspaceService,
  type Group,
  forward,
} from "../apps/account/src/product-routing";
import {
  issueSession,
  reserve,
  type HostedEnv,
} from "../apps/account/src/control";
import { hash, now } from "../apps/finance/src/server/util";
import { bucketMarker } from "../apps/finance/src/server/file-identity";
import { issueToken, encrypt, decrypt } from "../apps/finance/src/server/auth";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const invoiceOrigin = "https://invoice.example.test";
const ctx = { waitUntil() {} } as unknown as ExecutionContext;

async function setup(canonical = false) {
  const dir = mkdtempSync(join(tmpdir(), "phooey-group-"));
  dirs.push(dir);
  const read = (key: string) => readFileSync(join(dir, key), "utf8");
  const config = (key: string) => JSON.parse(read(key + ".json"));
  const control = sqlite("apps/account/hosted/migrations"),
    raw = control.raw;
  const gateway = {
    CONTROL: control,
    APP_ORIGIN: app,
    INVOICER_ORIGIN: invoiceOrigin,
    PORTAL_ORIGIN: market,
    CANONICAL_APP: "true",
    PRODUCT_ROUTES: true,
  } as unknown as HostedEnv;
  const users = await Promise.all(
    ["west", "east"].map(async (id) => {
      const ledger = sqlite("apps/finance/migrations"),
        invoices = sqlite("apps/invoicer/migrations");
      const key = randomBytes(32).toString("base64"),
        secret = randomBytes(32).toString("hex");
      const slot = {
        id,
        origin: canonical ? undefined : "https://" + id + ".example.test",
        databaseId: randomUUID(),
        invoiceDatabaseId: randomUUID(),
        shared: {
          group: "first",
          mode: "shared",
          generation: 1,
          financeKeyHash: await hash(key),
          invoiceKeyHash: await hash(secret),
        },
      };
      raw
        .prepare(
          "INSERT INTO customers(id,email,subject,paid_until) VALUES(?,?,?,?)",
        )
        .run(id, id + "@example.test", id, now() + 3600);
      ledger.raw
        .prepare("INSERT INTO accounts(id,name) VALUES('same',?)")
        .run(id);
      invoices.raw.prepare("UPDATE businesses SET name=?").run(id);
      const cookie = (await issueSession(gateway, id, app)).split(";")[0];
      const invoiceCookie = (
        await issueSession(gateway, id, invoiceOrigin)
      ).split(";")[0];
      const files = new Set([bucketMarker, "attachments/same"]);
      const send = vi.fn();
      const bucket = {
        get: async (k: string) =>
          files.has(k)
            ? { size: 60, text: async () => read(id + ".marker") }
            : null,
        list: async () => ({
          truncated: false,
          objects: [...files].map((key) => ({
            key,
            uploaded: new Date(key === "attachments/new" ? 2000 : 0),
          })),
        }),
        delete: async (keys: string[]) => keys.forEach((k) => files.delete(k)),
      };
      return {
        id,
        slot,
        ledger,
        invoices,
        cookie,
        invoiceCookie,
        files,
        bucket,
        send,
        key,
        secret,
      };
    }),
  );
  const manifest = {
    controlDatabaseId: randomUUID(),
    appOrigin: app,
    portalOrigin: market,
    invoicerOrigin: invoiceOrigin,
    slots: users.map((u) => u.slot),
  };
  function generate() {
    writeFileSync(join(dir, "fixture.json"), JSON.stringify(manifest));
    execFileSync(
      process.execPath,
      ["scripts/configure-hosted.mjs", join(dir, "fixture.json"), dir],
      { stdio: "pipe" },
    );
  }
  function connect() {
    const runtimes = new Map<string, FinanceGroup>();
    const plan = config("product.manifest");
    expect(config("portal").vars).not.toHaveProperty("FINANCE_GROUPS");
    for (const file of [...plan.invoicer, ...plan.finance]) {
      const c = config(file);
      const env = {
        ...c.vars,
        CONTROL: control,
        ASSETS: { fetch: async () => new Response("assets") },
      };
      for (const u of users.filter((u) => Object.hasOwn(env.MEMBERS, u.id))) {
        env["DB_" + u.id] = plan.finance.includes(file) ? u.ledger : u.invoices;
        env["INVOICE_KEY_" + u.id] = u.secret;
        if (plan.finance.includes(file)) {
          env["ENCRYPTION_KEY_" + u.id] = u.key;
          env["FILES_" + u.id] = u.bucket;
          env["JOBS_" + u.id] = { send: u.send };
          env.INVOICER = {
            fetch: (req: Request) =>
              invoicer.fetch(req, runtimes.get(c.services[0].service)!, ctx),
          };
          const group = c.name.startsWith("phooey-group-finance-")
            ? c.name.slice("phooey-group-finance-".length).replaceAll("-", "_")
            : undefined;
          const binding = group
            ? (`FINANCE_GROUP_${group}` as const)
            : (`WORKSPACE_SERVICE_${u.id}` as const);
          gateway[binding] = {
            fetch: (req: Request) => finance.fetch(req, env, ctx),
          } as unknown as Fetcher;
        }
      }
      runtimes.set(c.name, env);
    }
    return runtimes;
  }
  generate();
  for (const u of users) {
    const id = u.id;
    raw.exec(read(id + ".drain.sql"));
    u.ledger.raw.exec(read(id + ".identity.sql"));
    u.invoices.raw.exec(read(id + "-invoicer.identity.sql"));
    raw.exec(read(id + ".activate.sql"));
    raw.prepare("UPDATE workspaces SET owner=? WHERE id=?").run(id, id);
  }
  const live = connect();
  const get = (
    id: string,
    path = "/api/accounts",
    extra: Record<string, string> = {},
    invoice = false,
  ) => {
    const u = users.find((u) => u.id === id)!;
    return portal.fetch(
      new Request((invoice ? invoiceOrigin : app) + path, {
        headers: { Cookie: invoice ? u.invoiceCookie : u.cookie, ...extra },
      }),
      gateway,
      ctx,
    );
  };
  return {
    users,
    control,
    raw,
    read,
    config,
    gateway,
    generate,
    connect,
    get,
    manifest,
    group: live.get("phooey-group-finance-first")!,
    invoice: live.get("phooey-group-invoicer-first")! as Group,
  };
}

it("interleaves identical account and business IDs on one service, ignoring client routing hints", async () => {
  const { get, users, gateway, group } = await setup();
  await Promise.all(
    Array.from({ length: 20 }, async (_, n) => {
      const u = users[n % 2],
        other = users[1 - (n % 2)];
      const extra = {
        "X-Phooey-Workspace": other.id,
        "X-Phooey-Generation": "999",
        "X-Phooey-Operation": "closure",
      };
      expect(
        await (await get(u.id, "/api/accounts", extra)).json(),
      ).toMatchObject([{ id: "same", name: u.id }]);
      expect(
        await (await get(u.id, "/api/v1/businesses", extra, true)).json(),
      ).toEqual({ items: [{ id: "default", name: u.id }] });
    }),
  );
  const wrong = new Request(app + "/api/accounts", {
    headers: { Cookie: users[0].cookie },
  });
  expect(
    (await finance.fetch(forward(wrong, "east", 1, "request"), group, ctx))
      .status,
  ).toBe(401);
  const legacy = users[0].slot.origin!;
  const cookie = (
    await issueSession(gateway, "west", legacy, "dashboard")
  ).split(";")[0];
  expect(
    await (
      await portal.fetch(
        new Request(legacy + "/api/accounts", { headers: { Cookie: cookie } }),
        gateway,
        ctx,
      )
    ).json(),
  ).toMatchObject([{ name: "west" }]);
});

it("rejects swapped bindings, missing markers, stale generations and untrusted direct calls", async () => {
  const { get, group, invoice, users } = await setup();
  for (const key of ["DB", "FILES", "ENCRYPTION_KEY", "INVOICE_KEY"] as const) {
    const west = `${key}_west` as const;
    const original = group[west];
    Object.assign(group, { [west]: group[`${key}_east`] });
    expect((await get("west")).status).toBe(503);
    expect((await get("east")).status).toBe(200);
    Object.assign(group, { [west]: original });
  }
  invoice.DB_west = invoice.DB_east;
  expect((await get("west", "/api/v1/businesses", {}, true)).status).toBe(503);
  expect(
    (await finance.fetch(new Request(app + "/api/accounts"), group, ctx))
      .status,
  ).toBe(503);
  group.MEMBERS.west = 2;
  expect((await get("west")).status).toBe(503);
  group.MEMBERS.west = 1;
  users[0].files.delete(bucketMarker);
  expect((await get("west")).status).toBe(503);
});

it("verifies the complete invoice key and checks the selected ledger's MCP authorization", async () => {
  const { users, get, raw, gateway, group } = await setup();
  const [a, b] = users;
  const key = "phinv_west_" + randomBytes(32).toString("hex");
  a.invoices.raw
    .prepare(
      "INSERT INTO api_keys(id,business_id,name,prefix,token_hash,scope) VALUES('same','default','test','test',?,'read')",
    )
    .run(await hash(key));
  const external = (token: string) =>
    get(
      "east",
      "/api/v1/businesses",
      { Authorization: "Bearer " + token },
      true,
    );
  expect(await (await external(key)).json()).toMatchObject({
    items: [{ name: "west" }],
  });
  for (const invalid of [a.secret, key.replace("west", "east")])
    expect((await external(invalid)).status).toBe(401);
  a.invoices.raw.exec("UPDATE api_keys SET revoked_at='yesterday'");
  expect((await external(key)).status).toBe(401);
  const token = await issueToken(
    {
      ...gateway,
      DB: group.DB_west,
      mcpRouting: { db: gateway.CONTROL, workspace: a.id, sharedClients: true },
    },
    "Synthetic",
    ["finance:read"],
    1,
  );
  const mcp = () =>
    portal.fetch(
      new Request(app + "/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token.token,
          Cookie: b.cookie,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Host: "finance.phooey.foo",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        }),
      }),
      gateway,
      ctx,
    );
  expect((await mcp()).status).toBe(200);
  raw.exec("UPDATE mcp_routes SET workspace='east'");
  expect((await mcp()).status).toBe(401);
  raw.exec("UPDATE customers SET paid_until=0 WHERE id='west'");
  expect((await get("west")).status).toBe(402);
  expect((await get("west", "/api/v1/businesses", {}, true)).status).toBe(402);
});

it("switches through mixed versions and rolls back without losing intervening writes", async () => {
  const { read, get, raw, generate, connect, users, group, config } =
    await setup();
  const [a] = users;
  for (const mode of ["invoice", "dedicated", "invoice", "shared"]) {
    a.slot.shared.generation++;
    a.slot.shared.mode = mode;
    generate();
    raw.exec(read("west.drain.sql"));
    expect(() =>
      raw.exec(
        "INSERT INTO suite_closures(customer,workspace) VALUES('west','west')",
      ),
    ).toThrow(/migration in progress/);
    expect((await get("west")).status).toBe(503);
    expect((await get("east")).status).toBe(200);
    raw.exec(read("west.activate.sql"));
    expect(() => raw.exec(read("west.activate.sql"))).toThrow();
    connect();
    a.ledger.raw.prepare("UPDATE accounts SET name=?").run(mode);
    expect(await (await get("west")).json()).toMatchObject([{ name: mode }]);
    expect(
      await (await get("west", "/api/v1/businesses", {}, true)).json(),
    ).toMatchObject({ items: [{ name: "west" }] });
    expect(
      (
        await finance.fetch(
          forward(new Request(app + "/api/accounts"), "west", 1, "request"),
          group,
          ctx,
        )
      ).status,
    ).toBe(503);
    expect(config("product.manifest").finance).toHaveLength(
      mode === "shared" ? 1 : 2,
    );
  }
  expect(() => a.ledger.raw.exec(read("east.identity.sql"))).toThrow();
  expect(() => a.ledger.raw.exec(read("west-invoicer.identity.sql"))).toThrow();
});

it("isolates queue deliveries and scheduled recovery, preserving the bucket marker", async () => {
  const { users, group, raw } = await setup();
  for (const u of users)
    u.ledger.raw.exec(
      `INSERT INTO jobs(id,kind,payload) VALUES('same','cleanup','{"cutoff":1000}')`,
    );
  raw.exec(
    "UPDATE product_schedule SET due=unixepoch()+3600 WHERE task<>'recover'",
  );
  await Promise.all(
    [1, 2].map(() => finance.scheduled({} as ScheduledController, group)),
  );
  for (const u of users)
    expect(u.send.mock.calls.filter(([body]) => body.jobId === "same")).toEqual(
      [[{ workspace: u.id, generation: 1, jobId: "same" }, undefined]],
    );
  expect(
    raw.prepare("SELECT 1 FROM product_schedule WHERE task='recover'").get(),
  ).toBeUndefined();
  const ack = vi.fn(),
    retryAll = vi.fn();
  const queue = (name: string, body: object) =>
    finance.queue(
      {
        queue: "phooey-hosted-" + name + "-jobs",
        messages: [{ body, ack, attempts: 1 }],
        retryAll,
      } as unknown as MessageBatch<{ jobId: string }>,
      group,
    );
  await queue("east", { workspace: "west", generation: 1, jobId: "same" });
  await queue("west", { workspace: "west", generation: 2, jobId: "same" });
  await queue("unknown", { jobId: "same" });
  expect(retryAll).toHaveBeenCalledTimes(3);
  expect(ack).not.toHaveBeenCalled();
  users[0].files.add("attachments/new");
  await queue("west", { jobId: "same" });
  await queue("west", { jobId: "same" });
  expect(ack).toHaveBeenCalledTimes(2);
  expect([...users[0].files]).toEqual([bucketMarker, "attachments/new"]);
  expect(users[1].files.has("attachments/same")).toBe(true);
});

it("requires a leased closure and erases only the assigned ledger, invoices and files", async () => {
  const { users, gateway, raw, get } = await setup();
  const erase = () =>
    workspaceService(gateway, "west", "closure")!.fetch(
      new Request("https://closure-internal.invalid/workspace/west", {
        method: "POST",
        headers: { "X-Closure-Owner": "west" },
      }),
    );
  expect((await erase()).status).toBe(403);
  raw.exec(
    "INSERT INTO suite_closures(customer,workspace,stage,lease) VALUES('west','west','workspace',unixepoch()+900)",
  );
  users[0].ledger.raw.exec(
    "INSERT INTO jobs(id,kind,status,lease_until) VALUES('same','sync','running',unixepoch()+100)",
  );
  expect((await erase()).status).toBe(503);
  expect(
    users[0].invoices.raw.prepare("SELECT id FROM businesses").get(),
  ).toBeTruthy();
  users[0].ledger.raw.exec("DELETE FROM jobs");
  expect((await erase()).status).toBe(204);
  expect((await erase()).status).toBe(204);
  for (const u of users) {
    expect(!!u.ledger.raw.prepare("SELECT id FROM accounts").get()).toBe(
      u.id === "east",
    );
    expect(!!u.invoices.raw.prepare("SELECT id FROM businesses").get()).toBe(
      u.id === "east",
    );
    expect(u.files.has("attachments/same")).toBe(u.id === "east");
    expect(u.files.has(bucketMarker)).toBe(true);
  }
  raw.exec(
    "UPDATE suite_closures SET stage='complete',workspace=NULL WHERE customer='west'",
  );
  expect(
    raw
      .prepare(
        "SELECT count(*) AS n FROM product_routes WHERE workspace='west' AND state='quarantined'",
      )
      .get(),
  ).toEqual({ n: 2 });
  expect(
    raw.prepare("SELECT * FROM product_schedule WHERE workspace='west'").get(),
  ).toBeUndefined();
  expect((await get("east")).status).toBe(200);
});

it("rejects invalid capacity and reused credentials, and excludes draining slots from allocation", async () => {
  const { users, raw, manifest, generate, gateway } = await setup();
  raw.exec(
    "INSERT INTO workspaces(id,origin) VALUES('spare','https://spare.test'); UPDATE product_routes SET state='draining' WHERE workspace='spare'; INSERT INTO customers(id,email,subject) VALUES('new','new@example.test','new')",
  );
  await expect(reserve(gateway, "new")).rejects.toThrow(/occupied/);
  const slot = users[0].slot;
  slot.shared.financeKeyHash = users[1].slot.shared.financeKeyHash;
  expect(generate).toThrow();
  slot.shared.financeKeyHash = await hash("unique");
  for (let i = 0; i < 23; i++)
    manifest.slots.push({
      ...slot,
      id: "slot" + i,
      origin: "https://slot" + i + ".test",
      databaseId: randomUUID(),
      invoiceDatabaseId: randomUUID(),
      shared: {
        ...slot.shared,
        invoiceKeyHash: await hash("i" + i),
        financeKeyHash: await hash("f" + i),
      },
    });
  expect(generate).toThrow(/Split product group/);
});

it("recovers an expired schedule lease with the original encryption key and no other workspace bindings", async () => {
  const { users, group, raw, gateway } = await setup();
  const secrets = await Promise.all(
    users.map((u) =>
      encrypt({ ...gateway, ENCRYPTION_KEY: u.key }, "synthetic-" + u.id),
    ),
  );
  raw.exec(
    "UPDATE product_schedule SET due=unixepoch()+3600; UPDATE product_schedule SET due=unixepoch()-10,lease=unixepoch()-1 WHERE task='finance'; UPDATE product_schedule SET lease=unixepoch()+120 WHERE workspace='east' AND task='finance'",
  );
  const scheduled = vi.spyOn(portal, "scheduled").mockResolvedValue(undefined);
  try {
    await finance.scheduled({} as ScheduledController, group);
    expect(scheduled).toHaveBeenCalledTimes(1);
    raw.exec(
      "UPDATE product_schedule SET lease=0 WHERE workspace='east' AND task='finance'",
    );
    await finance.scheduled({} as ScheduledController, group);
    expect(scheduled).toHaveBeenCalledTimes(2);
    for (const [index, user] of users.entries()) {
      const env = scheduled.mock.calls[index][1];
      expect(env.WORKSPACE_ID).toBe(user.id);
      expect(env.DB).toBe(user.ledger);
      expect(env.FILES).toBe(user.bucket);
      expect(
        Object.keys(env).some((k) =>
          /^(?:DB|FILES|JOBS|ENCRYPTION_KEY|INVOICE_KEY)_/.test(k),
        ),
      ).toBe(false);
      await expect(decrypt(env, secrets[index])).resolves.toBe(
        "synthetic-" + user.id,
      );
      await expect(decrypt(env, secrets[1 - index])).rejects.toThrow();
    }
  } finally {
    scheduled.mockRestore();
  }
});

it("preserves the compatibility fence through a drain and blocks activation during live scheduled work", async () => {
  const { users, gateway, group, raw, read, generate } = await setup();
  const user = users[0];
  const old = {
    ...gateway,
    WORKSPACE_ID: "west",
    DEDICATED_FENCE: true,
    DB: group.DB_west,
  };
  const request = () =>
    portal.fetch(
      new Request(app + "/api/accounts", { headers: { Cookie: user.cookie } }),
      old,
      ctx,
    );
  expect((await request()).status).toBe(503);
  user.slot.shared.generation++;
  generate();
  raw.exec(
    "UPDATE product_schedule SET lease=unixepoch()+600 WHERE workspace='west'",
  );
  raw.exec(read("west.drain.sql"));
  expect((await request()).status).toBe(503);
  expect(() => raw.exec(read("west.activate.sql"))).toThrow(
    /active scheduled work/,
  );
  const retryAll = vi.fn();
  await finance.queue(
    {
      queue: "phooey-hosted-west-jobs",
      messages: [],
      retryAll,
    } as unknown as MessageBatch<{ jobId: string }>,
    group,
  );
  expect(retryAll).toHaveBeenCalledOnce();
  raw.exec("UPDATE product_schedule SET lease=0 WHERE workspace='west'");
  raw.exec(read("west.activate.sql"));
  expect((await request()).status).toBe(503);
});

it("upgrades existing assignments without reopening a previously closed workspace", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const dir = "apps/account/hosted/migrations";
    const upgrade = "0018_product_routes.sql";
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql") && f < upgrade)
      .sort())
      db.exec(readFileSync(join(dir, file), "utf8"));
    db.exec(`
     INSERT INTO customers(id,email,subject) VALUES ('current','active@example.test','active'),('former','old@example.test','former');
     INSERT INTO workspaces VALUES ('live','https://live.example.test','current'),('closed','https://old.example.test','former'),('spare','https://spare.example.test',NULL);
     INSERT INTO suite_closures(customer,workspace) VALUES('former','closed');
     UPDATE suite_closures SET stage='complete', workspace=NULL WHERE customer='former';
   `);
    db.exec(readFileSync(join(dir, upgrade), "utf8"));
    expect(
      db
        .prepare("SELECT workspace FROM routable_workspaces ORDER BY workspace")
        .all(),
    ).toEqual([{ workspace: "live" }, { workspace: "spare" }]);
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM product_routes WHERE workspace='closed' AND state='quarantined'",
        )
        .get(),
    ).toEqual({ n: 2 });
    expect(
      db.prepare("SELECT owner FROM workspaces WHERE id='live'").get(),
    ).toEqual({ owner: "current" });
    expect(
      db
        .prepare("SELECT count(*) n FROM product_routes WHERE generation=0")
        .get(),
    ).toEqual({ n: 6 });
  } finally {
    db.close();
  }
});

it("routes solely by the live CONTROL target and rejects a missing or wrong binding", async () => {
  const { gateway, raw, config, read, generate, get, connect, users } =
    await setup(true);
  const portalConfig = config("portal");
  expect(
    portalConfig.services.map((s: { binding: string }) => s.binding),
  ).toEqual(["INVOICER_ASSETS", "FINANCE_GROUP_first"]);
  expect(config("product.manifest").aliases).toEqual([]);
  expect(JSON.stringify(portalConfig)).not.toContain("west");
  const west = users[0].slot;
  west.shared.group = "west-group";
  west.shared.generation++;
  generate();
  raw.exec(read("west.drain.sql"));
  raw.exec(read("west.activate.sql"));
  expect((await get("west")).status).toBe(503);
  expect((await get("east")).status).toBe(200);
  connect();
  expect(await (await get("west")).json()).toMatchObject([{ name: "west" }]);
  const correct = gateway.FINANCE_GROUP_west_group;
  gateway.FINANCE_GROUP_west_group = gateway.FINANCE_GROUP_first;
  expect((await get("west")).status).toBe(503);
  gateway.FINANCE_GROUP_west_group = correct;
  west.shared.mode = "dedicated";
  west.shared.generation++;
  generate();
  const privateWorker = config("product.phooey-hosted-west");
  expect(privateWorker.workers_dev).toBe(false);
  expect(privateWorker.routes).toBeUndefined();
  expect(privateWorker.vars.LEGACY_ORIGIN).toBeUndefined();
  raw.exec(read("west.drain.sql"));
  raw.exec(read("west.activate.sql"));
  connect();
  expect((await get("west")).status).toBe(200);
  expect((await get("west", "/invoicer/api/v1/businesses")).status).toBe(200);
  expect((await get("east")).status).toBe(200);
});

it("keeps native grants on the Finance host scoped to dashboard APIs and revokes them on logout", async () => {
  const { gateway, get } = await setup(true);
  const account = "https://account.example.test";
  gateway.ACCOUNT_ORIGIN = account;
  const session = (await issueSession(gateway, "west", account)).split(";")[0];
  const request = (url: string, options?: RequestInit) =>
    portal.fetch(new Request(url, options), gateway, ctx);
  const post = (host: string, path: string, body: object, Cookie = "") =>
    request(host + path, {
      method: "POST",
      headers: { Origin: host, Cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const verifier = randomBytes(32).toString("base64url"),
    state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const start = await request(
    account +
      "/cloud/mobile/start?" +
      new URLSearchParams({ state, challenge }),
  );
  const mobile = start.headers.get("Set-Cookie")!.split(";")[0];
  const auth = await post(
    account,
    "/cloud/mobile/authorize",
    {},
    session + "; " + mobile,
  );
  const callback = new URL(auth.headers.get("location")!);
  expect(callback.searchParams.get("state")).toBe(state);
  const code = callback.searchParams.get("code");
  const exchange = await post(app, "/cloud/mobile/exchange", {
    code,
    verifier,
  });
  const grant = (await exchange.json()) as { ticket: string; origin: string };
  expect(grant.origin).toBe(app);
  const accept = () =>
    post(app, "/cloud/mobile/accept", { ticket: grant.ticket });
  const ok = await accept();
  expect(ok.status).toBe(200);
  expect((await accept()).status).toBe(400);
  const Cookie = ok.headers.get("Set-Cookie")!.split(";")[0];
  expect(Cookie).toMatch(/^__Host-phooey_dashboard=/);
  expect(
    await (
      await get("east", "/api/accounts", {
        Cookie,
        "X-Phooey-Workspace": "east",
      })
    ).json(),
  ).toMatchObject([{ name: "west" }]);
  expect(
    await (await get("east", "/invoicer/api/v1/businesses", { Cookie })).json(),
  ).toMatchObject({ items: [{ name: "west" }] });
  const accountOnly = await request(account + "/cloud/account", {
    headers: { Cookie },
  });
  expect(accountOnly.status).toBe(303);
  expect(accountOnly.headers.get("location")).toContain("/cloud/start");
  expect(
    (
      await request(
        account +
          "/cloud/authorize-workspace?slot=west&nonce=" +
          "x".repeat(43),
        { headers: { Cookie: session } },
      )
    ).status,
  ).toBe(403);
  expect((await post(app, "/api/logout", {}, Cookie)).status).toBe(200);
  expect((await get("east", "/api/accounts", { Cookie })).status).toBe(401);
});
