import {
  allocateTransfer,
  unlinkGroup,
  dismissGroup,
  dismissPair,
  manualPair,
  unlinkPair,
} from "../transfers";
import { categoryChange } from "../planning";
// Browser-safe so the local demo and Worker exercise the same validation and ledger rules.
import { supportedCurrency } from "../currency";
import { z } from "zod";
import type { Action, Data, Transaction } from "../model";
import {
  annotate,
  cleanList,
  findPayee,
  orderedRules,
  previewRun,
  matches,
} from "./categorization";
export { annotate, previewRun } from "./categorization";

export const minor = z.number().int().min(-1e12).max(1e12);
export const day = z.iso.date();
export const key = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const identity = key
  .or(z.literal(""))
  .optional()
  .transform((v) => v || crypto.randomUUID());
const label = z.string().trim().min(1).max(100);
const accountSchema = z
  .object({
    id: identity,
    name: label,
    currency: z.string(),
    precision: z.number().int().min(0).max(4).optional(),
    groupId: z.string().trim().min(1).max(120).optional(),
    logo: z.string().max(8).optional(),
    creditLimit: minor.nonnegative().optional(),
    includeCredit: z.boolean().optional(),
    excluded: z.boolean().optional(),
    kind: z.enum(["cash", "credit", "asset", "loan"]),
    balance: minor,
    date: day,
    archived: z.boolean().optional(),
  })
  .refine(
    (a) => supportedCurrency(a.currency, a.precision),
    "Unsupported currency or precision",
  );

const isoCodes = new Set<string>(Intl.supportedValuesOf("currency"));
const tagsSchema = z
  .array(z.string().trim().min(1).max(70))
  .max(100)
  .transform(cleanList);
