import type { TransferProgress } from "../shared/transfers";
import type { AppEnv } from "./auth";
import { Ledger } from "./ledger";
import { AppError, now } from "./util";

export const transferMessage = "transfer-scan";

export async function transferProgress(
  db: D1Database,
): Promise<TransferProgress> {
  const row = await db
    .prepare(
      `SELECT version,(SELECT COUNT(*) FROM transfer_queue) remaining,
    EXISTS(SELECT 1 FROM transfer_imports) waiting FROM transfer_scan WHERE id=1`,
    )
    .first<{ version: number; remaining: number; waiting: number }>();
  if (!row) throw new Error("Missing transfer scan state");
  return { ...row, waiting: !!row.waiting };
}

// Limit both the number of entries inspected and the number of guarded ledger
// writes per invocation. Only the starting rows are paged. Each lookup checks
// the entire ledger, including the other side of an import or year boundary.
const batchSize = 200;
const linkLimit = 4;

async function matchBatch(db: D1Database) {
  const { results: batch } = await db
    .prepare(
      "SELECT transaction_id,revision FROM transfer_queue ORDER BY rowid LIMIT ?",
    )
    .bind(batchSize)
    .all<{ transaction_id: string; revision: number }>();
  if (!batch.length) return;
  // Read the import flag and the candidate set in the same snapshot. A batch
  // starting after lease acquisition must not turn "waiting" into "no matches".
  type Pair = {
    source_id: string;
    other_id: string;
    source_revision: number;
    other_revision: number;
  };
  const [imports, matches] = await db.batch<Pair>([
    db.prepare("SELECT 1 FROM transfer_imports"),
    db
      .prepare(
        `SELECT p.source_id,p.other_id,p.source_revision,p.other_revision
      FROM json_each(?) q CROSS JOIN automatic_transfer_options p
      WHERE p.source_id=q.value LIMIT ?`,
      )
      .bind(JSON.stringify(batch.map((t) => t.transaction_id)), linkLimit),
  ]);
  if (imports.results.length) return;
  const pairs = matches.results;
  const ledger = new Ledger(db, "transfer-matcher");
  const linked = new Set<string>();
  for (const pair of pairs) {
    if (linked.has(pair.source_id)) continue;
    try {
      await ledger.linkTransfer(
        pair.source_id,
        pair.other_id,
        [pair.source_revision, pair.other_revision],
        true,
      );
      linked.add(pair.other_id);
    } catch (error) {
      // The guard detects a changed transaction, new rival, dismissal, or import.
      // Leave the checkpoint in place so the next pass checks the new state.
      if (error instanceof AppError && [400, 404, 409].includes(error.status))
        return;
      throw error;
    }
  }
  // A successful link removes its two queue entries via the transfer trigger.
  // If the query was capped, look at the remaining candidates on the next pass.
  if (pairs.length === linkLimit) return;
  await db
    .prepare(
      `
    DELETE FROM transfer_queue WHERE (transaction_id,revision) IN
      (SELECT json_extract(value,'$.transaction_id'),json_extract(value,'$.revision') FROM json_each(?))
      AND NOT EXISTS(SELECT 1 FROM transfer_imports)`,
    )
    .bind(JSON.stringify(batch))
    .run();
}

export async function runTransferScan(env: AppEnv) {
  const db = env.DB;
  const lease = now() + 90;
  const acquired = await db
    .prepare(
      `
    UPDATE transfer_scan SET lease_until=? WHERE id=1 AND lease_until<=?
      AND EXISTS(SELECT 1 FROM transfer_queue) AND NOT EXISTS(SELECT 1 FROM transfer_imports)
    RETURNING id`,
    )
    .bind(lease, now())
    .first();
  if (!acquired) return;
  try {
    await matchBatch(db);
  } finally {
    await db
      .prepare(
        "UPDATE transfer_scan SET lease_until=0 WHERE id=1 AND lease_until=?",
      )
      .bind(lease)
      .run();
  }
  const pending = await db
    .prepare(
      `
    SELECT 1 FROM transfer_queue WHERE NOT EXISTS(SELECT 1 FROM transfer_imports) LIMIT 1`,
    )
    .first();
  if (pending) await env.JOBS.send({ jobId: transferMessage });
}

// The ledger write is already committed. A queue outage must never fail a
// transaction, CSV import or bank sync. Recovery can read the same durable work.
export async function checkTransfers(env: AppEnv) {
  try {
    await runTransferScan(env);
  } catch (error) {
    console.error(
      "Transfer scan interrupted",
      error instanceof Error ? error.name : "unknown",
    );
    try {
      await env.JOBS.send({ jobId: transferMessage }, { delaySeconds: 30 });
    } catch {
      /* Scheduled recovery or the next workspace visit will retry. */
    }
  }
}
