import {
  defaultTaxProfile,
  taxSchema,
  estimateTax,
  taxPeriods,
  type TaxProfile,
} from "../shared/tax";
import {
  dateSchema,
  tagSchema,
  paymentSchema,
  type Payment,
} from "../shared/models";
import type { Attachment } from "../shared/attachments";
import { Ledger } from "./ledger";
import { id, assert } from "./util";

// Keep the calculator and the supporting records on exactly the same scope.
const taxEntries = `FROM ledger_entries e
     JOIN transactions t ON t.id=e.transaction_id
     JOIN accounts a ON a.id=e.account_id
     LEFT JOIN categories c ON c.id=e.category_id
     WHERE e.deleted=0 AND e.pending=0 AND a.archived=0
     AND e.posted>=? AND e.posted<=? AND e.type IN ('income','expense')
     AND COALESCE(c.tax_treatment,'personal') NOT IN ('tax_payment','excluded')
     AND NOT EXISTS(SELECT 1 FROM tax_payments p WHERE p.transaction_id=t.id)
     AND EXISTS(SELECT 1 FROM json_each(t.tags) WHERE value=? COLLATE NOCASE)`;
const taxQuarter = `CASE WHEN substr(e.posted,6,5)<'04-01' THEN 1 WHEN substr(e.posted,6,5)<'06-01' THEN 2 WHEN substr(e.posted,6,5)<'09-01' THEN 3 ELSE 4 END`;

function taxScope(year: number, asOf: string, tag: string) {
  dateSchema.parse(asOf);
  tag = tagSchema.parse(tag);
  assert(
    asOf.startsWith(`${year}-`),
    400,
    "As-of date must be in the tax year",
  );
  return { tag, args: [`${year}-01-01`, asOf, tag] };
}

export async function taxLedger(
  ledger: Ledger,
  year: number,
  asOf: string,
  tag: string,
) {
  const { args } = taxScope(year, asOf, tag);
  const rows = await ledger.db
    .prepare(
      `SELECT ${taxQuarter} quarter,e.currency,e.type,SUM(e.amount) amount
       ${taxEntries} GROUP BY quarter,e.currency,e.type`,
    )
    .bind(...args)
    .all<TaxAmount>();
  return taxTotals(year, rows.results);
}

type TaxAmount = {
  quarter: number;
  currency: string;
  type: "income" | "expense";
  amount: number;
};

function taxTotals(year: number, rows: TaxAmount[]) {
  const periods = taxPeriods(year);
  const excludedCurrencies = new Set<string>();
  for (const row of rows) {
    if (row.currency !== "USD") {
      excludedCurrencies.add(row.currency);
      continue;
    }
    const period = periods[row.quarter - 1];
    if (row.type === "income") period.income += row.amount;
    else period.expenses -= row.amount;
    period.profit += row.amount;
  }
  return {
    periods,
    profit: periods.reduce((s, q) => s + q.profit, 0),
    excludedCurrencies: [...excludedCurrencies].sort(),
  };
}
export async function taxState(
  ledger: Ledger,
  year: number,
  scenario?: TaxProfile,
) {
  const saved = await ledger.db
    .prepare("SELECT value,revision FROM settings WHERE key=?")
    .bind("tax:" + year)
    .first<{ value: string; revision: number }>();
  const profile =
    scenario ??
    (saved
      ? taxSchema.parse(JSON.parse(saved.value))
      : defaultTaxProfile(year));
  const payments = (
    await ledger.db
      .prepare("SELECT * FROM tax_payments WHERE year=? ORDER BY paid_on")
      .bind(year)
      .all<Payment>()
  ).results;
  const { periods, profit, excludedCurrencies } = await taxLedger(
    ledger,
    year,
    profile.asOf,
    profile.transactionTag,
  );
  return {
    profile,
    revision: saved?.revision ?? 0,
    payments,
    ledgerProfit: profit,
    periods,
    excludedCurrencies,
    estimate: estimateTax(profile, payments, profit, periods),
  };
}
export async function saveTax(
  ledger: Ledger,
  input: unknown,
  revision: number,
) {
  const profile = taxSchema.parse(input);
  const key = "tax:" + profile.year;
  const guard = id();
  await ledger.db.batch([
    ledger.db
      .prepare(
        "INSERT INTO write_guards VALUES(?,COALESCE((SELECT revision FROM settings WHERE key=?),0)=?)",
      )
      .bind(guard, key, revision),
    ledger.db
      .prepare(
        "INSERT INTO settings(key,value,revision) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=settings.revision+1",
      )
      .bind(key, JSON.stringify(profile)),
    ledger.auditStatement("tax.save", key, null, profile),
    ledger.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  ]);
  return taxState(ledger, profile.year);
}
export function addPayment(ledger: Ledger, input: unknown, key?: string) {
  return savePayment(ledger, input, key);
}

export function updatePayment(
  ledger: Ledger,
  paymentId: string,
  input: unknown,
  original: unknown,
  key?: string,
) {
  return savePayment(ledger, input, key, {
    id: paymentId,
    ...paymentSchema.parse(original),
  });
}

