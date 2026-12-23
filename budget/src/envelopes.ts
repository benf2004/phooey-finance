import { z } from "zod";
import { budgetConflicts } from "./named";
import {
  addDays,
  dateInZone,
  occurrenceDate,
  occurrences,
} from "./engine-calendar";
import { cents } from "./engine-reports";
import type { Action, Data } from "./model";
import { fundingCash } from "./envelope-cash";
import {
  allocation,
  envelope,
  fundingReview,
  fundingSettings,
  type Allocation,
  type Envelope,
  type FundingReview,
} from "./envelope-schema";
export * from "./envelope-schema";

const amount = z.number().int().min(0).max(1e12);
const demand = (id: string, date: string) => id + ":" + date;
const nextDate = (e: Envelope, done: Set<string>) => {
  if (!e.schedule || e.archived) return;
  const start = [
    e.schedule.anchor,
    e.from,
    ...(e.checkedThrough ? [addDays(e.checkedThrough, 1)] : []),
  ]
    .sort()
    .at(-1)!;
  let index = occurrences(e.schedule, { start: e.schedule.anchor, end: start });
  let date = occurrenceDate(e.schedule, index);
  while (done.has(demand(e.id, date)))
    date = occurrenceDate(e.schedule, ++index);
  return date;
};
function decided(data: Data) {
  const done = new Set<string>();
  for (const a of data.allocations ?? [])
    if (a.occurrence) done.add(a.occurrence);
  for (const r of data.reviews ?? [])
    for (const item of r.items) done.add(item.occurrence);
  return done;
}
type Snapshot = ReturnType<typeof fundingCash>;
type Item = FundingReview["items"][number];

// Present a suggestion only. No amount from this list is counted as reserved.
function suggest(items: Item[], cash: Snapshot) {
  let left = cash.available;
  const rows = new Map(cash.rows.map((r) => [r.id, r]));
  return [...items]
    .sort((a, b) => {
      const ad = rows.get(a.envelopeId)?.due;
      const bd = rows.get(b.envelopeId)?.due;
      return ad === bd ? 0 : !ad ? 1 : !bd ? -1 : ad.localeCompare(bd);
    })
    .map((item) => {
      const row = rows.get(item.envelopeId);
      const requested =
        row && !row.archived ? Math.min(row.needed, item.requested) : 0;
      const suggested = Math.min(requested, left);
      left -= suggested;
      return { ...item, requested, suggested };
    });
}

export function envelopeSummary(data: Data, today: string) {
  const snapshot = fundingCash(data, today);
  const done = decided(data);
  const reviews = (data.reviews ?? [])
    .filter((r) => r.status === "pending")
    .map((r) => {
      const items = suggest(r.items, snapshot);
      const reason =
        snapshot.issues[0] ??
        (items.some((i) => i.requested > i.suggested)
          ? "There is not enough cash for all contributions."
          : undefined);
      return { ...r, items, reason };
    });
  const pending = new Set(
    reviews.flatMap((r) => r.items.map((item) => item.envelopeId)),
  );
  const rows = snapshot.rows.map((row) => ({
    ...row,
    next: row.needed && !pending.has(row.id) ? nextDate(row, done) : undefined,
  }));
  // Archive notices are informational. They cannot block later scheduled
  // decisions when the household has already closed the old envelope.
  for (const r of rows) {
    if (r.released)
      snapshot.issues.push(
        "Returned funds from archived envelope " +
          r.name +
          " are available to assign.",
      );
    if (r.archived && r.uncovered)
      snapshot.issues.push(
        "Review uncovered spending in archived envelope " + r.name + ".",
      );
  }
  return { ...snapshot, rows, reviews };
}

