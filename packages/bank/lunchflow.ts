import { readLimited } from "./simplefin";

// Personal API keys are scoped to this one origin. Never follow a redirect,
// and never include response bodies or provider URLs in a thrown error.
export class LunchFlowError extends Error {
  constructor(public status: number) {
    super("Lunch Flow unavailable");
  }
}
type Credential = string | { bearer: string };
async function request(key: Credential, path: string) {
  const base =
    typeof key === "string"
      ? "https://lunchflow.app/api/v1"
      : "https://www.lunchflow.app/api/platform/v1";
  const headers = new Headers({ Accept: "application/json" });
  if (typeof key === "string") headers.set("x-api-key", key);
  else headers.set("Authorization", "Bearer " + key.bearer);
  const response = await fetch(base + "/accounts" + path, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new LunchFlowError(response.status);
  const body = await readLimited(response, 4_000_000);
  if (!body) throw new LunchFlowError(502);
  return JSON.parse(body);
}
const date = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);
const amount = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) return value;
  throw new LunchFlowError(502);
};
const id = (value: unknown) => {
  if (
    (typeof value === "string" && value.length > 0) ||
    Number.isSafeInteger(value)
  )
    return "lf:" + value;
  throw new LunchFlowError(502);
};
export async function lunchFlow(key: Credential, params: URLSearchParams) {
  const list = await request(key, "");
  if (!Array.isArray(list.accounts)) throw new LunchFlowError(502);
  const selected = new Set(params.getAll("account"));
  const accounts: unknown[] = [],
    errors: string[] = [];
  const query = new URLSearchParams({
    from: date(Number(params.get("start-date"))),
    to: date(Number(params.get("end-date"))),
    include_pending: "true",
  });
  for (const account of list.accounts) {
    if (!Number.isSafeInteger(account.id)) {
      errors.push("Invalid account");
      continue;
    }
    const common = {
      id: id(account.id),
      name: account.name,
      currency: account.currency,
      org: { name: account.institution_name ?? "" },
    };
    if (params.has("balances-only")) {
      accounts.push(common);
      continue;
    }
    if (!selected.has(common.id)) continue;
    try {
      const path = "/" + String(account.id);
      const [{ balance }, { transactions }] = await Promise.all([
        request(key, path + "/balance"),
        request(key, path + "/transactions?" + query),
      ]);
      if (
        (balance.currency && balance.currency !== account.currency) ||
        !Array.isArray(transactions)
      )
        throw new LunchFlowError(502);
      const holdings: unknown[] = [];
      if (
        params.has("positions") &&
        ["snaptrade", "mx", "finicity", "pluggy"].includes(
          String(account.provider).toLowerCase(),
        )
      ) {
        try {
          const result = await request(key, path + "/holdings");
          for (const item of result.holdings) {
            const security = item.security;
            const ref =
              security?.isin || security?.figi || security?.tickerSymbol;
            const currency = item.currency || security?.currency;
            if (
              !ref ||
              currency !== account.currency ||
              !(item.quantity > 0) ||
              !(item.price >= 0)
            )
              continue;
            holdings.push({
              ref: String(ref),
              name: security.name || String(ref),
              symbol: security.tickerSymbol || undefined,
              quantity: String(item.quantity),
              price: amount(item.price),
              cost: amount(item.costBasis ?? 0),
            });
          }
        } catch (e) {
          if (
            !(e instanceof LunchFlowError) ||
            ![400, 404, 422].includes(e.status)
          )
            errors.push("Positions unavailable");
        }
      }
      accounts.push({
        ...common,
        holdings,
        balance: amount(balance.amount),
        "balance-date": Math.floor(Date.now() / 1000),
        transactions: transactions.map((t) => {
          if (
            (t.accountId != null &&
              String(t.accountId) !== String(account.id)) ||
            (t.currency && t.currency !== account.currency) ||
            !/^\d{4}-\d\d-\d\d$/.test(t.date)
          )
            throw new LunchFlowError(502);
          // Lunch Flow supplies calendar days, not instants.
          return {
            id: id(t.id),
            localDay: t.date,
            posted: Date.parse(t.date) / 1000,
            amount: amount(t.amount),
            description: t.description || t.merchant || account.name,
            payee: t.merchant,
            pending: t.isPending ?? false,
          };
        }),
      });
    } catch (e) {
      if (e instanceof LunchFlowError && [401, 403, 429].includes(e.status))
        throw e;
      errors.push("Account unavailable");
    }
  }
  return { accounts, errors };
}
