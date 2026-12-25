// Quote only. Pass all active Plaid Items for one subscription across apps.
// Multiple imported accounts may refer to the same Item. SimpleFIN is separate.
const annualFee = 5;
const included = 2;
export function managedSyncAnnualUsd(itemIds: Iterable<string>) {
  const connections = new Set(itemIds).size;
  return connections
    ? annualFee * (1 + Math.max(0, connections - included))
    : 0;
}

export const managedSyncNotice = `Managed bank sync is unavailable. It would cost $${annualFee}/year for up to ${included} connections across your subscription, plus $${annualFee}/year for each additional connection. One bank login counts once, even if it covers several accounts.`;