function addAllocation(data: Data, entry: Allocation) {
  const a = allocation.parse(entry);
  if (
    data.allocations?.some(
      (p) => p.id === a.id || (a.occurrence && a.occurrence === p.occurrence),
    )
  )
    throw Error("This contribution was already recorded.");
  (data.allocations ??= []).push(a);
}
function eligible(data: Data, id: string) {
  return data.accounts.find(
    (a) =>
      a.id === id &&
      a.kind === "cash" &&
      !a.archived &&
      !a.excluded &&
      a.currency === data.settings.currency,
  );
}
function ensureCash(snapshot: Snapshot, value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > snapshot.available)
    throw Error("Review the available cash before funding these envelopes.");
}
function envelopeRow(snapshot: Snapshot, id: string) {
  const row = snapshot.rows.find((r) => r.id === id);
  if (!row || row.archived) throw Error("Choose an active envelope.");
  return row;
}
function adjust(data: Data, entry: Allocation) {
  const prior = data.allocations?.find(
    (a) =>
      a.id === entry.adjusts &&
      a.envelopeId === entry.envelopeId &&
      a.source !== "adjustment",
  );
  if (!prior) throw Error("Choose the original allocation to adjust.");
  const corrected = (data.allocations ?? [])
    .filter((a) => a.adjusts === prior.id)
    .reduce((v, a) => cents(v + a.amount), prior.amount);
  if (corrected + entry.amount < 0)
    throw Error("The adjustment exceeds the original contribution.");
}

