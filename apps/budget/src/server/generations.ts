import { check } from "./helpers";
import type { Transaction, Settings } from "../model";
import { initial } from "../initial";

export const activeLedger =
  "(SELECT active_ledger FROM budget_generation WHERE singleton=1)";
export const metadataSQL =
  "SELECT g.active_ledger,coalesce(s.revision,0) revision,s.body FROM budget_generation g LEFT JOIN budget_settings s ON s.singleton=1 WHERE g.singleton=1 AND g.schema_version=5";
export type Metadata = {
  active_ledger: string;
  revision: number;
  body: string | null;
};

// Each page advances its cursor in the same transaction as the copied rows.
// Concurrent callers may both request a page but the second batch starts at
// the first one's committed cursor.
export async function backfillPage(db: D1Database, household: string) {
  const key = crypto.randomUUID();
  const [, , , , , meta] = await db.batch([
    db
      .prepare(
        "INSERT INTO budget_job_guards(id,valid) VALUES(?,EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1))",
      )
      .bind(key, household),
    db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(key),
    db.prepare(`INSERT INTO budget_records(collection,record_id,body,ledger,record_version)
   SELECT old.collection,old.record_id,old.body,g.active_ledger,coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)
   FROM budget_records_v4 old JOIN budget_generation g ON g.singleton=1
   WHERE g.schema_version=4 AND old.rowid>g.backfill_cursor ORDER BY old.rowid LIMIT 500`),
    db.prepare(`UPDATE budget_generation SET backfill_cursor=coalesce(
     (SELECT max(r) FROM (SELECT rowid r FROM budget_records_v4 WHERE rowid>backfill_cursor ORDER BY rowid LIMIT 500)),backfill_cursor)
     WHERE singleton=1 AND schema_version=4`),
    db.prepare(`UPDATE budget_generation SET schema_version=5 WHERE singleton=1 AND schema_version=4
    AND NOT EXISTS(SELECT 1 FROM budget_records_v4 WHERE rowid>backfill_cursor)
    AND (SELECT count(*) FROM budget_records_v4)=(SELECT count(*) FROM budget_records WHERE ledger=active_ledger)`),
    db.prepare(
      "SELECT schema_version FROM budget_generation WHERE singleton=1",
    ),
    db.prepare(
      "DELETE FROM budget_records_v4 WHERE EXISTS(SELECT 1 FROM budget_generation WHERE schema_version=5)",
    ),
  ]);
  return (
    Number((meta.results[0] as { schema_version: number })?.schema_version) ===
    5
  );
}

export type TransactionPage = {
  search?: string;
  start?: string;
  end?: string;
  accountId?: string;
  categoryId?: string;
  currency?: string;
  offset?: number;
  limit?: number;
};
export async function queryTransactions(
  db: D1Database,
  options: TransactionPage,
) {
  const limit = options.limit ?? 50,
    offset = options.offset ?? 0;
  check(
    Number.isSafeInteger(offset) &&
      offset >= 0 &&
      Number.isSafeInteger(limit) &&
      limit > 0 &&
      limit <= 100,
    400,
    "Choose a page size from 1 to 100.",
  );
  const filters = ["t.ledger=" + activeLedger, "t.collection='transactions'"];
  const values: string[] = [];
  const field = (s: string) => "json_extract(t.body,'$." + s + "')";
  if (options.start) {
    filters.push(field("date") + ">=?");
    values.push(options.start);
  }
  if (options.end) {
    filters.push(field("date") + "<=?");
    values.push(options.end);
  }
  if (options.accountId) {
    filters.push(field("accountId") + "=?");
    values.push(options.accountId);
  }
  if (options.currency) {
    filters.push("json_extract(a.body,'$.currency')=?");
    values.push(options.currency);
  }
  if (options.search) {
    filters.push("instr(lower(t.body),lower(?))>0");
    values.push(options.search);
  }
  if (options.categoryId) {
    // The first subquery uses budget_category. Only split entries need the
    // JSON traversal and the second subquery uses the partial split index.
    filters.push(`t.record_id IN (
    SELECT record_id FROM budget_records WHERE ledger=${activeLedger} AND collection='transactions' AND json_extract(body,'$.categoryId')=?
    UNION SELECT record_id FROM budget_records WHERE ledger=${activeLedger} AND collection='transactions'
      AND json_type(body,'$.splits')='array' AND EXISTS(SELECT 1 FROM json_each(budget_records.body,'$.splits') s WHERE json_extract(s.value,'$.categoryId')=?)
   )`);
    values.push(options.categoryId, options.categoryId);
  }
  const query = ` FROM budget_records t JOIN budget_records a ON a.ledger=t.ledger AND a.collection='accounts'
   AND a.record_id=json_extract(t.body,'$.accountId') WHERE ${filters.join(" AND ")}`;
  const [meta, total, page] = await db.batch([
    db.prepare(metadataSQL),
    db.prepare("SELECT count(*) n" + query).bind(...values),
    db
      .prepare(
        "SELECT t.body,t.record_version,json_extract(a.body,'$.currency') currency" +
          query +
          " ORDER BY json_extract(t.body,'$.date') DESC,t.record_id DESC LIMIT ? OFFSET ?",
      )
      .bind(...values, limit, offset),
  ]);
  const row = meta.results[0] as Metadata | undefined;
  check(row, 503, "Storage migration is incomplete.");
  const settings: Settings = row.body
    ? JSON.parse(row.body)
    : initial().settings;
  const items = (
    page.results as { body: string; currency: string; record_version: number }[]
  ).map((t) => ({
    ...(JSON.parse(String(t.body)) as Transaction),
    currency: String(t.currency),
    recordVersion: Number(t.record_version),
  }));
  return {
    revision: Number(row.revision),
    settings,
    count: Number((total.results[0] as { n: number }).n),
    items,
  };
}
