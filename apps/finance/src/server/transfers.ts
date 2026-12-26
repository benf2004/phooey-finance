import { z } from "zod";
import { dateSchema, moneySchema } from "../shared/models";
import type {
  TransferCandidates,
  TransferEntry,
  TransferMatches,
  TransferPair,
} from "../shared/transfers";
import { maxTransferParts } from "../shared/transfers";
import type { Ledger } from "./ledger";
import { assert, id } from "./util";

const pagination = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const matchesQuery = pagination.extend({
  view: z.enum(["suggestions", "linked", "all", "find"]).default("all"),
  transaction_id: z.string().min(1).optional(),
  q: z.string().trim().max(500).default(""),
});
const candidateFilters = pagination.extend({
  mode: z.literal("allocate").optional(),
  account_id: z.string().min(1).optional(),
  q: z.string().trim().max(500).default(""),
});
const candidateQuery = z.union([
  candidateFilters.extend({ transaction_id: z.string().min(1) }).strict(),
  candidateFilters
    .extend({
      draft_account_id: z.string().min(1),
      draft_amount: z.coerce.number().pipe(moneySchema),
      draft_posted: dateSchema,
      exclude_id: z.string().min(1).optional(),
    })
    .strict(),
]);
const revision = z.number().int().positive();
export const memberSchema = z.object({ id: z.string().min(1), revision });
const portion = moneySchema.positive();
export const allocationSchema = z.object({
  amount: portion,
  parts: z
    .array(memberSchema.extend({ amount: portion }))
    .min(1)
    .max(maxTransferParts),
});
export const matchSchema = z.union([
  memberSchema.strict(),
  allocationSchema.strict(),
]);
export const pairSchema = z.object({
  first: z.string().min(1),
  second: z.string().min(1),
  revisions: z.tuple([revision, revision]),
});

// Keep raw provider data, notes and the audit trail out of both review surfaces.
function entry(tx: string, account: string, extra = "") {
  return `json_object('id',${tx}.id,'account_id',${tx}.account_id,
    'account_name',${account}.name,'currency',${account}.currency,
    'description',${tx}.description,'merchant',${tx}.merchant,'posted',${tx}.posted,
    'amount',${tx}.amount,'source',${tx}.source,'revision',${tx}.revision,
    'transfer_id',${tx}.transfer_id${extra})`;
}

type MatchesQuery = z.infer<typeof matchesQuery>;

function searchAmount(q: string) {
  const amount = q
    .replace(/[$,\s]/g, "")
    .replace(/^[+−-]/, "")
    .replace(/^\((.+)\)$/, "$1");
  return /^\d*\.?\d*$/.test(amount) && /\d/.test(amount) ? amount : "";
}

// Manual search includes same-account pairs. Suggestions and automatic
// matching still use the cross-account transfer_options view.
// Search individual entries before pairing them. An empty query starts from
// debits only. When both entries match the search, keep the debit's result.
function findPairs(
  db: D1Database,
  { page, limit, transaction_id, q }: MatchesQuery,
) {
  const args: string[] = [];
  let seeds = "SELECT * FROM transfer_eligible WHERE amount<0";
  if (q) {
    const amount = searchAmount(q);
    seeds = `SELECT e.id,e.account_id,e.posted,e.amount,e.currency FROM transfer_eligible e
      JOIN transactions t ON t.id=e.id JOIN accounts a ON a.id=e.account_id
      WHERE instr(lower(t.description||' '||t.merchant||' '||a.name||' '||e.posted),lower(?))>0
      ${amount ? "OR instr(printf('%.2f',abs(e.amount)/100.0),?)>0" : ""}`;
    args.push(q);
    if (amount) args.push(amount);
  }
  if (transaction_id) args.push(transaction_id, transaction_id);
  const order = "dismissed, distance, latest DESC, source_id, other_id";
  // Reuse text hits for deduplication. Look up the opposite amount via
  // tx_matching, then fetch full entries and tax flags for just this page.
  return db
    .prepare(
      `
    WITH seeds AS ${q ? "MATERIALIZED" : ""} (${seeds}), pairs AS (
      SELECT s.id source_id,o.id other_id,d.first_id IS NOT NULL dismissed,
        abs(julianday(s.posted)-julianday(o.posted)) distance,max(s.posted,o.posted) latest
      FROM seeds s CROSS JOIN transfer_eligible o
      LEFT JOIN transfer_dismissals d
        ON d.first_id=min(s.id,o.id) AND d.second_id=max(s.id,o.id)
      WHERE o.amount=-s.amount AND o.currency=s.currency
        ${q ? "AND (s.amount<0 OR o.id NOT IN (SELECT id FROM seeds))" : ""}
        ${transaction_id ? "AND (s.id=? OR o.id=?)" : ""}
      ORDER BY ${order} LIMIT ? OFFSET ?
    )
    SELECT ${entry("t", "a")} first_entry,${entry("u", "b")} second_entry,
      'suggestion' kind,p.dismissed,
      EXISTS(SELECT 1 FROM tax_payments WHERE transaction_id IN (p.source_id,p.other_id)) tax_payment
    FROM pairs p JOIN transactions t ON t.id=p.source_id JOIN accounts a ON a.id=t.account_id
    JOIN transactions u ON u.id=p.other_id JOIN accounts b ON b.id=u.account_id
    ORDER BY ${order}`,
    )
    .bind(...args, limit + 1, (page - 1) * limit);
}

