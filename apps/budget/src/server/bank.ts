import { autoMatchTransfers } from "../transfers";
import { matchScheduled } from "../planned-postings";
import { asset, price } from "../wealth";
import { lunchFlow, LunchFlowError } from "../../../../packages/bank/lunchflow";
import { currencyDigits, parseCurrency, supportedCurrency } from "../currency";
import { bankCurrency, quotedAmount } from "../statement-money";
import { z } from "zod";
import {
  bridgeURL,
  readLimited,
  requestAccounts,
} from "../../../../packages/bank/simplefin";
import { dateInZone } from "../engine-calendar";
import type { Data, Transaction } from "../model";
import { statementPayee } from "./categorization";
import { day, key, annotate } from "./ledger";
import {
  type JobContext,
  type Job,
  check,
  JobError,
  now,
  digest,
  limit,
  guard,
  permitted,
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
  singleton: number;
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
    holdings: z
      .array(
        z.object({
          ref: z.string(),
          name: z.string(),
          symbol: z.string().optional(),
          quantity: z.string(),
          price: money,
          cost: money,
        }),
      )
      .optional(),
    transactions: z
      .array(
        z.object({
          id: providerID,
          posted: providerTime,
          localDay: day.optional(),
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
    holdings: a.holdings?.map((h) => ({
      ...h,
      price: quotedAmount(h.price, a.currency),
      cost: quotedAmount(h.cost, a.currency),
    })),
  }));
type ProviderAccount = z.infer<typeof bankAccount>;
type SyncPayload = {
  start: string;
  cursor: number;
  end: number;
  offset?: number;
  warning?: boolean;
  stageId?: string;
};

export async function connection(ctx: JobContext, slot = 1) {
  return ctx.db
    .prepare("SELECT * FROM budget_connection WHERE singleton=?")
    .bind(slot)
    .first<Connection>();
}
export async function bankStatus(ctx: JobContext, slot = 1) {
  const c = await connection(ctx, slot);
  if (!c)
    return {
      connected: false,
      status: "disconnected",
      platform:
        slot === 2 && ctx.hosted
          ? ctx.lunchFlow
            ? "oauth"
            : "disabled"
          : undefined,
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
          mappings: JSON.parse(c.mappings) as Record<string, string>,
          accounts: JSON.parse(c.options) as Choice[],
          selected: JSON.parse(c.selected) as string[],
        }
      : {}),
  };
}