// Called through the same revision-checked household action as other edits.
// Never trust a displayed total, an opening tracker balance or a client date.
export function applyEnvelope(
  data: Data,
  a: Action,
  today = dateInZone(data.settings.timeZone),
): boolean {
  switch (a.kind) {
    case "funding": {
      const value = fundingSettings.parse(a.value);
      value.confirmed = value.accounts.map((accountId) => {
        const acc = eligible(data, accountId);
        if (!acc)
          throw Error("Choose active cash accounts in the planning currency.");
        return { accountId, providerId: acc.providerId };
      });
      value.skipped = data.funding?.[0]?.skipped;
      value.skippedProgress = data.funding?.[0]?.skippedProgress;
      data.funding = [value];
      return true;
    }
    case "skipGoal": {
      if (
        !data.goals?.some((g) => g.id === a.id) ||
        data.envelopes?.some((e) => e.goalId === a.id)
      )
        throw Error("Choose a goal awaiting review.");
      const cfg = data.funding?.[0] ?? {
        id: "household" as const,
        accounts: [],
        days: 30,
      };
      if (cfg.skipped?.includes(a.id)) return true;
      const progress =
        fundingCash(data, today).trackers.find((g) => g.id === a.id)
          ?.progress ?? null;
      data.funding = [
        {
          ...cfg,
          skipped: [...(cfg.skipped ?? []), a.id],
          skippedProgress: [
            ...(cfg.skippedProgress ?? []),
            { goalId: a.id, progress },
          ],
        },
      ];
      return true;
    }
    case "envelope": {
      const value = envelope.parse(a.value);
      const old = data.envelopes?.find((e) => e.id === value.id);
      const opening = amount.parse(a.opening ?? 0);
      if (
        old &&
        (old.from !== value.from || old.goalId !== value.goalId || opening)
      )
        throw Error(
          "Keep the original activation date and use a separate contribution.",
        );
      if (
        !value.categories.length ||
        value.categories.some(
          (id) => !data.categories.some((c) => c.id === id && !c.archived),
        )
      )
        throw Error("Choose active spending categories for this envelope.");
      if (value.due && value.due < value.from)
        throw Error("Choose a deadline on or after activation.");
      if (
        value.goalId &&
        (!data.goals?.some((g) => g.id === value.goalId) ||
          data.funding?.[0]?.skipped?.includes(value.goalId) ||
          data.envelopes?.some(
            (e) => e.id !== value.id && e.goalId === value.goalId,
          ))
      )
        throw Error(
          "This savings goal is unavailable or was already reviewed.",
        );
      if (!old && !data.funding?.[0]?.accounts.length)
        throw Error("Select funding accounts before creating an envelope.");
      if (value.from > today)
        throw Error("Choose an activation date no later than today.");
      if (old?.archived) throw Error("Archived envelope history is read-only.");
      const rescheduled =
        old?.schedule?.anchor !== value.schedule?.anchor ||
        old?.schedule?.unit !== value.schedule?.unit ||
        old?.schedule?.interval !== value.schedule?.interval;
      const changed = rescheduled || old?.contribution !== value.contribution;
      if (rescheduled && value.schedule && value.schedule.anchor < today)
        throw Error("Start new automatic contributions today or later.");
      if (
        (changed || value.archived) &&
        data.reviews?.some(
          (r) =>
            r.status === "pending" &&
            r.items.some((i) => i.envelopeId === value.id),
        )
      )
        throw Error("Finish or skip the pending funding review first.");
      value.checkedThrough = old?.checkedThrough;
      if (
        changed &&
        !rescheduled &&
        value.schedule &&
        (!value.checkedThrough || value.checkedThrough < today)
      ) {
        // Keep the original cadence, including the day of month, when only
        // the amount changed. New terms cannot create retroactive deposits.
        value.checkedThrough = addDays(today, -1);
      }
      value.priorProgress = old?.priorProgress;
      if (value.goalId && !old)
        value.priorProgress =
          fundingCash(data, today).trackers.find((g) => g.id === value.goalId)
            ?.progress ?? null;
      value.until = undefined;
      if (value.archived) {
        if (!old || envelopeRow(fundingCash(data, today), value.id).balance)
          throw Error("Release the remaining reservation before archiving.");
        value.until = addDays(today, 1);
      }
      const draft: Data = {
        ...data,
        envelopes: old
          ? data.envelopes!.map((e) => (e.id === value.id ? value : e))
          : [...(data.envelopes ?? []), value],
      };
      if (opening) {
        const current = fundingCash(draft, today);
        if (opening > envelopeRow(current, value.id).needed)
          throw Error("The opening amount exceeds the goal.");
        ensureCash(current, opening);
        addAllocation(data, {
          id: crypto.randomUUID(),
          source: "opening",
          date: today,
          envelopeId: value.id,
          amount: opening,
        });
      }
      data.envelopes = draft.envelopes;
      return true;
    }
    case "allocate": {
      const existing = data.allocations?.find((p) => p.id === a.id);
      if (existing) {
        if (
          existing.envelopeId === a.envelopeId &&
          existing.amount === a.amount &&
          existing.adjusts === a.adjusts &&
          (existing.source === "adjustment" || existing.source === "manual")
        )
          return true;
        throw Error("The contribution ID is already in use.");
      }
      const entry = allocation.parse({
        id: a.id,
        envelopeId: a.envelopeId,
        date: today,
        source: a.adjusts ? "adjustment" : "manual",
        amount: a.amount,
        adjusts: a.adjusts,
      });
      const current = fundingCash(data, today);
      const row = envelopeRow(current, entry.envelopeId);
      if (entry.adjusts) adjust(data, entry);
      else if (entry.amount <= 0) throw Error("Enter a positive contribution.");
      if (entry.amount > 0) {
        if (entry.amount > row.needed)
          throw Error("This amount would exceed the goal.");
        ensureCash(current, entry.amount);
      } else if (-entry.amount > row.balance)
        throw Error("Only unspent funds can be released.");
      addAllocation(data, entry);
      return true;
    }
    case "reviewFunding": {
      const review = data.reviews?.find(
        (r) => r.id === a.id && r.status === "pending",
      );
      if (!review) throw Error("This funding review is no longer pending.");
      if (!Array.isArray(a.items) || a.items.length > review.items.length)
        throw Error("Review the requested amounts.");
      const current = fundingCash(data, today);
      const items = suggest(review.items, current);
      const choices = new Map<string, number>();
      for (const item of a.items) {
        const original = items.find((i) => i.envelopeId === item.envelopeId);
        if (
          !original ||
          choices.has(item.envelopeId) ||
          amount.parse(item.amount) > original.requested
        )
          throw Error(
            "Choose each envelope once and stay within its current request.",
          );
        choices.set(item.envelopeId, item.amount);
      }
      const entries: Allocation[] = [];
      const confirmed = review.items.map((item) => {
        const approved = choices.get(item.envelopeId) ?? 0;
        if (approved)
          entries.push({
            id: crypto.randomUUID(),
            date: today,
            amount: approved,
            envelopeId: item.envelopeId,
            occurrence: item.occurrence,
            source: "review",
          });
        return { ...item, approved };
      });
      ensureCash(
        current,
        entries.reduce((n, e) => cents(n + e.amount), 0),
      );
      for (const entry of entries) addAllocation(data, entry);
      review.items = confirmed;
      review.status = "resolved";
      return true;
    }
    default:
      return false;
  }
}

