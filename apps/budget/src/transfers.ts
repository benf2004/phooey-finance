import type { Data, EditBatch, Transaction } from "./model";
import { daysBetween } from "./engine-calendar";

type Kind = "suggestion" | "automatic" | "manual";
type Pair = {
  outgoing: string;
  incoming: string;
  kind: Kind;
  canUnlink: boolean;
};

function transferRules(data: Data) {
  const accounts = new Map(
    data.accounts.filter((a) => !a.archived).map((a) => [a.id, a.currency]),
  );
  const reserved = new Set<string>();
  for (const row of data.transactions)
    if (row.refundOf) reserved.add(row.refundOf);
  for (const asset of data.assets ?? [])
    for (const event of asset.activity ?? [])
      if (event.transactionId) reserved.add(event.transactionId);
  // Reconciliation writes a single synthetic entry, which must stay separate.
  const adjustment = (t: Transaction) =>
    (!t.source || t.source === "manual") &&
    (t.payee === "Balance adjustment" || t.rawPayee === "Balance adjustment");
  function available(t: Transaction) {
    return (
      accounts.has(t.accountId) &&
      ((t.transferOrigin?.type ?? t.type) !== "transfer" || !adjustment(t)) &&
      !t.paymentId &&
      !t.pending &&
      !t.splits?.length &&
      !t.refundOf &&
      t.refundSplit === undefined &&
      !reserved.has(t.id) &&
      Number.isSafeInteger(t.amount) &&
      t.amount !== 0
    );
  }
  function compatible(a: Transaction, b: Transaction) {
    return (
      a.id !== b.id &&
      Math.sign(a.amount) !== Math.sign(b.amount) &&
      (accounts.get(a.accountId) !== accounts.get(b.accountId) ||
        a.amount === -b.amount)
    );
  }
  return { available, compatible, accounts };
}
function eligibleRows(data: Data, manual = false) {
  const rules = transferRules(data);
  const rows = data.transactions.filter(
    (t) =>
      !t.transferId &&
      !t.transferOrigin &&
      (manual || t.type !== "transfer") &&
      rules.available(t),
  );
  return { ...rules, rows };
}
function newest(a: Transaction, b: Transaction) {
  return b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
}
function dismissed(a: Transaction, b: Transaction) {
  return a.dismissed?.includes(b.id) || b.dismissed?.includes(a.id);
}
export function dismissPair(left: Transaction, right: Transaction) {
  // IDs are case-sensitive. Avoid storing the same dismissal on both legs.
  if (!dismissed(left, right))
    left.dismissed = [...(left.dismissed ?? []), right.id];
}

// Index by signed amount, currency, day and account. Count a second possible
// partner before consulting dismissals. Rejecting a suggestion must never
// approve a different payment. Keep this snapshot fixed for the whole pass.
function transferIndex(data: Data) {
  const { accounts, rows } = eligibleRows(data);
  const buckets = new Map<string, Map<string, Transaction[]>>();
  const day = (t: Transaction) => Date.parse(t.date + "T00:00:00Z") / 86400000;
  const key = (t: Transaction, amount: number, date: number) =>
    accounts.get(t.accountId) + ":" + amount + ":" + date;
  for (const t of rows) {
    const k = key(t, t.amount, day(t));
    let byAccount = buckets.get(k);
    if (!byAccount) buckets.set(k, (byAccount = new Map()));
    let bucket = byAccount.get(t.accountId);
    if (!bucket) byAccount.set(t.accountId, (bucket = []));
    bucket.push(t);
  }
  function* options(t: Transaction) {
    const posted = day(t);
    for (let offset = 3; offset >= -3; offset--) {
      const partners = buckets.get(key(t, -t.amount, posted + offset));
      if (!partners) continue;
      for (const [account, group] of partners)
        if (account !== t.accountId) yield* group;
    }
  }
  function unique(t: Transaction) {
    let match: Transaction | undefined;
    for (const other of options(t)) {
      if (match) return;
      match = other;
    }
    return match;
  }
  function* automatic(): Generator<[Transaction, Transaction]> {
    for (const out of rows) {
      if (out.amount >= 0 || out.occurrence) continue;
      const incoming = unique(out);
      // Scheduled postings and positive expenses (refunds) have additional
      // meaning. Require the person reviewing them to confirm the match.
      if (
        incoming &&
        incoming.type === "income" &&
        !incoming.occurrence &&
        !dismissed(out, incoming) &&
        unique(incoming) === out
      )
        yield [out, incoming];
    }
  }
  return { rows, options, automatic };
}

