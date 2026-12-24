import type { Env, Maintenance } from "./access";
import { now } from "./helpers";

// One Queue batch per minute. D1 serializes the ordered selection and claim.
// Lost sends become due again without relying on an acknowledgement from Queues.
const leaseSeconds = 20 * 60;
export async function dispatchDue(env: Env, time: number) {
  if (!env.CONTROL) throw Error("Hosted scheduler requires CONTROL");
  const { results } = await env.CONTROL.prepare(
    `UPDATE budget_households SET schedule_token=lower(hex(randomblob(16))),next_sync=?
     WHERE id IN (SELECT id FROM budget_households
       WHERE state='active' AND next_sync<=? ORDER BY next_sync,id LIMIT 100)
     RETURNING id,schedule_token`,
  )
    .bind(time + leaseSeconds, time)
    .all<{ id: string; schedule_token: string }>();
  if (!results.length) return;
  await env.JOBS.sendBatch(
    results.map(({ id, schedule_token }) => ({
      body: {
        kind: "maintenance" as const,
        householdId: id,
        token: schedule_token,
      },
    })),
  );
}

// Consume the token once, before accessing any household data. A delayed or
// duplicate message must never supersede a newer dispatch or an owner change.
export async function runDue(
  env: Env,
  job: Maintenance,
  maintain: (env: Env, id: string) => Promise<void>,
) {
  if (!env.CONTROL) throw Error("Hosted scheduler requires CONTROL");
  const time = now();
  const running = crypto.randomUUID();
  const claim = await env.CONTROL.prepare(
    `UPDATE budget_households SET schedule_token=?,next_sync=?
     WHERE id=? AND state='active' AND schedule_token=? AND next_sync>?
     RETURNING id`,
  )
    .bind(running, time + leaseSeconds, job.householdId, job.token, time)
    .first();
  if (!claim) return;
  // Round to the execution minute so ordinary queue latency doesn't cost
  // an extra minute on every hourly check.
  let next = Math.floor(time / 60) * 60 + 3600;
  try {
    await maintain(env, job.householdId);
  } catch {
    console.error("budget.schedule.failed");
    next = now() + 600;
  }
  await env.CONTROL.prepare(
    `UPDATE budget_households SET schedule_token=NULL,next_sync=?
     WHERE id=? AND state='active' AND schedule_token=?`,
  )
    .bind(next, job.householdId, running)
    .run();
}
