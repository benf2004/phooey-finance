import type { Transaction } from "../shared/models";
import type { Ledger } from "./ledger";
import { AppError, assert, id } from "./util";

type Entry = Pick<
  Transaction,
  "id" | "revision" | "type" | "category_id" | "amount" | "transfer_id"
>;
type Candidate = Entry &
  Pick<Transaction, "account_id" | "currency" | "pending"> & {
    has_splits: number;
  };
type LinkedEntry = Entry & {
  original_type: Transaction["type"] | null;
  original_category_id: string | null;
  archived: number;
};

const changed =
  "A transaction or its matches changed. Refresh before continuing.";

// The guard, snapshots, both sides of the transfer and audit entries commit together.
async function commit(ledger: Ledger, statements: D1PreparedStatement[]) {
  try {
    await ledger.db.batch(statements);
  } catch (error) {
    if (String(error).includes("CHECK constraint"))
      throw new AppError(409, changed);
    throw error;
  }
}

// For a draft the caller inserts/updates the first row in this same D1 batch.
// Recheck both rows after that write, before any matcher can see the new entry.
export async function prepareTransfer(
  ledger: Ledger,
  a: string,
  b: string,
  expected?: [number, number],
  automatic = false,
  draft?: Candidate,
) {
  assert(a !== b, 400, "Select two different transactions");
  const { db } = ledger;
  const { results } = await db
    .prepare(
      `SELECT t.id,t.account_id,t.amount,t.type,t.category_id,t.pending,t.revision,t.transfer_id,
      a.currency,EXISTS(SELECT 1 FROM splits WHERE transaction_id=t.id) has_splits
     FROM transactions t JOIN accounts a ON a.id=t.account_id
     WHERE t.id IN (?,?) AND t.deleted=0 AND a.archived=0`,
    )
    .bind(a, b)
    .all<Candidate>();
  const left = draft ?? results.find((row) => row.id === a);
  const right = results.find((row) => row.id === b);
  assert(left && right, 404, "Transaction not found");
  assert(
    !expected ||
      (left.revision === expected[0] && right.revision === expected[1]),
    409,
    changed,
  );
  if (
    !expected &&
    !automatic &&
    left.transfer_id &&
    left.transfer_id === right.transfer_id
  )
    return { transfer_id: left.transfer_id, statements: [] };
  assert(
    left.account_id !== right.account_id &&
      left.currency === right.currency &&
      left.amount === -right.amount &&
      left.amount !== 0,
    400,
    "Transfers need equal opposite amounts in different accounts with the same currency",
  );
  assert(
    !left.pending && !right.pending,
    400,
    "Wait for both transactions to post before linking them.",
  );
  assert(
    !left.has_splits &&
      !right.has_splits &&
      !left.transfer_id &&
      !right.transfer_id,
    400,
    "Transactions must be unsplit and unlinked",
  );

  const guard = id();
  const transfer = id();
  // A third candidate or a dismissal can arrive without changing either revision.
  const checkMatch = automatic
    ? "AND EXISTS(SELECT 1 FROM automatic_transfer_pairs WHERE outgoing_id=? AND incoming_id=?)"
    : "";
  const ordered = left.amount < 0 ? [a, b] : [b, a];
  const statements = [
    db
      .prepare(
        `INSERT INTO write_guards VALUES(?,EXISTS(
         SELECT 1 FROM transfer_eligible x JOIN transfer_eligible y
           ON x.account_id<>y.account_id AND x.currency=y.currency AND x.amount=-y.amount
         WHERE x.id=? AND x.revision=? AND y.id=? AND y.revision=?) ${checkMatch})`,
      )
      .bind(
        guard,
        a,
        left.revision,
        b,
        right.revision,
        ...(automatic ? ordered : []),
      ),
    db
      .prepare(
        `INSERT INTO transfer_links(transaction_id,transfer_id,original_type,original_category_id,automatic)
       SELECT id,?,type,category_id,? FROM transactions WHERE id IN (?,?)`,
      )
      .bind(transfer, +automatic, a, b),
    db
      .prepare(
        "UPDATE transactions SET transfer_id=?,type='transfer',category_id=NULL,revision=revision+1 WHERE id IN (?,?)",
      )
      .bind(transfer, a, b),
    ledger.auditStatement("transfer.link", a, left, {
      transfer_id: transfer,
      other: b,
      automatic,
    }),
    ledger.auditStatement("transfer.link", b, right, {
      transfer_id: transfer,
      other: a,
      automatic,
    }),
  ];
  if (!automatic)
    statements.push(
      db
        .prepare(
          "DELETE FROM transfer_dismissals WHERE first_id=MIN(?,?) AND second_id=MAX(?,?)",
        )
        .bind(a, b, a, b),
    );
  statements.push(
    db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  );
  return { transfer_id: transfer, statements };
}