export function canLinkTransfer(data: Data, id: string) {
  return eligibleRows(data, true).rows.some((t) => t.id === id);
}

export function transferCandidates(data: Data, id = "") {
  const { rows, compatible } = eligibleRows(data, true);
  if (!id) return rows.sort(newest).map((t) => t.id);
  const row = rows.find((t) => t.id === id);
  if (!row) return [];
  // Explicit links also allow same-account pairs, FX and late postings.
  // A previously dismissed pair is still searchable.
  const distance = (t: Transaction) => Math.abs(daysBetween(row.date, t.date));
  return rows
    .filter((t) => compatible(t, row))
    .sort((a, b) => distance(a) - distance(b) || newest(a, b))
    .map((t) => t.id);
}

// Account balances always use the statement amount. Only the unlinked
// portion belongs to the budget, with the original classification.
export function budgetPortion(t: Transaction): Transaction {
  const origin = t.transferOrigin;
  if (
    t.type !== "transfer" ||
    !origin?.allocated ||
    origin.allocated === t.amount
  )
    return t;
  return {
    ...t,
    amount: t.amount - origin.allocated,
    categoryId: origin.categoryId,
    type:
      origin.type === "transfer"
        ? t.amount < 0
          ? "expense"
          : "income"
        : origin.type,
  };
}

export function allocationCandidates(data: Data, source: Transaction) {
  const { rows, accounts } = eligibleRows(data, true);
  const distance = (t: Transaction) =>
    Math.abs(daysBetween(source.date, t.date));
  return rows
    .filter(
      (t) =>
        t.id !== source.id &&
        Math.sign(t.amount) !== Math.sign(source.amount) &&
        accounts.get(t.accountId) === accounts.get(source.accountId),
    )
    .sort((a, b) => distance(a) - distance(b) || newest(a, b));
}

export function validateAllocation(
  rows: Transaction[],
  accounts: Map<string, { currency: string }>,
) {
  const currency = accounts.get(rows[0]?.accountId)?.currency;
  const debits = rows.filter((t) => t.amount < 0).length;
  if (
    !currency ||
    rows.length < 2 ||
    rows.length > 31 ||
    (debits !== 1 && rows.length - debits !== 1) ||
    new Set(rows.map((t) => t.id)).size !== rows.length ||
    rows.some((t) => {
      const a = t.transferOrigin?.allocated;
      return (
        !a ||
        !Number.isSafeInteger(a) ||
        Math.sign(a) !== Math.sign(t.amount) ||
        Math.abs(a) > Math.abs(t.amount) ||
        t.transferOrigin?.automatic !== false ||
        (t.transferOrigin.type === "transfer" && t.transferOrigin.categoryId) ||
        t.pending ||
        t.refundOf ||
        t.paymentId ||
        accounts.get(t.accountId)?.currency !== currency
      );
    }) ||
    rows.reduce((s, t) => s + t.transferOrigin!.allocated!, 0) !== 0
  )
    throw Error(
      "Choose matching portions of opposite payments in the same currency.",
    );
}

export function allocateTransfer(
  data: Data,
  source: Transaction,
  parts: { id: string; amount: number }[],
) {
  const candidates = new Map(
    allocationCandidates(data, source).map((t) => [t.id, t]),
  );
  if (!canLinkTransfer(data, source.id))
    throw Error("This transaction is no longer available.");
  const transferId = crypto.randomUUID();
  const rows = parts.map(({ id, amount }, i): Transaction => {
    const t = i === 0 ? source : candidates.get(id);
    if (!t || t.id !== id) throw Error("Review the selected transactions.");
    const { categoryId, ...rest } = t;
    return {
      ...rest,
      type: "transfer",
      edited: true,
      transferId,
      transferOrigin: { ...snapshot(t, false), allocated: amount },
    };
  });
  validateAllocation(rows, new Map(data.accounts.map((a) => [a.id, a])));
  return rows;
}

export function dismissGroup(rows: Transaction[]) {
  for (const debit of rows)
    if (debit.amount < 0)
      for (const credit of rows)
        if (credit.amount > 0) dismissPair(debit, credit);
}

export function unlinkGroup(data: Data, rows: Transaction[]) {
  validateAllocation(rows, new Map(data.accounts.map((a) => [a.id, a])));
  const restored = rows.map(
    ({ transferOrigin, transferId, ...rest }): Transaction => {
      const { type, categoryId, edited } = transferOrigin!;
      return { ...rest, type, categoryId, edited };
    },
  );
  dismissGroup(restored);
  return restored;
}

