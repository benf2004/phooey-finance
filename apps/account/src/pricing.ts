export const trialDays = 30;
export const annualPrices = { budget: 10, finance: 15, bundle: 19 } as const;
export type Plan = keyof typeof annualPrices;
export const isPlan = (value: unknown): value is Plan =>
  typeof value === "string" && Object.hasOwn(annualPrices, value);

export function isAnnualPrice(
  price: {
    active: boolean;
    currency: string;
    unit_amount: number | null;
    recurring?: {
      interval: string;
      interval_count: number;
      usage_type?: string;
    } | null;
  },
  plan: Plan,
  allowArchived = false,
) {
  return (
    (allowArchived || price.active === true) &&
    price.currency === "usd" &&
    price.unit_amount === annualPrices[plan] * 100 &&
    price.recurring?.interval === "year" &&
    price.recurring.interval_count === 1 &&
    (!price.recurring.usage_type || price.recurring.usage_type === "licensed")
  );
}