// Run only on a complete ledger. A pending day blocks retries and later days
// until the household resolves it, including decisions to skip every item.
export function runFunding(data: Data, today: string): boolean {
  if (
    !data.envelopes?.some((e) => !e.archived && e.schedule) ||
    data.reviews?.some((r) => r.status === "pending") ||
    data.plans?.some((p) => p.type === "trash") ||
    budgetConflicts(data).length > 0
  )
    return false;
  const done = decided(data);
  let changed = false;
  let snapshot: Snapshot | undefined;
  // Bound catch-up work. The next scheduler visit resumes at the per-envelope
  // checkpoint, with no lost or repeated occurrences.
  for (let batch = 0; batch < 62; batch++) {
    const dates = data.envelopes
      .map((e) => ({ e, date: nextDate(e, done) }))
      .filter(
        (p): p is { e: Envelope; date: string } => !!p.date && p.date <= today,
      );
    if (!dates.length) break;
    const date = dates.reduce(
      (first, d) => (d.date < first ? d.date : first),
      today,
    );
    snapshot ??= fundingCash(data, today);
    const group = dates.filter((d) => d.date === date);
    const requests: Item[] = [];
    for (const { e } of group) {
      const row = envelopeRow(snapshot, e.id);
      const requested = Math.min(row.needed, e.contribution!);
      if (requested)
        requests.push({
          envelopeId: e.id,
          occurrence: demand(e.id, date),
          requested,
          suggested: 0,
        });
      // Paused goals must not accumulate missed contributions.
      e.checkedThrough = requested ? date : today;
      changed = true;
    }
    if (!requests.length) continue;
    const items = suggest(requests, snapshot);
    if (
      snapshot.issues.length ||
      items.some((item) => item.suggested < item.requested)
    ) {
      (data.reviews ??= []).push({
        id: crypto.randomUUID(),
        date,
        items,
        status: "pending",
        reason:
          snapshot.issues[0] ??
          "There is not enough cash for all contributions.",
      });
      break;
    }
    for (const i of items) {
      addAllocation(data, {
        id: crypto.randomUUID(),
        date: today,
        source: "automatic",
        envelopeId: i.envelopeId,
        occurrence: i.occurrence,
        amount: i.requested,
      });
      // Reuse the verified snapshot while posting a catch-up batch. Only
      // the remaining request and free cash can change between due dates.
      snapshot.available -= i.requested;
      envelopeRow(snapshot, i.envelopeId).needed -= i.requested;
      done.add(i.occurrence);
    }
  }
  return changed;
}

