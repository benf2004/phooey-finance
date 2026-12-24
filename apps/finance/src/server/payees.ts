import { z } from "zod";
import { payeeSchema, matchKey, type Payee } from "../shared/payees";
import { assert, id } from "./util";
import type { Ledger } from "./ledger";

export const catalogSchema = z.array(payeeSchema).superRefine((rows, ctx) => {
  const keys = new Map<string, string>(),
    ids = new Set<string>();
  for (const p of rows) {
    if (ids.has(p.id))
      ctx.addIssue({ code: "custom", message: "Duplicate payee." });
    ids.add(p.id);
    for (const s of [p.name, ...p.aliases]) {
      const key = matchKey(s);
      if (keys.has(key) && keys.get(key) !== p.id)
        ctx.addIssue({
          code: "custom",
          message: "A payee already uses this name or alias.",
        });
      keys.set(key, p.id);
    }
  }
});
export async function readPayees(db: D1Database) {
  const stored = await db
    .prepare("SELECT value,revision FROM settings WHERE key='finance-payees'")
    .first<{ value: string; revision: number }>();
  return {
    revision: stored?.revision ?? 0,
    rows: stored ? catalogSchema.parse(JSON.parse(stored.value)) : [],
  };
}
const changeSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  value: payeeSchema.omit({ id: true, revision: true }).nullable(),
  correction: z
    .object({ id: z.string(), revision: z.number().int().positive() })
    .optional(),
});
type Change = z.infer<typeof changeSchema>;
function guard(db: D1Database, sql: string, ...args: (string | number)[]) {
  const key = id();
  return [
    db
      .prepare("INSERT INTO write_guards VALUES(?,COALESCE((" + sql + "),0))")
      .bind(key, ...args),
    db.prepare("DELETE FROM write_guards WHERE id=?").bind(key),
  ];
}
// The workspace owns this catalog. Compare the snapshot inside the same batch
// to keep two concurrent creators from claiming the same alias.
async function prepareChange(ledger: Ledger, change: Change) {
  const db = ledger.db,
    { rows, revision } = await readPayees(db);
  const prior = rows.find((p) => p.id === change.id);
  assert(
    (prior?.revision ?? 0) === change.revision && (prior || change.value),
    409,
    "This payee changed. Refresh before saving.",
  );
  const next = change.value
    ? { ...change.value, id: change.id, revision: change.revision + 1 }
    : null;
  if (next?.category_id)
    assert(
      await db
        .prepare("SELECT id FROM categories WHERE id=? AND type!='transfer'")
        .bind(next.category_id)
        .first(),
      400,
      "Choose an income or expense category.",
    );
  const catalog = rows.filter((p) => p.id !== change.id);
  if (next) catalog.push(next);
  const value = JSON.stringify(catalogSchema.parse(catalog));
  assert(
    new TextEncoder().encode(value).length < 1_900_000,
    400,
    "The payee directory is full.",
  );
  const stmts = [
    ...guard(
      db,
      "SELECT COALESCE((SELECT revision FROM settings WHERE key='finance-payees'),0)=? AND (?='' OR EXISTS(SELECT 1 FROM categories WHERE id=? AND type!='transfer'))",
      revision,
      next?.category_id ?? "",
      next?.category_id ?? "",
    ),
    db
      .prepare(
        "INSERT INTO settings(key,value) VALUES('finance-payees',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=settings.revision+1",
      )
      .bind(value),
    ledger.auditStatement("payee.save", change.id, prior, next),
  ];
  return { prior, next, stmts };
}
export async function savePayee(
  ledger: Ledger,
  input: unknown,
  requestKey?: string,
) {
  const change = changeSchema.parse(input);
  const req = await ledger.prepareRequest<{ payee: Payee | null }>(
    "payee.save",
    change,
    requestKey,
  );
  if (req.prior) return req.prior;
  const { prior, next, stmts } = await prepareChange(ledger, change);
  if (change.correction) {
    const tx = change.correction;
    assert(next?.category_id, 400, "Choose a default category.");
    stmts.push(
      ...guard(
        ledger.db,
        "SELECT EXISTS(SELECT 1 FROM transactions WHERE id=? AND revision=? AND deleted=0 AND category_id=?)",
        tx.id,
        tx.revision,
        next.category_id,
      ),
      ledger.auditStatement("payee.correction", tx.id, prior, {
        revision: tx.revision,
        payee: next,
      }),
    );
  }
  const result = { payee: next };
  await ledger.db.batch([...stmts, ...req.statements(result)]);
  return result;
}
export async function undoCorrection(
  ledger: Ledger,
  input: unknown,
  requestKey?: string,
) {
  const data = z
    .object({
      id: z.string(),
      revision: z.number().int().positive(),
      payeeId: z.string().uuid().optional(),
    })
    .parse(input);
  const req = await ledger.prepareRequest<{ revision: number }>(
    "category.undo",
    data,
    requestKey,
  );
  if (req.prior) return req.prior;
  const db = ledger.db;
  const history = await db
    .prepare(
      "SELECT action,before_json,after_json FROM audit WHERE entity_id=? AND actor=? AND action IN ('transaction.update','payee.correction') AND json_extract(after_json,'$.revision')=? ORDER BY rowid DESC",
    )
    .bind(data.id, ledger.actor, data.revision)
    .all<{ action: string; before_json: string | null; after_json: string }>();
  const edit = history.results.find(
    (r) =>
      r.action === "transaction.update" &&
      JSON.parse(r.after_json).field === "category_id",
  );
  assert(edit?.before_json, 409, "This edit can no longer be undone.");
  const old = JSON.parse(edit.before_json);
  const entries = [
    ...guard(
      db,
      "SELECT EXISTS(SELECT 1 FROM transactions t JOIN accounts a ON t.account_id=a.id WHERE t.id=? AND t.revision=? AND t.deleted=0 AND a.archived=0)",
      data.id,
      data.revision,
    ),
  ];
  if (data.payeeId) {
    const saved = history.results.find(
      (r) =>
        r.action === "payee.correction" &&
        JSON.parse(r.after_json).payee.id === data.payeeId,
    );
    assert(saved, 409, "This default changed. Refresh to check the payee.");
    const updated = JSON.parse(saved.after_json).payee;
    const change = changeSchema.parse({
      id: updated.id,
      revision: updated.revision,
      value: saved.before_json ? JSON.parse(saved.before_json) : null,
    });
    entries.push(...(await prepareChange(ledger, change)).stmts);
  }
  const result = { revision: data.revision + 1 };
  await db.batch([
    ...entries,
    db
      .prepare(
        "UPDATE transactions SET category_id=?,type=?,user_edited=?,rule_id=?,revision=revision+1 WHERE id=?",
      )
      .bind(old.category_id, old.type, old.user_edited, old.rule_id, data.id),
    ledger.auditStatement(
      "category.undo",
      data.id,
      JSON.parse(edit.after_json),
      old,
    ),
    ...req.statements(result),
  ]);
  return result;
}