function snapshot(
  { type, categoryId, edited }: Transaction,
  automatic: boolean,
) {
  return { type, categoryId, automatic, edited };
}
function pairEntries(a: Transaction, b: Transaction, automatic: boolean) {
  const transferId = crypto.randomUUID();
  return [a, b].map((row): Transaction => {
    if (row.transferId) throw Error("This transaction is already linked.");
    const { categoryId, ...rest } = row;
    return {
      ...rest,
      type: "transfer",
      transferId,
      transferOrigin: snapshot(row, automatic),
      edited: true,
    };
  });
}

export function manualPair(data: Data, a: Transaction, b: Transaction) {
  if (!transferCandidates(data, a.id).includes(b.id))
    throw Error("Choose a matching withdrawal and deposit.");
  return pairEntries(a, b, false);
}

// Restrict new writes to the rows involved. An explicit history scan can
// visit the entire ledger without turning a routine edit into a backfill.
export function autoMatchTransfers(
  data: Data,
  changed?: Set<string>,
  batches: EditBatch[] = [],
) {
  if (!changed || changed.size) {
    // The latest edit touching either leg owns the pair. Earlier edits keep
    // their original snapshots so undoing several batches in order works.
    const owners = new Map<string, number>();
    batches.forEach((edit, i) => {
      for (const t of edit.after) owners.set(t.id, i);
    });
    const matched = new Map<EditBatch, Transaction[]>();
    const replacements = new Map<string, Transaction>();
    for (const [out, incoming] of transferIndex(data).automatic()) {
      if (changed && !changed.has(out.id) && !changed.has(incoming.id))
        continue;
      const owner =
        batches[
          Math.max(owners.get(out.id) ?? -1, owners.get(incoming.id) ?? -1)
        ];
      if (owner) {
        const rows = matched.get(owner) ?? [];
        rows.push(out, incoming);
        matched.set(owner, rows);
      }
      for (const row of pairEntries(out, incoming, true))
        replacements.set(row.id, row);
    }
    for (const [edit, rows] of matched) {
      const after = new Map(edit.after.map((t) => [t.id, t]));
      // A later action in this request may have independently changed a
      // pasted row. Preserve replay's conflict check for that stale batch.
      if (
        rows.some(
          (t) =>
            after.has(t.id) &&
            JSON.stringify(after.get(t.id)) !== JSON.stringify(t),
        )
      )
        continue;
      const before = [...edit.before];
      for (const t of rows) {
        // A counterpart outside the edit needs a before-image. A new pasted
        // row is already in after and must disappear entirely on undo.
        if (!after.has(t.id)) before.push(structuredClone(t));
        after.set(t.id, structuredClone(replacements.get(t.id)!));
      }
      const next = { ...edit, before, after: [...after.values()] };
      if (JSON.stringify(next).length > 900_000)
        throw Error("Choose a smaller batch to keep it undoable.");
      Object.assign(edit, next);
    }
    if (replacements.size)
      data.transactions = data.transactions.map(
        (t) => replacements.get(t.id) ?? t,
      );
    return replacements.size / 2;
  }
  return 0;
}

// Only an explicit link can put both sides in one account. Direct transfers
// and older links without saved origins always used different accounts.
export function validTransferAccounts(a: Transaction, b: Transaction) {
  return (
    a.accountId !== b.accountId ||
    (a.transferOrigin?.automatic === false &&
      b.transferOrigin?.automatic === false)
  );
}

type Origin = NonNullable<Transaction["transferOrigin"]>;

