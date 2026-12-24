import { check, body } from "./helpers";
import type { JobContext } from "./jobs-common";
import { clearFinances } from "../reset";
export const financialTables = [
  "budget_deliveries",
  "budget_events",
  "budget_jobs",
  "budget_job_guards",
  "budget_connection",
  "budget_recovery",
  "budget_import_batches",
  "budget_bank_skips",
  "budget_approvals",
  "budget_changes",
];
export const purposes = ["sync", "imports", "exports", "backups"];
export async function cleanup(ctx: JobContext) {
  for (;;) {
    const { results } = await ctx.db
      .prepare("SELECT path FROM budget_cleanup LIMIT 250")
      .all<{ path: string }>();
    if (!results.length) return;
    const paths = results.map((r) => r.path);
    check(
      paths.every((path) =>
        purposes.some((p) =>
          path.startsWith(p + "/" + encodeURIComponent(ctx.householdId) + "/"),
        ),
      ),
      500,
      "Invalid cleanup path",
    );
    await ctx.files.delete(paths);
    await ctx.db
      .prepare(
        "DELETE FROM budget_cleanup WHERE path IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(paths))
      .run();
  }
}
export async function reset(req: Request, ctx: JobContext) {
  const input = await body(req),
    data = await ctx.load();
  check(
    input.name === data.settings.name && data.revision === input.revision,
    409,
    "Check the household name and revision.",
  );
  const extra = financialTables.map((t) => ctx.db.prepare("DELETE FROM " + t));
  // Capture exact keys before the guarded change. A retry never deletes files created after reset.
  for (const p of purposes) {
    let cursor: string | undefined;
    do {
      const list: R2Objects = await ctx.files.list({
        prefix: p + "/" + encodeURIComponent(ctx.householdId) + "/",
        cursor,
        limit: 250,
      });
      if (list.objects.length)
        extra.push(
          ctx.db
            .prepare(
              "INSERT OR IGNORE INTO budget_cleanup(path) SELECT value FROM json_each(?)",
            )
            .bind(JSON.stringify(list.objects.map((o) => o.key))),
        );
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
  }
  extra.push(
    ctx.db.prepare("UPDATE budget_generation SET generation=generation+1"),
  );
  check(
    (await ctx.authorize(ctx.actorId)) === "owner",
    403,
    "Only the owner can clear data.",
  );
  clearFinances(data);
  await ctx.save(data, extra);
  try {
    await cleanup(ctx);
    return Response.json({ ok: true, cleanupPending: false });
  } catch {
    return Response.json({ ok: true, cleanupPending: true });
  }
}
