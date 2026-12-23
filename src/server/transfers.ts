import { z } from "zod";
import type {
  TransferCandidates,
  TransferEntry,
  TransferMatches,
  TransferPair,
} from "../shared/transfers";
import type { Ledger } from "./ledger";
import { assert, id } from "./util";

const pagination = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const matchesQuery = pagination.extend({
  view: z.enum(["suggestions", "linked", "all"]).default("all"),
  transaction_id: z.string().min(1).optional(),
});
const candidateQuery = pagination.extend({
  transaction_id: z.string().min(1),
  q: z.string().trim().max(500).default(""),
});
const revision = z.number().int().positive();
export const pairSchema = z.object({
  first: z.string().min(1),
  second: z.string().min(1),
  revisions: z.tuple([revision, revision]),
});

// Keep raw provider data, notes and the audit trail out of both review surfaces.
function entry(tx: string, account: string) {
  return `json_object('id',${tx}.id,'account_id',${tx}.account_id,
    'account_name',${account}.name,'currency',${account}.currency,
    'description',${tx}.description,'merchant',${tx}.merchant,'posted',${tx}.posted,
    'amount',${tx}.amount,'source',${tx}.source,'revision',${tx}.revision,
    'transfer_id',${tx}.transfer_id)`;
}

export async function transferMatches(
  db: D1Database,
  input: unknown,
): Promise<TransferMatches> {
  const { page, limit, view, transaction_id } = matchesQuery.parse(input);
  // The list is oriented by debit so a pair occurs once. The detail view can
  // instead start from a credit without searching the current page of debits.
  const parts: string[] = [];
  const args: string[] = [];
  if (view !== "linked") {
    parts.push(`SELECT source_id,other_id,'suggestion' kind,tax_payment,posted,0 priority
      FROM transfer_suggestions WHERE ${transaction_id ? "source_id=?" : "amount<0"}`);
    if (transaction_id) args.push(transaction_id);
  }
  if (view !== "suggestions") {
    parts.push(`SELECT a.id source_id,b.id other_id,
      CASE WHEN l.automatic=1 THEN 'automatic' ELSE 'manual' END kind,
      0 tax_payment,a.posted,1 priority FROM transactions a
      JOIN transactions b ON b.transfer_id=a.transfer_id AND a.id<>b.id
      LEFT JOIN transfer_links l ON l.transaction_id=a.id AND l.transfer_id=a.transfer_id
      WHERE a.transfer_id IS NOT NULL AND a.deleted=0 AND b.deleted=0
        AND ${transaction_id ? "a.id=?" : "a.amount<0"}`);
    if (transaction_id) args.push(transaction_id);
  }
  const { results } = await db
    .prepare(
      `
    WITH pairs AS (${parts.join(" UNION ALL ")})
    SELECT ${entry("t", "a")} first_entry,${entry("u", "b")} second_entry,p.kind,p.tax_payment
    FROM pairs p JOIN transactions t ON t.id=p.source_id JOIN accounts a ON a.id=t.account_id
    JOIN transactions u ON u.id=p.other_id JOIN accounts b ON b.id=u.account_id
    WHERE a.archived=0 AND b.archived=0
    ORDER BY p.priority,p.posted DESC,p.source_id,p.other_id LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit + 1, (page - 1) * limit)
    .all<{
      first_entry: string;
      second_entry: string;
      kind: TransferPair["kind"];
      tax_payment: number;
    }>();
  return {
    more: results.length > limit,
    items: results.slice(0, limit).map((row) => {
      const a: TransferEntry = JSON.parse(row.first_entry);
      const b: TransferEntry = JSON.parse(row.second_entry);
      return {
        outgoing: a.amount < 0 ? a : b,
        incoming: a.amount < 0 ? b : a,
        kind: row.kind,
        tax_payment: !!row.tax_payment,
      };
    }),
  };
}

export async function transferCandidates(
  db: D1Database,
  input: unknown,
): Promise<TransferCandidates> {
  const { page, limit, transaction_id, q } = candidateQuery.parse(input);
  const { results } = await db
    .prepare(
      `
    SELECT ${entry("t", "a")} candidate FROM transfer_eligible s
    JOIN transfer_eligible o ON o.account_id<>s.account_id AND o.currency=s.currency AND o.amount=-s.amount
    JOIN transactions t ON t.id=o.id JOIN accounts a ON a.id=t.account_id
    WHERE s.id=? AND instr(lower(t.description||' '||t.merchant||' '||a.name||' '||t.posted||' '||t.id),lower(?))>0
    ORDER BY abs(julianday(s.posted)-julianday(o.posted)),o.posted DESC,o.id LIMIT ? OFFSET ?`,
    )
    .bind(transaction_id, q, limit + 1, (page - 1) * limit)
    .all<{ candidate: string }>();
  return {
    more: results.length > limit,
    items: results.slice(0, limit).map((row) => JSON.parse(row.candidate)),
  };
}

export async function dismissTransfer(ledger: Ledger, input: unknown) {
  const { first, second, revisions } = pairSchema.parse(input);
  assert(first !== second, 400, "Choose two different transactions.");
  const db = ledger.db,
    guard = id();
  await db.batch([
    db
      .prepare(
        `INSERT INTO write_guards VALUES(?,EXISTS(
      SELECT 1 FROM transfer_suggestions
      WHERE source_id=? AND other_id=? AND source_revision=? AND other_revision=?))`,
      )
      .bind(guard, first, second, ...revisions),
    db
      .prepare("INSERT INTO transfer_dismissals VALUES(MIN(?,?),MAX(?,?))")
      .bind(first, second, first, second),
    ledger.auditStatement("transfer.dismiss", first, null, { other: second }),
    db.prepare("UPDATE transfer_scan SET version=version+1 WHERE id=1"),
    db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  ]);
  return { dismissed: true };
}