// Resolve both sides together. A missing snapshot on just one side must never
// turn a broken match into a new pair of standalone transfers.
function linkedOrigins(data: Data, only?: string) {
  const { available, compatible } = transferRules(data);
  const pairs = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (!t.transferId || (only && t.transferId !== only)) continue;
    const pair = pairs.get(t.transferId) ?? [];
    pair.push(t);
    pairs.set(t.transferId, pair);
  }
  const categories = new Set(data.categories.map((c) => c.id));
  const origins = new Map<string, Origin>();
  for (const [id, pair] of pairs) {
    const [a, b] = pair;
    if (
      pair.length !== 2 ||
      pair.some((t) => t.transferOrigin?.allocated !== undefined) ||
      !validTransferAccounts(a, b) ||
      !compatible(a, b) ||
      pair.some((t) => t.type !== "transfer" || t.categoryId || !available(t))
    )
      continue;
    let prior = pair.map((t) => t.transferOrigin);
    if (prior.every((p) => p === undefined)) {
      // Older manual links used the spreadsheet edit as their before-image.
      const edit = data.edits?.find(
        (e) =>
          !e.undone &&
          e.name === "Link transfer" &&
          e.after.some((t) => t.transferId === id),
      );
      if (edit) {
        prior = pair.map((t) => {
          if (!edit.after.some((v) => v.id === t.id && v.transferId === id))
            return;
          const before = edit.before.find((v) => v.id === t.id);
          if (before && !before.transferId) return snapshot(before, false);
        });
      } else {
        // A direct Budget transfer created two manual rows on the same day.
        // Keep both as transfers, with their original amounts (including FX).
        if (
          a.date !== b.date ||
          pair.some(
            (t) =>
              t.source !== "manual" ||
              t.providerId ||
              t.importId ||
              t.occurrence,
          )
        )
          continue;
        prior = pair.map((t) => snapshot(t, false));
      }
    }
    if (
      prior[0]?.automatic !== prior[1]?.automatic ||
      prior.some(
        (p, i) =>
          !p ||
          typeof p.automatic !== "boolean" ||
          (p.edited !== undefined && typeof p.edited !== "boolean") ||
          !["transfer", "income", "expense"].includes(p.type) ||
          (p.type === "income" && pair[i].amount < 0) ||
          (p.automatic && pair[i].amount > 0 && p.type !== "income") ||
          (p.type === "transfer" && (p.automatic || p.categoryId)) ||
          (p.categoryId !== undefined && !categories.has(p.categoryId)),
      )
    )
      continue;
    origins.set(a.id, prior[0]!);
    origins.set(b.id, prior[1]!);
  }
  return origins;
}

export function originalTransferEntry(data: Data, t: Transaction) {
  if (t.transferId) return linkedOrigins(data, t.transferId).get(t.id);
}

export function unlinkPair(data: Data, left: Transaction, right: Transaction) {
  if (
    !left.transferId ||
    left.transferId !== right.transferId ||
    left.id === right.id
  )
    throw Error("This pair changed. Review the current transfer.");
  const origins = linkedOrigins(data, left.transferId);
  const rows = [left, right].map((t): Transaction => {
    const original = origins.get(t.id);
    if (!original)
      throw Error("This transfer has no original transactions to restore.");
    const { transferId, transferOrigin, ...rest } = t;
    const restored: Transaction = {
      ...rest,
      type: original.type,
      edited: original.edited,
    };
    if (original.categoryId) restored.categoryId = original.categoryId;
    return restored;
  });
  dismissPair(rows[0], rows[1]);
  return rows;
}

export function transferMatches(
  data: Data,
  transactionID = "",
  offset = 0,
  filter: Kind | "all" = "all",
) {
  const { rows, options, automatic } = transferIndex(data);
  const items: Pair[] = [];
  const needsScan = !automatic().next().done;
  const eligible = rows.some((t) => t.id === transactionID);
  const page = () => ({
    items: items.slice(0, 100),
    more: items.length > 100,
    needsScan,
    eligible,
  });
  let skip = Math.max(0, offset);
  function append(
    a: Transaction,
    b: Transaction,
    kind: Kind,
    canUnlink: boolean,
  ) {
    if (skip > 0) {
      skip--;
      return false;
    }
    items.push({
      outgoing: a.amount < 0 ? a.id : b.id,
      incoming: a.amount < 0 ? b.id : a.id,
      kind,
      canUnlink,
    });
    return items.length > 100;
  }
  if (filter === "all" || filter === "suggestion") {
    const anchors = rows.filter((t) =>
      transactionID ? t.id === transactionID : t.amount < 0,
    );
    for (const a of anchors.sort(newest)) {
      for (const b of options(a)) {
        if (!dismissed(a, b) && append(a, b, "suggestion", false))
          return page();
      }
    }
  }
  if (filter !== "suggestion") {
    const origins = linkedOrigins(data);
    const incoming = new Map<string, Transaction>();
    const outgoing: Transaction[] = [];
    for (const t of data.transactions) {
      if (!t.transferId || t.transferOrigin?.allocated) continue;
      if (t.amount > 0) incoming.set(t.transferId, t);
      else outgoing.push(t);
    }
    for (const a of outgoing.sort(newest)) {
      const b = incoming.get(a.transferId!);
      if (
        !b ||
        (transactionID && a.id !== transactionID && b.id !== transactionID)
      )
        continue;
      const kind = a.transferOrigin?.automatic ? "automatic" : "manual";
      if (filter !== "all" && kind !== filter) continue;
      if (append(a, b, kind, origins.has(a.id) && origins.has(b.id))) break;
    }
  }
  return page();
}
