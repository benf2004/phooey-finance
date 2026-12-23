import type { TaxEstimate, TaxProfile } from "../shared/tax";
import type { Payment } from "../shared/models";

// The estimator supplies cumulative balances by jurisdiction. Attribute a
// payment to the first applicable date for its jurisdiction. Keep payments
// after the final due date in the annual history only.
export function quarterRows(
  profile: TaxProfile,
  estimate: TaxEstimate,
  payments: Payment[],
) {
  const rows = estimate.periods.map((period, i) => {
    const federal = estimate.federalSchedule[i];
    const state = estimate.stateSchedule[i];
    const history = payments.filter((payment) => {
      if (payment.year !== profile.year) return false;
      const schedule =
        payment.jurisdiction === "federal"
          ? estimate.federalSchedule
          : estimate.stateSchedule;
      return schedule.findIndex((q) => q.due >= payment.paid_on) === i;
    });
    const paid = history.reduce((sum, p) => sum + p.amount, 0);
    const active = period.start <= profile.asOf;
    const target = federal.target + state.target;
    const prior = i
      ? estimate.federalSchedule[i - 1].shortfall +
        estimate.stateSchedule[i - 1].shortfall
      : 0;
    const unpaid = federal.shortfall + state.shortfall;
    const status = !active
      ? "Future"
      : !unpaid
        ? paid
          ? "Paid"
          : target > 0
            ? "Covered"
            : "No payment"
        : paid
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
      active,
      target,
      prior,
      unpaid,
      status,
    };
  });
  return rows;
}
