import type { Filters } from "../shared/models";

// Drill-downs classify each allocation,
// including its own category, rather than just the parent transaction.
export const businessEntry = `e.type IN ('income','expense')
 AND coalesce(c.tax_treatment,'personal') NOT IN ('excluded','tax_payment')
 AND (c.tax_treatment IN ('business_income','business_expense')
 OR EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value='Business' COLLATE NOCASE))`;

// NULL means no allocation matched. A zero contribution can be a valid
// purchase and refund, so don't check the amount for truthiness.
export function contributionQuery(f: Filters) {
  const clauses = ["e.transaction_id=t.id", "e.pending=0"];
  const args: string[] = [];
  if (f.flow === "net") clauses.push("e.type <> 'transfer'");
  else if (f.flow) {
    clauses.push("e.type=?");
    args.push(f.flow);
  }
  if (f.type) {
    clauses.push("e.type=?");
    args.push(f.type);
  }
  if (f.category === "uncategorized") clauses.push("e.category_id IS NULL");
  else if (f.category) {
    clauses.push("e.category_id=?");
    args.push(f.category);
  }
  if (f.tax)
    clauses.push(
      "COALESCE(c.tax_treatment,'personal') NOT IN ('excluded','tax_payment')",
      "NOT EXISTS (SELECT 1 FROM tax_payments p WHERE p.transaction_id=t.id)",
    );
  if (f.business) clauses.push(businessEntry);
  return {
    sql: `(SELECT SUM(e.amount) FROM ledger_entries e
           LEFT JOIN categories c ON c.id=e.category_id
           WHERE ${clauses.join(" AND ")})`,
    args,
  };
}
