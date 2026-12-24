import { budgetPortion } from "./transfers";
import type { Data, Transaction } from "./model";
import { addDays, daysBetween, periodAt } from "./engine-calendar";
import { addAmount, allocations, balancesAt, cents } from "./engine-reports";
import { billReserves } from "./engine";
import { purchaseAssignment } from "./named";
import { planAccounts } from "./planning";
import { dueDates, plannedAmount } from "./planned-postings";
import { principalOnly } from "./wealth";
import { envelopeFor } from "./envelope-schema";
import { goalScenario } from "./trackers";

export interface Protection {
  kind: "bill" | "reserve" | "card" | "transfer";
  name: string;
  date: string;
  amount: number;
  occurrence?: string;
  accountId?: string;
}

// No mutation of the register: a posted expense spends its allocation, a
// correction changes the derived balance, and the original funding stays put.
export function fundingCash(data: Data, today: string) {
  const settings = data.funding?.[0];
  const selected = new Set(settings?.accounts ?? []);
  const currencyAccounts = data.accounts.filter(
    (a) => a.currency === data.settings.currency && !a.excluded,
  );
  const accountById = new Map(currencyAccounts.map((a) => [a.id, a]));
  const activeCash = new Set(
    currencyAccounts
      .filter((a) => !a.archived && a.kind === "cash" && selected.has(a.id))
      .map((a) => a.id),
  );
  const issues = new Set<string>();
  const end = addDays(today, settings?.days ?? 30);
  const through = addDays(end, -1);
  const posted = data.transactions.filter(
    (t) => !t.pending && t.date <= today && accountById.has(t.accountId),
  );
  // A transaction excluded from budgets still moved actual cash. Include it
  // in balances and cash settlement but leave it out of envelope purchases.
  const { balances } = balancesAt(
    data,
    currencyAccounts,
    posted,
    today,
    data.settings.currency,
  );
  let cash = 0;
  if (!activeCash.size)
    issues.add("Choose the household cash accounts for funding.");
  for (const id of selected) {
    if (!activeCash.has(id)) {
      issues.add("Review removed or ineligible funding accounts.");
      continue;
    }
    const account = accountById.get(id)!;
    const source = settings?.confirmed?.find((c) => c.accountId === id);
    const unconfirmed = source?.providerId !== account.providerId;
    if (unconfirmed)
      issues.add("Confirm the account type for " + account.name + ".");
    const current = balances.find((b) => b.accountId === id);
    if (current?.balance == null || !current.date || current.date > today) {
      issues.add("Check the missing balance for " + account.name + ".");
      continue;
    }
    if (account.providerId && daysBetween(current.date, today) > 1)
      issues.add("Refresh the bank balance for " + account.name + ".");
    if (!unconfirmed) cash = cents(cash + current.balance);
  }
  const funded = new Map<string, number>();
  const spent = new Map<string, number>();
  const charged = new Map<string, number>();
  const cardPurchases = new Map<string, Map<string, number>>();
  const accountNames = (id: string) => accountById.get(id)?.name ?? "Account";
  const unsettled = new Set<string>();
  const byTransfer = new Map<string, Transaction[]>();
  const assignment = purchaseAssignment(data);
  const resolved = new Set<string>();
  for (const a of data.allocations ?? [])
    if (a.date <= today) addAmount(funded, a.envelopeId, a.amount);
  for (const t of posted) {
    if (t.occurrence) resolved.add(t.occurrence);
    if (t.transferId) {
      const rows = byTransfer.get(t.transferId) ?? [];
      rows.push(t);
      byTransfer.set(t.transferId, rows);
    }
  }
  const scope = new Map<string, string[] | undefined>();
  const inPlan = (t: Transaction) => {
    if (t.excluded) return false;
    if (!scope.has(t.date))
      scope.set(t.date, planAccounts(data, periodAt(data, t.date).start));
    return scope.get(t.date)?.includes(t.accountId) ?? true;
  };
  // Use booking dates, not insertion order. On the same date a posted card
  // settlement can clear that day's charges. Unlinked payments need review.
  const chronological = !data.envelopes?.length
    ? []
    : [...posted].sort(
        (a, b) => a.date.localeCompare(b.date) || a.amount - b.amount,
      );
  for (const raw of chronological) {
    const t = budgetPortion(raw);
    if (t.type === "transfer" && t.transferOrigin?.allocated) continue;
    const card = accountById.get(t.accountId)?.kind === "credit";
    if (t.type === "transfer" && card && t.amount > 0) {
      const pair = t.transferId ? byTransfer.get(t.transferId) : undefined;
      const source = pair?.find(
        (r) =>
          r.type === "transfer" &&
          r.amount === -t.amount &&
          r.accountId !== t.accountId,
      );
      if (
        pair?.length !== 2 ||
        !source ||
        accountById.get(source.accountId)?.kind !== "cash"
      ) {
        // An unrelated imported transfer from before activation cannot
        // settle a charge which happened later.
        if (cardPurchases.get(t.accountId)?.size) unsettled.add(t.accountId);
        continue;
      }
      const outstanding = cardPurchases.get(t.accountId);
      let payment = t.amount;
      if (outstanding)
        for (const [key, remaining] of outstanding) {
          const applied = Math.min(remaining, payment);
          if (applied === remaining) outstanding.delete(key);
          else outstanding.set(key, remaining - applied);
          payment -= applied;
          if (payment === 0) break;
        }
      continue;
    }
    if (
      t.type === "income" &&
      t.amount > 0 &&
      card &&
      cardPurchases.get(t.accountId)?.size
    )
      unsettled.add(t.accountId);
    if (t.type !== "expense" || !inPlan(t)) continue;
    const principal = principalOnly(data, t.id);
    const parts = principal
      ? [{ categoryId: t.categoryId ?? "", amount: t.amount + principal }]
      : allocations(t);
    for (const [index, p] of parts.entries()) {
      const partIndex = t.refundSplit ?? index;
      const { envelope: owner } = assignment(t, p.categoryId, index);
      if (!owner) continue;
      addAmount(spent, owner.id, -p.amount);
      if (!card) continue;
      const obligations =
        cardPurchases.get(t.accountId) ?? new Map<string, number>();
      const key = (t.refundOf ?? t.id) + ":" + partIndex;
      if (p.amount < 0) obligations.set(key, -p.amount);
      else if (t.refundOf) {
        const left = (obligations.get(key) ?? 0) - p.amount;
        if (left > 0) obligations.set(key, left);
        else obligations.delete(key);
      } else if (p.amount > 0 && obligations.size) unsettled.add(t.accountId);
      cardPurchases.set(t.accountId, obligations);
    }
  }
  for (const [account, entries] of cardPurchases)
    for (const amount of entries.values()) addAmount(charged, account, amount);
  for (const id of unsettled)
    if (charged.get(id))
      issues.add("Match the card payment for " + accountNames(id) + ".");
  const rows = (data.envelopes ?? []).map((e) => {
    const assigned = funded.get(e.id) ?? 0;
    const used = spent.get(e.id) ?? 0;
    const remaining = cents(assigned - used);
    const closed = !!e.archived;
    const released = closed ? Math.max(0, remaining) : 0;
    const balance = closed ? 0 : Math.max(0, remaining);

    const uncovered = Math.max(0, -remaining);
    if (!closed && uncovered)
      issues.add("Review uncovered spending in " + e.name + ".");
    return {
      ...e,
      funded: assigned,
      spent: used,
      balance,
      released,
      uncovered,
      needed: Math.max(0, cents(e.target - remaining)),
    };
  });
  const held = cents(rows.reduce((sum, r) => sum + r.balance, 0));
  const payments: Protection[] = [];
  const reserves = data.bills.some((b) => b.mode === "spread")
    ? billReserves(data, today)
    : new Map<string, number>();
  const pending = data.transactions.filter(
    (t) =>
      t.pending &&
      (activeCash.has(t.accountId) ||
        charged.has(t.accountId) ||
        (accountById.get(t.accountId)?.kind === "credit" &&
          inPlan(t) &&
          allocations(t).some(
            (p) => !!envelopeFor(data, p.categoryId, t.date),
          ))),
  );
  if (pending.length) issues.add("Review pending payments before funding.");
  const candidates = new Map<string, Transaction[]>();
  for (const t of [...pending, ...posted]) {
    if (t.occurrence || t.amount >= 0 || !activeCash.has(t.accountId)) continue;
    const key = t.accountId + ":" + t.amount;
    const matches = candidates.get(key) ?? [];
    matches.push(t);
    candidates.set(key, matches);
  }
  const scheduledCards = new Map<string, number>();
  for (const bill of data.bills) {
    if (
      !activeCash.has(bill.accountId) ||
      bill.amount >= 0 ||
      (bill.toAccountId && activeCash.has(bill.toAccountId))
    )
      continue;
    const card =
      bill.toAccountId && accountById.get(bill.toAccountId)?.kind === "credit"
        ? bill.toAccountId
        : undefined;
    // Include overdue occurrences, even if they are outside the current
    // calendar period. A posted occurrence settles a bill once, even early.
    let dates: string[];
    try {
      dates = dueDates(bill, bill.due, end);
    } catch {
      issues.add("Review the payment history for " + bill.name + ".");
      continue;
    }
    for (const date of dates) {
      const occurrence = bill.id + ":" + date;
      if (resolved.has(occurrence)) continue;
      const amount = -plannedAmount(bill, date);
      const suspected = candidates
        .get(bill.accountId + ":" + -amount)
        ?.some(
          (t) =>
            Math.abs(daysBetween(date, t.date)) <= 3 &&
            (bill.toAccountId
              ? t.type === "transfer" || t.pending
              : t.payee.trim().toLowerCase() ===
                bill.name.trim().toLowerCase()),
        );
      if (suspected)
        issues.add(
          "Check whether " + bill.name + " on " + date + " has already posted.",
        );
      if (date < today)
        issues.add("Review overdue payment for " + bill.name + ".");
      const uncovered = Math.max(0, amount - (reserves.get(occurrence) ?? 0));
      if (uncovered)
        payments.push({
          kind: bill.toAccountId ? "transfer" : "bill",
          name: bill.name,
          date,
          amount: uncovered,
          occurrence,
          accountId: bill.accountId,
        });
      if (card) addAmount(scheduledCards, card, uncovered);
    }
  }
  for (const [occurrence, amount] of reserves) {
    if (amount <= 0 || resolved.has(occurrence)) continue;
    const [id, date] = occurrence.split(":");
    const bill = data.bills.find((b) => b.id === id);
    if (bill && activeCash.has(bill.accountId))
      payments.push({
        kind: "reserve",
        name: bill.name,
        date,
        amount,
        occurrence,
        accountId: bill.accountId,
      });
  }
  const bills = cents(payments.reduce((sum, p) => sum + p.amount, 0));
  let cards = 0;
  for (const [id, amount] of charged) {
    const left = Math.max(0, amount - (scheduledCards.get(id) ?? 0));
    if (left) {
      cards = cents(cards + left);
      payments.push({
        kind: "card",
        name: accountNames(id),
        date: today,
        accountId: id,
        amount: left,
      });
    }
  }
  payments.sort((a, b) => a.date.localeCompare(b.date));
  const raw = cents(cash - held - bills - cards);
  const trackers = (data.goals ?? [])
    .filter((g) => !data.envelopes?.some((e) => e.goalId === g.id))
    .map((g) => {
      const saved = settings?.skippedProgress?.find((p) => p.goalId === g.id);
      return {
        ...g,
        progress: saved
          ? saved.progress
          : goalScenario(data, balances, g, today).balance,
        skipped: settings?.skipped?.includes(g.id) ?? false,
      };
    });
  return {
    cash,
    held,
    bills,
    cards,
    available: Math.max(0, raw),
    shortfall: Math.max(0, -raw),
    through,
    payments,
    rows,
    trackers,
    issues: [...issues],
  };
}