const utf8 = new TextEncoder();
async function credentials(ctx: JobContext, slot: number) {
  check(
    ctx.secret?.length >= 32,
    "Configure the Budget encryption key before connecting a bank.",
    503,
  );
  const raw = await crypto.subtle.digest(
    "SHA-256",
    utf8.encode(
      (slot === 2 ? "budget/lunchflow/v1/" : "budget/simplefin/v1/") +
        ctx.secret,
    ),
  );
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return { key, additionalData: utf8.encode(ctx.householdId) };
}
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const bytes = (s: string) => Uint8Array.from(atob(s), (v) => v.charCodeAt(0));
async function seal(ctx: JobContext, value: string, slot: number) {
  const { key, additionalData } = await credentials(ctx, slot);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    utf8.encode(value),
  );
  return base64(iv) + "." + base64(new Uint8Array(ciphertext));
}
async function claim(ctx: JobContext, token: string, slot: number) {
  await credentials(ctx, slot);
  if (slot === 2) {
    check(!ctx.hosted, "Use the Lunch Flow authorization screen.", 403);
    check(
      /^[!-~]{8,512}$/.test(token),
      "Enter your Lunch Flow personal API key.",
    );
    return seal(ctx, token, slot);
  }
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
    return await seal(ctx, value, slot);
  } catch {
    throw new JobError(
      "Could not claim this setup token. Revoke it in SimpleFIN and try a new one.",
    );
  }
}
const platform = "https://www.lunchflow.app/api/platform/oauth/";
async function exchange(
  ctx: JobContext,
  grant: { code: string } | { refresh_token: string },
) {
  const app = ctx.lunchFlow;
  check(ctx.hosted && app, "Hosted Lunch Flow is not configured.", 503);
  const data =
    "code" in grant
      ? {
          grant_type: "authorization_code",
          redirect_uri: app.origin + "/auth/lunchflow",
          ...grant,
        }
      : { grant_type: "refresh_token", ...grant };
  try {
    const response = await fetch(platform + "token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        ...data,
        client_id: app.clientId,
        client_secret: app.secret,
      }),
    });
    if (!response.ok) throw Error();
    const text = await readLimited(response, 20000);
    const pair = z
      .object({
        access_token: z.string().min(1),
        refresh_token: z.string().min(1),
        expires_in: z.number().int().positive().default(3600),
      })
      .parse(JSON.parse(text ?? ""));
    return {
      access: pair.access_token,
      refresh: pair.refresh_token,
      expires: now() + pair.expires_in,
    };
  } catch {
    throw new JobError(
      "Lunch Flow authorization failed. Reconnect this provider.",
      409,
    );
  }
}
async function platformKey(ctx: JobContext, c: Connection, raw: string) {
  check(ctx.lunchFlow, "Configure Lunch Flow on the hosted service.", 503);
  const pair = z
    .object({ access: z.string(), refresh: z.string(), expires: z.number() })
    .parse(JSON.parse(raw));
  if (pair.expires > now() + 120) return { bearer: pair.access };
  const lock = "lunchflow-rotate-" + c.generation;
  await limit(ctx, lock, 1, 60);
  try {
    const next = await exchange(ctx, { refresh_token: pair.refresh });
    const result = await ctx.db
      .prepare(
        "UPDATE budget_connection SET secret=? WHERE generation=? AND secret=?",
      )
      .bind(await seal(ctx, JSON.stringify(next), 2), c.generation, c.secret)
      .run();
    check(result.meta.changes, "Connection changed. Refresh again.", 409);
    return { bearer: next.access };
  } finally {
    await ctx.db
      .prepare("DELETE FROM budget_limits WHERE name=?")
      .bind(lock)
      .run();
  }
}
async function fetchBank(
  ctx: JobContext,
  c: Connection,
  params: URLSearchParams,
) {
  await limit(ctx, c.singleton === 2 ? "lunchflow" : "simplefin", 20, 86400);
  try {
    const { key, additionalData } = await credentials(ctx, c.singleton);
    const [iv, cipher] = c.secret.split(".");
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(iv), additionalData },
      key,
      bytes(cipher),
    );
    if (c.singleton === 2) {
      const text = new TextDecoder().decode(raw);
      return envelope.parse(
        await lunchFlow(
          ctx.hosted ? await platformKey(ctx, c, text) : text,
          params,
        ),
      );
    }
    const response = await requestAccounts(
      new TextDecoder().decode(raw),
      params,
    );
    check(
      response.status !== 403,
      "Connection revoked. Reconnect SimpleFIN.",
      409,
    );
    check(response.status !== 402, "Check your SimpleFIN subscription.", 409);
    check(response.ok, "Bank refresh unavailable. Retry later.", 502);
    const text = await readLimited(response);
    check(
      text,
      "The response is too large or empty. Try a shorter history.",
      502,
    );
    return envelope.parse(JSON.parse(text));
  } catch (error) {
    // Neither URLs nor provider errors belong in browser messages or logs.
    if (error instanceof JobError) throw error;
    if (c.singleton === 2) {
      if (error instanceof LunchFlowError && [401, 403].includes(error.status))
        throw new JobError("Check your Lunch Flow API key and reconnect.", 409);
      if (error instanceof LunchFlowError && error.status === 429)
        throw new JobError("Lunch Flow rate limit reached. Try later.", 429);
      throw new JobError(
        "Lunch Flow did not return a usable statement. Retry later.",
        502,
      );
    }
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

export async function syncJob(ctx: JobContext, c: Connection, start?: string) {
  check(
    c.first_day && JSON.parse(c.selected).length,
    "Select at least one bank account first",
  );
  const end = now() + 1;
  const initial = start ?? c.first_day;
  const first = Math.floor(Date.parse(initial) / 1000);
  check(first < end + 86400 && first > 0, "Choose a valid start date");
  const payload: SyncPayload = {
    start: initial,
    // Include the previous UTC day to cover the household's local midnight.
    cursor: Math.max(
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
      SELECT ?,'sync',actor,generation,? FROM budget_connection WHERE generation=?`,
      )
      .bind(id, JSON.stringify(payload), c.generation),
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
    const old = await ctx.db
      .prepare(
        "SELECT id FROM budget_jobs WHERE generation=? AND status IN ('queued','running')",
      )
      .bind(c.generation)
      .first<{ id: string }>();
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
    })
    .parse(raw);
  check(
    c.generation === input.generation,
    "Refresh the account list first.",
    409,
  );
  const slot = c.singleton;
  const selected = [...new Set(input.accountIds)];
  check(
    slot !== 2 || selected.length <= 20,
    "Connect at most 20 Lunch Flow accounts at once.",
  );
  const options = JSON.parse(c.options) as Choice[];
  const prior = new Map(
    Object.entries(JSON.parse(c.mappings) as Record<string, string>),
  );
  const mapped = new Map<string, string>();
  const data = await ctx.load();
  const today = dateInZone(data.settings.timeZone);
  const start =
    input.start ??
    c.first_day ??
    new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  check(
    start <= today && start >= "1970-01-03",
    "Choose a date in the past or today.",
  );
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
  const other = await connection(ctx, slot === 1 ? 2 : 1);
  const activeLinks = new Set(
    Object.values(JSON.parse(other?.mappings ?? "{}")),
  );
  check(
    ![...mapped.values()].some((id) => activeLinks.has(id)),
    "A selected account already syncs through another provider. Unlink it first.",
    409,
  );
  const generation = crypto.randomUUID();
  await replaceConnection(
    ctx,
    c.generation,
    ctx.db
      .prepare(
        `UPDATE budget_connection SET generation=?,selected=?,mappings=?,first_day=?,last_success=NULL,last_try=NULL,status=?,error=NULL WHERE generation=?
          AND NOT EXISTS(SELECT 1 FROM budget_connection other,json_each(other.mappings) old,json_each(?) fresh
          WHERE other.singleton<>? AND old.value=fresh.value)`,
      )
      .bind(
        generation,
        JSON.stringify(selected),
        JSON.stringify(Object.fromEntries(mapped)),
        start,
        selected.length ? "connected" : "paused",
        c.generation,
        JSON.stringify(Object.fromEntries(mapped)),
        slot,
      ),
  );
  if (selected.length) {
    const next = await connection(ctx, slot);
    check(
      next && next.generation === generation,
      "Connection changed. Try again.",
      409,
    );
    return syncJob(ctx, next, start);
  }
  return bankStatus(ctx, slot);
}

export async function bankAction(
  ctx: JobContext,
  path: string,
  method: string,
  raw: unknown,
) {
  const slot = /^\/connection\/lunchflow(?:\/|$)/.test(path) ? 2 : 1;
  if (slot === 2) path = path.replace("/connection/lunchflow", "/connection");
  if (path === "/connection" && method === "GET") return bankStatus(ctx, slot);
  check(ctx.role === "owner", "Only the Owner can manage bank sync.", 403);
  const existing = await connection(ctx, slot);
  if (path === "/connection" && method === "DELETE") {
    if (existing)
      await replaceConnection(
        ctx,
        existing.generation,
        ctx.db
          .prepare("DELETE FROM budget_connection WHERE generation=?")
          .bind(existing.generation),
      );
    return bankStatus(ctx, slot);
  }
  if (path === "/connection/authorize" && slot === 2 && method === "POST") {
    check(!existing, "Disconnect this provider first.", 409);
    check(
      ctx.hosted && ctx.lunchFlow,
      "Hosted Lunch Flow is not configured.",
      503,
    );
    await limit(ctx, "lunchflow-grant", 5, 3600);
    const { native } = z
      .object({ native: z.boolean().optional() })
      .parse(raw ?? {});
    const state =
      ctx.householdId + (native ? ".ios." : ".") + crypto.randomUUID();
    const name = "lunchflow-state-" + ctx.actorId;
    await ctx.db.batch([
      ctx.db
        .prepare("DELETE FROM budget_limits WHERE substr(name,1,?)=?")
        .bind(name.length + 1, name + ":"),
      ctx.db
        .prepare(
          "INSERT INTO budget_limits(name,attempts,expires) VALUES(?,1,unixepoch()+600)",
        )
        .bind(name + ":" + (await digest(state))),
    ]);
    const query = new URLSearchParams({
      client_id: ctx.lunchFlow.clientId,
      redirect_uri: ctx.lunchFlow.origin + "/auth/lunchflow",
      state,
    });
    return { url: platform + "authorize?" + query };
  }
  const oauth = slot === 2 && path === "/connection/accept" && method === "GET";
  check(oauth || method === "POST", "Use POST for this action.", 405);
  if (path === "/connection" || oauth) {
    check(!existing, "Disconnect the current bank connection first.", 409);
    await limit(ctx, "claim" + slot, 5, 3600);
    let secret;
    if (oauth) {
      const { code, state } = z
        .object({
          code: z.string().min(1).max(4000),
          state: z.string().max(200),
        })
        .parse(raw);
      const checkState = await ctx.db
        .prepare(
          "DELETE FROM budget_limits WHERE name=? AND expires>unixepoch()",
        )
        .bind("lunchflow-state-" + ctx.actorId + ":" + (await digest(state)))
        .run();
      check(
        checkState.meta.changes && state.startsWith(ctx.householdId + "."),
        "Expired authorization. Connect Lunch Flow again.",
        403,
      );
      secret = await seal(
        ctx,
        JSON.stringify(await exchange(ctx, { code })),
        2,
      );
    } else {
      const { token } = z
        .object({ token: z.string().min(1).max(8000) })
        .parse(raw);
      secret = await claim(ctx, token, slot);
    }
    const generation = crypto.randomUUID();
    check(
      (await ctx.authorize(ctx.actorId)) === "owner",
      "Account access changed. Revoke the setup token.",
      403,
    );
    const result = await ctx.db
      .prepare(
        "INSERT OR IGNORE INTO budget_connection(singleton,actor,generation,secret,status) SELECT ?,?,?,?,'selecting' WHERE EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1)",
      )
      .bind(slot, ctx.actorId, generation, secret, ctx.householdId)
      .run();
    check(
      result.meta.changes,
      "Another bank connection was created. Revoke the unused token.",
      409,
    );
    const c = await connection(ctx, slot);
    check(c && c.generation === generation, "Connection changed.", 409);
    await discover(ctx, c);
    return bankStatus(ctx, slot);
  }
  check(existing, "Connect a bank first.");
  if (path === "/connection/discover") {
    await discover(ctx, existing);
    return bankStatus(ctx, slot);
  }
  if (path === "/connection/select") return selectAccounts(ctx, existing, raw);
  check(path === "/connection/refresh", "Unknown bank operation.", 404);
  const { start } = z.object({ start: day.optional() }).parse(raw);
  await limit(ctx, "manual" + slot, 4, 3600);
  return syncJob(ctx, existing, start);
}

function importAccounts(
  data: Data,
  accounts: ProviderAccount[],
  map: Map<string, string>,
  local: (seconds: number) => string,
  positions: boolean,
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
    if (positions)
      for (const item of account.holdings ?? []) {
        const providerId = account.id + ":" + item.ref;
        const prior = data.assets?.find(
          (a) => a.accountId === accountId && a.providerId === providerId,
        );
        const holding = asset.safeParse({
          kind: "holding",
          name: item.name,
          currency: account.currency,
          date,
          accountId,
          providerId,
          symbol: item.symbol,
          id: crypto.randomUUID(),
          ...prior,
          units: item.quantity,
          cost: item.cost,
        });
        if (
          !holding.success ||
          prior?.activity?.length ||
          date < holding.data.date
        )
          continue;
        const prices = (data.prices ??= []);
        const previous = prices.find(
          (p) =>
            p.assetId === holding.data.id &&
            p.date === date &&
            p.source === "lunchflow",
        );
        const quote = price.safeParse({
          id: previous?.id ?? crypto.randomUUID(),
          assetId: holding.data.id,
          date,
          amount: item.price,
          units: item.quantity,
          cost: item.cost,
          source: "lunchflow",
        });
        if (!quote.success) continue;
        if (prior) Object.assign(prior, holding.data);
        else (data.assets ??= []).push(holding.data);
        if (!previous) prices.push(quote.data);
        else if (previous.source === "lunchflow")
          Object.assign(previous, quote.data);
      }
    const observation = data.observations.find(
      (o) => o.accountId === accountId && o.date === date,
    );
    if (observation) observation.balance = account.balance;
    else data.observations.push({ accountId, date, balance: account.balance });
  }
}

type Entry = {
  source: "simplefin" | "lunchflow";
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
  const c = await ctx.db
    .prepare("SELECT * FROM budget_connection WHERE generation=?")
    .bind(job.generation)
    .first<Connection>();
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
  const end = Math.min(payload.end, payload.cursor + 45 * 86400);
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
    const params = new URLSearchParams({
      version: "2",
      "start-date": String(payload.cursor),
      "end-date": String(end),
      pending: "1",
    });
    for (const id of selected) params.append("account", id);
    if (c.singleton === 2 && end === payload.end) params.set("positions", "1");
    const statement = await fetchBank(ctx, c, params);
    // Filter before staging. Never persist unselected balances, even with a provider that ignores filters.
    const accounts: ProviderAccount[] = [];
    for (const source of statement.accounts) {
      const parsed = choice.safeParse(source);
      if (!parsed.success || !selected.has(parsed.data.id)) continue;
      try {
        accounts.push(bankAccount.parse(source));
      } catch {
        payload.warning = true;
      }
    }
    payload.warning ||=
      !!statement.errors?.length ||
      !!statement.errlist?.length ||
      [...selected].some((id) => !accounts.some((a) => a.id === id));
    payload.stageId = job.lease;
    const path = stage(ctx, job.id + "/" + job.lease, "sync");
    const saved = await stageRows(ctx, path, accounts, async () => {
      if (!(await permitted(ctx, job))) return false;
      const total =
        processed + accounts.reduce((n, a) => n + a.transactions.length, 0);
      await ctx.db.batch([
        ...guard(ctx, job),
        ctx.db
          .prepare(
            `UPDATE budget_jobs SET status='queued',payload=?,total=?,processed=?,
      updated=unixepoch(),lease=NULL,lease_until=0,attempts=?,error=NULL WHERE id=?`,
          )
          .bind(
            JSON.stringify(payload),
            total,
            processed,
            expired ? job.attempts : 0,
            job.id,
          ),
      ]);

      return true;
    });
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
  if (!offset) importAccounts(data, accounts, map, local, c.singleton === 2);
  const records = accounts.flatMap((a) =>
    a.transactions.map((tx) => ({ a, tx })),
  );
  const limit = Math.min(offset + 100, records.length);
  const batch = records.slice(offset, limit);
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
    const date =
      (c.singleton === 2 ? tx.localDay : undefined) ??
      local(tx.posted || tx.transacted_at || a["balance-date"]);
    if (date < payload.start) continue;
    const description =
      tx.description.trim() || tx.memo || tx.payee || a.name || "Bank purchase";
    mergeBankRecord(data, {
      accountId,
      date,
      source: c.singleton === 2 ? "lunchflow" : "simplefin",
      providerId: tx.id,
      amount: tx.amount,
      ...statementPayee(data, tx.payee || description, description),
      pending: tx.pending === true || !tx.posted,
    });
  }
  matchScheduled(data);
  const windowDone = limit === records.length,
    done = windowDone && end === payload.end;
  if (windowDone) {
    payload.cursor = end;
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
    last_success=CASE WHEN ? IS NULL THEN ? ELSE last_success END WHERE generation=?`,
        )
        .bind(
          error ? "attention" : "connected",
          error,
          error,
          payload.end,
          c.generation,
        ),
    );
  if (!(await permitted(ctx, job))) return;
  if (done && !error && (await transferScanReady(ctx.db, job.id))) {
    const included = new Set(map.values());
    const source = c.singleton === 2 ? "lunchflow" : "simplefin";
    const changed = data.transactions.filter(
      (t) =>
        t.source === source &&
        included.has(t.accountId) &&
        t.date >= payload.start,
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
