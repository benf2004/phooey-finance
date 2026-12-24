import { undoImport } from "./import-undo";
import { fundScheduled } from "./funding";
import { backups, dailyBackup } from "./backups";
import { z } from "zod";
import {
  connection,
  bankAction,
  syncBatch,
  syncJob,
  syncProgress,
} from "./bank";
import { body, HttpError } from "./helpers";
import { importBatch, previewCSV, queueCSV } from "./imports";
import {
  type Job,
  type JobContext,
  JobError,
  check,
  now,
  permitted,
  resumeJob,
  stage,
} from "./jobs-common";
export type { JobContext } from "./jobs-common";

function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

export async function handleJobs(
  req: Request,
  path: string,
  ctx: JobContext,
): Promise<Response | null> {
  if (!/^\/(?:connection|imports|jobs|backups)(?:\/|$)/.test(path)) return null;
  try {
    if (path === "/backups" || path.startsWith("/backups/"))
      return json(await backups(req, path, ctx));
    if (path === "/jobs" && req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const kind = z
        .enum(["sync", "import"])
        .nullable()
        .parse(params.get("kind"));
      const list = await ctx.db
        .prepare(
          `SELECT id,kind,status,processed,total,error,updated,
           CASE WHEN kind='sync' AND status IN ('running','queued') THEN payload END AS syncPayload,
           CASE WHEN kind='sync' AND status='queued' AND lease_until>0 THEN lease_until END AS retryAt
           FROM budget_jobs
           WHERE (? IS NULL OR kind=?)
           AND (? IS NOT 'sync' OR generation=(SELECT generation FROM budget_connection WHERE singleton=1))
           ORDER BY updated DESC,rowid DESC LIMIT 50`,
        )
        .bind(kind, kind, kind)
        .all<{ syncPayload: string | null }>();
      return json({
        jobs: list.results.map(({ syncPayload, ...job }) =>
          syncPayload
            ? { ...job, ...syncProgress(JSON.parse(syncPayload)) }
            : job,
        ),
      });
    }
    if (path.startsWith("/jobs/")) {
      check(
        ctx.role === "owner",
        "Only the Owner can resume an interrupted job.",
        403,
      );
      const match = path.match(/^\/jobs\/([a-f0-9-]+)\/resume$/);
      check(match && req.method === "POST", "Unknown job operation.", 404);
      check(
        await resumeJob(ctx, match[1]),
        "This job cannot be resumed. Check the current connection or refresh.",
        409,
      );
      return json({ jobId: match[1] });
    }
    if (path === "/connection" || path.startsWith("/connection/")) {
      const raw = req.method === "POST" ? await body(req) : undefined;
      return json(await bankAction(ctx, path, req.method, raw));
    }
    check(
      ctx.role === "editor" || ctx.role === "owner",
      "Only the Owner or an Editor can import files.",
      403,
    );
    if (path === "/imports/history" || path === "/imports/undo")
      return json(await undoImport(ctx, req, path));
    check(
      req.method === "POST" &&
        (path === "/imports" || path === "/imports/preview"),
      "Unknown import operation.",
      404,
    );
    const input = await body(req, 2_000_000);
    const data = await ctx.load();
    if (path === "/imports/preview") {
      try {
        return json(previewCSV(data, input));
      } catch (e) {
        if (e instanceof JobError) throw e;
        throw new JobError(
          "Choose a valid account, check the CSV layout, and import at most 5,000 rows.",
        );
      }
    }
    return json(await queueCSV(ctx, data, input), 202);
  } catch (error) {
    if (error instanceof HttpError || error instanceof JobError)
      return json({ error: error.message }, error.status);
    if (error instanceof z.ZodError)
      return json(
        { error: "Check your dates, account, and file fields." },
        400,
      );
    return json(
      { error: "Could not process this request. Refresh and try again." },
      503,
    );
  }
}

