import { describe, it, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { encodeCSV } from "../../../packages/shared/csv";
import { demo } from "../src/demo";
import {
  workbook,
  transactionRows,
  statementText,
} from "../src/client/portable";
import {
  applyImport,
  prepareImport,
  previewCSV,
} from "../src/server/import-plan";
import { planRestore, backupEnvelope } from "../src/backup";

describe("portable ledger", () => {
  it("creates formula-safe CSV and typed Excel cells, keeping paired transfers, signed amounts, tags and splits", async () => {
    const d = demo(),
      a = d.accounts[0],
      b = d.accounts[1],
      date = a.date;
    d.transactions = [
      {
        id: "t",
        date,
        accountId: a.id,
        payee: "=untrusted",
        amount: -201,
        type: "expense",
        note: "First\nline",
        tags: ["Tea"],
        splits: [
          { amount: -200, categoryId: "cat1" },
          { amount: -1, categoryId: "cat0" },
        ],
      },
      {
        id: "one",
        date,
        accountId: a.id,
        payee: "To savings",
        amount: -10,
        type: "transfer",
        transferId: "pair",
      },
      {
        id: "two",
        date,
        accountId: b.id,
        payee: "From checking",
        amount: 10,
        type: "transfer",
        transferId: "pair",
      },
    ];
    const cells = transactionRows(d, d.transactions);
    const text = encodeCSV(cells);
    expect(text).toContain("'=untrusted");
    const xml = strFromU8(
      unzipSync(workbook(cells))["xl/worksheets/sheet1.xml"],
    );
    expect(xml).not.toContain("<f>");
    expect(xml).toContain(">=untrusted</t>");
    expect(xml).toContain("<v>-2.01</v>");
    const original = structuredClone(d.transactions);
    d.transactions = [];
    const input = { accountId: a.id, text };
    const batch = await prepareImport(d, input);
    applyImport(d, batch.staged, "job");
    expect(d.transactions).toMatchObject(original);
    expect(previewCSV(d, input).rows.every((r) => r.exact)).toBe(true);
    await expect(
      prepareImport({ ...d, transactions: [] }, { ...input, skipRows: [4] }),
    ).rejects.toThrow(/transfer/);
  });
  it("normalizes OFX and YNAB exports without executing any scripts", () => {
    const d = demo(),
      preview = (text: string) =>
        previewCSV(d, {
          accountId: d.accounts[0].id,
          text: statementText(text),
        }).rows[0];
    expect(
      preview(
        "<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>20260102123456<TRNAMT>-1.40<FITID>xyz<NAME>Market</STMTTRN></BANKTRANLIST></OFX>",
      ),
    ).toMatchObject({
      date: "2026-01-02",
      amount: -140,
      entry: { reference: "xyz" },
    });
    expect(
      preview(
        'Date,Payee,Outflow,Inflow,Memo\n2026-04-01,Market,"$1,230.15",$0.00,Food',
      ),
    ).toMatchObject({ amount: -123015, entry: { note: "Food" } });
  });
  it("restores legacy and versioned data, prevents source authority injection and merges repeated IDs idempotently", () => {
    const d = demo(),
      archive = backupEnvelope(d);
    const oldBalance = d.accounts[0].balance;
    d.accounts[0].balance = 1;
    const first = planRestore(d, { ...archive, credentials: "drop" }, "merge");
    expect(first.conflicts).toHaveLength(1);
    expect(first.next.accounts[0].balance).toBe(1);
    const next = planRestore(d, archive, "merge", {
      [first.conflicts[0].key]: "backup",
    }).next;
    expect(next.accounts[0].balance).toBe(oldBalance);
    expect(planRestore(next, archive, "merge").added).toBe(0);
    expect(planRestore(next, d, "replace").next.accounts[0].balance).toBe(1);
    expect(() => planRestore(d, { ...archive, version: 5 }, "merge")).toThrow();
  });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
it.runIf(process.env.MONEY_JARS)(
  "converts an offline synthetic Jet ledger into the normal preview, skipping unsupported rows",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "budget-jet-"));
    try {
      const source = join(dir, "sample.mny"),
        dest = join(dir, "export");
      const run = (...args: string[]) =>
        execFileSync(
          "java",
          ["--class-path", process.env.MONEY_JARS + "/*", ...args],
          { encoding: "utf8" },
        );
      run("tests/MoneyFixture.java", source);
      const before = readFileSync(source);
      expect(run("scripts/MoneyCsv.java", source, dest)).toContain("Skipped 1");
      expect(readFileSync(source).equals(before)).toBe(true);
      const d = demo();
      const text = readFileSync(join(dest, "account-7-1.csv"), "utf8");
      expect(text).toContain("'=formula");
      expect(
        previewCSV(d, { accountId: d.accounts[0].id, text }).rows,
      ).toMatchObject([
        {
          date: "2026-06-03",
          amount: -501,
          payee: "Coffee, Inc.",
          entry: { note: "=formula", reference: "money-7-3" },
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("preserves mixed zero and three decimal imports across CSV, XLSX and JSON", async () => {
  const d = demo();
  d.transactions = [];
  // This fixture replaces both sample accounts with foreign-currency ones.
  // Keep a separate USD account for the existing USD envelope.
  d.accounts.push({ ...d.accounts[0], id: "usd" });
  d.funding = [{ id: "household", accounts: ["usd"], days: 30 }];
  Object.assign(d.accounts[0], { currency: "JPY", precision: 0 });
  Object.assign(d.accounts[1], { currency: "BHD", precision: 3 });
  const accountId = d.accounts[0].id;
  const text =
    'Account ID,Date,Payee,Amount,Currency\nchecking,2026-02-01,Tea,"(¥1,100)",JPY\nsavings,2026-02-01,Salary,BHD 900.007,BHD';
  const input = { text, accountId };
  const { staged } = await prepareImport(d, input);
  applyImport(d, staged, "test");
  expect(d.transactions.map((t) => t.amount)).toEqual([-1100, 900007]);
  const cells = transactionRows(d, d.transactions);
  expect(cells.map((r) => r[2])).toEqual(["Amount", -1100, 900.007]);
  const xml = strFromU8(unzipSync(workbook(cells))["xl/worksheets/sheet1.xml"]);
  expect(xml).toContain("<v>-1100</v>");
  expect(xml).toContain("<v>900.007</v>");
  const empty = { ...d, transactions: [] };
  const copy = planRestore(empty, backupEnvelope(d), "replace");
  expect(copy.next.transactions.map((t) => t.amount)).toEqual([-1100, 900007]);
  expect(
    previewCSV(empty, { accountId, text: encodeCSV(cells) }).rows.map(
      (r) => r.amount,
    ),
  ).toEqual([-1100, 900007]);
  const wrong = "Date,Payee,Amount\n2026-02-01,Tea,1.001";
  expect(previewCSV(empty, { accountId, text: wrong }).rows[0].error).toMatch(
    /JPY/,
  );
  const statement = statementText(
    "<OFX><CURDEF>BHD<STMTTRN><DTPOSTED>20260501<TRNAMT>10.00<NAME>Work</STMTTRN></OFX>",
  );
  expect(
    previewCSV(empty, { accountId, text: statement }).rows[0].error,
  ).toMatch(/currency/);
  const changed = structuredClone(empty);
  Object.assign(changed.accounts[0], { currency: "BHD", precision: 3 });
  expect(() => applyImport(changed, staged, "conflict")).toThrow(/account/);
});
