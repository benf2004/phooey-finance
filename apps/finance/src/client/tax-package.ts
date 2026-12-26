import { downloadZip } from "client-zip";
import type { taxPackage } from "../server/taxes";
import { excelDate, excelFile, type Sheet } from "./tax-xlsx";
import { dateRangeLabel } from "./report-selection";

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

type Line = Sheet["lines"][number];
const date = (day: string) => new Date(day + "T00:00:00Z");
const usd = (formula: string, cents: number) => ({
  formula,
  value: cents / 100,
});
const gap: Line = { cells: [], height: 8 };
function heading(name: string, title: string, width: number): Line[] {
  return [
    gap,
    {
      cells: [title, ...Array(width - 2).fill(""), "phooey! finance"],
      style: "title",
      height: 32,
    },
    { cells: [name], style: "note" },
    gap,
  ];
}

function detail(
  name: string,
  title: string,
  note: string,
  widths: number[],
  headers: string[],
  rows: Line["cells"][],
): Sheet {
  const lastColumn = String.fromCharCode(65 + widths.length);
  return {
    name,
    widths,
    filter: rows.length ? `B6:${lastColumn}${rows.length + 6}` : undefined,
    lines: [
      ...heading(name, title, widths.length),
      { cells: [note], style: "note", height: 23 },
      { cells: headers, style: "header", height: 25 },
      ...rows.map((cells, i) => ({ cells, striped: i % 2 === 1 })),
      ...(!rows.length ? [{ cells: ["No records"] }] : []),
    ],
  };
}

type Totals = { income: number; expenses: number };
function totalsRow(
  first: number,
  last: number,
  columns: "EFG" | "CDE",
  totals: Totals,
): Line {
  const amounts = [
    totals.income,
    totals.expenses,
    totals.income - totals.expenses,
  ];
  return {
    style: "total",
    height: 26,
    cells: [
      "Total",
      ...(columns === "EFG" ? ["", ""] : []),
      ...Array.from(columns, (col, i) =>
        usd(`SUM(${col}${first}:${col}${last})`, amounts[i]),
      ),
    ],
  };
}

