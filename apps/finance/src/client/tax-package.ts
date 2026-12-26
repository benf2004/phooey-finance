import { downloadZip } from "client-zip";
import type { taxPackage } from "../server/taxes";
import { encodeCSV } from "../shared/csv";
import { formatMoney } from "../shared/money";

export type TaxPackage = Awaited<ReturnType<typeof taxPackage>>;
type Receipt = TaxPackage["files"][number];

const extensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["application/pdf", "pdf"],
]);

function receiptPath(file: Receipt, index: number) {
  // Only generated names enter the ZIP. Original names belong in the index.
  const extension = extensions.get(file.content_type);
  if (!extension) throw new Error("Unsupported attachment type.");
  return `Receipts/${String(index + 1).padStart(4, "0")}.${extension}`;
}

export function taxReports(data: TaxPackage, includeFiles: boolean) {
  const { year, asOf, tag, entries, periods, payments, files, profit } = data;
  const categories = new Map<
    string | null,
    { income: number; expenses: number }
  >();
  for (const row of entries) {
    const group = categories.get(row.category) ?? { income: 0, expenses: 0 };
    if (row.type === "income") group.income += row.amount;
    else group.expenses -= row.amount;
    categories.set(row.category, group);
  }
  const income = periods.reduce((sum, q) => sum + q.income, 0);
  const expenses = periods.reduce((sum, q) => sum + q.expenses, 0);
  const paid = (kind: "federal" | "state") =>
    payments.reduce(
      (sum, p) => sum + (p.jurisdiction === kind ? p.amount : 0),
      0,
    );
  const csv = (name: string, rows: unknown[][]) => ({
    name,
    input: encodeCSV(rows),
  });

  return [
    {
      name: "Summary.txt",
      input: `phooey! finance | ${year} tax preparation
${year}-01-01 through ${asOf} | Tag ${JSON.stringify(tag)} | USD

Income            ${formatMoney(income)}
Expenses          ${formatMoney(expenses)}
Net profit        ${formatMoney(profit)}

Federal paid      ${formatMoney(paid("federal"))}
State paid        ${formatMoney(paid("state"))}

Profit by period.csv follows the four periods on Quarterly taxes.
Categories.csv shows income and expenses net of refunds.
Transactions.csv has one row per included allocation. Signed amounts sum to net profit.
Only posted USD income and expenses in active accounts with the selected tag count.
Transfers, excluded categories and tax payments are omitted from profit.
Excluded currencies · ${data.excludedCurrencies.join(", ") || "None"}

Payments.csv includes all payments assigned to ${year}, even those paid after ${asOf}.
${includeFiles && files.length ? "Receipts.csv maps the attached files to transaction IDs in Transactions.csv and Payments.csv. Split transactions share their files." : "This package contains no attachments."}

Review these records with your tax preparer. They do not establish deductibility or calculate a tax return.
`,
    },
    csv("Profit by period.csv", [
      ["Period", "From", "Through", "Income USD", "Expenses USD", "Profit USD"],
      ...periods
        .filter((q) => q.start <= asOf)
        .map((q) => [
          "Q" + q.quarter,
          q.start,
          q.end > asOf ? asOf : q.end,
          q.income / 100,
          q.expenses / 100,
          q.profit / 100,
        ]),
      [
        "Total",
        year + "-01-01",
        asOf,
        income / 100,
        expenses / 100,
        profit / 100,
      ],
    ]),
    csv("Categories.csv", [
      ["Category", "Income USD", "Expenses USD", "Profit USD"],
      ...Array.from(categories, ([name, group]) => [
        name ?? "Uncategorized",
        group.income / 100,
        group.expenses / 100,
        (group.income - group.expenses) / 100,
      ]),
    ]),
    csv("Transactions.csv", [
      [
        "Posted",
        "Account",
        "Merchant",
        "Description",
        "Category",
        "Type",
        "Signed amount USD",
        "Transaction ID",
      ],
      ...entries.map((e) => [
        e.posted,
        e.account,
        e.merchant,
        e.description,
        e.category ?? "Uncategorized",
        e.type,
        e.amount / 100,
        e.transaction_id,
      ]),
    ]),
    csv("Payments.csv", [
      [
        "Tax year",
        "Paid on",
        "Jurisdiction",
        "Amount paid USD",
        "Transaction ID",
      ],
      ...payments.map((p) => [
        p.year,
        p.paid_on,
        p.jurisdiction,
        p.amount / 100,
        p.transaction_id,
      ]),
    ]),
    ...(includeFiles && files.length
      ? [
          csv("Receipts.csv", [
            ["Transaction ID", "File in ZIP", "Original name"],
            ...files.map((file, i) => [
              file.transaction_id,
              receiptPath(file, i),
              file.filename,
            ]),
          ]),
        ]
      : []),
  ];
}

export function taxArchive(
  data: TaxPackage,
  includeFiles: boolean,
  signal: AbortSignal,
  onFile: (index: number) => void,
) {
  async function* parts() {
    yield* taxReports(data, includeFiles);
    if (!includeFiles) return;
    for (const [i, file] of data.files.entries()) {
      signal.throwIfAborted();
      onFile(i + 1);
      const response = await fetch(
        `/api/transactions/${encodeURIComponent(file.transaction_id)}/attachments/${encodeURIComponent(file.id)}`,
        { signal, redirect: "error" },
      );
      const input = response.ok ? await response.blob() : null;
      if (input?.size !== file.size || input.type !== file.content_type)
        throw new Error(
          `Could not retrieve ${file.filename}. Retry or download without attachments.`,
        );
      yield { name: receiptPath(file, i), input };
    }
  }
  // Publish a download only once every requested attachment has arrived.
  return downloadZip(parts()).blob();
}
