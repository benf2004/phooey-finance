import type { Data, Role } from "../model";

export interface JobContext {
  hosted?: boolean;
  pauseAutofunding?: boolean;
  db: D1Database;
  files: R2Bucket;
  householdId: string;
  actorId: string;
  role: Role;
  secret: string;
  authorize: (actorId: string) => Promise<Role | null>;
  enqueue: (jobId: string, delaySeconds?: number) => Promise<void>;
  load: () => Promise<Data>;
  save: (
    data: Data,
    extra?: D1PreparedStatement[],
    action?: string,
  ) => Promise<void>;
}
export interface Job {
  id: string;
  kind: "import" | "sync";
  actor: string;
  payload: string;
  generation: string | null;
  status: string;
  lease: string;
  attempts: number;
  processed: number;
  total: number;
}
export class JobError extends Error {
  constructor(
    message: string,
    public status = 400,
    public retryAt?: number,
  ) {
    super(message);
  }
}
export function check(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) throw new JobError(message, status);
}

export { now, hash as digest } from "./helpers";
export function stage(ctx: JobContext, jobId: string, prefix = "imports") {
  return prefix + "/" + encodeURIComponent(ctx.householdId) + "/" + jobId;
}
// Uploads have unique paths. If access changes or the guarded D1 checkpoint
// loses a race, remove the unreferenced object before returning.
export async function stageRows(
  ctx: JobContext,
  path: string,
  rows: unknown[],
  commit: () => Promise<boolean>,
) {
  await ctx.files.put(path, JSON.stringify(rows));
  let keep = false;
  try {
    keep = await commit();
    return keep;
  } finally {
    if (!keep)
      await ctx.files.delete(path).catch(() => {
        /* R2 lifecycle cleanup */
      });
  }
}

// The checkpoint and all ledger writes must use the same D1 batch. If another
// consumer claimed the job or the Owner changed accounts, roll back both.
export function guard(ctx: JobContext, job: Job) {
  const db = ctx.db;
  return [
    db
      .prepare(
        `INSERT INTO budget_job_guards(id,valid)
      SELECT ?,EXISTS(SELECT 1 FROM budget_jobs j WHERE j.id=? AND j.lease=? AND j.status='running' AND j.lease_until>=unixepoch()
        AND (j.kind='import' OR EXISTS(SELECT 1 FROM budget_connection WHERE generation=j.generation)))`,
      )
      .bind(job.lease, job.id, job.lease),
    db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(job.lease),
  ];
}

// A later page can supply another candidate. Never infer a unique pair from
// a partially applied job, including a failed statement that can be resumed.
export async function transferScanReady(db: D1Database, completingJob = "") {
  const active = await db
    .prepare(
      `SELECT 1 FROM budget_jobs WHERE id<>? AND
        (status IN ('queued','running') OR
        (kind='import' AND processed>0 AND status IN ('failed','paused')))
       LIMIT 1`,
    )
    .bind(completingJob)
    .first();
  return !active;
}

export async function permitted(ctx: JobContext, job: Job) {
  const role = await ctx.authorize(job.actor);
  if (role === "owner" || (job.kind === "import" && role === "editor"))
    return true;
  await ctx.db
    .prepare(
      "UPDATE budget_jobs SET status='paused',lease=NULL,lease_until=0,updated=unixepoch(),error='Access changed. An Owner can resume this job.' WHERE id=? AND lease=?",
    )
    .bind(job.id, job.lease)
    .run();
  return false;
}
export async function limit(
  ctx: JobContext,
  name: string,
  max: number,
  ttl: number,
) {
  const row = await ctx.db
    .prepare(
      `INSERT INTO budget_limits(name,attempts,expires) VALUES(?,1,unixepoch()+?)
    ON CONFLICT(name) DO UPDATE SET
      attempts=CASE WHEN expires<=unixepoch() THEN 1 ELSE attempts+1 END,
      expires=CASE WHEN expires<=unixepoch() THEN excluded.expires ELSE expires END RETURNING attempts,expires`,
    )
    .bind(name, ttl)
    .first<{ attempts: number; expires: number }>();
  check(row, "Could not check the request limit.", 503);
  if (row.attempts > max)
    throw new JobError(
      name === "simplefin"
        ? "Budget reached its daily SimpleFIN request limit."
        : "Too many requests. Try again later.",
      429,
      row.expires,
    );
}

export async function resumeJob(ctx: JobContext, id: string) {
  const [result] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='queued',actor=?,attempts=0,lease=NULL,
        lease_until=0,error=NULL,updated=unixepoch() WHERE id=? AND status IN ('paused','failed') AND
        (kind='import' OR (EXISTS(SELECT 1 FROM budget_connection c WHERE c.generation=budget_jobs.generation)
        AND NOT EXISTS(SELECT 1 FROM budget_jobs other WHERE other.generation=budget_jobs.generation AND kind='sync' AND status IN ('running','queued'))))`,
      )
      .bind(ctx.actorId, id),
    ctx.db
      .prepare(
        `UPDATE budget_connection SET status='syncing',error=NULL,last_try=unixepoch()
          WHERE generation IN (SELECT generation FROM budget_jobs WHERE id=? AND kind='sync' AND status='queued')`,
      )
      .bind(id),
  ]);
  if (!result.meta.changes) return false;
  await ctx.enqueue(id);
  return true;
}