export async function processJob(
  jobId: string,
  ctx: JobContext,
): Promise<void> {
  const job = await ctx.db
    .prepare(
      `UPDATE budget_jobs SET status='running',lease=?,lease_until=unixepoch()+180,
    updated=unixepoch(),attempts=attempts+1 WHERE id=? AND
    ((status='queued' AND lease_until<=unixepoch()) OR (status='running' AND lease_until<unixepoch())) RETURNING *`,
    )
    .bind(crypto.randomUUID(), jobId)
    .first<Job>();
  if (!job) return;
  try {
    if (!(await permitted(ctx, job))) return;
    const completed =
      job.kind === "import"
        ? await importBatch(ctx, job)
        : await syncBatch(ctx, job);
    // Avoid an allocation against a half-imported statement. Each completed
    // job has committed its checkpoint first. Cron retries a raced decision.
    if (completed)
      await fundScheduled(ctx, completed).catch(() =>
        console.error("budget.funding.deferred"),
      );
  } catch (error) {
    // For a queued sync, lease_until is the earliest permitted retry. An
    // early duplicate delivery or a maintenance sweep must not bypass it.
    const retryAt =
      job.kind === "sync" && error instanceof JobError
        ? error.retryAt
        : undefined;
    const retry =
      !!retryAt ||
      (job.attempts < 4 &&
        (!(error instanceof JobError) || error.status >= 500));
    const message =
      error instanceof JobError
        ? error.message
        : "The job was interrupted. Retry when ready.";
    const status = retry ? "queued" : "failed";
    const result = await ctx.db
      .prepare(
        `UPDATE budget_jobs SET status=?,lease=NULL,lease_until=?,error=?,updated=unixepoch(),
          attempts=attempts-?
        WHERE id=? AND lease=? AND status='running'`,
      )
      .bind(status, retryAt ?? 0, message, retryAt ? 1 : 0, job.id, job.lease)
      .run();
    if (!result.meta.changes) {
      // A checkpoint can commit before its follow-up queue send fails. Retry
      // the current message in that case, without reviving a cancelled job.
      const waiting = await ctx.db
        .prepare("SELECT 1 FROM budget_jobs WHERE id=? AND status='queued'")
        .bind(job.id)
        .first();
      if (waiting) throw new Error("Could not schedule the next batch.");
      return;
    }
    if (retryAt)
      await ctx.enqueue(job.id, Math.max(1, Math.min(86400, retryAt - now())));
    else if (retry)
      await ctx.enqueue(job.id, Math.min(900, 15 * 2 ** (job.attempts - 1)));
    else if (job.kind === "sync")
      await ctx.db
        .prepare(
          `UPDATE budget_connection SET status='attention',error=?
      WHERE generation=? AND NOT EXISTS(SELECT 1 FROM budget_jobs WHERE generation=budget_connection.generation AND kind='sync' AND status IN ('running','queued'))`,
        )
        .bind(message, job.generation)
        .run();
  }
}

export async function scheduleSync(ctx: JobContext): Promise<void> {
  const stale = await ctx.db
    .prepare(
      `SELECT id FROM budget_jobs WHERE
      (status='queued' AND lease_until<=unixepoch() AND updated<unixepoch()-300) OR (status='running' AND lease_until<unixepoch()) LIMIT 20`,
    )
    .all<{ id: string }>();
  for (const row of stale.results) await ctx.enqueue(row.id);
  const expired = await ctx.db
    .prepare(
      `SELECT id,kind,payload FROM budget_jobs
      WHERE updated<unixepoch()-604800 AND status IN ('failed','paused','cancelled')
      AND payload<>'{}' LIMIT 20`,
    )
    .all<Pick<Job, "id" | "kind" | "payload">>();
  for (const row of expired.results) {
    const payload = JSON.parse(row.payload);
    const result = await ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',fingerprint=NULL,payload='{}',error='Expired staging file.'
      WHERE id=? AND status IN ('failed','paused','cancelled')`,
      )
      .bind(row.id)
      .run();
    if (!result.meta.changes) continue;
    if (row.kind === "import") await ctx.files.delete(stage(ctx, row.id));
    if (row.kind === "sync" && payload.stageId)
      await ctx.files.delete(
        stage(ctx, row.id + "/" + payload.stageId, "sync"),
      );
  }
  const c = await connection(ctx);
  if (
    c &&
    c.first_day &&
    JSON.parse(c.selected).length &&
    (c.last_try ?? 0) < now() - 11 * 3600 &&
    (await ctx.authorize(c.actor)) === "owner"
  )
    await syncJob(ctx, c);
  await dailyBackup(ctx);
}
