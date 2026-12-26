import { afterEach, expect, it, vi } from "vitest";
import {
  taxArchive,
  taxSheets,
  type TaxPackage,
} from "../apps/finance/src/client/tax-package";
import { taxPeriods } from "../apps/finance/src/shared/tax";

const entry = {
  posted: "2026-04-02",
  account: "Checking",
  category: "Office",
  merchant: 'A, "B"',
  description: "=2+2",
  transaction_id: "office",
  type: "expense" as const,
  currency: "USD",
  quarter: 2,
  amount: -1050,
};
const data: TaxPackage = {
  year: 2026,
  tag: "Business",
  asOf: "2026-04-30",
  excludedCurrencies: ["GBP"],
  entries: [
    entry,
    { ...entry, transaction_id: "refund", amount: 250 },
    {
      ...entry,
      transaction_id: "client",
      type: "income",
      category: null,
      amount: 10000,
    },
  ],
  payments: [
    {
      year: 2026,
      jurisdiction: "federal",
      paid_on: "2027-01-12",
      amount: 1200,
      transaction_id: null,
    },
  ],
  periods: taxPeriods(2026).map((q) =>
    q.quarter === 2 ? { ...q, income: 10000, expenses: 800, profit: 9200 } : q,
  ),
  profit: 9200,
  files: [
    {
      id: "a",
      filename: "../../receipt.pdf",
      content_type: "application/pdf",
      transaction_id: "office",
      size: 20,
    },
  ],
};

afterEach(() => vi.unstubAllGlobals());
const download = (input: TaxPackage, files = false) =>
  taxArchive(input, files, new AbortController().signal, vi.fn());

it("links profit to the date, category, type and amount columns and clips the last period", () => {
  const sheets = taxSheets(data, true);
  expect(sheets.map((s) => s.name)).toEqual([
    "Summary",
    "Categories",
    "Transactions",
    "Payments",
    "Receipts",
  ]);
  const [summary, categories, transactions, payments, receipts] = sheets;
  expect(transactions.filter).toBe("B6:I9");
  expect(transactions.lines[5].cells.slice(0, 6)).toEqual([
    "Posted",
    "Account",
    "Merchant",
    "Category",
    "Type",
    "Amount (USD)",
  ]);
  expect(transactions.lines[6].cells).toEqual([
    new Date("2026-04-02"),
    "Checking",
    entry.merchant,
    "Office",
    "Expense",
    -10.5,
    "=2+2",
    "office",
  ]);
  expect(summary.lines[10].cells).toEqual([
    "Q2",
    new Date("2026-04-01"),
    new Date("2026-04-30"),
    {
      formula:
        'SUMIFS(Transactions!$G$7:$G$9,Transactions!$F$7:$F$9,"Income",Transactions!$B$7:$B$9,">="&C11,Transactions!$B$7:$B$9,"<="&D11)',
      value: 100,
    },
    expect.objectContaining({ value: 8 }),
    { formula: "E11-F11", value: 92 },
  ]);
  expect(summary.lines[11].cells[5]).toEqual({
    formula: "SUM(G10:G11)",
    value: 92,
  });
  expect(categories.lines[6].cells[2]).toEqual({
    formula:
      '-SUMPRODUCT(--EXACT(Transactions!$E$7:$E$9,B7),--(Transactions!$F$7:$F$9="Expense"),Transactions!$G$7:$G$9)',
    value: 8,
  });
  expect(categories.lines[8].cells[3]).toEqual({
    formula: "SUM(E7:E8)",
    value: 92,
  });
  expect(payments.lines[6].cells).toEqual([
    "2026",
    new Date("2027-01-12"),
    "Federal",
    12,
    "",
  ]);
  expect(summary.lines[16].cells[5]).toEqual({
    formula: "SUM(E17:F17)",
    value: 12,
  });
  expect(receipts.lines[6].cells).toEqual([
    "Receipts/0001.pdf",
    "../../receipt.pdf",
    "office",
  ]);
});

it("downloads one Excel workbook, preserves literal text and omits attachment metadata", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { filename, blob } = await download(data);
  expect(filename).toBe("phooey-tax-2026-04-30.xlsx");
  expect(blob.type).toBe(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  // client-zip stores these XML parts uncompressed.
  const bytes = await blob.text();
  expect(bytes).toContain("xl/workbook.xml");
  expect(bytes).toContain('t="inlineStr"><is><t xml:space="preserve">=2+2</t>');
  expect(bytes).toContain("A, &quot;B&quot;");
  expect(bytes).toContain('<autoFilter ref="B6:I9"/>');
  expect(bytes).toContain('state="frozen"');
  expect(bytes).not.toMatch(/\.csv|sheet5.xml|receipt.pdf|<f>=2\+2/);
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the workbook and indexed files together when attachments are selected", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(new Uint8Array(20), {
          headers: { "Content-Type": "application/pdf" },
        }),
    ),
  );
  const { filename, blob } = await download(data, true);
  expect(filename).toBe("phooey-tax-2026-04-30.zip");
  const bytes = await blob.text();
  expect(bytes).toContain("phooey-tax-2026-04-30.xlsx");
  expect(bytes).toContain("Receipts/0001.pdf");
  expect(bytes).toContain('sheet name="Receipts"');
  expect(bytes).not.toContain(".csv");
  expect((await download({ ...data, files: [] }, true)).filename).toMatch(
    /\.xlsx$/,
  );
});

it("handles empty schedules without invalid ranges or placeholder payment dates", () => {
  const [summary, categories, tx, payments] = taxSheets(
    {
      ...data,
      entries: [],
      payments: [],
      periods: taxPeriods(2026),
      profit: 0,
      files: [],
    },
    false,
  );
  for (const sheet of [categories, tx, payments])
    expect(sheet.filter).toBeUndefined();
  expect(summary.lines[16].cells.slice(1, 3)).toEqual(["", ""]);
  expect(summary.lines[10].cells[3]).toMatchObject({
    value: 0,
    formula: expect.stringContaining("Transactions!$G$7:$G$7"),
  });
});

it("fails the download if an attachment disappeared or was truncated", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response("short", {
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
  );
  for (let i = 0; i < 2; i++)
    await expect(
      taxArchive(data, true, new AbortController().signal, vi.fn()),
    ).rejects.toThrow("Could not retrieve");
});
