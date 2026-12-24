import { z } from "zod";
import type { Data } from "../model";
import { applyImport, prepareImport, type Staged } from "./import-plan";
import { importChanges } from "./import-undo";
export { previewCSV } from "./import-plan";
import {
  type JobContext,
  type Job,
  guard,
  permitted,
  transferScanReady,
  stage,
  stageRows,
  check,
  JobError,
} from "./jobs-common";
export async function queueCSV(ctx: JobContext, data: Data, input: unknown) {
  let result;
  try {
    result = await prepareImport(data, input);
  } catch (error) {
    if (error instanceof JobError || error instanceof z.ZodError) throw error;
    throw new JobError("Check the file layout and 5,000 row limit.");
  }
  const { staged: rows, accountId, fingerprint, atomic } = result;
  const db = ctx.db;
  const existing = () =>
    db
      .prepare("SELECT id,status FROM budget_jobs WHERE fingerprint=?")
      .bind(fingerprint)
      .first<{ id: string; status: string }>();
  const replay = await existing();
  if (replay) {
    // A client may be retrying after the initial queue send failed. The D1
    // lease makes a second delivery safe even if the first did get through.
    if (replay.status === "queued") await ctx.enqueue(replay.id);
    return { jobId: replay.id };
  }
  const id = crypto.randomUUID();
  const path = stage(ctx, id);
  const saved = await stageRows(ctx, path, rows, async () => {
    const role = await ctx.authorize(ctx.actorId);
    check(
      role === "owner" || role === "editor",
      "Your import access changed.",
      403,
    );
    const insert = await db
      .prepare(
        `INSERT INTO budget_jobs(id,kind,actor,fingerprint,payload,total)
        SELECT ?,'import',?,?,?,? WHERE EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1) AND coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)=?
        ON CONFLICT(fingerprint) DO NOTHING`,
      )
      .bind(
        id,
        ctx.actorId,
        fingerprint,
        JSON.stringify({
          accountId,
          atomic,
          revision: atomic ? data.revision : undefined,
        }),
        rows.length,
        ctx.householdId,
        data.revision,
      )
      .run();
    return !!insert.meta.changes;
  });
  if (!saved) {
    const prior = await existing();
    check(prior, "Import changed. Try again.", 409);
    return { jobId: prior.id };
  }
  await ctx.enqueue(id);
  return { jobId: id };
}

export async function importBatch(ctx: JobContext, job: Job) {
  const path = stage(ctx, job.id);
  const obj = await ctx.files.get(path);
  if (!obj) {
    // Reuploading the same file can finish this job. Its row IDs also protect
    // purchases already written before R2 expired the object.
    await ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',fingerprint=NULL,payload='{}',
      error='File expired. Upload the same CSV again to finish importing.',updated=unixepoch(),
      lease=NULL,lease_until=0 WHERE id=? AND lease=?`,
      )
      .bind(job.id, job.lease)
      .run();
    return;
  }
  const rows = await obj.json<Staged[]>();
  check(rows.length === job.total, "The import file changed.", 409);
  const data = await ctx.load();
  const { atomic, revision } = JSON.parse(job.payload);
  check(
    !atomic || revision === data.revision,
    "The budget changed. Preview the import again.",
    409,
  );
  const end = atomic ? rows.length : Math.min(job.processed + 50, rows.length);
  const before = structuredClone(data.transactions);
  const done = end === rows.length;
  applyImport(
    data,
    rows.slice(job.processed, end),
    job.id,
    done && (await transferScanReady(ctx.db, job.id)),
  );
  if (!(await permitted(ctx, job))) return;
  await ctx.save(data, [
    ...guard(ctx, job),
    ...importChanges(ctx, job.id, before, data.transactions),
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET processed=?,status=?,lease=NULL,
    lease_until=0,updated=unixepoch(),attempts=0,error=NULL WHERE id=?`,
      )
      .bind(end, done ? "complete" : "queued", job.id),
  ]);
  if (done)
    await ctx.files.delete(path).catch(() => {
      /* R2 lifecycle cleanup */
    });
  else await ctx.enqueue(job.id);
  return done ? data : undefined;
}
