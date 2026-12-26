import { afterEach, expect, it, vi } from "vitest";
import {
  taxArchive,
  taxReports,
  type TaxPackage,
} from "../apps/finance/src/client/tax-package";
import { parseCSV } from "../apps/finance/src/shared/csv";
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
it("reconciles cash flows, clips the final period, and safely quotes spreadsheet cells", () => {
  const reports = new Map(taxReports(data, true).map((r) => [r.name, r.input]));
  const rows = (name: string) => parseCSV(reports.get(name)!);
  expect(reports.get("Summary.txt")).toContain("$92.00");
  expect(rows("Categories.csv").slice(1)).toEqual([
    ["Office", "0", "8", "-8"],
    ["Uncategorized", "100", "0", "100"],
  ]);
  expect(rows("Profit by period.csv").slice(1)).toEqual([
    ["Q1", "2026-01-01", "2026-03-31", "0", "0", "0"],
    ["Q2", "2026-04-01", "2026-04-30", "100", "8", "92"],
    ["Total", "2026-01-01", "2026-04-30", "100", "8", "92"],
  ]);
  expect(rows("Transactions.csv")[1]).toEqual([
    "2026-04-02",
    "Checking",
    entry.merchant,
    "'=2+2",
    "Office",
    "expense",
    "-10.5",
    "office",
  ]);
  expect(rows("Payments.csv")[1]).toEqual([
    "2026",
    "2027-01-12",
    "federal",
    "12",
    "",
  ]);
  expect(rows("Receipts.csv")[1][1]).toBe("Receipts/0001.pdf");
});

it("never requests files or lists filenames when attachments are off", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const zip = await taxArchive(
    data,
    false,
    new AbortController().signal,
    vi.fn(),
  );
  const text = await zip.text();
  expect(text).toContain("Transactions.csv");
  expect(text).not.toMatch(/Receipts.csv|receipt.pdf/);
  expect(fetcher).not.toHaveBeenCalled();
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
