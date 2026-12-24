import { dispatchDue, runDue } from "./server/scheduler";
import { limit as limitRequests, transferScanReady } from "./server/jobs-common";
import { brandResponse } from "../../../packages/shared/brand-server";
import { preferences, dispatch, note } from "./server/notify";
import { updateRates } from "./server/rates";
import { mcp } from "./server/mcp";
import { oauth, connections } from "./server/grants";
import {
  reset,
  cleanup,
  purposes,
  financialTables,
} from "./server/maintenance";
import { runScheduled } from "./planned-postings";
import { fundScheduled, guardContribution } from "./server/funding";
import { z } from "zod";
import { applyActions } from "./actions";
import type { Action } from "./model";
import { calculate, dateInZone } from "./engine";
import {
  accessList,
  accept,
  changeRole,
  getDatabase,
  hosted,
  identity,
  invite,
  invitations,
  cancelInvite,
  login,
  logout,
  members,
  registry,
  session,
  type Access,
  type Env,
  type Message,
} from "./server/access";
import { body, check, hash, HttpError, now } from "./server/helpers";
import { storage, verify } from "./server/storage";
import {
  handleJobs,
  processJob,
  scheduleSync,
  type JobContext,
} from "./server/jobs";

async function context(
  env: Env,
  h: Access,
  actor: string,
): Promise<JobContext & ReturnType<typeof storage>> {
  const db = getDatabase(env, h);
  await verify(db, h.id);
  return {
    db,
    lunchFlow:
      hosted(env) &&
      env.LUNCHFLOW_CLIENT_ID &&
      env.LUNCHFLOW_CLIENT_SECRET &&
      env.BUDGET_ORIGIN
        ? {
            clientId: env.LUNCHFLOW_CLIENT_ID,
            secret: env.LUNCHFLOW_CLIENT_SECRET,
            origin: env.BUDGET_ORIGIN,
          }
        : undefined,
    hosted: hosted(env),
    pauseAutofunding: env.BUDGET_PAUSE_AUTOFUNDING === "1",
    actorId: actor,
    householdId: h.id,
    role: h.role,
    files: env.FILES,
    secret: env.BUDGET_SECRET,
    authorize: async (person) =>
      (await accessList(env, person, h.id))[0]?.role ?? null,
    enqueue: async (jobId, delaySeconds) => {
      await env.JOBS.send({ jobId, householdId: h.id }, { delaySeconds });
    },
    ...storage(db, h.id, actor, async () => {
      if (!actor.startsWith("job:"))
        check(
          (await accessList(env, actor, h.id))[0]?.role === h.role,
          403,
          "Your access changed.",
        );
    }),
  };
}
async function forgetMember(db: D1Database, person: string) {
  await db.batch(
    ["budget_notifications", "budget_deliveries", "budget_approvals"].map((t) =>
      db.prepare("DELETE FROM " + t + " WHERE person=?").bind(person),
    ),
  );
}
async function removeHousehold(env: Env, h: Access, retry = false) {
  const control = registry(env),
    db = getDatabase(env, h);
  if (retry) {
    check(
      await db
        .prepare(
          "SELECT 1 FROM budget_identity WHERE household=? AND version IN(0,1)",
        )
        .bind(h.id)
        .first(),
      503,
      "Unexpected database.",
    );
  } else await verify(db, h.id);
  await control.batch([
    control
      .prepare(
        "UPDATE budget_households SET state='deleting' WHERE id=? AND owner=?",
      )
      .bind(h.id, h.owner),
    control.prepare("DELETE FROM budget_grants WHERE household=?").bind(h.id),
    control
      .prepare("DELETE FROM budget_access_log WHERE household=?")
      .bind(h.id),
    control.prepare("DELETE FROM budget_members WHERE household=?").bind(h.id),
    control.prepare("DELETE FROM budget_invites WHERE household=?").bind(h.id),
  ]);
  const tables = [
    ...financialTables,
    "budget_cleanup",
    "budget_limits",
    "budget_sessions",
    "budget_commits",
    "budget_settings",
    "budget_records",
    "budget_records_v4",
    "budget_notifications",
    "budget_deliveries",
    "budget_events",
  ];
  await db.batch([
    db.prepare("UPDATE budget_identity SET version=0"),
    ...tables.map((t) => db.prepare("DELETE FROM " + t)),
  ]);
  for (const prefix of purposes) {
    for (;;) {
      const list = await env.FILES.list({
        prefix: prefix + "/" + encodeURIComponent(h.id) + "/",
        limit: 500,
      });
      if (!list.objects.length) break;
      await env.FILES.delete(list.objects.map((o) => o.key));
      if (!list.truncated) break;
    }
  }
  await control
    .prepare(
      "UPDATE budget_households SET state='retired',label='Deleted',owner=NULL WHERE id=? AND state='deleting'",
    )
    .bind(h.id)
    .run();
}
async function route(req: Request, env: Env, prefix: string) {
  const url = new URL(req.url),
    path = url.pathname.slice(prefix.length + 4);
  const method = req.method,
    read = method === "GET";
  if (hosted(env))
    check(
      env.BUDGET_ORIGIN === url.origin,
      403,
      "Use the configured Budget site.",
    );
  if (!read)
    check(
      req.headers.get("Origin") === url.origin,
      403,
      "Use the Budget app to make changes.",
    );
  const portal = env.PORTAL;
  if (read && path === "/bootstrap")
    return Response.json({
      hosted: hosted(env),
      portal,
      promoUrl:
        hosted(env) && env.BUDGET_PROMO_ORIGIN
          ? env.BUDGET_PROMO_ORIGIN + "/"
          : undefined,
      loginUrl: hosted(env) ? "/auth/login" : "",
    });
  check(
    env.BUDGET_SECRET?.length >= 32,
    503,
    "Configure BUDGET_SECRET with at least 32 characters.",
  );
  if (method === "POST" && path === "/login") return login(req, env);
  if (method === "POST" && path === "/logout") return logout(req, env);
  const actor = await identity(req, env);
  if (method === "POST" && path === "/accept") return accept(env, req, actor);
  if (method === "POST" && path === "/decline") {
    const raw = z
      .string()
      .min(32)
      .max(128)
      .parse((await body(req)).token);
    if (hosted(env))
      check(actor?.email, 401, "Sign in with the invited email.");
    await registry(env)
      .prepare("DELETE FROM budget_invites WHERE digest=? AND recipient=?")
      .bind(await hash(raw), actor?.email?.toLowerCase() ?? "")
      .run();
    return Response.json({ ok: true });
  }
  check(actor, 401, "Please sign in.");
  if (read && path === "/session")
    return Response.json({
      ...(await session(env, actor)),
      brandSearch: !!env.LOGO_DEV_SECRET_KEY,
    });
  const parts = /^\/households\/([a-zA-Z0-9_-]{1,64})(\/.*)?$/.exec(path);
  check(parts, 404, "Not found.");
  const [, id, rest = ""] = parts;
  const [h] = await accessList(env, actor.id, id);
  check(h, 404, "Household unavailable.");
  const ctx = await context(env, h, actor.id);
  if (method === "POST" && rest === "/brand") {
    if (env.LOGO_DEV_SECRET_KEY)
      await limitRequests(ctx, "brand-" + actor.id, 200, 60);
    return brandResponse(await body(req, 1024), env.LOGO_DEV_SECRET_KEY);
  }
  if (rest === "/notifications") return preferences(req, env, ctx);
  if (rest === "/connections") return connections(req, env, ctx, prefix);
  const owner = h.role === "owner";
  if (read && rest === "/data") {
    // Focus and page changes recheck access. Avoid reading every financial
    // record if this browser already holds the current household revision.
    const known = url.searchParams.get("knownRevision");
    if (known !== null) {
      const current = await ctx.db
        .prepare("SELECT revision FROM budget_settings WHERE singleton=1")
        .first<number>("revision");
      if (known === String(current ?? 0))
        return Response.json({ unchanged: true });
    }
    return Response.json(await ctx.load());
  }
  if (read && rest === "/reports") {
    const data = await ctx.load();
    const filters = z
      .object({
        start: z.iso.date().optional(),
        end: z.iso.date().optional(),
        accountId: z.string().optional(),
        payee: z.string().optional(),
        categoryId: z.string().optional(),
        currency: z.string().optional(),
        type: z.enum(["expense", "income", "transfer"]).optional(),
        horizon: z.coerce.number().int().positive().max(366).optional(),
      })
      .parse(Object.fromEntries(url.searchParams));
    return Response.json({
      revision: data.revision,
      ...calculate(
        data,
        z.iso
          .date()
          .parse(
            url.searchParams.get("date") || dateInZone(data.settings.timeZone),
          ),
        filters,
      ),
    });
  }
  if (method === "POST" && rest === "/leave" && !owner) {
    await registry(env)
      .prepare("DELETE FROM budget_grants WHERE household=? AND person=?")
      .bind(id, actor.id)
      .run();
    const response = await changeRole(
      env,
      new Request(req.url, { method: "DELETE" }),
      h,
      actor.id,
    );
    await forgetMember(ctx.db, actor.id);
    await note(ctx.db, "household");
    return response;
  }
  if (!read) check(h.role !== "viewer", 403, "Viewers have read-only access.");
  if (method === "POST" && rest === "/rates") {
    await updateRates(ctx, await ctx.load());
    return Response.json({ ok: true });
  }
  if (method === "POST" && rest === "/actions") {
    const input = await body(req);
    const revision = z.number().int().nonnegative().parse(input.revision);
    const key =
      actor.id + ":" + z.string().min(8).max(128).parse(input.requestKey);
    const actions = (
      Array.isArray(input.action) ? input.action : [input.action]
    ) as Action[];
    const fingerprint = await hash(JSON.stringify([revision, actions]));
    const data = await ctx.load();
    const prior = await ctx.db
      .prepare("SELECT fingerprint FROM budget_commits WHERE request_key=?")
      .bind(key)
      .first<{ fingerprint: string }>();
    if (prior) {
      check(
        prior.fingerprint === fingerprint,
        409,
        "Request key already used.",
      );
      return Response.json(data);
    }
    check(
      data.revision === revision,
      409,
      "The budget changed. Refresh before saving.",
    );
    const allowMatching = await transferScanReady(ctx.db);
    check(
      allowMatching || !actions.some((a) => a?.kind === "matchTransfers"),
      409,
      "Finish the current import or bank sync before matching transfers.",
    );
    const priorAllocations = data.allocations?.length ?? 0;
    try {
      check(
        owner || !actions.some((a) => a.kind === "deleteAccount"),
        403,
        "Only the Owner may delete an account.",
      );
      applyActions(data, actions, allowMatching);
    } catch (e) {
      if (e instanceof z.ZodError) throw e;
      throw new HttpError(
        400,
        e instanceof Error ? e.message : "Invalid edit.",
      );
    }
    check(
      (await ctx.authorize(actor.id)) === h.role,
      403,
      "Your access changed. Reload Budget.",
    );
    const assigning = data.allocations
      ?.slice(priorAllocations)
      .some((a) => a.amount > 0);
    await ctx.save(
      data,
      assigning ? await guardContribution(ctx.db, data) : [],
      actions.map((a) => a.kind).join(","),
      key,
      fingerprint,
    );
    if (h.label !== data.settings.name)
      await registry(env)
        .prepare(
          "UPDATE budget_households SET label=? WHERE id=? AND state='active'",
        )
        .bind(data.settings.name, id)
        .run();
    return Response.json(data);
  }
  const jobs = await handleJobs(req, rest, ctx);
  if (jobs) return jobs;
  check(owner, 403, "Only the Owner can perform this action.");
  if (method === "POST" && rest === "/clear") return reset(req, ctx);
  if (read && rest === "/export") return Response.json(await ctx.load());
  if (read && rest === "/members") return members(env, h);
  if (read && rest === "/invitations") return invitations(env, h);
  if (method === "DELETE" && /^\/invitations\/[a-f0-9]{64}$/.test(rest))
    return cancelInvite(env, h, rest.slice("/invitations/".length));
  if (method === "POST" && rest === "/invitations") {
    const result = await invite(env, req, h, url.origin + prefix + "/");
    await note(ctx.db, "invitations");
    return result;
  }
  if (
    (method === "PATCH" || method === "DELETE") &&
    rest.startsWith("/members/")
  ) {
    const person = decodeURIComponent(rest.slice(9));
    const response = await changeRole(env, req, h, person);
    if (method === "DELETE") await forgetMember(ctx.db, person);
    await note(ctx.db, "household");
    return response;
  }
  if (method === "DELETE" && !rest) {
    await removeHousehold(env, h);
    if (!hosted(env)) return logout(req, env);
    return Response.json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
export async function handle(req: Request, env: Env, prefix = "") {
  const url = new URL(req.url);
  if (hosted(env) && url.origin === "https://budget-internal.invalid") {
    const id = url.pathname.split("/")[2];
    if (!/^\/ready\/[a-z][a-z0-9-]{0,23}$/.test(url.pathname))
      return new Response(null, { status: 404 });
    try {
      check(
        env.BUDGET_SECRET?.length >= 32 && env.FILES && env.JOBS,
        503,
        "The Budget service is missing configuration.",
      );
      const db = getDatabase(env, {
        id,
        binding: "BUDGET_DB_" + id.replaceAll("-", "_"),
      });
      await verify(db, id);
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  const endpoint = url.pathname.slice(prefix.length),
    protocol =
      endpoint === "/mcp" ||
      endpoint.startsWith("/.well-known/") ||
      endpoint.startsWith("/oauth/");
  if (!protocol && !url.pathname.startsWith(prefix + "/api/")) {
    if (!["GET", "HEAD"].includes(req.method))
      return new Response(null, { status: 405 });
    if (prefix && !/\.[a-z0-9]+$/i.test(url.pathname))
      url.pathname = prefix + "/";
    return env.ASSETS.fetch(new Request(url, req));
  }
  let response: Response;
  try {
    if (protocol) {
      check(
        !hosted(env) || env.BUDGET_ORIGIN === url.origin,
        403,
        "Use the configured Budget domain.",
      );
      check(env.BUDGET_SECRET?.length >= 32, 503, "Budget not configured.");
      response =
        endpoint === "/mcp"
          ? await mcp(req, env, prefix)
          : await oauth(req, env, prefix);
    } else response = await route(req, env, prefix);
  } catch (e) {
    response =
      e instanceof HttpError
        ? Response.json({ error: e.message }, { status: e.status })
        : e instanceof z.ZodError
          ? Response.json(
              { error: "Check the required fields, amounts, and dates." },
              { status: 400 },
            )
          : Response.json(
              { error: "Budget is temporarily unavailable." },
              { status: 503 },
            );
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
async function ownerAccess(env: Env, id: string) {
  const owner = await registry(env)
    .prepare(
      "SELECT owner FROM budget_households WHERE id=? AND state='active'",
    )
    .bind(id)
    .first<string>("owner");
  if (!owner) return null;
  return (await accessList(env, owner, id))[0] ?? null;
}
async function maintainHousehold(env: Env, id: string) {
  const h = await ownerAccess(env, id);
  if (h) {
    const ctx = await context(env, h, h.owner);
    await cleanup(ctx);
    await ctx.db
      .prepare("DELETE FROM budget_approvals WHERE expires<=unixepoch()")
      .run();
    const current = await ctx.load();
    if (runScheduled(current, dateInZone(current.settings.timeZone)))
      await ctx.save(current, [], "schedule");
    await dispatch(env, ctx, current).catch(() =>
      console.error("budget.notifications.failed"),
    );
    await scheduleSync(ctx);
    await fundScheduled(ctx, current);
    await updateRates(ctx, current, true).catch(() =>
      console.error("budget.rates.unavailable"),
    );
    const overdue = await ctx.db
      .prepare(
        `SELECT 1 FROM budget_connection WHERE status='attention' OR last_success<unixepoch()-86400
UNION ALL SELECT 1 FROM budget_jobs WHERE status IN ('queued','running') AND updated < unixepoch()-3600 LIMIT 1`,
      )
      .first();
    if (overdue) console.error("budget.sync.overdue");
  }
}
export async function scheduled(env: Env, scheduledTime?: number) {
  const reg = registry(env);
  const time = now();
  if (hosted(env)) {
    await dispatchDue(env, time);
    // Keep registry cleanup on its existing ten-minute cadence.
    if (scheduledTime !== undefined && Math.floor(scheduledTime / 60000) % 10) return;
  }
  await reg.batch(
    ["budget_grants", "budget_consent", "budget_codes"]
      .map((t) =>
        reg.prepare("DELETE FROM " + t + " WHERE expires<=unixepoch()"),
      )
      .concat([
        reg.prepare(
          "DELETE FROM budget_access_log WHERE occurred<unixepoch()-7776000",
        ),
        reg.prepare(
          "DELETE FROM budget_clients WHERE created<unixepoch()-7776000 AND id NOT IN (SELECT client FROM budget_grants)",
        ),
      ]),
  );
  await reg
    .prepare("DELETE FROM budget_invites WHERE expires<=?")
    .bind(time)
    .run();
  if (!hosted(env))
    await reg.batch([
      reg.prepare("DELETE FROM budget_sessions WHERE expires<=?").bind(time),
      reg.prepare("DELETE FROM budget_attempts WHERE expires<=?").bind(time),
    ]);
  const pending = await reg
    .prepare(
      "SELECT id,binding,owner FROM budget_households WHERE state='deleting' LIMIT 2",
    )
    .all<Access>();
  for (const h of pending.results) {
    try {
      await removeHousehold(env, h, true);
    } catch {
      console.error("budget.cleanup.failed");
    }
  }
  if (hosted(env)) return;
  // A standalone installation has just the local household.
  const due = await reg
    .prepare(
      "SELECT id FROM budget_households WHERE state='active' AND next_sync<=? ORDER BY next_sync LIMIT 25",
    )
    .bind(time)
    .all<{ id: string }>();
  for (const { id } of due.results) {
    let delay = 1800;
    try {
      await maintainHousehold(env, id);
    } catch {
      delay = 600;
      console.error("budget.schedule.failed");
    }
    await reg
      .prepare("UPDATE budget_households SET next_sync=? WHERE id=?")
      .bind(time + delay, id)
      .run();
  }
}
export async function queue(batch: MessageBatch<Message>, env: Env) {
  for (const message of batch.messages) {
    try {
      if ("kind" in message.body) {
        if (message.body.kind !== "maintenance") throw Error("Unknown Budget message");
        await runDue(env, message.body, maintainHousehold);
        message.ack();
        continue;
      }
      const { householdId, jobId } = message.body;
      const h = await ownerAccess(env, householdId);
      if (h) await processJob(jobId, await context(env, h, "job:" + jobId));
      message.ack();
    } catch {
      message.retry({ delaySeconds: 60 });
    }
  }
}
export default {
  fetch: (req, env) => handle(req, env),
  scheduled: (event, env) => scheduled(env, event.scheduledTime),
  queue,
} satisfies ExportedHandler<Env, Message>;
