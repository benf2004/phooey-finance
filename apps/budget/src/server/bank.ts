import { autoMatchTransfers } from "../transfers";
import { matchScheduled } from "../planned-postings";
import { currencyDigits, parseCurrency, supportedCurrency } from "../currency";
import { bankCurrency } from "../statement-money";
import { z } from "zod";
import {
  bridgeURL,
  readLimited,
  requestAccounts,
} from "../../../../packages/bank/simplefin";
import { addDays, dateInZone } from "../engine-calendar";
import type { Data, Transaction } from "../model";
import { statementPayee } from "./categorization";
import { day, key, annotate } from "./ledger";
import {
  type JobContext,
  type Job,
  check,
  JobError,
  now,
  limit,
  guard,
  permitted,
  resumeJob,
  transferScanReady,
  stage,
  stageRows,
} from "./jobs-common";

type Choice = {
  id: string;
  name: string;
  currency: string;
  institution: string;
};
type Connection = {
  actor: string;
  generation: string;
  secret: string;
  options: string;
  selected: string;
  mappings: string;
  first_day: string | null;
  status: string;
  error: string | null;
  last_success: number | null;
  last_try: number | null;
  sync_hours: string;
  last_active: number;
};
const providerID = z.string().min(1).max(512);
const choice = z.object({
  id: providerID,
  name: z.string().max(500),
  currency: z.string().max(64),
  org: z.object({ name: z.string().optional() }).optional(),
  conn_id: z.string().optional(),
});
const envelope = z.object({
  accounts: z.array(z.unknown()),
  connections: z
    .array(z.object({ conn_id: z.string(), org_name: z.string().optional() }))
    .optional(),
  errors: z.array(z.unknown()).optional(),
  errlist: z.array(z.unknown()).optional(),
});
const providerTime = z.number().int().min(0).max(253402300799);
const money = z
  .string()
  .max(64)
  .regex(/^-?\d+(\.\d+)?$/);
const bankAccount = choice
  .extend({
    currency: z.string().regex(/^[A-Z]{3}$/),
    balance: money,
    "balance-date": providerTime,
    transactions: z
      .array(
        z.object({
          id: providerID,
          posted: providerTime,
          amount: money,
          description: z.string().max(500),
          payee: z.string().trim().max(500).nullish().catch(undefined),
          memo: z.string().trim().max(500).nullish().catch(undefined),
          pending: z.boolean().optional(),
          transacted_at: providerTime.optional(),
        }),
      )
      .default([]),
  })
  .transform((a) => ({
    ...a,
    balance: parseCurrency(a.balance, a.currency),
    transactions: a.transactions.map((t) => ({
      ...t,
      amount: parseCurrency(t.amount, a.currency),
    })),
  }));
type ProviderAccount = z.infer<typeof bankAccount>;
type SyncPayload = {
  start: string;
  through?: string;
  includePending?: boolean;
  cursor: number;
  end: number;
  windowSeconds?: number;
  completedBatches?: number;
  offset?: number;
  warning?: boolean;
  stageId?: string;
};

const daySeconds = 86400;
// Stay below Bridge's 45-day warning. A staged pre-upgrade window must
// still advance by its original width, even when resumed after deployment.
const windowSeconds = 44 * daySeconds;
function batchWidth(payload: SyncPayload) {
  return (
    payload.windowSeconds ?? (payload.stageId ? 45 * daySeconds : windowSeconds)
  );
}

export function syncProgress(payload: SyncPayload) {
  const completedBatches = payload.completedBatches ?? 0;
  return {
    completedBatches,
    totalBatches:
      completedBatches +
      Math.ceil((payload.end - payload.cursor) / batchWidth(payload)),
  };
}

export async function connection(ctx: JobContext) {
  return ctx.db
    .prepare("SELECT * FROM budget_connection WHERE singleton=1")
    .first<Connection>();
}
export async function bankStatus(ctx: JobContext) {
  const c = await connection(ctx);
  if (!c)
    return {
      connected: false,
      status: "disconnected",
    };
  return {
    connected: true,
    status: c.status,
    lastSuccess: c.last_success
      ? new Date(c.last_success * 1000).toISOString()
      : undefined,
    error: c.error ?? undefined,
    ...(ctx.role === "owner"
      ? {
          generation: c.generation,
          firstDay: c.first_day ?? undefined,
          syncHoursUtc: JSON.parse(c.sync_hours) as number[],
          mappings: JSON.parse(c.mappings) as Record<string, string>,
          accounts: JSON.parse(c.options) as Choice[],
          selected: JSON.parse(c.selected) as string[],
        }
      : {}),
  };
}

