import { z } from "zod";
import type { Data, Transaction } from "../model";
import { checkLinks } from "../backup";
import { validateWealth } from "../wealth";
import { check, type JobContext, JobError } from "./jobs-common";
import { body } from "./helpers";

export function importChanges(
  ctx: JobContext,
  job: string,
  previous: Transaction[],
  next: Transaction[],
) {
  const before = new Map(previous.map((t) => [t.id, JSON.stringify(t)])),
    after = new Map(next.map((t) => [t.id, JSON.stringify(t)]));
  const statements: D1PreparedStatement[] = [];
  let rows: (string | null)[][] = [],
    length = 0;
  const flush = () => {
    if (!rows.length) return;
    statements.push(
      ctx.db
        .prepare(
          "INSERT INTO budget_import_batches(job,id,prior,imported) SELECT ?,value->>0,value->>1,value->>2 FROM json_each(?) WHERE true ON CONFLICT(job,id) DO UPDATE SET imported=excluded.imported",
        )
        .bind(job, JSON.stringify(rows)),
    );
    rows = [];
    length = 0;
  };
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const prior = before.get(id) ?? null,
      imported = after.get(id) ?? null;
    if (prior === imported) continue;
    rows.push([id, prior, imported]);
    length += (prior?.length ?? 0) + (imported?.length ?? 0);
    if (length > 150000) flush();
  }
  flush();
  return statements;
}
type Change = { id: string; prior: string | null; imported: string | null };
export function undoPreview(data: Data, changes: Change[]) {
  const rows = new Map(data.transactions.map((t) => [t.id, t]));
  let restored = 0,
    removed = 0;
  const edited: string[] = [];
  for (const change of changes) {
    const current = rows.get(change.id);
    if ((JSON.stringify(current) ?? null) !== change.imported) {
      edited.push(current?.payee ?? change.id);
      continue;
    }
    if (change.prior) {
      rows.set(change.id, JSON.parse(change.prior));
      restored++;
    } else {
      rows.delete(change.id);
      removed++;
    }
  }
  return { removed, restored, edited, transactions: [...rows.values()] };
}
export async function undoImport(ctx: JobContext, req: Request, path: string) {
  if (path === "/imports/history" && req.method === "GET")
    return (
      await ctx.db
        .prepare(
          "SELECT j.id,j.updated,count(*) AS count FROM budget_jobs j JOIN budget_import_batches b ON b.job=j.id WHERE j.status='complete' GROUP BY j.id ORDER BY j.updated DESC LIMIT 30",
        )
        .all()
    ).results;
  check(
    req.method === "POST" && path === "/imports/undo",
    "Unknown import action.",
    404,
  );
  const { job, revision } = z
    .object({ job: z.uuid(), revision: z.number().int().optional() })
    .parse(await body(req));
  const data = await ctx.load();
  const changes = await ctx.db
    .prepare(
      "SELECT b.* FROM budget_import_batches b JOIN budget_jobs j ON j.id=b.job AND j.status='complete' WHERE b.job=?",
    )
    .bind(job)
    .all<Change>();
  check(changes.results.length, "Import history has changed.", 409);
  const { transactions, ...preview } = undoPreview(data, changes.results);
  if (revision === undefined) return { ...preview, revision: data.revision };
  check(
    revision === data.revision,
    "The budget changed. Review the import again.",
    409,
  );
  const role = await ctx.authorize(ctx.actorId);
  check(role === "owner" || role === "editor", "Import access changed.", 403);
  data.transactions = transactions;
  try {
    checkLinks(data);
    validateWealth(data);
    for (const p of [...(data.projects ?? []), ...(data.goals ?? [])])
      if (
        p.entries?.some(
          (id) =>
            changes.results.some((c) => c.id === id && !c.prior) &&
            !transactions.some((t) => t.id === id),
        )
      )
        throw Error();
  } catch {
    throw new JobError(
      "An imported row is linked to another record. Unlink it before undoing this import.",
      409,
    );
  }
  await ctx.save(data, [
    ctx.db.prepare("DELETE FROM budget_import_batches WHERE job=?").bind(job),
    ctx.db
      .prepare(
        "UPDATE budget_jobs SET status='cancelled',fingerprint=NULL,error='Import undone.' WHERE id=?",
      )
      .bind(job),
  ]);
  return preview;
}
