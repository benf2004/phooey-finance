import type { Data, Transaction } from "../model";
import { convert } from "../wealth";

function indexLedger(data: Data) {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const pairs = new Map<string, Transaction>();
  const refunded = new Set<string>();
  const first = new Map<string, Transaction>();
  for (const t of data.transactions) {
    if (t.refundOf) refunded.add(t.refundOf);
    if (!t.transferId || t.transferOrigin?.allocated) continue;
    const counterpart = first.get(t.transferId);
    if (!counterpart) first.set(t.transferId, t);
    else {
      pairs.set(t.id, counterpart);
      pairs.set(counterpart.id, t);
    }
  }
  return { accounts, pairs, refunded };
}

// Each refresh replaces the data snapshot. Share this lookup across both views and sorting.
const indexes = new WeakMap<Data, ReturnType<typeof indexLedger>>();
export function ledgerIndex(data: Data) {
  let index = indexes.get(data);
  if (!index) {
    index = indexLedger(data);
    indexes.set(data, index);
  }
  return index;
}

export function baseValue(
  data: Data,
  t: Transaction,
  amount = t.amount,
): number | null {
  const { accounts, pairs } = ledgerIndex(data);
  const from = accounts.get(t.accountId)?.currency;
  const to = data.settings.currency;
  if (!from) return null;
  if (from === to) return amount;
  // A linked transfer records the exact proceeds, including the bank's exchange rate.
  const other = pairs.get(t.id);
  if (
    other &&
    amount === t.amount &&
    accounts.get(other.accountId)?.currency === to
  )
    return -other.amount;
  return convert(data, amount, from, to, t.date);
}

export function quickCategory(data: Data, t: Transaction) {
  return (
    t.type === "expense" &&
    t.amount < 0 &&
    !t.splits?.length &&
    !t.refundOf &&
    !t.paymentId &&
    !t.transferId &&
    !t.occurrence &&
    !t.review &&
    !ledgerIndex(data).refunded.has(t.id)
  );
}