const utf8 = new TextEncoder();
async function credentials(ctx: JobContext) {
  check(
    ctx.secret?.length >= 32,
    "Configure the Budget encryption key before connecting a bank.",
    503,
  );
  const raw = await crypto.subtle.digest(
    "SHA-256",
    utf8.encode("budget/simplefin/v1/" + ctx.secret),
  );
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return { key, additionalData: utf8.encode(ctx.householdId) };
}
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const bytes = (s: string) => Uint8Array.from(atob(s), (v) => v.charCodeAt(0));
async function seal(ctx: JobContext, value: string) {
  const { key, additionalData } = await credentials(ctx);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    utf8.encode(value),
  );
  return base64(iv) + "." + base64(new Uint8Array(ciphertext));
}
async function claim(ctx: JobContext, token: string) {
  await credentials(ctx);
  let claimURL;
  try {
    claimURL = bridgeURL(atob(token.trim()));
  } catch {
    /* Invalid base64. */
  }
  check(
    claimURL &&
      !claimURL.username &&
      !claimURL.password &&
      claimURL.pathname.startsWith("/simplefin/claim/"),
    "Enter a valid SimpleFIN Bridge setup token.",
  );
  try {
    const res = await fetch(claimURL, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const value = res.ok ? (await readLimited(res, 5000))?.trim() : null;
    const url = value && bridgeURL(value);
    check(
      value && url && url.username && url.password,
      "Invalid provider response",
    );
    return await seal(ctx, value);
  } catch {
    throw new JobError(
      "Could not claim this setup token. Revoke it in SimpleFIN and try a new one.",
    );
  }
}
const throttled = "SimpleFIN is limiting requests.";
async function deferBridge(ctx: JobContext, retryAfter: string | null) {
  const time = now();
  const requested =
    retryAfter && /^\d+$/.test(retryAfter)
      ? time + Number(retryAfter)
      : Math.ceil(Date.parse(retryAfter ?? "") / 1000);
  const until =
    Number.isSafeInteger(requested) &&
    requested > time &&
    requested <= 253402300799
      ? Math.max(time + 60, requested)
      : time + 3600;
  // Also protect discovery and replacement jobs during a provider cooldown.
  await ctx.db
    .prepare(
      `INSERT INTO budget_limits(name,attempts,expires)
    VALUES('simplefin-cooldown',0,?) ON CONFLICT(name) DO UPDATE SET
    expires=max(expires,excluded.expires)`,
    )
    .bind(until)
    .run();
  throw new JobError(throttled, 429, until);
}

async function fetchBank(
  ctx: JobContext,
  c: Connection,
  params: URLSearchParams,
) {
  const cooldown = await ctx.db
    .prepare(
      "SELECT expires FROM budget_limits WHERE name='simplefin-cooldown' AND expires>unixepoch()",
    )
    .first<{ expires: number }>();
  if (cooldown) throw new JobError(throttled, 429, cooldown.expires);
  await limit(ctx, "simplefin", 20, daySeconds);
  try {
    const { key, additionalData } = await credentials(ctx);
    const [iv, cipher] = c.secret.split(".");
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(iv), additionalData },
      key,
      bytes(cipher),
    );
    const response = await requestAccounts(
      new TextDecoder().decode(raw),
      params,
    );
    if (response.status === 429)
      await deferBridge(ctx, response.headers.get("Retry-After"));
    check(response.status !== 413, "The SimpleFIN response is too large.", 413);
    check(
      response.status !== 403,
      "Connection revoked. Reconnect SimpleFIN.",
      409,
    );
    check(response.status !== 402, "Check your SimpleFIN subscription.", 409);
    check(response.ok, "Bank refresh unavailable. Retry later.", 502);
    const text = await readLimited(response);
    check(text !== null, "The SimpleFIN response is too large.", 413);
    check(text, "The SimpleFIN response was empty. Try again later.", 502);
    const statement = envelope.parse(JSON.parse(text));
    // Bridge can return a quota warning in a successful response. Back off
    // before sending another request, without logging provider text.
    const warnings = [
      ...(statement.errors ?? []),
      ...(statement.errlist ?? []),
    ];
    if (
      warnings.some((warning) => {
        const msg =
          warning && typeof warning === "object" && "msg" in warning
            ? warning.msg
            : warning;
        return (
          typeof msg === "string" &&
          /rate limit|too many requests|request quota/i.test(msg)
        );
      })
    )
      await deferBridge(ctx, response.headers.get("Retry-After"));
    return statement;
  } catch (error) {
    // Neither URLs nor provider errors belong in browser messages or logs.
    if (error instanceof JobError) throw error;
    throw new JobError(
      "SimpleFIN did not return a usable statement. Retry later.",
      502,
    );
  }
}

