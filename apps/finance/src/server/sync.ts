import { readPayees } from "./payees";
import { defaults, merchantName } from "../shared/payees";
import { z } from "zod";
import { type AppEnv, encrypt, decrypt, rateLimit } from "./auth";
import { assert, id, now, AppError } from "./util";
import { Ledger, ruleMatches } from "./ledger";
import { dateSchema } from "../shared/models";
import { parseMoney } from "../shared/money";
import {
  bridgeURL,
  readLimited,
  requestAccounts,
} from "../../../../packages/bank/simplefin";
export function validateSimplefinURL(value: string) {
  const url = bridgeURL(value);
  assert(url, 400, "Use a SimpleFIN Bridge token");
  return url;
}
async function boundedText(response: Response, max = 8_000_000) {
  const text = await readLimited(response, max);
  assert(text !== null, 502, "Provider response exceeds the supported size");
  return text;
}
export async function connectSimplefin(env: AppEnv, token: string) {
  const running = await env.DB.prepare(
    "SELECT id FROM jobs WHERE kind='sync' AND status='running' AND lease_until>? LIMIT 1",
  )
    .bind(now())
    .first();
  assert(
    !running,
    409,
    "Wait for the running sync before replacing the connection",
  );
  let decoded: string;
  try {
    decoded = atob(token.trim());
  } catch {
    throw new AppError(400, "Invalid setup token");
  }
  const url = validateSimplefinURL(decoded);
  assert(
    !url.username &&
      !url.password &&
      url.pathname.startsWith("/simplefin/claim/"),
    400,
    "Invalid claim URL",
  );
  const response = await fetch(url, {
    method: "POST",
    // Workers supports manual redirects; response.ok rejects 3xx without forwarding credentials.
    redirect: "manual",
    signal: AbortSignal.timeout(20000),
  });
  assert(
    response.ok,
    400,
    "Setup token could not be claimed. Generate a fresh token and try again.",
  );
  const access = (await boundedText(response, 5000)).trim();
  const accessUrl = validateSimplefinURL(access);
  assert(
    accessUrl.username && accessUrl.password,
    400,
    "Provider did not return an access URL",
  );
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE jobs SET status='cancelled' WHERE kind='sync' AND status IN ('queued','running')",
    ),
    env.DB.prepare(
      "INSERT INTO connections(id,secret,generation,status) VALUES('simplefin',?,?,'selecting') ON CONFLICT(id) DO UPDATE SET secret=excluded.secret,generation=excluded.generation,status='selecting',last_error=NULL,last_success=NULL,resume_from=NULL,initial_sync_start=NULL,selected_accounts='[]',available_accounts='[]',selection_ready=0",
    ).bind(await encrypt(env, access), id()),
    env.DB.prepare("UPDATE accounts SET archived=1 WHERE source='simplefin'"),
  ]);
  return discoverSimplefinAccounts(env);
}
export async function requestSync(
  env: AppEnv,
  start?: string,
  through?: string,
) {
  const connection = await env.DB.prepare(
    "SELECT id,last_success,resume_from,initial_sync_start,generation,selected_accounts,selection_ready FROM connections WHERE id='simplefin'",
  ).first<{
    id: string;
    last_success: string | null;
    resume_from: number | null;
    initial_sync_start: string | null;
    generation: string;
    selected_accounts: string;
    selection_ready: number;
  }>();
  assert(connection, 400, "Connect SimpleFIN first");
  assert(
    connection.selection_ready &&
      JSON.parse(connection.selected_accounts).length,
    400,
    "Choose accounts to import in Connections first",
  );
  if (start !== undefined) dateSchema.parse(start);
  if (through !== undefined) {
    dateSchema.parse(through);
    assert(
      start &&
        through >= start &&
        through <= new Date().toISOString().slice(0, 10),
      400,
      "Choose a start and end date in order, through today.",
    );
  }
  const active = await env.DB.prepare(
    "SELECT id FROM jobs WHERE kind='sync' AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
  ).first<{ id: string }>();
  if (active) {
    assert(
      !through,
      409,
      "A sync is already running. Try again when it finishes.",
    );
    await env.JOBS.send({ jobId: active.id });
    return { jobId: active.id };
  }
  assert(
    start ||
      connection.initial_sync_start ||
      connection.last_success ||
      connection.resume_from,
    400,
    "Choose a date to sync transactions from before your first sync",
  );
  const currentEnd = now() + 1;
  const end = through
    ? Math.min(currentEnd, Date.parse(through) / 1000 + 86400)
    : currentEnd;
  const startDate = start
    ? Math.floor(new Date(start + "T00:00:00Z").getTime() / 1000)
    : (connection.resume_from ??
      (connection.last_success
        ? Math.floor(new Date(connection.last_success).getTime() / 1000) -
          5 * 86400
        : Math.floor(Date.parse(connection.initial_sync_start!) / 1000)));
  assert(
    startDate < end && startDate >= 0,
    400,
    "Backfill date must be in the past",
  );
  await rateLimit(env.DB, "manual-sync", 4, 3600);
  const jobId = id();
  const guard = id();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO write_guards VALUES(?,(SELECT COUNT(*)=1 FROM connections WHERE id='simplefin' AND generation=? AND selection_ready=1 AND json_array_length(selected_accounts)>0))",
    ).bind(guard, connection.generation),
    env.DB.prepare("INSERT INTO jobs(id,kind,payload) VALUES(?,'sync',?)").bind(
      jobId,
      JSON.stringify({
        cursor: startDate,
        initialCursor: startDate,
        through,
        processedRecords: 0,
        end,
        generation: connection.generation,
      }),
    ),
    env.DB.prepare(
      "UPDATE connections SET initial_sync_start=COALESCE(initial_sync_start,?) WHERE id='simplefin'",
    ).bind(new Date(startDate * 1000).toISOString().slice(0, 10)),
    env.DB.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  ]);
  await env.JOBS.send({ jobId });
  return { jobId };
}
const accountSetSchema = z.object({
  errors: z.array(z.string()).optional(),
  errlist: z.array(z.unknown()).optional(),
  connections: z
    .array(
      z.object({
        conn_id: z.string(),
        org_name: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .optional(),
  accounts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      currency: z.string(),
      balance: z.string(),
      "balance-date": z.number(),
      conn_id: z.string().optional(),
      org: z
        .object({ name: z.string().optional(), id: z.string().optional() })
        .optional(),
      transactions: z
        .array(
          z.object({
            id: z.string(),
            posted: z.number(),
            amount: z.string(),
            description: z.string(),
            payee: z.string().trim().max(200).nullish().catch(undefined),
            memo: z.string().max(500).nullish().catch(undefined),
            pending: z.boolean().optional(),
            transacted_at: z.number().optional(),
          }),
        )
        .optional(),
    }),
  ),
});
type AccountChoice = {
  id: string;
  name: string;
  institution: string;
  currency: string;
};
export function providerMessages(data: z.infer<typeof accountSetSchema>) {
  return [
    ...new Set([
      ...(data.errors ?? []),
      ...(data.errlist ?? []).map((error) => {
        if (typeof error === "string") return error;
        if (
          error &&
          typeof error === "object" &&
          "msg" in error &&
          typeof error.msg === "string"
        )
          return error.msg;
        return JSON.stringify(error);
      }),
    ]),
  ];
}
export async function fetchSimplefinAccounts(
  env: AppEnv,
  connection: { secret: string; generation: string },
  params: URLSearchParams,
) {
  await rateLimit(env.DB, "simplefin-requests", 20, 86400);
  const url = validateSimplefinURL(await decrypt(env, connection.secret));
  const response = await requestAccounts(url.href, params);
  if (response.status === 402 || response.status === 403) {
    const message =
      response.status === 402
        ? "SimpleFIN subscription needs attention"
        : "Connection revoked. Reconnect SimpleFIN.";
    await env.DB.prepare(
      "UPDATE connections SET status='attention',last_error=? WHERE id='simplefin' AND generation=?",
    )
      .bind(message, connection.generation)
      .run();
    throw new AppError(400, message);
  }
  assert(response.ok, 502, "SimpleFIN is temporarily unavailable");
  return accountSetSchema.parse(JSON.parse(await boundedText(response)));
}
export async function simplefinState(env: AppEnv) {
  const connection = await env.DB.prepare(
    "SELECT id,last_success,last_error,status,initial_sync_start,generation,selected_accounts,available_accounts,selection_ready FROM connections WHERE id='simplefin'",
  ).first<{
    id: string;
    last_success: string | null;
    last_error: string | null;
    initial_sync_start: string | null;
    status: string;
    generation: string;
    selected_accounts: string;
    available_accounts: string;
    selection_ready: number;
  }>();
  if (!connection) return null;
  const { selected_accounts, available_accounts, selection_ready, ...state } =
    connection;
  return {
    ...state,
    selectedAccounts: JSON.parse(selected_accounts) as string[],
    accounts: JSON.parse(available_accounts) as AccountChoice[],
    selectionReady: !!selection_ready,
    importedAccounts: (await new Ledger(env.DB).accounts(true)).filter(
      (a) => a.source === "simplefin",
    ),
  };
}
export async function discoverSimplefinAccounts(env: AppEnv) {
  const connection = await env.DB.prepare(
    "SELECT secret,generation FROM connections WHERE id='simplefin'",
  ).first<{ secret: string; generation: string }>();
  assert(connection, 400, "Connect SimpleFIN first");
  const data = await fetchSimplefinAccounts(
    env,
    connection,
    new URLSearchParams({ version: "2", "balances-only": "1" }),
  );
  // Cache names only: discovery never persists balances or transactions to the ledger.
  const accounts: AccountChoice[] = data.accounts.map((account) => ({
    id: account.id,
    name: account.name,
    currency: account.currency,
    institution:
      account.org?.name ??
      data.connections?.find((c) => c.conn_id === account.conn_id)?.org_name ??
      "",
  }));
  const problems = providerMessages(data);
  const result = await env.DB.prepare(
    "UPDATE connections SET available_accounts=?,last_error=? WHERE id='simplefin' AND generation=?",
  )
    .bind(
      JSON.stringify(accounts),
      problems.length ? problems.join("\n").slice(0, 4000) : null,
      connection.generation,
    )
    .run();
  assert(
    result.meta.changes,
    409,
    "Connection changed. Refresh and try again.",
  );
  return simplefinState(env);
}
export async function selectSimplefinAccounts(env: AppEnv, input: unknown) {
  const { generation, accountIds, removeUnselected } = z
    .object({
      generation: z.string().min(1),
      accountIds: z.array(z.string().min(1)).max(200),
      removeUnselected: z.boolean().default(false),
    })
    .parse(input);
  const connection = await simplefinState(env);
  assert(
    connection && connection.generation === generation,
    409,
    "Connection changed. Refresh and try again.",
  );
  const selected = [...new Set(accountIds)];
  assert(
    selected.every((id) => connection.accounts.some((a) => a.id === id)),
    400,
    "Refresh the account list and choose available accounts",
  );
  const selectedJSON = JSON.stringify(selected);
  const guard = id();
  const nextGeneration = id();
  const statements = [
    env.DB.prepare(
      "INSERT INTO write_guards VALUES(?,(SELECT COUNT(*)=1 FROM connections WHERE id='simplefin' AND generation=?))",
    ).bind(guard, generation),
    env.DB.prepare(
      "UPDATE jobs SET status='cancelled',lease_until=0 WHERE kind='sync' AND status IN ('queued','running')",
    ),
    env.DB.prepare(
      "UPDATE connections SET selected_accounts=?,selection_ready=1,generation=?,last_success=NULL,resume_from=NULL,last_error=NULL,status=? WHERE id='simplefin'",
    ).bind(
      selectedJSON,
      nextGeneration,
      selected.length ? "connected" : "paused",
    ),
  ];
  statements.push(
    env.DB.prepare(
      "UPDATE accounts SET archived=CASE WHEN provider_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END WHERE source='simplefin'",
    ).bind(selectedJSON),
  );
  if (removeUnselected) {
    const removedAccounts =
      "SELECT id FROM accounts WHERE source='simplefin' AND provider_id NOT IN (SELECT value FROM json_each(?))";
    const removedTransactions = `SELECT id FROM transactions WHERE account_id IN (${removedAccounts})`;
    // Keep recorded tax payments, but unlink removed bank transactions.
    statements.push(
      env.DB.prepare(
        `UPDATE tax_payments SET transaction_id=NULL WHERE transaction_id IN (${removedTransactions})`,
      ).bind(selectedJSON),
      env.DB.prepare(
        `UPDATE transactions SET transfer_id=NULL,revision=revision+1 WHERE transfer_id IN (SELECT transfer_id FROM transactions WHERE account_id IN (${removedAccounts}))`,
      ).bind(selectedJSON),
      env.DB.prepare(
        `DELETE FROM transactions WHERE account_id IN (${removedAccounts})`,
      ).bind(selectedJSON),
      env.DB.prepare(
        `DELETE FROM rules WHERE account_id IN (${removedAccounts})`,
      ).bind(selectedJSON),
      env.DB.prepare(
        `DELETE FROM balance_snapshots WHERE account_id IN (${removedAccounts})`,
      ).bind(selectedJSON),
      env.DB.prepare(
        `DELETE FROM accounts WHERE id IN (${removedAccounts})`,
      ).bind(selectedJSON),
    );
  }
  statements.push(
    new Ledger(env.DB).auditStatement(
      "sync.accounts",
      "simplefin",
      { accountIds: connection.selectedAccounts },
      { accountIds: selected, removeUnselected },
    ),
  );
  statements.push(
    env.DB.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  );
  await env.DB.batch(statements);
  return simplefinState(env);
}
type SyncPayload = {
  generation: string;
  cursor: number;
  end: number;
  through?: string;
  stageKey?: string;
  offset?: number;
  problems?: string[];
  initialCursor?: number;
  windowRecords?: number;
  processedRecords?: number;
  transactionsFrom?: string;
  transactionsTo?: string;
};
export async function syncWindow(
  env: AppEnv,
  jobId: string,
  payload: SyncPayload,
) {
  const connection = await env.DB.prepare(
    "SELECT secret,generation,selected_accounts,selection_ready FROM connections WHERE id='simplefin'",
  ).first<{
    secret: string;
    generation: string;
    selected_accounts: string;
    selection_ready: number;
  }>();
  if (
    !connection ||
    connection.generation !== payload.generation ||
    !connection.selection_ready ||
    !JSON.parse(connection.selected_accounts).length
  ) {
    await env.DB.prepare("UPDATE jobs SET status='cancelled' WHERE id=?")
      .bind(jobId)
      .run();
    return;
  }
  const windowEnd = Math.min(payload.end, payload.cursor + 45 * 86400);
  if (!payload.stageKey) {
    const params = new URLSearchParams({
      version: "2",
      "start-date": String(payload.cursor),
      "end-date": String(windowEnd),
    });
    if (
      !payload.through ||
      (windowEnd === payload.end &&
        payload.through === new Date().toISOString().slice(0, 10))
    )
      params.set("pending", "1");
    const selected = new Set<string>(JSON.parse(connection.selected_accounts));
    for (const account of selected) params.append("account", account);
    const data = await fetchSimplefinAccounts(env, connection, params);
    // Enforce selection even if the provider ignores account filters.
    data.accounts = data.accounts.filter((account) => selected.has(account.id));
    // Banks can return pending or adjacent transactions outside the query.
    if (payload.through) {
      for (const account of data.accounts) {
        account.transactions = account.transactions?.filter((tx) => {
          const timestamp =
            tx.posted || tx.transacted_at || account["balance-date"];
          return timestamp >= payload.cursor && timestamp < windowEnd;
        });
      }
    }
    const stageKey = "sync/" + jobId + "/" + payload.cursor;
    await env.FILES.put(stageKey, JSON.stringify(data));
    const problems = [
      ...(payload.problems ?? []),
      ...providerMessages(data),
    ].slice(-30);
    const next = {
      ...payload,
      stageKey,
      offset: 0,
      windowRecords: data.accounts.reduce(
        (sum, account) => sum + (account.transactions?.length ?? 0),
        0,
      ),
      problems,
      initialCursor: payload.initialCursor ?? payload.cursor,
    };
    const staged = await env.DB.prepare(
      "UPDATE jobs SET payload=?,status='queued',lease_until=0,error=NULL,progress='Bank data received; importing',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running' AND EXISTS(SELECT 1 FROM connections WHERE id='simplefin' AND generation=?)",
    )
      .bind(JSON.stringify(next), jobId, payload.generation)
      .run();
    if (!staged.meta.changes) return;
    await env.JOBS.send({ jobId });
    return;
  }
  const object = await env.FILES.get(payload.stageKey);
  assert(object, 502, "Staged sync data is unavailable; retry synchronization");
  const data = accountSetSchema.parse(await object.json());
  const selected = new Set<string>(JSON.parse(connection.selected_accounts));
  data.accounts = data.accounts.filter((account) => selected.has(account.id));
  const ledger = new Ledger(env.DB, "sync");
  const rules = await ledger.rules();
  const payees = (await readPayees(env.DB)).rows;
  const categories = await ledger.categories();
  const records = data.accounts.flatMap((account) =>
    (account.transactions ?? []).map((tx) => ({ account, tx })),
  );
  const offset = payload.offset ?? 0;
  const end = Math.min(offset + 100, records.length);
  const guard = id();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      "INSERT INTO write_guards VALUES(?,(SELECT COUNT(*)=1 FROM connections WHERE id='simplefin' AND generation=?) AND (SELECT COUNT(*)=1 FROM jobs WHERE id=? AND status='running'))",
    ).bind(guard, payload.generation, jobId),
  ];
  if (offset === 0) {
    for (const account of data.accounts) {
      if (!/^[A-Z]{3}$/.test(account.currency)) {
        payload.problems = [
          ...(payload.problems ?? []),
          "Unsupported account currency: " + account.name,
        ];
        continue;
      }
      const accountId = "sf:" + account.id;
      const balance = parseMoney(account.balance);
      const captured = new Date(account["balance-date"] * 1000).toISOString();
      const institution =
        account.org?.name ??
        data.connections?.find((c) => c.conn_id === account.conn_id)
          ?.org_name ??
        "";
      statements.push(
        env.DB.prepare(
          "INSERT INTO accounts(id,name,institution,kind,currency,balance,balance_at,source,provider_id) VALUES(?,?,?,'other',?,?,?,'simplefin',?) ON CONFLICT(id) DO UPDATE SET archived=0,balance=CASE WHEN excluded.balance_at>=accounts.balance_at THEN excluded.balance ELSE accounts.balance END,balance_at=MAX(accounts.balance_at,excluded.balance_at),institution=excluded.institution",
        ).bind(
          accountId,
          account.name,
          institution,
          account.currency,
          balance,
          captured,
          account.id,
        ),
      );
      statements.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO balance_snapshots(id,account_id,balance,captured_at) VALUES(?,?,?,?)",
        ).bind(id(), accountId, balance, captured),
      );
    }
  }
  for (const { account, tx } of records.slice(offset, end)) {
    if (!/^[A-Z]{3}$/.test(account.currency)) continue;
    const accountId = "sf:" + account.id;
    const amount = parseMoney(tx.amount);
    const posted = new Date(
      (tx.posted || tx.transacted_at || account["balance-date"]) * 1000,
    )
      .toISOString()
      .slice(0, 10);
    // Track actual posted history separately from the requested date range.
    // Pending transactions can use a fallback date, so do not count them here.
    if (!tx.pending && tx.posted > 0) {
      payload.transactionsFrom = payload.transactionsFrom
        ? posted < payload.transactionsFrom
          ? posted
          : payload.transactionsFrom
        : posted;
      payload.transactionsTo = payload.transactionsTo
        ? posted > payload.transactionsTo
          ? posted
          : payload.transactionsTo
        : posted;
    }
    const description = tx.description.trim()
      ? tx.description
      : tx.memo || tx.payee || "";
    const merchant = tx.payee || "";
    const raw = {
      account_id: accountId,
      amount,
      description,
      merchant: merchant || merchantName(description),
      posted,
    };
    const rule = rules.find((r) => ruleMatches(r, raw));
    const type =
      categories.find((c) => c.id === rule?.category_id)?.type ??
      (amount >= 0 ? "income" : "expense");
    const guessed = defaults(
      payees,
      { ...raw, merchant, type, category_id: rule?.category_id },
      categories,
    );
    // A provisional descriptor can be replaced when the bank posts a charge.
    // Learn from that new descriptor only on an untouched, unclassified hold.
    const settling = `transactions.pending=1 AND excluded.pending=0
      AND (transactions.description<>excluded.description OR transactions.merchant<>excluded.merchant) AND transactions.user_edited=0
      AND transactions.reviewed=0 AND transactions.category_id IS NULL
      AND transactions.type!='transfer' AND transactions.transfer_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM splits WHERE transaction_id=transactions.id)`;
    statements.push(
      env.DB.prepare(
        `INSERT INTO transactions(id,account_id,provider_id,posted,amount,description,merchant,type,category_id,pending,source,raw_json,rule_id,tags)
         VALUES(?,?,?,?,?,?,?,?,?,?,'simplefin',?,?,?)
         ON CONFLICT(account_id,provider_id) DO UPDATE SET
           raw_json=excluded.raw_json,
           pending=CASE WHEN transactions.transfer_id IS NULL THEN excluded.pending ELSE MIN(transactions.pending,excluded.pending) END,
           posted=CASE WHEN transactions.user_edited=0 AND transactions.transfer_id IS NULL THEN excluded.posted ELSE transactions.posted END,
           amount=CASE WHEN transactions.user_edited=0 AND transactions.transfer_id IS NULL THEN excluded.amount ELSE transactions.amount END,
           description=CASE WHEN transactions.user_edited=0 THEN excluded.description ELSE transactions.description END,
           merchant=CASE WHEN transactions.user_edited=0 THEN excluded.merchant ELSE transactions.merchant END,
           category_id=CASE WHEN ${settling} THEN excluded.category_id ELSE transactions.category_id END,
           type=CASE WHEN ${settling} THEN excluded.type ELSE transactions.type END,
           rule_id=CASE WHEN ${settling} THEN excluded.rule_id ELSE transactions.rule_id END,
           tags=CASE WHEN ${settling} AND transactions.tags='["Business"]' THEN excluded.tags ELSE transactions.tags END,
           revision=transactions.revision+1`,
      ).bind(
        id(),
        accountId,
        tx.id,
        posted,
        amount,
        description,
        merchant,
        type,
        rule?.category_id ?? guessed.category_id ?? null,
        +(tx.pending ?? false),
        JSON.stringify(tx),
        rule?.id ?? null,
        JSON.stringify(guessed.tags ?? ["Business"]),
      ),
    );
  }
  // Commit financial records and their checkpoint together, including the terminal state.
  const done = end >= records.length;
  const finished = done && windowEnd >= payload.end;
  const next: SyncPayload = done
    ? {
        generation: payload.generation,
        cursor: windowEnd,
        end: payload.end,
        through: payload.through,
        initialCursor: payload.initialCursor,
        processedRecords: (payload.processedRecords ?? 0) + records.length,
        transactionsFrom: payload.transactionsFrom,
        transactionsTo: payload.transactionsTo,
        problems: payload.problems,
      }
    : { ...payload, offset: end };
  const problems = payload.problems ?? [];
  statements.push(
    env.DB.prepare(
      "UPDATE jobs SET payload=?,status=?,lease_until=0,progress=?,error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    ).bind(
      JSON.stringify(next),
      finished ? "complete" : "queued",
      finished
        ? problems.length
          ? payload.through
            ? "Sync complete with provider warnings. Retry this date range."
            : "Sync complete with provider warnings; failed history will be retried"
          : "Sync complete"
        : `${end} of ${records.length} records imported in this window`,
      finished && problems.length ? problems.join("\n").slice(0, 4000) : null,
      jobId,
    ),
  );
  // A one-time range must not move an established incremental cursor or
  // erase a pending retry. On first import, seed the cursor at the range end.
  if (finished && payload.through) {
    statements.push(
      env.DB.prepare(
        "UPDATE connections SET last_success=CASE WHEN ?=0 AND resume_from IS NULL THEN COALESCE(last_success,?) ELSE last_success END,last_error=?,status=? WHERE id='simplefin'",
      ).bind(
        problems.length,
        new Date(payload.end * 1000).toISOString(),
        problems.length ? problems.join("\n").slice(0, 4000) : null,
        problems.length ? "attention" : "connected",
      ),
    );
  } else if (finished)
    statements.push(
      env.DB.prepare(
        "UPDATE connections SET initial_sync_start=COALESCE(initial_sync_start,?),last_success=CASE WHEN ?=0 THEN ? ELSE last_success END,resume_from=CASE WHEN ?=0 THEN NULL ELSE MIN(COALESCE(resume_from,?),?) END,last_error=?,status=? WHERE id='simplefin'",
      ).bind(
        new Date((payload.initialCursor ?? payload.cursor) * 1000)
          .toISOString()
          .slice(0, 10),
        problems.length,
        new Date(payload.end * 1000).toISOString(),
        problems.length,
        payload.initialCursor ?? payload.cursor,
        payload.initialCursor ?? payload.cursor,
        problems.length ? problems.join("\n").slice(0, 4000) : null,
        problems.length ? "attention" : "connected",
      ),
    );
  statements.push(
    env.DB.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  );
  await env.DB.batch(statements);
  if (done) {
    try {
      await env.FILES.delete(payload.stageKey);
    } catch {
      /* Lifecycle cleanup can retry without changing completed financial work. */
    }
  }
  if (!finished)
    await env.JOBS.send({ jobId }, { delaySeconds: done ? 60 : 0 });
}

