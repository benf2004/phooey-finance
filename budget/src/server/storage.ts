import {
  activeLedger,
  backfillPage,
  metadataSQL,
  queryTransactions,
  type Metadata,
  type TransactionPage,
} from "./generations";
import type { Data } from "../model";
import { initial } from "../initial";
import { migrateBudgets } from "../named";
import { check, HttpError } from "./helpers";
const collections = [
  "accounts",
  "categories",
  "transactions",
  "observations",
  "rules",
  "targets",
  "overrides",
  "bills",
  "plans",
  "goals",
  "budgets",
  "envelopes",
  "allocations",
  "reviews",
  "funding",
  "projects",
  "payees",
  "tags",
  "templates",
  "trash",
  "edits",
  "assets",
  "prices",
  "views",
  "rates",
] as const;
type Collection = (typeof collections)[number];
type Row = {
  collection: Collection;
  record_id: string;
  body: string;
  record_version?: number;
};
function rows(data: Data) {
  const result = new Map<string, Row>();
  for (const collection of collections)
    for (const value of data[collection] ?? []) {
      const record_id =
        "id" in value
          ? value.id
          : "accountId" in value
            ? JSON.stringify([value.accountId, value.date])
            : JSON.stringify([
                value.categoryId,
                "period" in value ? value.period : value.from,
              ]);
      const key = collection + ":" + record_id;
      check(
        !result.has(key),
        409,
        "A record with this identifier already exists.",
      );
      result.set(key, { collection, record_id, body: JSON.stringify(value) });
    }
  return result;
}
const encoder = new TextEncoder();
// Bound the serialized SQL parameter, including escaping and multibyte names.
function* chunks(values: Iterable<unknown>) {
  let text = "[",
    count = 0,
    bytes = 2;
  for (const value of values) {
    const item = JSON.stringify(value);
    const size = encoder.encode(item).byteLength + 1;
    check(size < 1_800_000, 413, "An individual record is too large.");
    if (count && (bytes + size > 256000 || count >= 400)) {
      yield { json: text + "]", count };
      count = 0;
      bytes = 2;
      text = "[";
    }
    text += (count ? "," : "") + item;
    bytes += size;
    count++;
  }
  if (count) yield { json: text + "]", count };
}
export async function verify(db: D1Database, household: string) {
  const match = await db
    .prepare(
      "SELECT 1 FROM budget_identity WHERE singleton=1 AND household=? AND version=1 AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='budget_records_v4')",
    )
    .bind(household)
    .first();
  check(match, 503, "Budget storage is unavailable.");
}
export function storage(
  db: D1Database,
  household: string,
  actor: string,
  reauthorize?: () => Promise<unknown>,
) {
  async function ready() {
    await verify(db, household);
    const state = await db
      .prepare("SELECT schema_version FROM budget_generation WHERE singleton=1")
      .first<{ schema_version: number }>();
    if (state?.schema_version === 5) return;
    check(state?.schema_version === 4, 503, "Unknown budget storage version.");
    for (let page = 0; page < 50; page++)
      if (await backfillPage(db, household)) return;
    throw new HttpError(503, "Budget storage is upgrading. Retry to resume.");
  }
  async function searchTransactions(options: TransactionPage = {}) {
    await ready();
    return queryTransactions(db, options);
  }
  const snapshots = new WeakMap<
    Data,
    {
      records: Map<string, Row>;
      revision: number;
      ledger: string;
      settings: string | null;
    }
  >();
  async function load(): Promise<Data> {
    await ready();
    const [settings, records] = await db.batch([
      db.prepare(metadataSQL),
      db.prepare(
        "SELECT collection,record_id,body,record_version FROM budget_records WHERE ledger=" +
          activeLedger +
          " ORDER BY rowid",
      ),
    ]);
    const data = initial();
    const meta = settings.results[0] as Metadata | undefined;
    check(meta, 503, "Storage migration is incomplete.");
    if (meta.body) {
      data.revision = Number(meta.revision);
      data.settings = JSON.parse(String(meta.body));
    }
    const snapshot = new Map<string, Row>();
    for (const row of records.results as unknown as Row[]) {
      check(
        collections.includes(row.collection),
        503,
        "Unexpected record type",
      );
      const target: unknown[] = data[row.collection] ?? [];
      if (!data[row.collection])
        Object.assign(data, { [row.collection]: target });
      target.push(JSON.parse(row.body));
      snapshot.set(row.collection + ":" + row.record_id, row);
    }
    snapshots.set(data, {
      records: snapshot,
      revision: data.revision,
      ledger: meta.active_ledger,
      settings: meta.body,
    });
    // Compare legacy plans before presentation. Capture the snapshot first so
    // verified metadata is included in the next revision-checked write.
    migrateBudgets(data);
    return data;
  }
  async function save(
    data: Data,
    extra: D1PreparedStatement[] = [],
    action = "job",
    key: string | null = null,
    fingerprint: string | null = null,
  ) {
    const snap = snapshots.get(data);
    check(
      snap && snap.revision === data.revision,
      409,
      "Load a fresh copy and try again.",
    );
    const before = snap.records;
    const after = rows(data);
    const changed = [...after]
      .filter(([k, v]) => before.get(k)?.body !== v.body)
      .map(([, v]) => v);
    const deleted = [...before]
      .filter(([k]) => !after.has(k))
      .map(([, v]) => [v.collection, v.record_id]);
    const revision = snap.revision + 1;
    const settings = JSON.stringify(data.settings);
    let bytes = 0;
    for (const [id, r] of after) {
      const old = before.get(id);
      if (r.body === old?.body) r.record_version = old.record_version;
      else {
        r.record_version = revision;
        bytes += encoder.encode(r.body).byteLength;
      }
    }
    const staged =
      action === "restore" ||
      changed.length + deleted.length > 400 ||
      bytes > 256000;
    const ledger = staged ? crypto.randomUUID() : snap.ledger;
    const valid = `coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)=?
      AND EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1)
      AND EXISTS(SELECT 1 FROM budget_generation WHERE singleton=1 AND active_ledger=? AND schema_version=5)`;
    const expected = [snap.revision, household, snap.ledger];
    const batch: D1PreparedStatement[] = [];
    async function replay() {
      if (!key || !fingerprint) return false;
      const prior = await db
        .prepare(
          "SELECT actor,fingerprint FROM budget_commits WHERE request_key=?",
        )
        .bind(key)
        .first<{ actor: string; fingerprint: string }>();
      if (!prior) return false;
      check(
        prior.actor === actor && prior.fingerprint === fingerprint,
        409,
        "Request key already used.",
      );
      const current = await load();
      for (const field of collections)
        if (current[field] === undefined) delete data[field];
      Object.assign(data, current);
      snapshots.set(data, snapshots.get(current)!);
      return true;
    }
    if (await replay()) return;
    try {
      if (staged) {
        // Working rows are never visible through load or search until the
        // revision, household, counts and signed totals all pass together.
        for (const { json, count } of chunks(after.values())) {
          const result = await db
            .prepare(
              `INSERT INTO budget_records(ledger,collection,record_id,body,record_version)
            SELECT ?,value->>'collection',value->>'record_id',value->>'body',value->>'record_version'
            FROM json_each(?) WHERE ${valid}`,
            )
            .bind(ledger, json, ...expected)
            .run();
          check(
            result.meta.changes === count,
            409,
            "The budget changed while preparing this replacement.",
          );
        }
        let positive = 0n,
          negative = 0n;
        for (const entry of data.transactions) {
          if (entry.amount > 0) positive += BigInt(entry.amount);
          else negative += BigInt(entry.amount);
        }
        const guard = crypto.randomUUID();
        batch.push(
          db
            .prepare(
              `INSERT INTO budget_job_guards(id,valid)
         SELECT ?,count(*)=? AND
           count(*) FILTER(WHERE collection='transactions')=? AND
           CAST(coalesce(sum(json_extract(body,'$.amount')) FILTER(WHERE collection='transactions' AND json_extract(body,'$.amount')>0),0) AS TEXT)=? AND
           CAST(coalesce(sum(json_extract(body,'$.amount')) FILTER(WHERE collection='transactions' AND json_extract(body,'$.amount')<0),0) AS TEXT)=?
         FROM budget_records WHERE ledger=?`,
            )
            .bind(
              guard,
              after.size,
              data.transactions.length,
              String(positive),
              String(negative),
              ledger,
            ),
          db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(guard),
        );
      }
      // A failed compare violates the revision CHECK. D1 rolls back the entire
      // batch, including job progress, even on an insert-only edit.
      batch.push(
        db
          .prepare(
            `INSERT INTO budget_commits(revision,actor,request_key,fingerprint,action)
        VALUES(CASE WHEN ${valid} THEN ? ELSE 0 END,?,?,?,?)`,
          )
          .bind(...expected, revision, actor, key, fingerprint, action),
        db
          .prepare(
            "INSERT OR REPLACE INTO budget_settings(singleton,revision,body) VALUES(1,?,?)",
          )
          .bind(revision, settings),
      );
      if (snap.settings !== settings)
        batch.push(
          db
            .prepare(
              "INSERT INTO budget_changes(revision,collection,record_id,prior,result,generation) SELECT ?,'settings','singleton',?,?,generation FROM budget_generation",
            )
            .bind(revision, snap.settings, settings),
        );
      if (staged) {
        if (action !== "restore") {
          batch.push(
            db
              .prepare(
                `INSERT INTO budget_changes(revision,collection,record_id,prior,result,generation)
              SELECT ?,n.collection,n.record_id,o.body,n.body,(SELECT generation FROM budget_generation)
              FROM budget_records n LEFT JOIN budget_records o
              ON o.ledger=? AND o.collection=n.collection AND o.record_id=n.record_id
              WHERE n.ledger=? AND n.body IS NOT o.body`,
              )
              .bind(revision, snap.ledger, ledger),
            db
              .prepare(
                `INSERT INTO budget_changes(revision,collection,record_id,prior,result,generation)
              SELECT ?,o.collection,o.record_id,o.body,NULL,(SELECT generation FROM budget_generation)
              FROM budget_records o WHERE o.ledger=? AND NOT EXISTS(
                SELECT 1 FROM budget_records n WHERE n.ledger=? AND n.collection=o.collection AND n.record_id=o.record_id
              )`,
              )
              .bind(revision, snap.ledger, ledger),
          );
        }
        // Staged deletion must keep the same provider skip semantics as an
        // ordinary row deletion, without treating the old copy as deleted.
        batch.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO budget_bank_skips(account,provider)
            SELECT json_extract(o.body,'$.accountId'),json_extract(o.body,'$.providerId')
            FROM budget_records o WHERE o.ledger=? AND o.collection='transactions'
            AND json_extract(o.body,'$.source') IN ('simplefin','lunchflow')
            AND json_extract(o.body,'$.providerId') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM budget_records n WHERE n.ledger=? AND n.collection='transactions'
              AND json_extract(n.body,'$.accountId')=json_extract(o.body,'$.accountId')
              AND json_extract(n.body,'$.providerId')=json_extract(o.body,'$.providerId'))`,
            )
            .bind(snap.ledger, ledger),
          db
            .prepare(
              "UPDATE budget_generation SET active_ledger=? WHERE singleton=1",
            )
            .bind(ledger),
        );
      } else {
        const updates = [
          ...changed,
          ...deleted.map(([collection, record_id]) => ({
            collection,
            record_id,
            body: null,
          })),
        ];
        for (const { json } of chunks(
          updates.map((r) => [
            revision,
            r.collection,
            r.record_id,
            before.get(r.collection + ":" + r.record_id)?.body ?? null,
            r.body,
          ]),
        )) {
          batch.push(
            db
              .prepare(
                "INSERT INTO budget_changes(revision,collection,record_id,prior,result,generation) SELECT value->>0,value->>1,value->>2,value->>3,value->>4,(SELECT generation FROM budget_generation) FROM json_each(?)",
              )
              .bind(json),
          );
        }
        for (const { json } of chunks(deleted))
          batch.push(
            db
              .prepare(
                "DELETE FROM budget_records WHERE ledger=? AND (collection,record_id) IN (SELECT value->>0,value->>1 FROM json_each(?))",
              )
              .bind(ledger, json),
          );
        for (const { json } of chunks(changed))
          batch.push(
            db
              .prepare(
                `INSERT INTO budget_records(ledger,collection,record_id,body,record_version)
           SELECT ?,value->>'collection',value->>'record_id',value->>'body',? FROM json_each(?) WHERE true
           ON CONFLICT(ledger,collection,record_id) DO UPDATE SET body=excluded.body,record_version=excluded.record_version`,
              )
              .bind(ledger, revision, json),
          );
      }
      // A successful write invalidates all other staging attempts at this
      // revision. Their next chunk guard fails before it can write more.
      batch.push(
        db
          .prepare("DELETE FROM budget_records WHERE ledger<? OR ledger>?")
          .bind(ledger, ledger),
        db
          .prepare("DELETE FROM budget_changes WHERE revision<?")
          .bind(revision - 100),
      );
      check(
        (await reauthorize?.()) !== false,
        403,
        "Your access changed. Reload Budget.",
      );
      await db.batch([...batch, ...extra]);
    } catch (e) {
      if (staged)
        await db
          .prepare(
            "DELETE FROM budget_records WHERE ledger=? AND ledger<>" +
              activeLedger,
          )
          .bind(ledger)
          .run()
          .catch(() => {});
      if (e instanceof HttpError) throw e;
      if (
        /budget_commits|revision\s*>\s*0|budget_provider|valid\s*=\s*1|budget_records\.ledger/.test(
          String(e),
        )
      ) {
        if (await replay()) return;
        throw new HttpError(
          409,
          "Budget changed. Refresh and review your changes.",
        );
      }
      throw e;
    }
    data.revision = revision;
    snapshots.set(data, { records: after, revision, ledger, settings });
  }
  return { load, save, searchTransactions };
}
