import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { unzipSync, strFromU8 } from "fflate";
import { demo } from "../src/demo";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import { applyActions } from "../src/actions";
import { plannedAmount } from "../src/planned-postings";
import { paymentMatches } from "../src/client/edits";
import { locationState } from "../src/client/identity";
import { Context, type Workspace } from "../src/client/workspace";
import { Payees } from "../src/client/Payees";
import { Wealth } from "../src/client/Wealth";
import { blankTemplate, templateHeaders } from "../src/client/portable";
import { inferMapping, previewCSV } from "../src/server/import-plan";
import {
  datedWealth,
  wealthHistory,
  previewPrices,
  projectionSeries,
} from "../src/client/wealth-view";
import { projection, validateWealth } from "../src/wealth";
import { parseCSV } from "../../../packages/shared/csv";

const day = "2026-12-23";
function sample() {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 11, 23, 12));
    return demo();
  } finally {
    vi.useRealTimers();
  }
}

describe("Organize, register and matching", () => {
  it("keeps both old navigation paths and direct links to every tab", () => {
    for (const prefix of ["#", "#demo/"]) {
      for (const page of [
        "budget",
        "plan",
        "payees",
        "organize",
        "tags",
        "rules",
      ]) {
        expect(locationState(prefix + page)).toMatchObject({
          page,
          demo: prefix === "#demo/",
        });
      }
      expect(locationState(prefix + "organize/categories").page).toBe(
        "organize",
      );
      expect(locationState(prefix + "organize/payees").page).toBe("payees");
    }
  });
  it("shows the original scheduled date again when a link is cleared", () => {
    const d = sample();
    const bill = d.bills[0];
    const occurrence = bill.id + ":" + bill.due;
    d.transactions[0].occurrence = occurrence;
    bill.skipped = ["2027-01-24"];
    bill.changed = [{ date: "2027-02-24", amount: -7550 }];
    const other = paymentMatches(d, bill.accountId, day).filter(
      (m) => m.bill.id === bill.id,
    );
    expect(other.map((m) => m.date)).toEqual(["2027-02-24"]);
    expect(plannedAmount(bill, other[0].date)).toBe(-7550);
    expect(
      paymentMatches(d, bill.accountId, day, occurrence)
        .filter((m) => m.bill.id === bill.id)
        .map((m) => m.date),
    ).toEqual([bill.due, "2027-02-24"]);
    expect(paymentMatches(d, "savings", day, occurrence)).toEqual([]);
  });
  it("keeps viewers out of editors while preserving browsing", () => {
    const data = sample();
    const value = {
      data,
      edit: false,
      today: day,
      day,
      demo: true,
      result: calculate(data, day),
    } as Workspace;
    const html = renderToStaticMarkup(
      <Context.Provider value={value}>
        <Payees />
        <Payees tab="rules" />
        <Payees tab="payees" />
        <Payees tab="tags" />
        <Wealth />
      </Context.Provider>,
    );
    expect(html).toContain("Juniper Café");
    expect(html).toContain("Home loan");
    expect(html).not.toMatch(
      /Add (category|rule|payee|tag|asset|debt)|Rename Housing|Move up|role="switch"/,
    );
  });
});

describe("Budget data templates", () => {
  it("writes only header cells, with no related sheets or private IDs", () => {
    expect(parseCSV(blankTemplate("csv") as string)).toEqual([templateHeaders]);
    const book = unzipSync(blankTemplate("xlsx") as Uint8Array);
    expect(
      Object.keys(book).filter((k) => k.startsWith("xl/worksheets/")),
    ).toEqual(["xl/worksheets/sheet1.xml"]);
    const xml = strFromU8(book["xl/worksheets/sheet1.xml"]);
    expect(xml.match(/<row /g)).toHaveLength(1);
    expect(
      Array.from(xml.matchAll(/<t [^>]+>(.*?)<\/t>/g), (m) => m[1]),
    ).toEqual(templateHeaders);
    expect(xml).not.toContain("ID");
  });
  it("recognizes an account name, blank fallback and previous account IDs", () => {
    const text =
      templateHeaders.join(",") +
      "\n2026-12-09,Juniper Books,-24.50,Groceries,,Savings,USD\n2026-12-08,Payroll,20\n2026-12-09,Tea,-4,,,Missing";
    const rows = previewCSV(sample(), { text, accountId: "checking" }).rows;
    expect(rows[0]).toMatchObject({
      amount: -2450,
      accountId: "savings",
      type: "expense",
      categoryId: "cat1",
    });
    expect(rows[1]).toMatchObject({
      amount: 2000,
      accountId: "checking",
      type: "income",
    });
    expect(rows[2].error).toMatch(/existing account/);
    expect(inferMapping([...templateHeaders, "Account ID"]).account).toBe(
      templateHeaders.length,
    );
    const data = sample();
    data.accounts[0].name = "savings";
    const preview = (header: string) =>
      previewCSV(data, {
        text: "Date,Payee,Amount," + header + "\n2026-12-08,Fuel,-22,savings",
        accountId: "checking",
      }).rows[0];
    expect(preview("Account ID").accountId).toBe("savings");
    expect(preview("Account").error).toContain("Multiple accounts");
  });
});

