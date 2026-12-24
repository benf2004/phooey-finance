import { afterEach, expect, it, vi } from "vitest";
import { sqlite } from "./fixtures/hosted";
import type { Env, Maintenance } from "../apps/budget/src/server/access";
import { dispatchDue, runDue } from "../apps/budget/src/server/scheduler";
import { queue } from "../apps/budget/src/worker";

const start = 1800000000;
const clock = (seconds: number) => vi.setSystemTime((start + seconds) * 1000);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(count: number) {
  vi.useFakeTimers();
  clock(0);
  const control = sqlite("apps/account/hosted/migrations");
  const db = control.raw;
  db.exec("BEGIN");
  const add = db.prepare(
    "INSERT INTO budget_households(id,owner,binding,state) VALUES(?,?,?,'active')",
  );
  for (let i = 0; i < count; i++)
    add.run("h" + i, "owner" + i, "BUDGET_DB_h" + i);
  db.exec("COMMIT");
  const messages: Maintenance[] = [];
  const sendBatch = vi.fn(async (batch: { body: Maintenance }[]) => {
    expect(batch.length).toBeLessThanOrEqual(100);
    messages.push(...batch.map((m) => m.body));
  });
  const env = { CONTROL: control, JOBS: { sendBatch } } as unknown as Env;
  const tick = (offset: number) => {
    clock(offset);
    return dispatchDue(env, start + offset);
  };
  return { env, db, sendBatch, messages, tick };
}

it("dispatches 5,000 simultaneous checks once each in 50 minute ticks with headroom for retries", async () => {
  const { env, db, sendBatch, messages, tick } = setup(5000);
  const visits = new Set<string>();
  const maintain = async (_: Env, id: string) => {
    visits.add(id);
  };
  for (let minute = 0; minute < 60; minute++) {
    await tick(minute * 60);
    await Promise.all(
      messages.splice(0).map((job) => runDue(env, job, maintain)),
    );
  }
  expect(visits.size).toBe(5000);
  expect(sendBatch).toHaveBeenCalledTimes(50);
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM budget_households WHERE schedule_token IS NOT NULL",
      )
      .get(),
  ).toEqual({ n: 0 });
  await tick(3600);
  expect(messages).toHaveLength(100);
  db.close();
});

it("reclaims a lost send and ignores stale, duplicate, expired and reassigned messages", async () => {
  const { env, db, sendBatch, messages, tick } = setup(2);
  sendBatch.mockImplementationOnce(async (batch) => {
    messages.push(...batch.map((m) => m.body));
    throw Error("offline");
  });
  await expect(tick(0)).rejects.toThrow("offline");
  const stale = messages.splice(0);
  await tick(1199);
  expect(messages).toHaveLength(0);
  const maintain = vi.fn(async () => {});
  clock(1200);
  await runDue(env, stale[0], maintain);
  await Promise.all([tick(1200), tick(1200)]);
  expect(messages).toHaveLength(2);
  await runDue(env, stale[0], maintain);
  db.prepare("UPDATE budget_households SET owner='replacement' WHERE id=?").run(
    messages[1].householdId,
  );
  await runDue(env, messages[1], maintain);
  expect(maintain).not.toHaveBeenCalled();
  await Promise.all([
    runDue(env, messages[0], maintain),
    runDue(env, messages[0], maintain),
  ]);
  expect(maintain).toHaveBeenCalledTimes(1);
  db.close();
});

it("keeps retries independent, skips retired households and fences a late completion", async () => {
  const { env, db, messages, tick } = setup(3);
  await tick(0);
  const [lost, failed, retired] = messages.splice(0);
  db.prepare("UPDATE budget_households SET state='retired' WHERE id=?").run(
    retired.householdId,
  );
  const maintain = vi.fn(async () => {});
  await runDue(env, retired, maintain);
  expect(maintain).not.toHaveBeenCalled();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await runDue(env, failed, async () => {
    throw Error("synthetic failure");
  });
  await runDue(env, lost, async () => {
    await tick(600);
    expect(messages.map((m) => m.householdId)).toEqual([failed.householdId]);
    await tick(1200);
  });
  expect(messages[1].householdId).toBe(lost.householdId);
  await runDue(env, messages[1], maintain);
  expect(maintain).toHaveBeenCalledTimes(1);
  db.close();
});

it("rechecks entitlement at consumption before even opening the household database", async () => {
  const { env, db, messages, tick } = setup(1);
  db.exec(
    "INSERT INTO customers(id,email,subject,paid_until) VALUES('owner0','owner0@example.test','owner0',unixepoch()+3600); INSERT INTO workspaces VALUES('h0','@h0','owner0')",
  );
  await tick(0);
  db.exec("UPDATE customers SET paid_until=0 WHERE id='owner0'");
  const accessed = vi.fn();
  Object.defineProperty(env, "BUDGET_DB_h0", { get: accessed });
  const ack = vi.fn();
  await queue(
    {
      messages: [{ body: messages[0], ack }],
    } as unknown as MessageBatch<Maintenance>,
    env,
  );
  expect(accessed).not.toHaveBeenCalled();
  expect(ack).toHaveBeenCalledOnce();
  expect(db.prepare("SELECT next_sync FROM budget_households").get()).toEqual({
    next_sync: start + 3600,
  });
  db.close();
});