async function discover(ctx: JobContext, c: Connection) {
  const data = await fetchBank(
    ctx,
    c,
    new URLSearchParams({ version: "2", "balances-only": "1" }),
  );
  check(
    (await ctx.authorize(ctx.actorId)) === "owner",
    "Bank access changed. Reload your household.",
    403,
  );
  const choices: Choice[] = [];
  for (const raw of data.accounts) {
    const parsed = choice.safeParse(raw);
    if (!parsed.success) continue;
    const a = parsed.data;
    choices.push({
      id: a.id,
      name: a.name,
      currency: a.currency,
      institution:
        a.org?.name ??
        data.connections?.find((o) => o.conn_id === a.conn_id)?.org_name ??
        "",
    });
  }
  const error =
    data.errors?.length ||
    data.errlist?.length ||
    choices.length < data.accounts.length
      ? "Some accounts were unavailable. Retry discovery."
      : null;
  const result = await ctx.db
    .prepare(
      "UPDATE budget_connection SET options=?,error=? WHERE generation=?",
    )
    .bind(JSON.stringify(choices), error, c.generation)
    .run();
  check(result.meta.changes, "Connection changed. Refresh to try again.", 409);
}

// One request per window for the whole household. The hourly scheduler
// uses UTC slots, while a returning owner can catch up after 12 hours.
export async function autoSync(
  ctx: JobContext,
  trigger: "scheduled" | "visit",
) {
  if (trigger === "visit" && ctx.role !== "owner") return;
  const time = now();
  const c =
    trigger === "visit"
      ? await ctx.db
          .prepare(
            `UPDATE budget_connection SET last_active=?
             WHERE singleton=1 AND actor=? AND (last_active<=?-3600
               OR (last_try<=?-43200 AND status IN ('connected','attention'))) RETURNING *`,
          )
          .bind(time, ctx.actorId, time, time)
          .first<Connection>()
      : await connection(ctx);
  if (!c?.first_day || !JSON.parse(c.selected).length || c.status === "syncing")
    return;
  if (trigger === "scheduled") {
    const hour = new Date(time * 1000).getUTCHours();
    const hours: number[] = JSON.parse(c.sync_hours);
    if (
      time - c.last_active > 7 * daySeconds ||
      !hours.includes(hour) ||
      (c.last_try ?? 0) >= time - (time % 3600)
    )
      return;
  } else if (time - (c.last_try ?? 0) < 12 * 3600) return;
  if ((await ctx.authorize(c.actor)) === "owner")
    await syncJob(ctx, c, { automatic: true });
}

// Locate a calendar boundary in the household zone, including short or
// long days and zones where daylight saving changes at midnight.
function dayBoundary(day: string, zone: string) {
  const utc = Date.parse(day) / 1000;
  let low = utc - daySeconds;
  let high = utc + daySeconds;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (dateInZone(zone, new Date(mid * 1000)) < day) low = mid + 1;
    else high = mid;
  }
  return low;
}

function syncDates(start: string, through: string | undefined, zone: string) {
  const today = dateInZone(zone);
  check(
    start >= "1970-01-03" && start <= today,
    "Choose a valid start date through today.",
  );
  if (!through) return { start };
  check(
    through >= start && through <= today,
    "Choose an end date from the start date through today.",
  );
  const cursor = dayBoundary(start, zone);
  const end = Math.min(now() + 1, dayBoundary(addDays(through, 1), zone));
  check(cursor < end, "Choose a valid date range.");
  return { start, through, cursor, end, includePending: through === today };
}