async function savePayment(
  ledger: Ledger,
  input: unknown,
  key?: string,
  before?: Payment,
) {
  const data = paymentSchema.parse(input);
  const action = before ? "tax.payment.update" : "tax.payment";
  const request = await ledger.prepareRequest<Payment>(
    action,
    before ? { before, data } : data,
    key,
  );
  if (request.prior) return request.prior;
  const db = ledger.db;
  const paymentId = before?.id ?? id();
  const statements: D1PreparedStatement[] = [];
  const cleanup: D1PreparedStatement[] = [];
  function guard(sql: string, ...args: (string | number | null)[]) {
    const token = id();
    statements.push(
      db
        .prepare(`INSERT INTO write_guards VALUES(?,EXISTS(${sql}))`)
        .bind(token, ...args),
    );
    cleanup.push(db.prepare("DELETE FROM write_guards WHERE id=?").bind(token));
  }
  if (before) {
    const current = await db
      .prepare("SELECT id FROM tax_payments WHERE id=?")
      .bind(paymentId)
      .first();
    assert(current, 404, "Payment not found");
    // Check the version shown in the editor in the same batch as the write.
    guard(
      "SELECT 1 FROM tax_payments WHERE id=? AND year=? AND jurisdiction=? AND paid_on=? AND amount=? AND notes=? AND transaction_id IS ?",
      paymentId,
      before.year,
      before.jurisdiction,
      before.paid_on,
      before.amount,
      before.notes,
      before.transaction_id,
    );
  }
  if (data.transaction_id !== null) {
    const tx = await ledger.transaction(data.transaction_id);
    assert(
      tx.currency === "USD" &&
        tx.amount === -data.amount &&
        !tx.pending &&
        tx.type !== "transfer" &&
        !tx.transfer_id,
      400,
      "Choose a posted USD outflow for the same amount.",
    );
    const used = await db
      .prepare("SELECT id FROM tax_payments WHERE transaction_id=? AND id<>?")
      .bind(tx.id, paymentId)
      .first();
    assert(
      !used,
      409,
      "This transaction is already linked to another tax payment.",
    );
    guard(
      "SELECT 1 FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.id=? AND t.revision=? AND t.deleted=0 AND t.pending=0 AND t.amount=? AND a.currency='USD' AND a.archived=0",
      tx.id,
      tx.revision,
      -data.amount,
    );
  }
  const payment = { id: paymentId, ...data };
  const write = before
    ? "UPDATE tax_payments SET year=?,jurisdiction=?,paid_on=?,amount=?,notes=?,transaction_id=? WHERE id=?"
    : "INSERT INTO tax_payments(year,jurisdiction,paid_on,amount,notes,transaction_id,id) VALUES(?,?,?,?,?,?,?)";
  await db.batch([
    ...statements,
    db
      .prepare(write)
      .bind(
        data.year,
        data.jurisdiction,
        data.paid_on,
        data.amount,
        data.notes,
        data.transaction_id,
        paymentId,
      ),
    ledger.auditStatement(action, paymentId, before ?? null, data),
    ...request.statements(payment),
    ...cleanup,
  ]);
  return payment;
}

type TaxEntry = TaxAmount & {
  transaction_id: string;
  posted: string;
  category: string | null;
  account: string;
  merchant: string;
  description: string;
};

type TaxFile = Pick<
  Attachment,
  "id" | "transaction_id" | "filename" | "content_type" | "size"
>;

export async function taxPackage(
  ledger: Ledger,
  year: number,
  asOf: string,
  tag: string,
) {
  const scope = taxScope(year, asOf, tag);
  const db = ledger.db;
  // Read one consistent snapshot. Payment history follows the assigned tax
  // year, including payments made the following January. Files belong to
  // parents, so select them once even for transactions with many splits.
  const [rows, history, files, excluded] = await db.batch([
    db
      .prepare(
        `SELECT ${taxQuarter} quarter,e.transaction_id,e.posted,e.currency,
              e.type,e.amount,c.name category,t.merchant,t.description,
              a.name account
       ${taxEntries} AND e.currency='USD'
       ORDER BY e.posted,e.transaction_id,e.id`,
      )
      .bind(...scope.args),
    db
      .prepare(
        `SELECT year,jurisdiction,paid_on,amount,transaction_id
       FROM tax_payments WHERE year=? ORDER BY paid_on,id`,
      )
      .bind(year),
    db
      .prepare(
        `SELECT f.id,f.transaction_id,f.filename,f.content_type,f.size
       FROM transaction_attachments f
       WHERE f.state='ready' AND f.transaction_id IN (
         SELECT e.transaction_id ${taxEntries} AND e.currency='USD'
         UNION
         SELECT p.transaction_id FROM tax_payments p
         JOIN transactions t ON t.id=p.transaction_id
         JOIN accounts a ON a.id=t.account_id
         WHERE p.year=? AND t.deleted=0 AND a.archived=0
       ) ORDER BY f.transaction_id,f.created_at,f.id`,
      )
      .bind(...scope.args, year),
    db
      .prepare(
        `SELECT DISTINCT e.currency ${taxEntries} AND e.currency<>'USD' ORDER BY e.currency`,
      )
      .bind(...scope.args),
  ]);
  const entries = rows.results as TaxEntry[];
  const { periods, profit } = taxTotals(year, entries);
  return {
    year,
    asOf,
    tag: scope.tag,
    entries,
    periods,
    profit,
    payments: history.results as Omit<Payment, "id" | "notes">[],
    files: files.results as TaxFile[],
    excludedCurrencies: excluded.results.map(
      (row) => (row as { currency: string }).currency,
    ),
  };
}
