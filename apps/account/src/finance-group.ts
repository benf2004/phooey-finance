import { recoverJobs } from "../../finance/src/server/index";
import { bucketMarker } from "../../finance/src/server/file-identity";
import { hash, now } from "../../finance/src/server/util";
import { hasFinance, type HostedEnv } from "./control";
import {
  assignment,
  forward,
  type Group,
  requireBinding,
  suffix,
  unavailable,
  unpack,
  verifyResource,
} from "./product-routing";
import workspace from "./worker";

export type FinanceGroup = Group &
  Pick<
    HostedEnv,
    | "APP_ORIGIN"
    | "PORTAL_ORIGIN"
    | "ACCOUNT_ORIGIN"
    | "INVOICER_ORIGIN"
    | "BUDGET_ORIGIN"
    | "SOURCE_URL"
    | "OPS_ALERT_URL"
    | "LOGO_DEV_PUBLISHABLE_KEY"
  > & {
    LEGACY_ORIGIN?: string;
    INVOICER: Fetcher;
    [key: `ENCRYPTION_KEY_${string}`]: string;
    [key: `FILES_${string}`]: R2Bucket;
    [key: `JOBS_${string}`]: Queue;
  };
type Job = { jobId: string; workspace?: string; generation?: number };

// The raw group never reaches Finance, Hono, MCP, or deferred callbacks.
async function scope(env: FinanceGroup, id: string, generation?: string) {
  const row = await assignment(env, id, "finance");
  if (generation !== undefined)
    requireBinding(String(row.generation) === generation);
  const name = suffix(id);
  const DB = env[`DB_${name}`],
    FILES = env[`FILES_${name}`],
    jobs = env[`JOBS_${name}`];
  const key = env[`ENCRYPTION_KEY_${name}`],
    invoiceKey = env[`INVOICE_KEY_${name}`];
  requireBinding(FILES && jobs && invoiceKey && key && atob(key).length === 32);
  await verifyResource(DB, key, row, "finance");
  const bucket = "phooey-hosted-" + id + "-files";
  const marker = await FILES.get(bucketMarker);
  requireBinding(
    marker &&
      marker.size < 256 &&
      (await marker.text()) === bucket + ":" + row.resource,
  );
  const invoice = await env.CONTROL.prepare(
    "SELECT generation,fingerprint FROM product_routes WHERE workspace=? AND product='invoicer' AND state IN ('dedicated','shared')",
  )
    .bind(id)
    .first<{ generation: number; fingerprint: string }>();
  requireBinding(
    invoice &&
      invoice.generation === row.generation &&
      (await hash(invoiceKey)) === invoice.fingerprint,
  );
  // Keep existing job IDs. Stamp new messages so a swapped producer is detected
  // even when two databases have a job with the same ID.
  const JOBS: Queue = {
    send: (body, options) =>
      jobs.send(
        { ...(body as Job), workspace: id, generation: row.generation },
        options,
      ),
    sendBatch: (batch, options) =>
      jobs.sendBatch(
        Array.from(batch, (m) => ({
          ...m,
          body: {
            ...(m.body as Job),
            workspace: id,
            generation: row.generation,
          },
        })),
        options,
      ),
    metrics: () => jobs.metrics(),
  };
  const scoped = {
    CONTROL: env.CONTROL,
    ASSETS: env.ASSETS,
    WORKSPACE_ID: id,
    CANONICAL_APP: "true",
    DB,
    FILES,
    JOBS,
    ENCRYPTION_KEY: key,
    INVOICER_KEY: invoiceKey,
    SUITE_FILES_BUCKET: bucket,
    SUITE_HAS_INVOICER: "true",
    APP_ORIGIN: env.APP_ORIGIN,
    PORTAL_ORIGIN: env.PORTAL_ORIGIN,
    ACCOUNT_ORIGIN: env.ACCOUNT_ORIGIN,
    INVOICER_ORIGIN: env.INVOICER_ORIGIN,
    BUDGET_ORIGIN: env.BUDGET_ORIGIN,
    SOURCE_URL: env.SOURCE_URL,
    LOGO_DEV_PUBLISHABLE_KEY: env.LOGO_DEV_PUBLISHABLE_KEY,
    OPS_ALERT_URL: env.OPS_ALERT_URL,
    mcpRouting: { db: env.CONTROL, workspace: id, sharedClients: true },
    INVOICER: {
      fetch: (req: Request) => {
        const op =
          new URL(req.url).origin === "https://closure-internal.invalid"
            ? "closure"
            : req.headers.get("Authorization") === "Bearer " + invoiceKey
              ? "session"
              : "external";
        return env.INVOICER.fetch(forward(req, id, invoice.generation, op));
      },
    },
  };
  // HostedEnv also describes the gateway and standalone login. Deliberately
  // omit their privileged credentials and service bindings.
  return { row, env: scoped as unknown as HostedEnv };
}