async function syncJob(
  ctx: JobContext,
  c: Connection,
  options: Partial<ReturnType<typeof syncDates>> & { automatic?: boolean } = {},
) {
  const {
    start,
    through,
    cursor,
    end = now() + 1,
    automatic = false,
    includePending,
  } = options;
  check(
    c.first_day && JSON.parse(c.selected).length,
    "Select at least one bank account first",
  );
  // Before automatic deferral, hitting the local cap failed a sync even
  // though it still had a valid checkpoint. Keep it on the next refresh.
  if (
    start === undefined &&
    c.error === "Too many refreshes. Try again later."
  ) {
    const prior = await ctx.db
      .prepare(
        `SELECT id FROM budget_jobs WHERE generation=? AND kind='sync' AND status='failed'
       AND error=? ORDER BY updated DESC,rowid DESC LIMIT 1`,
      )
      .bind(c.generation, c.error)
      .first<{ id: string }>();
    if (prior && (await resumeJob(ctx, prior.id))) return { jobId: prior.id };
  }
  const initial = start ?? c.first_day;
  const first = Math.floor(Date.parse(initial) / 1000);
  check(first < end + 86400 && first > 0, "Choose a valid start date");
  const payload: SyncPayload = {
    start: initial,
    through,
    includePending,
    windowSeconds,
    // Include the previous UTC day to cover the household's local midnight.
    cursor:
      cursor ??
      Math.max(
        first - 86400,
        start || !c.last_success ? 0 : c.last_success - 5 * 86400,
      ),
    end,
  };
  const id = crypto.randomUUID();
  // Retire failed snapshots atomically when a new refresh starts. Resuming an
  // older staged statement could otherwise undo a newer posted amount.
  const [insert] = await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT OR IGNORE INTO budget_jobs(id,kind,actor,generation,payload)
      SELECT ?,'sync',actor,generation,? FROM budget_connection WHERE generation=?
        AND (?=0 OR (last_try IS ? AND sync_hours=?))`,
      )
      .bind(
        id,
        JSON.stringify(payload),
        c.generation,
        Number(automatic),
        c.last_try,
        c.sync_hours,
      ),
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',error='Replaced by a newer refresh.'
      WHERE generation=? AND status IN ('paused','failed') AND EXISTS(SELECT 1 FROM budget_jobs WHERE id=?)`,
      )
      .bind(c.generation, id),
    ctx.db
      .prepare(
        `UPDATE budget_connection SET last_try=unixepoch(),status='syncing',error=NULL
      WHERE generation=? AND EXISTS(SELECT 1 FROM budget_jobs WHERE id=?)`,
      )
      .bind(c.generation, id),
  ]);
  if (!insert.meta.changes) {
    if (automatic) return;
    const old = await ctx.db
      .prepare(
        "SELECT id FROM budget_jobs WHERE generation=? AND status IN ('queued','running')",
      )
      .bind(c.generation)
      .first<{ id: string }>();
    check(
      !through,
      "A sync is already running. Try again when it finishes.",
      409,
    );
    check(old, "Connection changed. Retry with the current selection.", 409);
    return { jobId: old.id };
  }
  await ctx.enqueue(id);
  return { jobId: id };
}