// Called on restores as well as ordinary edits. Every allocation is a
// separate durable record. A review can never authorize the same date twice.
export function validateEnvelopes(data: Data): void {
  const envelopes = data.envelopes ?? [];
  const allocs = data.allocations ?? [];
  const reviews = data.reviews ?? [];
  function unique(keys: string[], kind: string) {
    if (new Set(keys).size !== keys.length)
      throw Error("Duplicate " + kind + ".");
  }
  unique(
    envelopes.map((e) => e.id),
    "envelope",
  );
  unique(
    allocs.map((a) => a.id),
    "allocation",
  );
  unique(
    reviews.map((r) => r.id),
    "review",
  );
  if ((data.funding?.length ?? 0) > 1)
    throw Error("Use one shared funding policy.");
  const settings = data.funding?.[0];
  if (settings) {
    fundingSettings.parse(settings);
    unique(
      settings.skippedProgress?.map((g) => g.goalId) ?? [],
      "tracker review",
    );
    if (
      settings.skippedProgress?.some(
        (g) => !settings.skipped?.includes(g.goalId),
      )
    )
      throw Error("Missing skipped goal.");
    if (
      settings.accounts.some(
        (id) =>
          !data.accounts.some(
            (a) => a.id === id && a.currency === data.settings.currency,
          ),
      )
    )
      throw Error("A funding account is missing or uses another currency.");
    if (
      settings.confirmed?.some((c) => !settings.accounts.includes(c.accountId))
    )
      throw Error("Confirm the selected funding accounts.");
    unique(
      settings.confirmed?.map((c) => c.accountId) ?? [],
      "account confirmation",
    );
  }
  const goals = [
    ...(settings?.skipped ?? []),
    ...envelopes.flatMap((e) => (e.goalId ? [e.goalId] : [])),
  ];
  unique(goals, "savings goal conversion");
  if (goals.some((id) => !data.goals?.some((g) => g.id === id)))
    throw Error("A legacy savings goal is missing.");
  const byId = new Map(envelopes.map((e) => [e.id, e]));
  for (const e of envelopes) {
    envelope.parse(e);
    if (
      !e.categories.length ||
      e.categories.some((id) => !data.categories.some((c) => c.id === id))
    )
      throw Error("Choose existing envelope categories.");
    if (
      (e.until && (!e.archived || e.until <= e.from)) ||
      (e.due && e.due < e.from)
    )
      throw Error("Review envelope dates.");
  }
  const ids = new Map(allocs.map((a) => [a.id, a]));
  const occurrences = new Map<string, Allocation>();
  const openings = new Set<string>();
  const totals = new Map<string, number>();
  for (const a of allocs) {
    allocation.parse(a);
    const e = byId.get(a.envelopeId);
    if (!e || a.date < e.from)
      throw Error("An allocation is missing its active envelope.");
    if (a.source !== "adjustment" && a.amount < 0)
      throw Error("A release needs its original contribution.");
    if (a.source === "opening") {
      if (openings.has(e.id)) throw Error("Duplicate opening allocation.");
      openings.add(e.id);
    }
    if (a.source === "automatic" || a.source === "review") {
      if (!a.occurrence || occurrences.has(a.occurrence))
        throw Error("Duplicate or missing funding occurrence.");
      const [owner, day] = a.occurrence.split(":");
      if (
        owner !== e.id ||
        !z.iso.date().safeParse(day).success ||
        day < e.from ||
        day > a.date
      )
        throw Error("Invalid allocation occurrence.");
      occurrences.set(a.occurrence, a);
    } else if (a.occurrence)
      throw Error("Only scheduled allocations have occurrence dates.");
    if (a.source === "adjustment") {
      const original = a.adjusts && ids.get(a.adjusts);
      if (
        !original ||
        original.envelopeId !== e.id ||
        original.source === "adjustment" ||
        original.date > a.date
      )
        throw Error("Missing original funding allocation.");
    } else if (a.adjusts)
      throw Error("Only adjustments can correct a contribution.");
    const key = a.adjusts ?? a.id;
    totals.set(key, cents((totals.get(key) ?? 0) + a.amount));
  }
  if ([...totals.values()].some((v) => v < 0))
    throw Error("An adjustment exceeds the original allocation.");
  const reviewed = new Set<string>();
  for (const r of reviews) {
    fundingReview.parse(r);
    for (const item of r.items) {
      const e = byId.get(item.envelopeId);
      const payment = occurrences.get(item.occurrence);
      if (
        !e ||
        e.from > r.date ||
        reviewed.has(item.occurrence) ||
        item.occurrence !== demand(e.id, r.date) ||
        item.suggested > item.requested ||
        (item.approved ?? 0) > item.requested
      )
        throw Error("Invalid or duplicate funding review item.");
      if (
        r.status === "pending"
          ? payment || item.approved !== undefined || e.archived
          : item.approved === undefined ||
            (item.approved > 0
              ? payment?.source !== "review" || payment.amount !== item.approved
              : !!payment)
      )
        throw Error("Review decisions and funding history differ.");
      reviewed.add(item.occurrence);
    }
  }
  for (const a of occurrences.values())
    if (a.source === "review" && !reviewed.has(a.occurrence!))
      throw Error("Missing funding review.");
}
