import { z } from "zod";
import { backupEnvelope, planRestore } from "../backup";
import type { Data } from "../model";
import { body } from "./helpers";
import { check, stage, JobError, limit, type JobContext } from "./jobs-common";

async function snapshot(
  ctx: JobContext,
  data: Data,
  reason: "daily" | "restore",
) {
  const id = crypto.randomUUID(),
    path = stage(ctx, id, "backups");
  const payload = JSON.stringify(backupEnvelope(data));
  await ctx.files.put(path, payload);
  const size = new TextEncoder().encode(payload).byteLength;
  try {
    const result = await ctx.db
      .prepare(
        "INSERT INTO budget_recovery(id,reason,size,revision) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1) AND coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)=?",
      )
      .bind(id, reason, size, data.revision, ctx.householdId, data.revision)
      .run();
    check(
      result.meta.changes,
      "The household changed before backup completed.",
      409,
    );
  } catch (e) {
    await ctx.files.delete(path).catch(() => {});
    throw e;
  }
  return id;
}
export async function dailyBackup(ctx: JobContext) {
  if (!ctx.hosted) return;
  const previous = await ctx.db
    .prepare(
      "SELECT revision FROM budget_recovery WHERE reason='daily' AND created>=unixepoch()-86400 ORDER BY created DESC LIMIT 1",
    )
    .first();
  if (!previous) await snapshot(ctx, await ctx.load(), "daily");
  const expired = await ctx.db
    .prepare(
      "SELECT id FROM budget_recovery WHERE created<unixepoch()-2592000 ORDER BY created LIMIT 30",
    )
    .all<{ id: string }>();
  for (const row of expired.results) {
    await ctx.files.delete(stage(ctx, row.id, "backups"));
    await ctx.db
      .prepare("DELETE FROM budget_recovery WHERE id=?")
      .bind(row.id)
      .run();
  }
}
export async function backups(req: Request, path: string, ctx: JobContext) {
  check(
    ctx.role === "owner",
    "Only the Owner can restore or manage backups.",
    403,
  );
  if (req.method === "GET") {
    if (path === "/backups")
      return (
        await ctx.db
          .prepare(
            "SELECT id,reason,size,created,revision FROM budget_recovery ORDER BY created DESC LIMIT 50",
          )
          .all()
      ).results;
    const id = path.match(/^\/backups\/([a-f0-9-]+)$/)?.[1];
    check(
      id &&
        (await ctx.db
          .prepare("SELECT id FROM budget_recovery WHERE id=?")
          .bind(id)
          .first()),
      "Unknown backup.",
      404,
    );
    const obj = await ctx.files.get(stage(ctx, id, "backups"));
    check(obj, "This backup has expired.", 404);
    return obj.json();
  }
  check(
    path === "/backups/restore" && req.method === "POST",
    "Unknown backup operation.",
    404,
  );
  const input = z
    .object({
      backup: z.unknown(),
      revision: z.number().int().min(0),
      mode: z.enum(["replace", "merge"]),
      choices: z
        .record(z.string().max(256), z.enum(["current", "backup"]))
        .default({}),
      confirmation: z.literal("RESTORE"),
    })
    .parse(await body(req, 16_000_000));
  const data = await ctx.load();
  check(
    data.revision === input.revision,
    "The budget changed. Review the backup again.",
    409,
  );
  let result;
  try {
    result = planRestore(data, input.backup, input.mode, input.choices);
  } catch {
    throw new JobError(
      "Backup validation failed. Check its version, amounts and linked records.",
    );
  }
  await limit(ctx, "restore", 6, 3600);
  const id = await snapshot(ctx, data, "restore");
  check(
    (await ctx.authorize(ctx.actorId)) === "owner",
    "Owner access changed.",
    403,
  );
  // Keep the exact loaded object to preserve storage's revision guard. Old
  // generation tokens and import fingerprints cannot replay into this ledger.
  Object.assign(data, result.next);
  await ctx.save(
    data,
    [
      ctx.db.prepare(
        "UPDATE budget_jobs SET status='cancelled',lease=NULL,lease_until=0,fingerprint=NULL WHERE status<>'complete'",
      ),
      ctx.db.prepare(
        "UPDATE budget_jobs SET fingerprint=NULL WHERE status='complete'",
      ),
      ctx.db.prepare(
        "UPDATE budget_connection SET generation=lower(hex(randomblob(16))),selected='[]',mappings='{}',last_success=NULL,status='paused',error=NULL",
      ),
      ctx.db.prepare("DELETE FROM budget_import_batches"),
      ctx.db.prepare("DELETE FROM budget_changes"),
      ctx.db.prepare("DELETE FROM budget_approvals"),
      ctx.db.prepare(
        "DELETE FROM budget_limits WHERE name LIKE 'lunchflow-state-%'",
      ),
      ctx.db.prepare("UPDATE budget_generation SET generation=generation+1"),
      ...(input.mode === "replace"
        ? [ctx.db.prepare("DELETE FROM budget_bank_skips")]
        : []),
    ],
    "restore",
  );
  return { backupId: id };
}
