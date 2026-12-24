import { z } from "zod";
import { type Env, accessList, registry } from "./access";
import type { JobContext } from "./jobs-common";
import { body, check, hash } from "./helpers";
import { reminders, topics, type Topic, type Reminder } from "../reminders";
import { dateInZone } from "../engine-calendar";
import type { Data } from "../model";
export function enabled(env: Env) {
  return !!(
    env.CONTROL &&
    env.BUDGET_ORIGIN &&
    env.RESEND_API_KEY &&
    env.RESEND_SENDER_ADDRESS
  );
}
export async function deliver(
  env: Env,
  to: string,
  key: string,
  subject: string,
  text: string,
) {
  if (!enabled(env)) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: "Bearer " + env.RESEND_API_KEY,
      "Content-Type": "application/json",
      "Idempotency-Key": await hash(key),
    },
    body: JSON.stringify({
      from: env.RESEND_SENDER_ADDRESS,
      to: [to],
      subject,
      text,
    }),
  });
  return response.ok;
}
export async function note(db: D1Database, topic: Topic) {
  await db
    .prepare("INSERT INTO budget_events(id,topic) VALUES(?,?)")
    .bind(crypto.randomUUID(), topic)
    .run();
}
async function events(ctx: JobContext, after = 0) {
  const list = await ctx.db
    .prepare(
      "SELECT id,topic,created FROM budget_events WHERE created>=? AND created>unixepoch()-604800 ORDER BY created DESC LIMIT 30",
    )
    .bind(after)
    .all<{ id: string; topic: Topic; created: number }>();
  return list.results.map((e) => ({
    id: e.id,
    topic: e.topic,
    text:
      topics[e.topic] +
      " · " +
      new Date(e.created * 1000).toISOString().slice(0, 10),
  }));
}
export async function preferences(req: Request, env: Env, ctx: JobContext) {
  const db = ctx.db;
  if (req.method === "POST") {
    const list = z
      .array(z.enum(["bills", "tags", "prices", "invitations", "household"]))
      .max(5)
      .parse((await body(req)).topics);
    check(
      enabled(env) || !list.length,
      400,
      "The host has not configured email delivery.",
    );
    if (list.length)
      await db
        .prepare(
          "INSERT INTO budget_notifications(person,topics) VALUES(?,?) ON CONFLICT(person) DO UPDATE SET topics=excluded.topics,enabled_at=unixepoch()",
        )
        .bind(ctx.actorId, JSON.stringify(list))
        .run();
    else
      await db
        .prepare("DELETE FROM budget_notifications WHERE person=?")
        .bind(ctx.actorId)
        .run();
  } else check(req.method === "GET", 405, "Unsupported request.");
  const selected = await db
    .prepare("SELECT topics FROM budget_notifications WHERE person=?")
    .bind(ctx.actorId)
    .first<string>("topics");
  return Response.json({
    available: enabled(env),
    topics: JSON.parse(selected ?? "[]"),
    events: await events(ctx),
  });
}
export async function dispatch(env: Env, ctx: JobContext, data: Data) {
  if (!enabled(env)) return;
  const db = ctx.db;
  await db.batch([
    db.prepare("DELETE FROM budget_events WHERE created<unixepoch()-604800"),
    db.prepare("DELETE FROM budget_deliveries WHERE sent<unixepoch()-31536000"),
  ]);
  const users = await db
    .prepare("SELECT person,topics,enabled_at FROM budget_notifications")
    .all<{ person: string; topics: string; enabled_at: number }>();
  if (!users.results.length) return;
  const list = reminders(data, dateInZone(data.settings.timeZone));
  for (const user of users.results) {
    const { person } = user;
    const wanted: Topic[] = JSON.parse(user.topics);
    const items: Reminder[] = [
      ...list,
      ...(await events(ctx, user.enabled_at)),
    ].filter((x) => wanted.includes(x.topic));
    if (!items.length) continue;
    const sent = new Set(
      (
        await db
          .prepare("SELECT event FROM budget_deliveries WHERE person=?")
          .bind(person)
          .all<{ event: string }>()
      ).results.map((r) => r.event),
    );
    const pending = items
      .filter((i) => !sent.has(i.id))
      .map((i) => i.id)
      .sort();
    if (!pending.length) continue;
    const addr = await registry(env)
      .prepare("SELECT email FROM hosted_accounts WHERE id=?")
      .bind(person)
      .first<string>("email");
    if (!addr || !(await accessList(env, person, ctx.householdId)).length) {
      await db
        .prepare("DELETE FROM budget_notifications WHERE person=?")
        .bind(person)
        .run();
      continue;
    }
    if (
      await deliver(
        env,
        addr,
        JSON.stringify([ctx.householdId, person, pending]),
        "phooey! budget reminders",
        "You have " +
          pending.length +
          " new reminders. Open Budget to review them. " +
          env.BUDGET_ORIGIN +
          "/#notifications",
      )
    ) {
      await db
        .prepare(
          "INSERT OR IGNORE INTO budget_deliveries(person,event) SELECT ?,value FROM json_each(?)",
        )
        .bind(person, JSON.stringify(pending))
        .run();
    }
  }
}