describe("One dated portfolio for charts and detail", () => {
  it("reconciles the original accounts and the sample investment, property and amortizing debt", () => {
    const data = sample();
    validateWealth(data);
    const original = { ...data, assets: [], prices: [] };
    const previous = datedWealth(original, "2026-11-30");
    const accounts = datedWealth(original, day);
    expect(previous.total).toBe(1602380);
    expect(accounts.rows.map((r) => r.amount)).toEqual([951891, 780000]);
    expect(accounts.total).toBe(1731891);
    const full = wealthHistory(data, day);
    expect(full.at(-1)).toMatchObject({
      total: 12302307,
      assets: 32955891,
      debts: 20653584,
    });
    expect(full.at(-2)!.day).toBe("2026-11-30");
    const payment = data
      .assets!.find((a) => a.kind === "loan")!
      .activity!.at(-1)!;
    expect(full.at(-2)!.debts! - full.at(-1)!.debts!).toBe(
      payment.amount - payment.interest!,
    );
    for (const s of full)
      expect(s.rows.reduce((sum, r) => sum + r.amount!, 0)).toBe(s.total);
  });
  it("excludes watch items, replaces a linked account once and marks missing rates and prices as gaps", () => {
    const d = initial(day);
    expect(datedWealth(d, day).total).toBe(0);
    d.accounts = [
      {
        id: "other",
        kind: "asset",
        date: "2026-11-01",
        name: "Other",
        currency: "EUR",
        balance: 7000,
      },
    ];
    d.assets = [
      {
        id: "h",
        kind: "holding",
        date: "2026-11-01",
        name: "Holding",
        symbol: "PARK",
        units: "10",
        cost: 300,
        currency: "EUR",
        accountId: "other",
      },
      {
        id: "w",
        kind: "watch",
        name: "Watch",
        currency: "USD",
        date: day,
        cost: 0,
      },
    ];
    expect(datedWealth(d, day).rows).toHaveLength(1);
    expect(datedWealth(d, day).total).toBeNull();
    applyActions(d, {
      kind: "price",
      value: {
        id: "p",
        assetId: "h",
        date: "2026-12-01",
        amount: 500,
        source: "manual",
      },
    });
    expect(datedWealth(d, day).total).toBeNull();
    applyActions(d, {
      kind: "rate",
      value: {
        id: "r",
        date: "2026-12-10",
        from: "EUR",
        to: "USD",
        value: "1.1",
        source: "manual",
      },
    });
    const series = wealthHistory(d, day);
    expect(series.at(-2)!.total).toBeNull();
    expect(series.at(-1)!.total).toBe(5500);
    expect(series.at(-1)!.items[0].stale).toBe(true);
    d.accounts[0].excluded = true;
    expect(datedWealth(d, day).rows).toHaveLength(0);
  });
  it("previews invalid and duplicate prices and leaves projection inputs isolated", () => {
    const d = sample();
    const before = JSON.stringify(d);
    const rows = previewPrices(
      d,
      "Symbol,Date,Price,Currency\nPARK,2026-12-22,107.42,USD\nPARK,2026-12-22,10,USD\nBAD,2026-11-11,12,USD\nPARK,2026-03-20,1,USD",
    );
    expect(rows[0].value?.amount).toBe(10742);
    expect(rows.slice(1).every((r) => !!r.error)).toBe(true);
    const total = datedWealth(d, day).total!;
    for (const deposit of [0, 150000])
      expect(projectionSeries(total, deposit, 20, 4.5)?.at(-1)).toBe(
        projection(total, deposit, 20, 4.5),
      );
    expect(projectionSeries(total, 0, 2.5, 3)).toBeNull();
    expect(JSON.stringify(d)).toBe(before);
  });
});