export async function linkTransfer(
  ledger: Ledger,
  a: string,
  b: string,
  expected?: [number, number],
  automatic = false,
) {
  const { transfer_id, statements } = await prepareTransfer(
    ledger,
    a,
    b,
    expected,
    automatic,
  );
  try {
    if (statements.length) await commit(ledger, statements);
  } catch (error) {
    // A background match may have completed after a legacy client submitted both IDs.
    if (
      !automatic &&
      !expected &&
      error instanceof AppError &&
      error.status === 409
    ) {
      const linked = await ledger.db
        .prepare(
          `SELECT a.transfer_id FROM transactions a JOIN transactions b ON b.transfer_id=a.transfer_id
         WHERE a.id=? AND b.id=? AND a.deleted=0 AND b.deleted=0`,
        )
        .bind(a, b)
        .first<{ transfer_id: string }>();
      if (linked) return linked;
    }
    throw error;
  }
  return { transfer_id };
}

// Older links only kept the previous classification in their audit entry.
async function original(ledger: Ledger, row: LinkedEntry) {
  if (row.original_type)
    return {
      type: row.original_type,
      category: row.original_category_id,
      known: true,
    };
  const prior = await ledger.db
    .prepare(
      `SELECT json_extract(before_json,'$.type') type,
            json_extract(before_json,'$.category_id') category
     FROM audit WHERE entity_id=? AND action='transfer.link'
       AND json_valid(before_json) AND json_valid(after_json)
       AND json_extract(after_json,'$.transfer_id')=? LIMIT 1`,
    )
    .bind(row.id, row.transfer_id)
    .first<{ type: string; category: string | null }>();
  if (prior && ["income", "expense", "transfer"].includes(prior.type))
    return { ...prior, known: true };
  return {
    type: row.amount < 0 ? "expense" : "income",
    category: null,
    known: false,
  };
}

export async function unlinkTransfer(
  ledger: Ledger,
  key: string,
  revision?: number,
  otherRevision?: number,
) {
  const { db } = ledger;
  // A temporarily hidden bank account may still be the other half of a visible link.
  const { results } = await db
    .prepare(
      `SELECT t.id,t.revision,t.type,t.category_id,t.amount,t.transfer_id,a.archived,
       l.original_type,l.original_category_id
     FROM transactions t JOIN accounts a ON a.id=t.account_id
     LEFT JOIN transfer_links l ON l.transaction_id=t.id AND l.transfer_id=t.transfer_id
     WHERE (t.id=? OR t.transfer_id=(SELECT transfer_id FROM transactions WHERE id=?)) AND t.deleted=0`,
    )
    .bind(key, key)
    .all<LinkedEntry>();
  const tx = results.find((row) => row.id === key && !row.archived);
  const other = results.find((row) => row.id !== key);
  assert(tx, 404, "Transaction not found");
  assert(
    tx.transfer_id,
    revision === undefined ? 400 : 409,
    "Transaction is not linked",
  );
  assert(
    other && results.length === 2,
    409,
    "The transfer does not have exactly two entries.",
  );
  assert(
    (revision === undefined || tx.revision === revision) &&
      (otherRevision === undefined || other.revision === otherRevision),
    409,
    changed,
  );
  const [first, second] = await Promise.all([
    original(ledger, tx),
    original(ledger, other),
  ]);
  const guard = id();
  await commit(ledger, [
    db
      .prepare(
        `INSERT INTO write_guards VALUES(?,(SELECT COUNT(*)=2 FROM transactions
       WHERE transfer_id=? AND deleted=0 AND ((id=? AND revision=?) OR (id=? AND revision=?))))`,
      )
      .bind(guard, tx.transfer_id, key, tx.revision, other.id, other.revision),
    db
      .prepare(
        `WITH prior(id,type,category_id,known) AS (VALUES (?,?,?,?),(?,?,?,?))
       UPDATE transactions AS t SET transfer_id=NULL,type=p.type,category_id=c.id,
         reviewed=CASE WHEN p.known=0 OR (p.category_id IS NOT NULL AND c.id IS NULL)
                  THEN 0 ELSE t.reviewed END, revision=t.revision+1
       FROM prior p LEFT JOIN categories c ON c.id=p.category_id AND c.type=p.type
       WHERE t.id=p.id`,
      )
      .bind(
        key,
        first.type,
        first.category,
        +first.known,
        other.id,
        second.type,
        second.category,
        +second.known,
      ),
    // The link-clear trigger also removes both snapshots, including on account deletion.
    db
      .prepare(
        "INSERT OR IGNORE INTO transfer_dismissals(first_id,second_id) VALUES(MIN(?,?),MAX(?,?))",
      )
      .bind(key, other.id, key, other.id),
    ledger.auditStatement("transfer.unlink", key, tx, { other: other.id }),
    ledger.auditStatement("transfer.unlink", other.id, other, { other: key }),
    db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
  ]);
  return { unlinked: true };
}
