import type { Data } from "./model";
export function clearFinances(data: Data) {
  delete data.settings.activated;
  Object.assign(data, {
    accounts: [],
    transactions: [],
    observations: [],
    bills: [],
    assets: [],
    rates: [],
    prices: [],
    templates: [],
    trash: [],
    edits: [],
    goals: [],
    budgets: [],
    envelopes: [],
    allocations: [],
    reviews: [],
    funding: [],
    projects: [],
    views: [],
    plans: [],
    overrides: [],
    targets: [],
  });
  data.rules = data.rules.filter((r) => !r.accountId && !r.groupId);
}
