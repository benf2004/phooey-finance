import { dateInZone } from "../engine-calendar";
import { runFunding } from "../envelopes";
import { budgetConflicts } from "../named";
import type { Data } from "../model";
import { check } from "./helpers";
import type { JobContext } from "./jobs-common";

// Imports commit by page. A new job can start without changing the ledger
// revision, so repeat this predicate inside the same D1 batch as the allocation.
const ready = `
  NOT EXISTS (
    SELECT 1 FROM budget_jobs WHERE status IN ('queued','running')
       OR (status IN ('paused','failed') AND processed>0)
  ) AND NOT EXISTS (
    SELECT 1 FROM json_each(?) account
    WHERE NOT EXISTS (
      SELECT 1 FROM budget_connection c, json_each(c.mappings) mapping
      WHERE mapping.value=account.value->>0 AND mapping.key=account.value->>1
        AND c.status='connected'
        AND c.last_success >= unixepoch()-86400
    )
  )`;

function bankAccounts(data: Data) {
  const selected = new Set(data.funding?.[0]?.accounts);
  return JSON.stringify(
    data.accounts
      // Card transactions can consume an envelope before its cash settles.
      .filter(
        (a) =>
          a.providerId &&
          (selected.has(a.id) ||
            (a.kind === "credit" &&
              !a.archived &&
              !a.excluded &&
              a.currency === data.settings.currency)),
      )
      .map((a) => [a.id, a.providerId]),
  );
}

export async function fundingGuard(db: D1Database, data: Data) {
  const accounts = bankAccounts(data);
  const state = await db
    .prepare("SELECT (" + ready + ") AS ready")
    .bind(accounts)
    .first<{ ready: number }>();
  if (!state?.ready) return null;
  const id = crypto.randomUUID();
  return [
    db
      .prepare(
        "INSERT INTO budget_job_guards(id,valid) VALUES(?,(" + ready + "))",
      )
      .bind(id, accounts),
    db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(id),
  ];
}

export async function guardContribution(db: D1Database, data: Data) {
  check(
    !budgetConflicts(data).length,
    409,
    "Resolve the budget conversion before funding envelopes.",
  );
  const guard = await fundingGuard(db, data);
  check(
    guard,
    409,
    "Finish importing transactions and refresh linked cash and card accounts before assigning money.",
  );
  return guard;
}

export async function fundScheduled(
  ctx: Pick<JobContext, "db" | "save" | "pauseAutofunding">,
  data: Data,
) {
  if (
    ctx.pauseAutofunding ||
    !data.envelopes?.some((e) => e.schedule && !e.archived) ||
    data.plans?.some((p) => p.type === "trash") ||
    budgetConflicts(data).length
  )
    return;
  const guard = await fundingGuard(ctx.db, data);
  if (!guard || !runFunding(data, dateInZone(data.settings.timeZone))) return;
  await ctx.save(data, guard, "funding");
}
