import {
  annualStatePayments,
  type TaxEstimate,
  type TaxProfile,
} from "../shared/tax";
import type { Payment } from "../shared/models";

// Round each jurisdiction independently for display only. Keep the underlying
// amounts in cents for ledger matching, payment history, and calculations.
export function roundedTax(federal: number, state = 0) {
  const round = (cents: number) =>
    Math.sign(cents) * Math.round(Math.abs(cents) / 100) * 100;
  return round(federal) + round(state) || 0;
}

// The estimator supplies cumulative balances by jurisdiction. Attribute a
// quarterly payment to its first applicable deadline. In annual mode, show
// state payments in their actual tax period, or only in YTD outside the year.
export function quarterRows(
  profile: TaxProfile,
  estimate: TaxEstimate,
  payments: Payment[],
) {
  const annual = annualStatePayments(profile);
  const rows = estimate.periods.map((period, i) => {
    const federal = estimate.federalSchedule[i];
    const state = annual ? null : estimate.stateSchedule[i];
    const history = payments.filter((payment) => {
      if (payment.year !== profile.year) return false;
      if (annual && payment.jurisdiction === "state")
        return period.start <= payment.paid_on && payment.paid_on <= period.end;
      const schedule =
        payment.jurisdiction === "federal"
          ? estimate.federalSchedule
          : estimate.stateSchedule;
      return schedule.findIndex((q) => q.due >= payment.paid_on) === i;
    });
    const paidFederal = history.reduce(
      (sum, p) => (p.jurisdiction === "federal" ? sum + p.amount : sum),
      0,
    );
    const paidState = history.reduce(
      (sum, p) => (p.jurisdiction === "state" ? sum + p.amount : sum),
      0,
    );
    const paid = paidFederal + paidState;
    const installmentPaid = annual ? paidFederal : paid;
    const active = period.start <= profile.asOf;
    const target = federal.target + (state?.target ?? 0);
    const prior = i
      ? roundedTax(
          estimate.federalSchedule[i - 1].shortfall,
          annual ? 0 : estimate.stateSchedule[i - 1].shortfall,
        )
      : 0;
    const unpaid = federal.shortfall + (state?.shortfall ?? 0);
    const status = !active
      ? "Future"
      : !unpaid
        ? installmentPaid
          ? "Paid"
          : target > 0
            ? "Covered"
            : "No payment"
        : installmentPaid
          ? "Partial"
          : profile.asOf <= period.end
            ? "Current"
            : "Unpaid";
    return {
      period,
      federal,
      state,
      history,
      paid,
      paidFederal,
      paidState,
      active,
      target,
      prior,
      unpaid,
      status,
    };
  });
  return rows;
}

// The next payment may be for a prior tax year. Only combine targets that
// actually share the next deadline.
export function upcomingTaxes(
  plans: { profile: TaxProfile; estimate: TaxEstimate }[],
  today: string,
) {
  const deadlines = plans
    .flatMap(({ profile, estimate }) => [
      ...estimate.federalSchedule.map((q) => ({
        ...q,
        profile,
        jurisdiction: "federal" as const,
      })),
      ...(profile.stateMode === "none"
        ? []
        : estimate.stateSchedule.map((q) => ({
            ...q,
            profile,
            jurisdiction: "state" as const,
          }))),
    ])
    .filter((q) => q.due >= today)
    .sort((a, b) => a.due.localeCompare(b.due));
  const next = deadlines[0];
  const federal = deadlines.find((q) => q.jurisdiction === "federal");
  const state = deadlines.find((q) => q.jurisdiction === "state");
  const total = deadlines
    .filter((q) => q.due === next.due)
    .reduce((sum, q) => sum + roundedTax(q.target), 0);
  return { next, federal, state, total };
}