function reviewPairs(
  db: D1Database,
  { page, limit, view, transaction_id }: MatchesQuery,
) {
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
      WHERE a.transfer_id IS NOT NULL AND l.allocated IS NULL AND a.deleted=0 AND b.deleted=0
        AND ${transaction_id ? "a.id=?" : "a.amount<0"}`);
    if (transaction_id) args.push(transaction_id);
    // Page by group, then collect its allocations only for visible results.
    parts.push(`SELECT a.id source_id,a.id other_id,'group' kind,0 tax_payment,a.posted,1 priority
      FROM transactions a JOIN transfer_links l ON l.transaction_id=a.id
      JOIN accounts acc ON acc.id=a.account_id
      WHERE l.allocated IS NOT NULL AND a.deleted=0 AND acc.archived=0
        AND ${
          transaction_id
            ? "a.id=?"
            : `a.id=(SELECT min(x.id) FROM transactions x JOIN accounts y ON y.id=x.account_id
          WHERE x.transfer_id=a.transfer_id AND y.archived=0)`
        }`);
    if (transaction_id) args.push(transaction_id);
  }
  return db
    .prepare(
      `
    WITH pairs AS (${parts.join(" UNION ALL ")})
    SELECT ${entry("t", "a")} first_entry,${entry("u", "b")} second_entry,p.kind,p.tax_payment,
      CASE WHEN p.kind='group' THEN (
        SELECT json_group_array(CASE WHEN acc.archived=1 THEN
          json_object('hidden',1,'id',m.id,'revision',m.revision,'allocated',l.allocated,
            'transfer_id',m.transfer_id,'currency',acc.currency)
          ELSE ${entry("m", "acc", ", 'allocated',l.allocated,'remainder_category',c.name")} END)
        FROM transactions m JOIN accounts acc ON acc.id=m.account_id
        JOIN transfer_links l ON l.transaction_id=m.id
        LEFT JOIN categories c ON c.id=l.original_category_id AND l.original_type<>'transfer'
        WHERE m.transfer_id=t.transfer_id AND m.deleted=0
      ) END members
    FROM pairs p JOIN transactions t ON t.id=p.source_id JOIN accounts a ON a.id=t.account_id
    JOIN transactions u ON u.id=p.other_id JOIN accounts b ON b.id=u.account_id
    WHERE a.archived=0 AND b.archived=0
    ORDER BY p.priority,p.posted DESC,p.source_id,p.other_id LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit + 1, (page - 1) * limit);
}

