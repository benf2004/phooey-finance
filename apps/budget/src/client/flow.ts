import type { Result } from "../model";
type Segment = {
  label: string;
  amount: number;
  categoryId?: string;
  kind: "income" | "expense" | "shortfall" | "refund" | "surplus";
};

// Negative spending (net refunds) supplies money to the period. Splits arrive
// already allocated by the same query used for the spending breakdown.
export function moneyFlow(report: Result["report"]) {
  const incoming: Segment[] = [];
  const outgoing: Segment[] = [];
  if (report.income > 0)
    incoming.push({ label: "Income", amount: report.income, kind: "income" });
  if (report.income < 0)
    outgoing.push({
      label: "Income reversal",
      amount: -report.income,
      kind: "expense",
    });
  for (const group of report.categories) {
    if (group.amount < 0)
      incoming.push({
        label: group.name + " refund",
        amount: -group.amount,
        categoryId: group.id,
        kind: "refund",
      });
    if (group.amount > 0)
      outgoing.push({
        label: group.name,
        amount: group.amount,
        categoryId: group.id,
        kind: "expense",
      });
  }
  if (report.net < 0)
    incoming.push({
      label: "Shortfall",
      amount: -report.net,
      kind: "shortfall",
    });
  if (report.net > 0)
    outgoing.push({ label: "Surplus", amount: report.net, kind: "surplus" });
  const total = incoming.reduce((a, b) => a + b.amount, 0);
  return { incoming, outgoing, total };
}
