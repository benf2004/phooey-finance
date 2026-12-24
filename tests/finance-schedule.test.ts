import { expect, it } from "vitest";
import { quarterRows, roundedTax } from "../apps/finance/src/client/tax-schedule";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";
import { defaultTaxProfile, estimateTax, taxPeriods } from "../apps/finance/src/shared/tax";
import type { Transaction } from "../apps/finance/src/shared/models";

it("rounds tax balances separately, including half dollars and reductions", () => {
  expect(roundedTax(1049, 2049)).toBe(3000);
  expect(roundedTax(1050, 2050)).toBe(3200);
  expect(roundedTax(-1050)).toBe(-1100);
  expect(roundedTax(-49)).toBe(0);
});

it("keeps the quarter change separate from paid and carried estimates after payment", () => {
  const p = { ...defaultTaxProfile(2026), asOf: "2026-12-23" };
  const periods = taxPeriods(2026).map((q, i) => ({
    ...q,
    profit: [1442850, 1057900, 1730850, 2576600][i],
  }));
  const payments = [297700, 213100, 300000].map((amount, i) => ({
    id: String(i),
    amount,
    year: 2026,
    jurisdiction: "federal" as const,
    paid_on: p.federalDueDates[i],
    transaction_id: null,
    notes: "",
  }));
  const estimate = estimateTax(p, payments, 6808200, periods);
  expect(estimate).toMatchObject({
    profit: 6808200,
    total: 1503300,
    paidFederal: 810800,
    remainingFederal: 692500,
  });
  const rows = quarterRows(p, estimate, payments);
  expect(rows.map((r) => r.status)).toEqual([
    "Paid",
    "Paid",
    "Partial",
    "Current",
  ]);
  expect(rows[0]).toMatchObject({ target: 297700, paid: 297700, unpaid: 0 });
  expect(rows[3]).toMatchObject({
    prior: 89300,
    paid: 0,
    target: 603200,
    unpaid: 692500,
  });
});
it("shows reductions, inactive periods and separate federal and state payment dates", () => {
  const p = {
    ...defaultTaxProfile(2026),
    asOf: "2026-05-31",
    stateMode: "flat" as const,
    stateRate: 0.0445,
  };
  p.stateDueDates[0] = "2026-04-26";
  const periods = taxPeriods(2026).map((q, i) => ({
    ...q,
    profit: [10000, -2000, 0, 0][i],
  }));
  const payments = (["federal", "state"] as const).map((jurisdiction, i) => ({
    id: String(i),
    amount: 100,
    year: 2026,
    jurisdiction,
    paid_on: "2026-04-22",
    transaction_id: null,
    notes: "",
  }));
  const rows = quarterRows(
    p,
    estimateTax(p, payments, 8000, periods),
    payments,
  );
  expect(rows[0].history).toEqual([payments[1]]);
  expect(rows[1].history).toEqual([payments[0]]);
  expect(rows[1].target).toBe(-389);
  expect(rows[2]).toMatchObject({ active: false, status: "Future" });
});

it("applies sorting and search to all preview records before paging at 50", () => {
  const api = createPreviewApi("2026-12-23");
  const items = (path: string) =>
    (api("/transactions?" + path) as { items: Transaction[] }).items;
  const { total } = api("/transactions") as { total: number };
  for (let i = total; i < 137; i++)
    api("/transactions", {
      method: "POST",
      body: JSON.stringify({
        description: "Extra " + i,
        posted: "2026-01-01",
        amount: -1000000 - i,
        type: "expense",
        account_id: "checking",
      }),
    });
  const pages = [1, 2, 3].map((page) =>
    items("sort=amount&direction=asc&page=" + page),
  );
  expect(pages.map((rows) => rows.length)).toEqual([50, 50, 37]);
  const all = pages.flat();
  expect(new Set(all.map((t) => t.id)).size).toBe(137);
  expect(all.every((t, i) => !i || all[i - 1].amount <= t.amount)).toBe(true);
  expect(items("q=Extra+136")).toHaveLength(1);
});