export async function transferMatches(
  db: D1Database,
  input: unknown,
): Promise<TransferMatches> {
  const query = matchesQuery.parse(input);
  const { view, limit } = query;
  const pairs = view === "find" ? findPairs(db, query) : reviewPairs(db, query);
  const { results } = await pairs.all<{
    first_entry: string;
    second_entry: string;
    kind: TransferPair["kind"] | "group";
    members?: string;
    tax_payment: number;
    dismissed?: number;
  }>();
  return {
    more: results.length > limit,
    items: results.slice(0, limit).map((row) => {
      if (row.kind === "group") {
        const members: NonNullable<TransferPair["members"]> = JSON.parse(
          row.members!,
        );
        return {
          outgoing: members.find((m) => m.allocated < 0)!,
          incoming: members.find((m) => m.allocated > 0)!,
          members,
          kind: "manual" as const,
          tax_payment: false,
        };
      }
      const a: TransferEntry = JSON.parse(row.first_entry);
      const b: TransferEntry = JSON.parse(row.second_entry);
      return {
        outgoing: a.amount < 0 ? a : b,
        incoming: a.amount < 0 ? b : a,
        kind: row.kind,
        tax_payment: !!row.tax_payment,
        ...(view === "find" ? { dismissed: !!row.dismissed } : {}),
      };
    }),
  };
}

export async function transferCandidates(
  db: D1Database,
  input: unknown,
): Promise<TransferCandidates> {
  const query = candidateQuery.parse(input);
  const { page, limit, account_id, q } = query;
  const saved = "transaction_id" in query;
  // Drafts borrow the active account's currency without creating a ledger row.
  // An empty amount lets the user pick either direction before filling the form.
  const source = saved
    ? "SELECT * FROM transfer_eligible WHERE id=?"
    : `SELECT ? id,id account_id,? amount,? posted,currency
       FROM accounts WHERE id=? AND archived=0`;
  const args: (string | number | null)[] = saved
    ? [query.transaction_id]
    : [
        query.exclude_id ?? null,
        query.draft_amount,
        query.draft_posted,
        query.draft_account_id,
      ];
  const amount = searchAmount(q);
  if (account_id) args.push(account_id);
  if (q) args.push(q);
  if (amount) args.push(amount);
  const { results } = await db
    .prepare(
      `
    WITH source AS (${source})
    SELECT ${entry("t", "a")} candidate,c.name category_name,
      d.first_id IS NOT NULL dismissed,
      EXISTS(SELECT 1 FROM tax_payments WHERE transaction_id IN (s.id,o.id)) tax_payment
    FROM source s CROSS JOIN transfer_eligible o
    JOIN transactions t ON t.id=o.id JOIN accounts a ON a.id=t.account_id
    LEFT JOIN categories c ON c.id=t.category_id
    LEFT JOIN transfer_dismissals d ON d.first_id=min(s.id,o.id) AND d.second_id=max(s.id,o.id)
    WHERE o.currency=s.currency
      ${
        query.mode === "allocate"
          ? "AND ((s.amount<0 AND o.amount>0) OR (s.amount>0 AND o.amount<0))"
          : saved || query.draft_amount
            ? "AND o.amount=-s.amount"
            : ""
      }
      ${
        !saved && query.exclude_id
          ? `AND o.id<>s.id AND EXISTS (
        SELECT 1 FROM transactions x JOIN accounts y ON x.account_id=y.id
        WHERE x.id=s.id AND x.deleted=0 AND x.transfer_id IS NULL AND y.archived=0
          AND (x.type='transfer' OR (x.amount<0 AND o.amount>0) OR (x.amount>0 AND o.amount<0))
      )`
          : ""
      }
      ${account_id ? "AND o.account_id=?" : ""}
      ${
        q
          ? `AND (instr(lower(t.description||' '||t.merchant||' '||a.name||' '||t.posted||' '||t.id||' '||coalesce(c.name,'')),lower(?))>0
        ${amount ? "OR instr(printf('%.2f',abs(o.amount)/100.0),?)>0" : ""})`
          : ""
      }
    ORDER BY dismissed,abs(julianday(s.posted)-julianday(o.posted)),o.posted DESC,o.id LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit + 1, (page - 1) * limit)
    .all<{
      candidate: string;
      category_name: string | null;
      dismissed: number;
      tax_payment: number;
    }>();
  return {
    more: results.length > limit,
    items: results.slice(0, limit).map((row) => ({
      ...JSON.parse(row.candidate),
      category_name: row.category_name,
      dismissed: !!row.dismissed,
      tax_payment: !!row.tax_payment,
    })),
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