// Rotate the connection and retire its in-flight jobs atomically. A bank
// response still being uploaded is covered separately by its lease guard.
async function replaceConnection(
  ctx: JobContext,
  generation: string,
  change: D1PreparedStatement,
) {
  check(
    (await ctx.authorize(ctx.actorId)) === "owner",
    "Bank access changed. Reload your household.",
    403,
  );
  const [result, cancelled] = await ctx.db.batch<{
    id: string;
    payload: string;
  }>([
    change,
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',lease=NULL,lease_until=0,error=NULL
      WHERE generation=? AND status IN ('running','paused','queued','failed') AND NOT EXISTS(SELECT 1 FROM budget_connection WHERE generation=budget_jobs.generation) RETURNING id,payload`,
      )
      .bind(generation),
  ]);
  check(result.meta.changes, "Connection changed. Try again.", 409);
  for (const job of cancelled.results) {
    const payload: SyncPayload = JSON.parse(job.payload);
    if (payload.stageId)
      await ctx.files
        .delete(stage(ctx, job.id + "/" + payload.stageId, "sync"))
        .catch(() => {
          /* R2 lifecycle cleanup */
        });
  }
}

async function selectAccounts(ctx: JobContext, c: Connection, raw: unknown) {
  const input = z
    .object({
      generation: z.string(),
      accountIds: z.array(providerID).max(100),
      mapping: z.record(providerID, key.or(z.literal(""))).optional(),
      start: day.optional(),
      end: day.optional(),
    })
    .parse(raw);
  check(
    c.generation === input.generation,
    "Refresh the account list first.",
    409,
  );
  const selected = [...new Set(input.accountIds)];
  const options = JSON.parse(c.options) as Choice[];
  const prior = new Map(
    Object.entries(JSON.parse(c.mappings) as Record<string, string>),
  );
  const mapped = new Map<string, string>();
  const data = await ctx.load();
  const start =
    input.start ??
    c.first_day ??
    new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  check(!input.end || input.start, "Choose a start date.");
  const dates = syncDates(start, input.end, data.settings.timeZone);
  for (const id of selected) {
    const option = options.find((a) => a.id === id);
    check(
      option && bankCurrency(option.currency),
      "Choose an available account with a supported currency.",
    );
    const explicit =
      input.mapping && Object.hasOwn(input.mapping, id)
        ? input.mapping[id]
        : undefined;
    const known = prior.get(id);
    const budgetId = explicit || known;
    if (budgetId) {
      const account = data.accounts.find((a) => a.id === budgetId);
      check(
        (!explicit && !account) ||
          (account?.currency === option.currency &&
            supportedCurrency(account.currency, account.precision)),
        "Choose an account with the same currency.",
      );
    }
    if (data.accounts.some((a) => a.providerId === id && a.id !== budgetId))
      throw new JobError(
        "Link this bank account to the previously imported account to avoid duplicates.",
      );
    mapped.set(id, budgetId || crypto.randomUUID());
  }
  check(
    new Set(mapped.values()).size === selected.length,
    "Choose a different link for each account.",
  );
  // Keep the existing checkpoint for unchanged links. Only an explicit
  // range should replay history instead of refreshing incrementally.
  if (
    selected.length &&
    start === c.first_day &&
    selected.length === prior.size &&
    selected.every((id) => mapped.get(id) === prior.get(id))
  )
    return syncJob(ctx, c, input.end ? dates : {});
  const generation = crypto.randomUUID();
  await replaceConnection(
    ctx,
    c.generation,
    ctx.db
      .prepare(
        `UPDATE budget_connection SET generation=?,selected=?,mappings=?,first_day=?,last_success=NULL,last_try=NULL,last_active=unixepoch(),status=?,error=NULL WHERE generation=?`,
      )
      .bind(
        generation,
        JSON.stringify(selected),
        JSON.stringify(Object.fromEntries(mapped)),
        start,
        selected.length ? "connected" : "paused",
        c.generation,
      ),
  );
  if (selected.length) {
    const next = await connection(ctx);
    check(
      next && next.generation === generation,
      "Connection changed. Try again.",
      409,
    );
    return syncJob(ctx, next, dates);
  }
  return bankStatus(ctx);
}

export async function bankAction(
  ctx: JobContext,
  path: string,
  method: string,
  raw: unknown,
) {
  check(
    [
      "/connection",
      "/connection/discover",
      "/connection/select",
      "/connection/refresh",
      "/connection/schedule",
    ].includes(path),
    "Unknown bank operation.",
    404,
  );
  if (path === "/connection" && method === "GET") return bankStatus(ctx);
  check(ctx.role === "owner", "Only the Owner can manage bank sync.", 403);
  const existing = await connection(ctx);
  if (path === "/connection" && method === "DELETE") {
    if (existing)
      await replaceConnection(
        ctx,
        existing.generation,
        ctx.db
          .prepare("DELETE FROM budget_connection WHERE generation=?")
          .bind(existing.generation),
      );
    return bankStatus(ctx);
  }
  check(method === "POST", "Use POST for this action.", 405);
  if (path === "/connection") {
    check(!existing, "Disconnect the current bank connection first.", 409);
    await limit(ctx, "claim1", 5, 3600);
    const { token } = z
      .object({ token: z.string().min(1).max(8000) })
      .parse(raw);
    const secret = await claim(ctx, token);
    const generation = crypto.randomUUID();
    check(
      (await ctx.authorize(ctx.actorId)) === "owner",
      "Account access changed. Revoke the setup token.",
      403,
    );
    const result = await ctx.db
      .prepare(
        "INSERT OR IGNORE INTO budget_connection(singleton,actor,generation,secret,status) SELECT 1,?,?,?,'selecting' WHERE EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1)",
      )
      .bind(ctx.actorId, generation, secret, ctx.householdId)
      .run();
    check(
      result.meta.changes,
      "Another bank connection was created. Revoke the unused token.",
      409,
    );
    const c = await connection(ctx);
    check(c && c.generation === generation, "Connection changed.", 409);
    await discover(ctx, c);
    return bankStatus(ctx);
  }
  check(existing, "Connect a bank first.");
  if (path === "/connection/schedule") {
    const input = z
      .object({
        generation: z.string(),
        syncHoursUtc: z.array(z.number().int().min(0).max(23)).length(2),
      })
      .parse(raw);
    const result = await ctx.db
      .prepare(
        `UPDATE budget_connection
      SET sync_hours=?,last_active=unixepoch() WHERE generation=? AND actor=?`,
      )
      .bind(JSON.stringify(input.syncHoursUtc), input.generation, ctx.actorId)
      .run();
    check(
      result.meta.changes,
      "Connection changed. Refresh to try again.",
      409,
    );
    return bankStatus(ctx);
  }
  if (path === "/connection/discover") {
    await discover(ctx, existing);
    return bankStatus(ctx);
  }
  if (path === "/connection/select") return selectAccounts(ctx, existing, raw);
  const { start, end } = z
    .object({ start: day.optional(), end: day.optional() })
    .parse(raw);
  check(!end || start, "Choose a start date.");
  const dates = start
    ? syncDates(start, end, (await ctx.load()).settings.timeZone)
    : {};
  await limit(ctx, "manual1", 4, 3600);
  return syncJob(ctx, existing, dates);
}

function importAccounts(
  data: Data,
  accounts: ProviderAccount[],
  map: Map<string, string>,
  local: (seconds: number) => string,
) {
  for (const account of accounts) {
    const accountId = map.get(account.id);
    check(accountId, "The bank selection changed.", 409);
    const date = local(account["balance-date"]);
    const earlier = data.accounts.find((a) => a.id === accountId);
    if (earlier) {
      check(
        earlier.currency === account.currency &&
          supportedCurrency(earlier.currency, earlier.precision),
        "Bank currency changed. Review the linked account.",
        409,
      );
      earlier.providerId = account.id;
      if (date >= earlier.date)
        Object.assign(earlier, { balance: account.balance, date });
    } else
      data.accounts.push({
        id: accountId,
        name: account.name.trim().slice(0, 100) || "Bank account",
        kind: "cash",
        date,
        balance: account.balance,
        currency: account.currency,
        precision: currencyDigits(account.currency),
        providerId: account.id,
      });
    const observation = data.observations.find(
      (o) => o.accountId === accountId && o.date === date,
    );
    if (observation) observation.balance = account.balance;
    else data.observations.push({ accountId, date, balance: account.balance });
  }
}

type Entry = {
  source: "simplefin";
  accountId: string;
  date: string;
  providerId: string;
  amount: number;
  payee: string;
  rawPayee?: string;
  payeeId?: string;
  pending: boolean;
};
function mergeBankRecord(data: Data, item: Entry) {
  const existing = data.transactions.find(
    (t) =>
      t.source === item.source &&
      t.accountId === item.accountId &&
      t.providerId === item.providerId,
  );
  if (existing) {
    if (!existing.pending && item.pending) return;
    if (
      (existing.splits?.length || existing.transferId || existing.refundOf) &&
      existing.amount !== item.amount
    ) {
      // Never silently invalidate a split. Leave the recorded total visible for review.
      existing.review = true;
      return;
    }
    const { payee, payeeId, rawPayee, ...bankFields } = item;
    Object.assign(existing, bankFields);
    if (
      !existing.edited &&
      existing.type !== "transfer" &&
      !existing.ruleFields?.payee
    ) {
      if (!existing.note || existing.note === existing.rawPayee)
        existing.note = rawPayee;
      Object.assign(existing, { payee, payeeId, rawPayee });
    }
    return;
  }
  const possible = data.transactions.some(
    (t) =>
      t.accountId === item.accountId &&
      t.amount === item.amount &&
      ((t.source !== item.source && t.date === item.date) ||
        (t.pending && t.payee === item.payee)),
  );

  const entry: Transaction = {
    ...item,
    id: crypto.randomUUID(),
    type: item.amount < 0 ? "expense" : "income",
    review: possible || undefined,
  };
  annotate(data, entry);
  entry.note ??= entry.rawPayee;
  data.transactions.push(entry);
}

export async function syncBatch(ctx: JobContext, job: Job) {
  const c = await connection(ctx);
  if (!c || c.generation !== job.generation) {
    await ctx.db
      .prepare(
        "UPDATE budget_jobs SET status='cancelled',lease=NULL WHERE id=? AND lease=?",
      )
      .bind(job.id, job.lease)
      .run();
    return;
  }
  const payload: SyncPayload = JSON.parse(job.payload);
  const end = Math.min(payload.end, payload.cursor + batchWidth(payload));
  const selected = new Set<string>(JSON.parse(c.selected));
  const object = payload.stageId
    ? await ctx.files.get(stage(ctx, job.id + "/" + payload.stageId, "sync"))
    : null;
  if (!object || !payload.stageId) {
    // A staged object may expire during a long pause. Refetch just this
    // window and replay by account + provider ID. Do not count the prefix
    // a second time, and stop after repeated storage failures.
    const expired = !!payload.stageId;
    check(
      !expired || job.attempts < 4,
      "Staged bank data unavailable. Resume when storage is ready.",
      409,
    );
    const processed = job.processed - (payload.offset ?? 0);
    delete payload.offset;
    // Both a smaller retry and a successful upload checkpoint the next
    // queue message under the same lease and account selection.
    async function checkpoint(total: number, attempts: number) {
      if (!(await permitted(ctx, job))) return false;
      await ctx.db.batch([
        ...guard(ctx, job),
        ctx.db
          .prepare(
            `UPDATE budget_jobs SET status='queued',payload=?,total=?,processed=?,
             updated=unixepoch(),lease=NULL,lease_until=0,attempts=?,error=NULL WHERE id=?`,
          )
          .bind(JSON.stringify(payload), total, processed, attempts, job.id),
      ]);
      return true;
    }
    const params = new URLSearchParams({
      version: "2",
      "start-date": String(payload.cursor),
      "end-date": String(end),
    });
    if (end === payload.end && payload.includePending !== false)
      params.set("pending", "1");
    for (const id of selected) params.append("account", id);
    let statement;
    try {
      statement = await fetchBank(ctx, c, params);
    } catch (error) {
      if (!(error instanceof JobError) || error.status !== 413) throw error;
      const span = end - payload.cursor;
      check(
        span > daySeconds,
        "One day of bank data is too large. Select fewer accounts.",
        413,
      );
      // Retry the same start with a smaller span. Keep that width for
      // subsequent windows instead of paying for another oversized response.
      payload.windowSeconds = Math.max(daySeconds, Math.floor(span / 2));
      delete payload.stageId;
      if (await checkpoint(processed, 0)) await ctx.enqueue(job.id, 60);
      return;
    }
    // Filter before staging. Never persist unselected balances, even with a provider that ignores filters.
    const accounts: ProviderAccount[] = [];
    for (const source of statement.accounts) {
      const parsed = choice.safeParse(source);
      if (!parsed.success || !selected.has(parsed.data.id)) continue;
      try {
        const account = bankAccount.parse(source);
        if (payload.through) {
          account.transactions = account.transactions.filter((tx) => {
            const timestamp =
              tx.posted || tx.transacted_at || account["balance-date"];
            return timestamp >= payload.cursor && timestamp < end;
          });
        }
        accounts.push(account);
      } catch {
        payload.warning = true;
      }
    }
    payload.warning ||=
      !!statement.errors?.length ||
      !!statement.errlist?.length ||
      [...selected].some((id) => !accounts.some((a) => a.id === id));
    // A pre-upgrade job may already have a 45-day page on disk. For any
    // newly fetched statement remember the exact width before staging.
    payload.windowSeconds ??= batchWidth(payload);
    payload.stageId = job.lease;
    const path = stage(ctx, job.id + "/" + job.lease, "sync");
    const total =
      processed + accounts.reduce((n, a) => n + a.transactions.length, 0);
    const saved = await stageRows(ctx, path, accounts, () =>
      checkpoint(total, expired ? job.attempts : 0),
    );
    if (!saved) return;
    await ctx.enqueue(job.id);
    return;
  }
  const path = stage(ctx, job.id + "/" + payload.stageId, "sync");
  const accounts = (await object.json<ProviderAccount[]>()).filter((a) =>
    selected.has(a.id),
  );
  const map = new Map(
    Object.entries(JSON.parse(c.mappings) as Record<string, string>),
  );
  const data = await ctx.load();
  const local = (seconds: number) =>
    dateInZone(data.settings.timeZone, new Date(seconds * 1000));
  const offset = payload.offset ?? 0;
  if (!offset) importAccounts(data, accounts, map, local);
  // Only allocate wrappers for the 100 rows being applied, even when a
  // large statement spans many pages and the page crosses accounts.
  let count = 0;
  const batch = accounts.flatMap((a) => {
    const start = count;
    count += a.transactions.length;
    if (count <= offset || start >= offset + 100) return [];
    return a.transactions
      .slice(Math.max(0, offset - start), offset + 100 - start)
      .map((tx) => ({ a, tx }));
  });
  const limit = offset + batch.length;
  const keys = batch.map(({ a, tx }) => [map.get(a.id), tx.id]);
  const skips = await ctx.db
    .prepare(
      `SELECT CAST(i.key AS INTEGER) AS ordinal FROM json_each(?) AS i
    JOIN budget_bank_skips AS s ON s.account=i.value->>0 AND s.provider=i.value->>1`,
    )
    .bind(JSON.stringify(keys))
    .all<{ ordinal: number }>();
  const skip = new Set(skips.results.map((r) => r.ordinal));
  for (const [index, { a, tx }] of batch.entries()) {
    if (skip.has(index)) continue;
    const accountId = map.get(a.id);
    check(accountId, "Bank account mapping unavailable.", 409);
    const date = local(tx.posted || tx.transacted_at || a["balance-date"]);
    if (date < payload.start || (payload.through && date > payload.through))
      continue;
    const description =
      tx.description.trim() || tx.memo || tx.payee || a.name || "Bank purchase";
    mergeBankRecord(data, {
      accountId,
      date,
      source: "simplefin",
      providerId: tx.id,
      amount: tx.amount,
      ...statementPayee(data, tx.payee || description, description),
      pending: tx.pending === true || !tx.posted,
    });
  }
  matchScheduled(data);
  const windowDone = limit === count,
    done = windowDone && end === payload.end;
  if (windowDone) {
    payload.cursor = end;
    payload.windowSeconds = Math.min(batchWidth(payload), windowSeconds);
    payload.completedBatches = (payload.completedBatches ?? 0) + 1;
    delete payload.stageId;
    delete payload.offset;
  } else payload.offset = limit;
  const error =
    done && payload.warning
      ? "Some bank history could not be refreshed. Retry the feed."
      : null;
  const extra = [
    ...guard(ctx, job),
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET processed=processed+?,payload=?,status=?,error=?,updated=unixepoch(),
      lease=NULL,lease_until=0,attempts=0 WHERE id=?`,
      )
      .bind(
        limit - offset,
        JSON.stringify(payload),
        done ? "complete" : "queued",
        error,
        job.id,
      ),
  ];
  if (done)
    extra.push(
      ctx.db
        .prepare(
          `UPDATE budget_connection SET status=?,error=?,
    last_success=CASE WHEN ? IS NULL AND (? IS NULL OR last_success IS NULL) THEN ? ELSE last_success END WHERE generation=?`,
        )
        .bind(
          error ? "attention" : "connected",
          error,
          error,
          payload.through ?? null,
          payload.end,
          c.generation,
        ),
    );
  if (!(await permitted(ctx, job))) return;
  if (done && !error && (await transferScanReady(ctx.db, job.id))) {
    const included = new Set(map.values());
    const changed = data.transactions.filter(
      (t) =>
        t.source === "simplefin" &&
        included.has(t.accountId) &&
        t.date >= payload.start &&
        (!payload.through || t.date <= payload.through),
    );
    autoMatchTransfers(data, new Set(changed.map((t) => t.id)));
  }
  await ctx.save(data, extra);
  if (windowDone)
    await ctx.files.delete(path).catch(() => {
      /* R2 lifecycle cleanup */
    });
  if (!done) await ctx.enqueue(job.id, windowDone ? 60 : 0);
  return done && !error ? data : undefined;
}