export async function claimJob(env: AppEnv, jobId: string) {
  return env.DB.prepare(
    "UPDATE jobs SET status='running',lease_until=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('queued','running') AND lease_until<? RETURNING *",
  )
    .bind(now() + 180, jobId, now())
    .first<{ id: string; kind: string; payload: string }>();
}

// Derive display progress from committed checkpoints, never from elapsed time.
export function syncJobProgress(payload: SyncPayload, status: string) {
  const start = payload.initialCursor ?? payload.cursor;
  const windowSize = 45 * 86400;
  const totalWindows = Math.max(
    1,
    Math.ceil((payload.end - start) / windowSize),
  );
  const complete = status === "complete";
  const completedWindows = complete
    ? totalWindows
    : Math.floor((payload.cursor - start) / windowSize);
  const windowFraction = payload.windowRecords
    ? (payload.offset ?? 0) / payload.windowRecords
    : 0;
  return {
    from: new Date(start * 1000).toISOString().slice(0, 10),
    to:
      payload.through ??
      new Date(payload.end * 1000).toISOString().slice(0, 10),
    transactionsFrom: payload.transactionsFrom ?? null,
    transactionsTo: payload.transactionsTo ?? null,
    totalWindows,
    completedWindows,
    recordsProcessed: (payload.processedRecords ?? 0) + (payload.offset ?? 0),
    percent: complete
      ? 100
      : Math.min(
          99,
          Math.floor(
            ((completedWindows + windowFraction) / totalWindows) * 100,
          ),
        ),
  };
}
