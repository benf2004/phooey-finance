import type { Data, EditBatch, Transaction } from "./model";
import { daysBetween } from "./engine-calendar";

type Kind = "suggestion" | "automatic" | "manual";
type Pair = {
  outgoing: string;
  incoming: string;
  kind: Kind;
  canUnlink: boolean;
};

function eligibleRows(data: Data, manual = false) {
  const accounts = new Map(
    data.accounts.filter((a) => !a.archived).map((a) => [a.id, a.currency]),
  );
  const reserved = new Set<string>();
  for (const row of data.transactions)
    if (row.refundOf) reserved.add(row.refundOf);
  for (const asset of data.assets ?? [])
    for (const event of asset.activity ?? [])
      if (event.transactionId) reserved.add(event.transactionId);
  // Only an explicit selection may join entries already marked Transfer.
  // Reconciliation writes a single synthetic entry, which must stay separate.
  const adjustment = (t: Transaction) =>
    (!t.source || t.source === "manual") &&
    (t.payee === "Balance adjustment" || t.rawPayee === "Balance adjustment");
  const rows = data.transactions.filter(
    (t) =>
      accounts.has(t.accountId) &&
      (t.type !== "transfer" || (manual && !adjustment(t))) &&
      !t.transferId &&
      !t.paymentId &&
      !t.pending &&
      !t.splits?.length &&
      !t.refundOf &&
      !reserved.has(t.id) &&
      !!t.amount,
  );
  return { accounts, rows };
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
  const { rows, accounts } = eligibleRows(data, true);
  if (!id) return rows.sort(newest).map((t) => t.id);
  const row = rows.find((t) => t.id === id);
  if (!row) return [];
  // Explicit links allow FX legs and payments posted outside the 3-day
  // automatic window. A previously dismissed pair is still searchable.
  const distance = (t: Transaction) => Math.abs(daysBetween(row.date, t.date));
  return rows
    .filter(
      (t) =>
        t.accountId !== row.accountId &&
        Math.sign(t.amount) !== Math.sign(row.amount) &&
        (accounts.get(t.accountId) !== accounts.get(row.accountId) ||
          row.amount === -t.amount),
    )
    .sort((a, b) => distance(a) - distance(b) || newest(a, b))
    .map((t) => t.id);
}

function pairEntries(a: Transaction, b: Transaction, automatic: boolean) {
  const transferId = crypto.randomUUID();
  return [a, b].map((row): Transaction => {
    if (row.transferId) throw Error("This transaction is already linked.");
    const { categoryId, type, ...rest } = row;
    return {
      ...rest,
      type: "transfer",
      transferId,
      transferOrigin: { type, categoryId, automatic, edited: row.edited },
      edited: true,
    };
  });
}

export function manualPair(data: Data, a: Transaction, b: Transaction) {
  if (!transferCandidates(data, a.id).includes(b.id))
    throw Error(
      "Choose matching outgoing and incoming payments in separate accounts.",
    );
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

// Prior Budget versions remembered manually linked pairs as spreadsheet
// edits. Recover their origins only from the exact surviving link.
export function originalTransferEntry(data: Data, t: Transaction) {
  if (t.transferOrigin) return t.transferOrigin;
  const history = data.edits?.find(
    (e) =>
      e.name === "Link transfer" &&
      !e.undone &&
      e.after.some((v) => v.id === t.id && v.transferId === t.transferId),
  );
  const prior = history?.before.find((v) => v.id === t.id);
  if (!prior || prior.transferId) return;
  return {
    type: prior.type,
    categoryId: prior.categoryId,
    edited: prior.edited,
    automatic: false,
  };
}

export function unlinkPair(data: Data, left: Transaction, right: Transaction) {
  if (
    !left.transferId ||
    left.transferId !== right.transferId ||
    left === right
  )
    throw Error("This pair changed. Review the current transfer.");
  const rows = [left, right].map((t): Transaction => {
    const original = originalTransferEntry(data, t);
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
    const incoming = new Map<string, Transaction>();
    const outgoing: Transaction[] = [];
    for (const t of data.transactions) {
      if (!t.transferId) continue;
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
      if (
        append(
          a,
          b,
          kind,
          !!originalTransferEntry(data, a) && !!originalTransferEntry(data, b),
        )
      )
        break;
    }
  }
  return page();
}