export function taxSheets(data: TaxPackage, includeFiles: boolean): Sheet[] {
  const { year, asOf, tag, entries, periods, payments, files } = data;
  const scope = dateRangeLabel(year + "-01-01", asOf);
  const end = Math.max(7, entries.length + 6);
  // The ranges share one row per included allocation, including refunds.
  const tx = (column: string) => `Transactions!$${column}$7:$${column}$${end}`;
  const byType = (type: string) => `${tx("G")},${tx("F")},"${type}"`;
  const summary: Sheet = {
    name: "Summary",
    widths: [20, 19, 19, 22, 22, 22],
    lines: [
      ...heading("Summary", `${year} tax preparation`, 6),
      { cells: [`${scope}     Tag  ${tag}`], style: "note" },
      gap,
      {
        cells: ["Profit by period (USD)", "", "", "", "", ""],
        style: "section",
        section: true,
        height: 23,
      },
      gap,
      {
        cells: [
          "Period",
          "From",
          "Through",
          "Income",
          "Expenses",
          "Net profit",
        ],
        style: "header",
        height: 24,
      },
    ],
  };
  const totals = { income: 0, expenses: 0 };
  for (const q of periods.filter((p) => p.start <= asOf)) {
    const n = summary.lines.length + 1;
    const bounds = `${tx("B")},">="&C${n},${tx("B")},"<="&D${n}`;
    summary.lines.push({
      striped: q.quarter % 2 === 0,
      cells: [
        "Q" + q.quarter,
        date(q.start),
        date(q.end > asOf ? asOf : q.end),
        usd(`SUMIFS(${byType("Income")},${bounds})`, q.income),
        usd(`-SUMIFS(${byType("Expense")},${bounds})`, q.expenses),
        usd(`E${n}-F${n}`, q.profit),
      ],
    });
    totals.income += q.income;
    totals.expenses += q.expenses;
  }
  summary.lines.push(totalsRow(10, summary.lines.length, "EFG", totals));
  const paymentEnd = Math.max(7, payments.length + 6);
  const paid = (kind: "Federal" | "State") =>
    usd(
      `SUMIF(Payments!$D$7:$D$${paymentEnd},"${kind}",Payments!$E$7:$E$${paymentEnd})`,
      payments.reduce(
        (s, p) => s + (p.jurisdiction === kind.toLowerCase() ? p.amount : 0),
        0,
      ),
    );
  const paymentDates = `Payments!$C$7:$C$${paymentEnd}`;
  // The API sorts payments by payment date.
  const paymentDate = (first: boolean): Line["cells"][number] => {
    if (!payments.length) return "";
    const payment = first ? payments[0] : payments[payments.length - 1];
    return {
      formula: `${first ? "MIN" : "MAX"}(${paymentDates})`,
      value: excelDate(date(payment.paid_on)),
      format: "totalDate",
    };
  };
  const paidRow = summary.lines.length + 5;
  summary.lines.push(
    gap,
    {
      cells: [`Tax payments for ${year} (USD)`, "", "", "", "", ""],
      style: "section",
      section: true,
      height: 23,
    },
    gap,
    {
      cells: [
        "Payments",
        "First paid",
        "Last paid",
        "Federal",
        "State",
        "Total paid",
      ],
      style: "header",
      height: 24,
    },
    {
      cells: [
        {
          formula: `COUNT(${paymentDates})`,
          value: payments.length,
          format: "totalCount",
        },
        paymentDate(true),
        paymentDate(false),
        paid("Federal"),
        paid("State"),
        usd(
          `SUM(E${paidRow}:F${paidRow})`,
          payments.reduce((s, p) => s + p.amount, 0),
        ),
      ],
      style: "total",
      height: 26,
    },
    {
      cells: [
        `Includes all payments assigned to ${year}, even those made after the reporting period.`,
      ],
      style: "note",
    },
    gap,
    {
      cells: ["What’s included", "", "", "", "", ""],
      style: "section",
      section: true,
      height: 23,
    },
    {
      style: "normal",
      cells: [
        "Profit includes posted USD income and expenses with the selected tag in active accounts.",
      ],
    },
    {
      style: "normal",
      cells: [
        "Transfers, tax payments, pending entries and excluded categories do not count toward profit.",
      ],
    },
  );
  if (data.excludedCurrencies.length)
    summary.lines.push({
      style: "normal",
      cells: ["Excluded currencies  " + data.excludedCurrencies.join(", ")],
    });
  if (includeFiles && files.length)
    summary.lines.push({
      style: "normal",
      cells: [
        "Use the Receipts tab to match files in the ZIP to their transaction IDs.",
      ],
    });

  const groups = new Map<string, Totals>();
  const labels = new Set(entries.map((e) => e.category));
  let uncategorized = "Uncategorized";
  while (labels.has(uncategorized)) uncategorized += " (no category)";
  const transactions = detail(
    "Transactions",
    "Income and expenses",
    "Each included split has its own row. Expenses are negative and refunds are positive.",
    [18, 25, 32, 30, 16, 22, 46, 45],
    [
      "Posted",
      "Account",
      "Merchant",
      "Category",
      "Type",
      "Amount (USD)",
      "Description",
      "Transaction ID",
    ],
    entries.map((e) => {
      const name = e.category ?? uncategorized;
      const group = groups.get(name) ?? { income: 0, expenses: 0 };
      if (e.type === "income") group.income += e.amount;
      else group.expenses -= e.amount;
      groups.set(name, group);
      return [
        date(e.posted),
        e.account,
        e.merchant,
        name,
        e.type === "income" ? "Income" : "Expense",
        e.amount / 100,
        e.description,
        e.transaction_id,
      ];
    }),
  );
  const categories = detail(
    "Categories",
    "Profit by category",
    "Expenses reflect refunds. Each amount comes from the Transactions tab.",
    [40, 23, 23, 23],
    ["Category", "Income (USD)", "Expenses (USD)", "Net profit (USD)"],
    Array.from(groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, g], i) => {
        const n = i + 7;
        // EXACT keeps case and literal wildcards in category names significant.
        const byCategory = (kind: string) =>
          `SUMPRODUCT(--EXACT(${tx("E")},B${n}),--(${tx("F")}="${kind}"),${tx("G")})`;
        return [
          name,
          usd(byCategory("Income"), g.income),
          usd("-" + byCategory("Expense"), g.expenses),
          usd(`C${n}-D${n}`, g.income - g.expenses),
        ];
      }),
  );
  if (groups.size)
    categories.lines.push(totalsRow(7, groups.size + 6, "CDE", totals));

  const sheets = [
    summary,
    categories,
    transactions,
    detail(
      "Payments",
      `${year} tax payments`,
      "A blank transaction ID means the payment has no linked ledger entry.",
      [16, 19, 20, 23, 45],
      ["Tax year", "Paid on", "Jurisdiction", "Paid (USD)", "Transaction ID"],
      payments.map((p) => [
        String(p.year),
        date(p.paid_on),
        p.jurisdiction === "state" ? "State" : "Federal",
        p.amount / 100,
        p.transaction_id ?? "",
      ]),
    ),
  ];
  if (includeFiles && files.length)
    sheets.push(
      detail(
        "Receipts",
        "Receipts and invoices",
        "Find the transaction ID on the Transactions or Payments tab. Splits share their source documents.",
        [30, 46, 45],
        ["File in ZIP", "Original name", "Transaction ID"],
        files.map((file, i) => [
          receiptPath(file, i),
          file.filename,
          file.transaction_id,
        ]),
      ),
    );
  return sheets;
}

export async function taxArchive(
  data: TaxPackage,
  includeFiles: boolean,
  signal: AbortSignal,
  onFile: (index: number) => void,
) {
  const name = `phooey-tax-${data.asOf}`;
  const workbook = await excelFile(taxSheets(data, includeFiles));
  if (!includeFiles || !data.files.length)
    return { filename: name + ".xlsx", blob: workbook };
  async function* parts() {
    yield { name: name + ".xlsx", input: workbook };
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
  return { filename: name + ".zip", blob: await downloadZip(parts()).blob() };
}
