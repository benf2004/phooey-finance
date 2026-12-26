import { expect, it } from "vitest";
import {
  defaultTaxProfile,
  estimateTax,
  taxPeriods,
  taxSchema,
} from "../apps/finance/src/shared/tax";
import {
  quarterRows,
  upcomingTaxes,
} from "../apps/finance/src/client/tax-schedule";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";

const profile = {
  ...defaultTaxProfile(2026),
  asOf: "2026-05-31",
  stateMode: "flat" as const,
  stateRate: 0.05,
  stateWithholding: 1000,
  statePaymentFrequency: "annual" as const,
  stateAnnualDueDate: "2027-04-20",
};
const periods = taxPeriods(2026).map((q) => ({ ...q, profit: 100000 }));
const payment = {
  id: "deposit",
  year: 2026,
  jurisdiction: "state" as const,
  amount: 1345,
  paid_on: "2026-04-10",
  notes: "",
  transaction_id: "linked",
};

it("keeps existing plans quarterly and saves the annual option per tax year", () => {
  const { statePaymentFrequency, stateAnnualDueDate, ...legacy } = profile;
  expect(taxSchema.parse(legacy)).toMatchObject({
    statePaymentFrequency: "quarterly",
    stateAnnualDueDate: null,
  });
  const api = createPreviewApi("2026-05-31");
  api("/taxes/2026", {
    method: "PUT",
    body: JSON.stringify({ profile, revision: 0 }),
  });
  expect(api("/taxes/2026")).toMatchObject({
    profile: {
      statePaymentFrequency,
      stateAnnualDueDate,
      stateDueDates: profile.stateDueDates,
    },
  });
  expect(api("/taxes/2025")).toMatchObject({
    profile: { statePaymentFrequency: "quarterly" },
  });
});

it("keeps the full state estimate and exact payments separate from federal installments", () => {
  const payments = [
    payment,
    {
      ...payment,
      id: "federal",
      jurisdiction: "federal" as const,
      amount: 301,
      transaction_id: null,
    },
    {
      ...payment,
      id: "following-year",
      paid_on: "2027-04-20",
      amount: 7655,
      transaction_id: null,
    },
    { ...payment, id: "other-year", year: 2025, transaction_id: null },
  ];
  const annual = estimateTax(profile, payments, 0, periods);
  const quarterly = estimateTax(
    { ...profile, statePaymentFrequency: "quarterly" },
    payments,
    0,
    periods,
  );
  expect(annual.federalSchedule).toEqual(quarterly.federalSchedule);
  expect(annual.stateTotal).toBe(quarterly.stateTotal);
  expect(annual).toMatchObject({
    stateTotal: 10000,
    paidState: 9000,
    remainingState: 0,
    paidFederal: 301,
  });
  expect(annual.stateSchedule).toEqual([
    {
      quarter: null,
      due: "2027-04-20",
      target: 10000,
      cumulativeTarget: 10000,
      paidByDue: 9000,
      shortfall: 0,
    },
  ]);
  const rows = quarterRows(profile, annual, payments);
  expect(rows[0]).toMatchObject({ paidFederal: 301, paidState: 0, paid: 301 });
  expect(rows[1]).toMatchObject({
    paidFederal: 0,
    paidState: 1345,
    history: [payment],
  });
  for (const row of rows) {
    expect(row.state).toBeNull();
    expect(row.target).toBe(row.federal.target);
    expect(row.unpaid).toBe(row.federal.shortfall);
  }
});

it("tracks annual liability without guessing a date or allocating a state payment to federal", () => {
  const undated = { ...profile, stateAnnualDueDate: null };
  const estimate = estimateTax(undated, [payment], 0, periods);
  expect(estimate.stateSchedule).toEqual([]);
  expect(estimate.remainingState).toBe(7655);
  const rows = quarterRows(undated, estimate, [payment]);
  expect(rows[1].status).toBe("Current");
  expect(rows[1].paidState).toBe(payment.amount);
  expect(
    upcomingTaxes([{ profile: undated, estimate }], "2026-05-31").state,
  ).toBeUndefined();
});

it("only combines estimates on a shared deadline and handles a later annual deadline", () => {
  const estimate = estimateTax(profile, [], 0, periods);
  const plans = [{ profile, estimate }];
  expect(upcomingTaxes(plans, "2026-05-31").total).toBe(
    estimate.federalSchedule[1].target,
  );
  expect(upcomingTaxes(plans, "2027-03-01")).toMatchObject({
    next: { jurisdiction: "state", due: "2027-04-20" },
    total: 10000,
  });
  expect(upcomingTaxes(plans, "2027-04-21").next).toBeUndefined();
  const sameDay = {
    ...profile,
    stateAnnualDueDate: profile.federalDueDates[1],
  };
  expect(
    upcomingTaxes(
      [{ profile: sameDay, estimate: estimateTax(sameDay, [], 0, periods) }],
      "2026-05-31",
    ).total,
  ).toBe(estimate.federalSchedule[1].target + 10000);
});