const linkSchema = z
  .url()
  .max(1500)
  .refine((v) => /^https?:\/\//i.test(v), "Use an http or https link");
export const payeeSchema = z.object({
  id: identity,
  name: label,
  categoryId: key.optional(),
  tags: tagsSchema.optional(),
  aliases: z.array(label).max(100).transform(cleanList),
  location: z.string().trim().max(200).optional(),
  logo: linkSchema.optional(),
});
export const tagSchema = z.object({
  id: identity,
  name: label.max(70),
  reminder: day.optional(),
});
export const ruleSchema = z.object({
  id: identity,
  match: z.string().trim().max(200),
  categoryId: key.or(z.literal("")),
  merchant: label.optional(),
  noteMatch: label.optional(),
  accountId: key.optional(),
  groupId: label.optional(),
  type: z.enum(["expense", "income"]).optional(),
  source: z.enum(["manual", "csv", "simplefin"]).optional(),
  day: z.number().int().min(1).max(31).optional(),
  minAmount: minor.nonnegative().optional(),
  maxAmount: minor.nonnegative().optional(),
  tags: tagsSchema.optional(),
  setPayee: label.optional(),
  setNote: z.string().trim().min(1).max(4000).optional(),
  exclude: z.boolean().optional(),
  paused: z.boolean().optional(),
  priority: z.number().int().min(0).optional(),
});
export const entrySchema = z.object({
  id: identity,
  accountId: key,
  date: day,
  amount: minor,
  payee: z.string().trim().min(1).max(500),
  tags: tagsSchema.optional(),
  groupId: label.optional(),
  refundOf: key.optional(),
  refundSplit: z.number().int().min(0).max(29).optional(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  method: label.optional(),
  location: z.string().max(200).optional(),
  url: linkSchema.optional(),
  reference: label.optional(),
  originalCurrency: z
    .string()
    .refine((v) => isoCodes.has(v), "Unknown currency")
    .optional(),
  originalAmount: minor.positive().optional(),
  excluded: z.boolean().optional(),
  type: z.enum(["expense", "income", "transfer"]),
  categoryId: key.optional(),
  pending: z.boolean().optional(),
  splits: z
    .array(
      z.object({
        categoryId: key,
        amount: minor,
        note: z.string().max(4000).optional(),
        tags: tagsSchema.optional(),
      }),
    )
    .max(30)
    .optional(),
  note: z.string().max(4000).optional(),
  occurrence: z.string().max(160).optional(),
});

export const templateSchema = z.object({
  id: identity,
  name: label,
  entry: entrySchema,
});

function upsert<T extends { id: string }>(list: T[], item: T) {
  const index = list.findIndex((t) => t.id === item.id);
  if (index < 0) list.push(item);
  else list[index] = item;
}

export function accountFor(data: Data, id: string) {
  const account = data.accounts.find((a) => a.id === id);
  if (!account || account.archived) throw new Error("Choose an active account");
  return account;
}

function categoryFor(data: Data, id: string) {
  const category = data.categories.find((c) => c.id === id);
  if (!category || category.archived)
    throw new Error("Choose an active category");
  return category;
}

export function ruleFor(data: Data, payee: string) {
  const merchant = findPayee(data.payees, payee);
  // Legacy payee-only preview. Full imports use annotate after mapping every field.
  const rule = orderedRules(data).find(
    (r) =>
      !r.paused &&
      !r.minAmount &&
      r.maxAmount === undefined &&
      !r.accountId &&
      !r.groupId &&
      !r.day &&
      !r.source &&
      !r.type &&
      !r.noteMatch &&
      matches(data, r, {
        id: "",
        date: "",
        amount: 0,
        payee: merchant?.name ?? payee,
        rawPayee: payee,
        type: "expense",
        accountId: "",
      }),
  );
  return rule?.categoryId || merchant?.categoryId;
}

function matchOccurrence(
  data: Data,
  occurrence: string | undefined,
  accountId: string,
  transactionId?: string,
  to?: string,
) {
  if (!occurrence) return;
  const [id, date, ...rest] = occurrence.split(":");
  const bill = data.bills.find(
    (item) => item.id === id && item.accountId === accountId,
  );
  if (
    rest.length ||
    !day.safeParse(date).success ||
    !bill ||
    (to && bill.toAccountId !== to)
  )
    throw new Error("Choose a scheduled payment for this account");
  if (
    data.transactions.some(
      (t) => t.id !== transactionId && t.occurrence === occurrence,
    )
  )
    throw new Error("This payment has already been matched");
}

function putTransaction(data: Data, input: Transaction) {
  const t: Transaction = entrySchema.parse(input);
  const previous = data.transactions.find((row) => row.id === t.id);
  const account = accountFor(data, t.accountId);
  if (t.type === "income" && t.amount < 0)
    throw Error("Income must be positive.");
  if (!t.amount) throw new Error("Enter a nonzero transaction amount");
  if (previous?.transferId)
    throw new Error("Delete the paired transfer and enter a replacement");
  matchOccurrence(data, t.occurrence, account.id, t.id);
  if (
    previous?.paymentId &&
    (previous.pending !== t.pending ||
      previous.amount !== t.amount ||
      previous.accountId !== t.accountId ||
      previous.date !== t.date ||
      previous.type !== t.type)
  )
    throw Error("Change all payment accounts together.");
  if (previous?.source === "simplefin" || previous?.providerId) {
    if (
      previous.accountId !== t.accountId ||
      previous.amount !== t.amount ||
      previous.date !== t.date
    )
      throw new Error(
        "The bank controls this purchase’s account, amount, and date",
      );
    t.providerId = previous.providerId;
    t.pending = previous.pending;
  }
  if (t.splits?.length) {
    if (t.type === "transfer")
      throw new Error("A transfer cannot include split expenses");
    if (
      t.splits.some((s) => Math.sign(s.amount) !== Math.sign(t.amount)) ||
      t.splits.reduce((a, b) => a + b.amount, 0) !== t.amount
    )
      throw new Error(
        "Split amounts must match the transaction sign and total",
      );
    for (const s of t.splits) categoryFor(data, s.categoryId);
    delete t.categoryId;
  } else if (t.type === "transfer") delete t.categoryId;
  else {
    if (t.categoryId) categoryFor(data, t.categoryId);
  }
  t.source = previous?.source ?? "manual";
  if (previous) {
    t.dismissed = previous.dismissed;
    t.importId = previous.importId;
    if (previous.ruleFields) {
      const keys = Object.keys(previous.ruleFields) as (keyof Transaction)[];
      t.ruleFields = Object.fromEntries(
        keys
          .filter((k) => JSON.stringify(t[k]) === JSON.stringify(previous[k]))
          .map((k) => [k, previous.ruleFields![k]]),
      );
    }
    t.paymentId = previous.paymentId;
    t.rawPayee =
      previous.rawPayee ||
      (previous.payee !== t.payee ? previous.payee : undefined);
    t.payeeId = findPayee(data.payees, t.payee)?.id;
    if (previous.categoryId === t.categoryId && previous.payee === t.payee)
      t.ruleId = previous.ruleId;
  } else annotate(data, t);
  if (!!t.originalCurrency !== (t.originalAmount !== undefined))
    throw Error("Enter both the original currency and amount.");
  if (t.refundOf) validateRefund(data, t);
  else delete t.refundSplit;
  if (previous && data.transactions.some((row) => row.refundOf === t.id)) {
    const latest = {
      ...data,
      transactions: data.transactions.map((row) => (row.id === t.id ? t : row)),
    };
    for (const row of data.transactions.filter(
      (row) => row.refundOf === t.id,
    )) {
      const copy = { ...row };
      validateRefund(latest, copy);
      if (copy.categoryId !== row.categoryId)
        throw Error("Unlink the refund before changing the purchase category.");
    }
  }
  t.edited = true;
  upsert(data.transactions, t);
}

function reconcile(data: Data, value: Extract<Action, { kind: "reconcile" }>) {
  const { accountId, balance, date } = z
    .object({ accountId: key, balance: minor, date: day })
    .parse(value);
  const a = accountFor(data, accountId);
  if (a.providerId)
    throw new Error("Refresh your bank connection to update this balance");
  if (date < a.date) throw new Error("Reconcile on or after the opening date");
  const actual = data.transactions.reduce(
    (sum, t) =>
      sum +
      (t.accountId === a.id && !t.pending && t.date >= a.date && t.date <= date
        ? t.amount
        : 0),
    a.balance,
  );
  if (balance !== actual) {
    data.transactions.push({
      id: crypto.randomUUID(),
      accountId,
      amount: minor.parse(balance - actual),
      date,
      type: "transfer",
      payee: "Balance adjustment",
      source: "manual",
      edited: true,
    });
  }
  data.observations = data.observations.filter(
    (o) => o.accountId !== accountId || o.date !== date,
  );
  data.observations.push({ accountId, date, balance });
}

// The caller commits this revision with its request key and audit entry.
export function applyLedger(data: Data, action: Action): boolean {
  switch (action.kind) {
    case "account": {
      const a = accountSchema.parse(action.value);
      const existing = data.accounts.find((x) => x.id === a.id);
      if (existing && existing.currency !== a.currency)
        throw new Error("Create a separate account for a different currency");
      if (
        existing?.providerId &&
        (a.balance !== existing.balance || a.date !== existing.date)
      )
        throw new Error("Bank balances update through sync");
      upsert(data.accounts, {
        ...existing,
        ...a,
        groupId: a.groupId,
        logo: a.logo,
        creditLimit: a.creditLimit,
        providerId: existing?.providerId,
      });
      return true;
    }
    case "category": {
      categoryChange(data, action);
      return true;
    }
    case "transaction":
      putTransaction(data, action.value);
      return true;
    case "rule": {
      const rule = ruleSchema.parse(action.value);
      if (rule.categoryId) categoryFor(data, rule.categoryId);
      if (rule.accountId) accountFor(data, rule.accountId);
      if (
        !rule.categoryId &&
        !rule.setPayee &&
        !rule.setNote &&
        !rule.tags?.length &&
        rule.exclude === undefined
      )
        throw Error("Add an action to the rule.");
      if (
        !rule.match &&
        !rule.merchant &&
        !rule.noteMatch &&
        !rule.accountId &&
        !rule.type &&
        !rule.source &&
        !rule.day &&
        !rule.groupId &&
        rule.minAmount === undefined &&
        rule.maxAmount === undefined
      )
        throw Error("Choose a condition for this rule.");
      if ((rule.minAmount ?? 0) > (rule.maxAmount ?? Infinity))
        throw Error("The minimum cannot exceed the maximum.");
      upsert(data.rules, rule);
      return true;
    }
    case "transfer": {
      const { from, to, date, amount, occurrence, toAmount } = z
        .object({
          from: key,
          to: key,
          date: day,
          amount: minor.positive(),
          toAmount: minor.positive().optional(),
          occurrence: entrySchema.shape.occurrence,
        })
        .parse(action);
      const src = accountFor(data, from),
        dst = accountFor(data, to);
      if (src.id === dst.id) throw Error("Choose two different accounts.");
      if (
        src.currency === dst.currency &&
        toAmount !== undefined &&
        toAmount !== amount
      )
        throw Error("The two amounts must match.");
      if (src.currency !== dst.currency && !toAmount)
        throw Error("Enter the amount received in " + dst.currency + ".");
      matchOccurrence(data, occurrence, from, undefined, to);
      const pair = {
        type: "transfer" as const,
        transferId: crypto.randomUUID(),
        date,
        source: "manual" as const,
      };
      data.transactions.push(
        {
          ...pair,
          id: crypto.randomUUID(),
          accountId: from,
          occurrence,
          amount: -amount,
          payee: "To " + dst.name,
        },
        {
          ...pair,
          id: crypto.randomUUID(),
          accountId: to,
          amount: toAmount ?? amount,
          payee: "From " + src.name,
        },
      );
      return true;
    }
    case "categorize": {
      const ids = new Set(z.array(key).min(1).max(5000).parse(action.ids));
      const categoryId = categoryFor(data, action.categoryId).id;
      const rows = data.transactions.filter((t) => ids.has(t.id));
      if (
        rows.length !== ids.size ||
        rows.some((t) => t.splits?.length || t.type === "transfer")
      )
        throw new Error(
          "Select existing transactions without splits or transfers",
        );
      const before = structuredClone(rows);
      const after = rows.map((t) => ({
        ...t,
        categoryId,
        edited: true,
        review: false,
        ruleId: undefined,
        ruleFields: undefined,
      }));
      const map = new Map(after.map((t) => [t.id, t]));
      const trial = {
        ...data,
        transactions: data.transactions.map((t) => map.get(t.id) ?? t),
      };
      validateReplay(trial, after);
      remember(data, "Categorize", before, structuredClone(after));
      data.transactions = trial.transactions;
      return true;
    }
    case "delete": {
      if (action.entity === "bill") return false;
      if (action.entity === "rule") {
        data.rules = data.rules.filter((r) => r.id !== action.id);
      } else if (action.entity === "transaction") {
        trashRows(data, [action.id]);
      } else return false;
      return true;
    }
    case "reconcile":
      reconcile(data, action);
      return true;
    default:
      return extendedAction(data, action);
  }
}

// Refund amounts are positive expenses. Preserve their link to the individual
// allocation, so a second reimbursement cannot exceed the amount purchased.
export function validateRefund(data: Data, t: Transaction) {
  const purchase = data.transactions.find((row) => row.id === t.refundOf);
  if (
    !purchase ||
    purchase.id === t.id ||
    purchase.type !== "expense" ||
    purchase.amount >= 0 ||
    t.type !== "expense" ||
    t.amount <= 0 ||
    t.splits?.length ||
    data.accounts.find((a) => a.id === purchase.accountId)?.currency !==
      data.accounts.find((a) => a.id === t.accountId)?.currency
  )
    throw Error("Link this refund to a purchase in the same currency.");
  const part =
    t.refundSplit === undefined ? purchase : purchase.splits?.[t.refundSplit];
  if (!part || (purchase.splits?.length && t.refundSplit === undefined))
    throw Error("Choose the purchase split to refund.");
  const repaid = data.transactions
    .filter(
      (row) =>
        row.id !== t.id &&
        row.refundOf === purchase.id &&
        row.refundSplit === t.refundSplit,
    )
    .reduce((sum, row) => sum + row.amount, 0);
  if (repaid + t.amount > Math.abs(part.amount))
    throw Error("Refunds exceed the original purchase amount.");
  t.categoryId = part.categoryId;
}

function selected(data: Data, ids: string[]) {
  const requested = z.array(key).min(1).max(5000).parse(ids);
  const set = new Set(requested);
  const result = data.transactions.filter((t) => set.has(t.id));
  if (result.length !== requested.length)
    throw Error("The selected transactions changed. Review them again.");
  return result;
}

function remember(
  data: Data,
  name: string,
  before: Transaction[],
  after: Transaction[],
) {
  const change = { id: crypto.randomUUID(), name, before, after };
  if (JSON.stringify(change).length > 900_000)
    throw Error("Choose a smaller batch to keep it undoable.");
  data.edits = [
    ...(data.edits ?? []).filter((e) => !e.undone).slice(-19),
    change,
  ];
}

function trashRows(data: Data, ids: string[]) {
  const rows = selected(data, ids);
  if (rows.some((t) => t.transferOrigin?.allocated))
    throw Error("Unlink the split transfer before deleting transactions.");
  const pairs = new Set(rows.map((t) => t.transferId).filter(Boolean));
  const payments = new Set(rows.map((t) => t.paymentId).filter(Boolean));
  const marked = new Set(ids);
  for (const t of data.transactions)
    if (
      (t.transferId && pairs.has(t.transferId)) ||
      (t.paymentId && payments.has(t.paymentId))
    )
      marked.add(t.id);
  if (
    data.transactions.some(
      (t) => t.refundOf && marked.has(t.refundOf) && !marked.has(t.id),
    )
  )
    throw Error("Include linked refunds or unlink them first.");
  const group = {
    id: crypto.randomUUID(),
    rows: data.transactions.filter((t) => marked.has(t.id)),
    date: new Date().toISOString(),
  };
  if (JSON.stringify(group).length > 900_000)
    throw Error("Delete fewer rows at a time.");
  (data.trash ??= []).push(group);
  data.edits = data.edits?.filter(
    (e) => ![...e.before, ...e.after].some((t) => marked.has(t.id)),
  );
  data.transactions = data.transactions.filter((t) => !marked.has(t.id));
}

function validateReplay(data: Data, rows: Transaction[]) {
  for (const t of rows) {
    accountFor(data, t.accountId);
    if (t.transferOrigin?.categoryId)
      categoryFor(data, t.transferOrigin.categoryId);
    if (t.categoryId) categoryFor(data, t.categoryId);
    for (const s of t.splits || []) categoryFor(data, s.categoryId);
    if (t.occurrence) matchOccurrence(data, t.occurrence, t.accountId, t.id);
    if (
      t.providerId &&
      data.transactions.some(
        (row) =>
          row.id !== t.id &&
          row.accountId === t.accountId &&
          row.providerId === t.providerId,
      )
    )
      throw Error("This bank transaction has already been restored.");
  }
  const changed = new Set(rows.map((t) => t.id));
  for (const t of data.transactions)
    if (t.refundOf && (changed.has(t.refundOf) || changed.has(t.id))) {
      const copy = { ...t };
      validateRefund(data, copy);
      if (copy.categoryId !== t.categoryId)
        throw Error("This refund's category no longer matches the purchase.");
    }
}
function replay(data: Data, id: string, redo: boolean) {
  const record = data.edits?.find((b) => b.id === id);
  if (!record || !!record.undone !== redo)
    throw Error("This change is no longer available.");
  const expected = redo ? record.before : record.after;
  const values = redo ? record.after : record.before;
  const ids = new Set([...expected, ...values].map((r) => r.id));
  const present = data.transactions.filter((t) => ids.has(t.id));
  const map = new Map(present.map((t) => [t.id, t]));
  if (
    present.length !== expected.length ||
    expected.some((t) => JSON.stringify(map.get(t.id)) !== JSON.stringify(t))
  )
    throw Error(
      "One or more rows changed since this edit. Review the latest transactions.",
    );
  const changed = new Map(values.map((t) => [t.id, t]));
  const restored = data.transactions.flatMap((t) =>
    ids.has(t.id)
      ? changed.has(t.id)
        ? [structuredClone(changed.get(t.id)!)]
        : []
      : [t],
  );
  for (const v of values) if (!map.has(v.id)) restored.push(structuredClone(v));
  if (
    restored.some(
      (t) => t.refundOf && ids.has(t.refundOf) && !changed.has(t.refundOf),
    )
  )
    throw Error("Unlink the refund before undoing this purchase.");
  validateReplay({ ...data, transactions: restored }, values);
  if (
    !redo &&
    record.name === "Link transfer" &&
    values.length === 2 &&
    expected[0]?.transferId &&
    !expected[0].transferOrigin?.automatic &&
    expected[0].transferId === expected[1]?.transferId
  ) {
    // Undo has the same pair suppression as Unlink. Keep the replay snapshot
    // consistent so an explicit redo can still restore the exact transfer.
    dismissPair(values[0], values[1]);
    dismissPair(
      restored.find((t) => t.id === values[0].id)!,
      restored.find((t) => t.id === values[1].id)!,
    );
  }
  if (!redo && record.name === "Split and link") {
    dismissGroup(values);
    dismissGroup(restored.filter((t) => ids.has(t.id)));
  }
  data.transactions = restored;
  record.undone = !redo;
}

// Distribute signed category allocations across account legs without creating
// a third synthetic purchase. Funding and category totals both equal the receipt.
function fund(
  data: Data,
  entry: Transaction,
  payments: { accountId: string; amount: number }[],
) {
  const legs = z
    .array(z.object({ accountId: key, amount: minor.positive() }))
    .min(2)
    .max(12)
    .parse(payments);
  const total = legs.reduce((sum, p) => sum + p.amount, 0);
  if (
    entry.type !== "expense" ||
    entry.amount !== -total ||
    entry.refundOf ||
    entry.occurrence ||
    data.transactions.some((t) => t.id === entry.id)
  )
    throw Error("Account contributions must cover a new purchase exactly.");
  const currency = accountFor(data, entry.accountId).currency;
  if (
    legs[0].accountId !== entry.accountId ||
    new Set(legs.map((l) => l.accountId)).size !== legs.length ||
    legs.some((p) => accountFor(data, p.accountId).currency !== currency)
  )
    throw Error("Choose separate payment accounts in the same currency.");
  const trial = { ...data, transactions: [...data.transactions] };
  putTransaction(trial, entry);
  const row = trial.transactions.at(-1)!;
  const paymentId = crypto.randomUUID();
  const allocations = row.splits?.map((s) => ({ ...s })) ?? [];
  const result = legs.map((leg, i) => {
    let need = leg.amount;
    const splits = [];
    while (need > 0 && allocations.length) {
      const part = allocations[0];
      const used = Math.min(need, -part.amount);
      splits.push({ ...part, amount: -used });
      part.amount += used;
      need -= used;
      if (part.amount === 0) allocations.shift();
    }
    return {
      ...row,
      id: i ? crypto.randomUUID() : row.id,
      accountId: leg.accountId,
      paymentId,
      amount: -leg.amount,
      splits: splits.length ? splits : undefined,
    };
  });
  data.transactions.push(...result);
}

function extendedAction(data: Data, a: Action): boolean {
  switch (a.kind) {
    case "payee": {
      const p = payeeSchema.parse(a.value);
      if (p.categoryId) categoryFor(data, p.categoryId);
      const list = (data.payees ??= []);
      const old = list.find((item) => item.id === p.id);
      const names = cleanList([p.name, ...p.aliases]).map((n) =>
        n.toLowerCase(),
      );
      if (
        list.some(
          (item) =>
            item.id !== p.id &&
            [item.name, ...item.aliases].some((n) =>
              names.includes(n.toLowerCase()),
            ),
        )
      )
        throw Error("This name or alias already belongs to another payee.");
      upsert(list, p);
      for (const row of data.transactions)
        if (
          row.type !== "transfer" &&
          (row.payeeId === p.id ||
            (!row.payeeId &&
              (row.payee === old?.name || findPayee([p], row.payee))))
        ) {
          if (row.payee !== p.name) row.rawPayee ??= row.payee;
          row.payee = p.name;
          row.payeeId = p.id;
        }
      return true;
    }
    case "mergePayees": {
      const items = data.payees ?? [];
      const from = items.find((p) => p.id === a.from),
        to = items.find((p) => p.id === a.to);
      if (!from || !to || from === to)
        throw Error("Choose two different payees.");
      to.aliases = cleanList([...to.aliases, from.name, ...from.aliases]);
      if (to.aliases.length > 100)
        throw Error("Trim the aliases before merging.");
      to.tags = cleanList([...(to.tags || []), ...(from.tags || [])]);
      to.location ??= from.location;
      to.categoryId ??= from.categoryId;
      for (const t of [
        ...data.transactions,
        ...(data.templates ?? []).map((t) => t.entry),
      ])
        if (
          t.payeeId === from.id ||
          (!t.payeeId && findPayee([from], t.payee))
        ) {
          t.rawPayee ??= t.payee;
          t.payee = to.name;
          t.payeeId = to.id;
        }
      for (const rule of data.rules)
        if (rule.setPayee === from.name) rule.setPayee = to.name;
      data.payees = items.filter((p) => p.id !== from.id);
      return true;
    }
    case "tag": {
      const tag = tagSchema.parse(a.value);
      const items = (data.tags ??= []);
      if (
        items.some(
          (x) =>
            x.id !== tag.id && x.name.toLowerCase() === tag.name.toLowerCase(),
        )
      )
        throw Error("That tag already exists.");
      const old = items.find((t) => t.id === tag.id);
      if (old && old.name !== tag.name) {
        const rename = (tags: string[]) =>
          cleanList(tags.map((s) => (s === old.name ? tag.name : s)));
        for (const item of [
          ...data.transactions,
          ...data.transactions.flatMap((t) => t.splits ?? []),
          ...(data.payees || []),
          ...data.rules,
          ...(data.templates || []).map((t) => t.entry),
        ])
          if (item.tags) item.tags = rename(item.tags);
        for (const category of data.categories)
          if (category.defaultTags)
            category.defaultTags = rename(category.defaultTags);
      }
      upsert(items, tag);
      return true;
    }
    case "template": {
      const v = templateSchema.parse(a.value);
      if (v.entry.type === "transfer" || v.entry.refundOf)
        throw Error("Save an unlinked transaction as a template.");
      delete v.entry.occurrence;
      upsert((data.templates ??= []), v);
      return true;
    }
    case "removeTemplate":
      data.templates = data.templates?.filter((t) => t.id !== a.id);
      return true;
    case "moveRule": {
      const list = orderedRules(data);
      const index = list.findIndex((r) => r.id === a.id),
        to = index + z.union([z.literal(1), z.literal(-1)]).parse(a.direction);
      if (index < 0 || to < 0 || to >= list.length)
        throw Error("The rule cannot move there.");
      list.splice(to, 0, ...list.splice(index, 1));
      list.forEach((r, i) => (r.priority = i));
      data.rules = list;
      return true;
    }
    case "applyRule": {
      const rule = data.rules.find((r) => r.id === a.ruleId);
      if (!rule) throw Error("Choose an existing rule.");
      const chosen = selected(data, a.ids);
      const ids = new Set(a.ids);
      const changes = previewRun(data, rule).filter((x) =>
        ids.has(x.before.id),
      );
      if (changes.length !== chosen.length)
        throw Error("Some matches changed. Preview this rule again.");
      const values = changes.map((x) => x.after);
      const map = new Map(values.map((t) => [t.id, t]));
      const updated = data.transactions.map((t) => map.get(t.id) ?? t);
      validateReplay({ ...data, transactions: updated }, values);
      remember(
        data,
        "Apply rule",
        structuredClone(chosen),
        structuredClone(values),
      );
      data.transactions = updated;
      return true;
    }
    case "editRows": {
      const rows = z.array(entrySchema).min(1).max(5000).parse(a.rows);
      const ids = new Set(rows.map((t) => t.id));
      if (rows.length !== ids.size)
        throw Error("One edit per transaction is allowed.");
      const before = data.transactions.filter((t) => ids.has(t.id));
      const draft = { ...data, transactions: [...data.transactions] };
      const prior = new Map(before.map((r) => [r.id, r]));
      for (const row of rows) {
        const original = prior.get(row.id);
        if ((row.type === "transfer") !== (original?.type === "transfer"))
          throw Error("Use the transfer editor for linked entries.");
        if (
          original?.splits?.length &&
          (original.amount !== row.amount ||
            JSON.stringify(original.splits) !== JSON.stringify(row.splits))
        )
          throw Error("Edit the full transaction to change split amounts.");
        putTransaction(draft, row);
      }
      const after = draft.transactions.filter((t) => ids.has(t.id));
      validateReplay(draft, after);
      remember(
        data,
        label.parse(a.label),
        structuredClone(before),
        structuredClone(after),
      );
      data.transactions = draft.transactions;
      return true;
    }
    case "undoRows":
    case "redoRows":
      replay(data, key.parse(a.id), a.kind === "redoRows");
      return true;
    case "dismissMatch": {
      const [left, right] = selected(data, [a.left, a.right]);
      dismissPair(left, right);
      return true;
    }
    case "splitTransfer":
    case "unlinkGroup": {
      let before: Transaction[], after: Transaction[];
      if (a.kind === "splitTransfer") {
        const part = z.object({ id: key, amount: minor });
        const parts = [
          part.parse(a),
          ...z.array(part).min(1).max(30).parse(a.parts),
        ];
        before = selected(
          data,
          parts.map((p) => p.id),
        );
        after = allocateTransfer(
          data,
          before.find((t) => t.id === a.id)!,
          parts,
        );
      } else {
        const transferId = key.parse(a.transferId);
        before = data.transactions.filter((t) => t.transferId === transferId);
        after = unlinkGroup(data, before);
      }
      remember(
        data,
        a.kind === "splitTransfer" ? "Split and link" : "Unlink split transfer",
        structuredClone(before),
        structuredClone(after),
      );
      after.forEach((t) => upsert(data.transactions, t));
      return true;
    }
    case "linkTransfer":
    case "unlinkTransfer": {
      const [x, y] = selected(data, [a.left, a.right]);
      const link = a.kind === "linkTransfer";
      const after = link ? manualPair(data, x, y) : unlinkPair(data, x, y);
      remember(
        data,
        link ? "Link transfer" : "Unlink transfer",
        structuredClone([x, y]),
        structuredClone(after),
      );
      after.forEach((t) => upsert(data.transactions, t));
      return true;
    }
    case "mergeDuplicate": {
      const keep = data.transactions.find((t) => t.id === a.keep),
        remove = data.transactions.find((t) => t.id === a.remove);
      if (
        !keep ||
        !remove ||
        keep === remove ||
        keep.accountId !== remove.accountId ||
        keep.amount !== remove.amount ||
        [keep, remove].some(
          (t) =>
            t.transferId ||
            t.paymentId ||
            t.refundOf ||
            data.transactions.some((r) => r.refundOf === t.id),
        ) ||
        remove.providerId ||
        remove.occurrence
      )
        throw Error(
          "Keep the bank or scheduled entry. Merge only unlinked duplicates of the same amount.",
        );
      if (
        keep.splits?.length &&
        remove.splits?.length &&
        JSON.stringify(keep.splits) !== JSON.stringify(remove.splits)
      )
        throw Error("Reconcile different split allocations before merging.");
      if (
        keep.categoryId &&
        remove.categoryId &&
        keep.categoryId !== remove.categoryId
      )
        throw Error("Reconcile the categories before merging.");
      const merged = {
        ...keep,
        categoryId: keep.categoryId || remove.categoryId,
        note:
          cleanList([keep.note ?? "", remove.note ?? ""]).join("\n") ||
          undefined,
        tags: cleanList([...(keep.tags || []), ...(remove.tags || [])]),
        splits: keep.splits ?? remove.splits,
        review: false,
        edited: true,
      };
      if (merged.splits?.length) delete merged.categoryId;
      if (remove.edited && !keep.edited) {
        merged.rawPayee = keep.rawPayee ?? keep.payee;
        merged.payee = remove.payee;
        merged.payeeId = remove.payeeId;
      }
      for (const k of [
        "reference",
        "time",
        "method",
        "location",
        "url",
        "groupId",
      ] as const)
        merged[k] ??= remove[k];
      entrySchema.parse(merged);
      remember(
        data,
        "Merge duplicates",
        structuredClone([keep, remove]),
        structuredClone([merged]),
      );
      data.transactions = data.transactions.filter((t) => t !== remove);
      upsert(data.transactions, merged);
      return true;
    }
    case "resolvePending": {
      const t = selected(data, [a.id])[0];
      if (!t.pending || t.transferId)
        throw Error("Choose a pending transaction.");
      const pending = t.paymentId
        ? data.transactions.filter((row) => row.paymentId === t.paymentId)
        : [t];
      const resolved = pending.map((r) => ({
        ...r,
        pending: false,
        review: false,
        edited: true,
      }));
      remember(
        data,
        "Post pending entry",
        structuredClone(pending),
        structuredClone(resolved),
      );
      resolved.forEach((r) => upsert(data.transactions, r));
      return true;
    }
    case "fundPayment":
      fund(data, a.value, a.payments);
      return true;
    case "trashRows":
      trashRows(data, a.ids);
      return true;
    case "restoreRows":
    case "purgeRows": {
      const entry = data.trash?.find((item) => item.id === a.id);
      if (!entry) throw Error("This item is no longer in trash.");
      if (a.kind === "restoreRows") {
        if (
          data.transactions.some((t) => entry.rows.some((r) => r.id === t.id))
        )
          throw Error("A deleted entry already exists.");
        const next = {
          ...data,
          transactions: [...data.transactions, ...entry.rows],
        };
        validateReplay(next, entry.rows);
        data.transactions = next.transactions;
      }
      data.trash = data.trash?.filter((item) => item !== entry);
      return true;
    }
    default:
      return false;
  }
}
