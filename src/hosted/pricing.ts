export const annualPriceUsd = 19;

export function isAnnualPrice(price: {
  active: boolean;
  currency: string;
  unit_amount: number | null;
  recurring?: { interval: string; interval_count: number } | null;
}) {
  return (
    price.active &&
    price.currency === "usd" &&
    price.unit_amount === annualPriceUsd * 100 &&
    price.recurring?.interval === "year" &&
    price.recurring.interval_count === 1
  );
}
