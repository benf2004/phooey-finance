// Quote only. Count active Plaid Items across both apps on one subscription.
// Accounts sharing an Item count once. Customer-owned SimpleFIN is separate.
const monthlyFee = 1.5;
const included = 2;
const extraAnnualFee = 5;

export function managedSyncQuote(itemIds: Iterable<string>) {
  const connections = new Set(itemIds).size;
  return {
    monthlyUsd: connections ? monthlyFee : 0,
    extraAnnualUsd: Math.max(0, connections - included) * extraAnnualFee,
  };
}

export function managedSyncAnnualUsd(itemIds: Iterable<string>) {
  const { monthlyUsd, extraAnnualUsd } = managedSyncQuote(itemIds);
  return monthlyUsd * 12 + extraAnnualUsd;
}

export const managedSyncNotice = `Managed bank sync (unavailable) · +$${monthlyFee.toFixed(2)}/month for up to ${included} bank logins across both apps. Each extra login adds $${extraAnnualFee}/year. Multiple accounts under one login count once.`;