async function runDue(env: FinanceGroup) {
  const time = now();
  const rows = await env.CONTROL.prepare(
    `
    SELECT s.workspace,s.task,s.due,r.generation FROM product_schedule s JOIN product_routes r
    ON s.workspace=r.workspace AND r.product='finance'
    WHERE r.state=? AND r.target=? AND s.due<=? AND s.lease<=?
    ORDER BY s.due,s.workspace,s.task LIMIT 8`,
  )
    .bind(env.PRODUCT_MODE, env.PRODUCT_TARGET, time, time)
    .all<{
      workspace: string;
      task: string;
      due: number;
      generation: number;
    }>();
  for (const { workspace: id, task, due, generation } of rows.results) {
    if (env.MEMBERS[id] !== generation) continue;
    const lease = time + 1200;
    const claim = await env.CONTROL.prepare(
      `UPDATE product_schedule SET lease=?
      WHERE workspace=? AND task=? AND lease<=? AND due=? AND EXISTS(
      SELECT 1 FROM product_routes WHERE workspace=? AND product='finance' AND generation=? AND target=? AND state=?)`,
    )
      .bind(
        lease,
        id,
        task,
        time,
        due,
        id,
        generation,
        env.PRODUCT_TARGET,
        env.PRODUCT_MODE,
      )
      .run();
    if (!claim.meta.changes) continue;
    let next = due;
    try {
      const selected = await scope(env, id, String(generation));
      if (task === "recover") {
        if (selected.row.owner && hasFinance(selected.row))
          await recoverJobs(selected.env);
        await env.CONTROL.prepare(
          "DELETE FROM product_schedule WHERE workspace=? AND task='recover' AND lease=?",
        )
          .bind(id, lease)
          .run();
        continue;
      }
      await workspace.scheduled(
        {
          cron: task === "health" ? "47 6,18 * * *" : "17 6,18 * * *",
          scheduledTime: Date.now(),
          noRetry() {},
        },
        selected.env,
      );
      // Preserve both original UTC schedules and skip missed intervals.
      next = due + (Math.floor((time - due) / 43200) + 1) * 43200;
    } catch {
      console.error("workspace.schedule.failed", id, task);
      next = due; // keep the original cadence, retain the lease for backoff
    }
    if (next !== due)
      await env.CONTROL.prepare(
        "UPDATE product_schedule SET lease=0,due=? WHERE workspace=? AND task=? AND lease=?",
      )
        .bind(next, id, task, lease)
        .run();
  }
}

export default {
  async fetch(req: Request, env: FinanceGroup, ctx: ExecutionContext) {
    try {
      const url = new URL(req.url);
      const input = unpack(req);
      const direct =
        env.PRODUCT_MODE === "dedicated" && url.origin === env.LEGACY_ORIGIN;
      const id = direct ? Object.keys(env.MEMBERS)[0] : input.id;
      const closing = url.origin === "https://closure-internal.invalid";
      requireBinding(
        direct || input.operation === (closing ? "closure" : "request"),
      );
      const selected = await scope(
        env,
        id,
        direct ? undefined : input.generation,
      );
      if (!closing)
        requireBinding(
          url.origin === selected.row.origin ||
            url.origin === env.APP_ORIGIN ||
            url.origin === env.INVOICER_ORIGIN,
        );
      if (direct)
        requireBinding(selected.row.origin === url.origin && !closing);
      return await workspace.fetch(input.clean, selected.env, ctx);
    } catch {
      return unavailable();
    }
  },
  async queue(batch: MessageBatch<Job>, env: FinanceGroup) {
    try {
      const id = Object.keys(env.MEMBERS).find(
        (id) => batch.queue === "phooey-hosted-" + id + "-jobs",
      );
      requireBinding(id);
      const selected = await scope(env, id);
      for (const message of batch.messages) {
        const body = message.body;
        requireBinding(
          typeof body.jobId === "string" &&
            ((body.workspace === undefined && body.generation === undefined) ||
              (body.workspace === id &&
                body.generation === selected.row.generation)),
        );
      }
      if (!selected.row.owner || !hasFinance(selected.row))
        return batch.ackAll();
      await workspace.queue(batch, selected.env);
    } catch {
      console.error("workspace.queue.unavailable");
      batch.retryAll({ delaySeconds: 60 });
    }
  },
  scheduled(_event: ScheduledController, env: FinanceGroup) {
    return runDue(env);
  },
};
