import { z } from "zod";
import {
  detectCSVMapping,
  normalizeDate,
  parseCSV,
} from "../../../../packages/shared/csv";
import type { Data, Transaction } from "../model";
import { statementPayee } from "./categorization";
import { annotate, entrySchema, key } from "./ledger";
import { check, digest, JobError } from "./jobs-common";
import { supportedCurrency } from "../currency";
import { statementAmount } from "../statement-money";
import { checkLinks, transferOriginSchema } from "../backup";
import { autoMatchTransfers } from "../transfers";
import { matchScheduled } from "../planned-postings";
import { validateWealth } from "../wealth";

const col = z.number().int().min(0).max(100),
  optional = col.nullish();
const mappingSchema = z.object({
  date: col,
  payee: col,
  description: optional,
  amount: col,
  category: optional,
  type: optional,
  tags: optional,
  notes: optional,
  pending: optional,
  account: optional,
  currency: optional,
  reference: optional,
  dateFormat: z.enum(["iso", "mdy", "dmy"]).default("iso"),
  invert: z.boolean().default(false),
});
export type Mapping = z.input<typeof mappingSchema>;
export type Decisions = Record<number, "both" | "replace" | "merge">;
export const csvInput = z.object({
  text: z.string().min(1).max(1_500_000),
  accountId: key,
  mapping: mappingSchema.optional(),
  skipRows: z.array(z.number().int().min(2).max(5001)).max(5000).default([]),
  decisions: z
    .record(z.string().regex(/^\d{1,4}$/), z.enum(["both", "replace", "merge"]))
    .default({}),
  revision: z.number().int().min(0).optional(),
});
export function inferMapping(headers: string[]): Mapping {
  const auto = detectCSVMapping(headers),
    find = (s: string) => {
      const i = headers.findIndex((h) => h.trim().toLowerCase() === s);
      return i < 0 ? undefined : i;
    };
  return {
    date: auto.date,
    payee: auto.merchant ?? auto.description,
    description:
      auto.merchant != null &&
      auto.merchant !== auto.description &&
      /description|memo/i.test(headers[auto.description])
        ? auto.description
        : undefined,
    amount: auto.amount,
    category: auto.category,
    type: auto.type,
    tags: auto.tags,
    notes: auto.notes,
    pending: auto.pending,
    account: find("account id") ?? find("account"),
    currency: find("currency"),
    reference: find("reference"),
    dateFormat: auto.dateFormat,
    invert: auto.invert,
  };
}
function yes(text?: string) {
  if (!text) return undefined;
  if (/^(true|yes|1)$/i.test(text)) return true;
  if (/^(false|no|0)$/i.test(text)) return false;
  throw Error("Use yes or no for flags.");
}
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const exactKey = (t: Transaction) =>
  JSON.stringify([t.accountId, t.date, t.amount, norm(t.payee)]);
function comparison(t: Transaction) {
  return JSON.stringify([
    t.date,
    t.payee,
    t.amount,
    t.accountId,
    t.type,
    t.categoryId,
    t.note,
    t.tags,
    !!t.pending,
    t.reference,
    t.groupId,
    t.paymentId,
    t.transferId,
    t.transferOrigin?.allocated ? t.transferOrigin : undefined,
    t.refundOf,
    t.refundSplit,
    t.splits,
    t.time,
    t.method,
    t.location,
    t.url,
    !!t.excluded,
    t.originalCurrency,
    t.originalAmount,
  ]);
}
const typed = entrySchema.extend({
  id: key,
  transferId: key.optional(),
  transferOrigin: transferOriginSchema.refine((o) => !!o.allocated).optional(),
  paymentId: key.optional(),
});
type Row = {
  row: number;
  date: string;
  payee: string;
  amount: number;
  accountId: string;
  currency: string;
  categoryId?: string;
  type?: Transaction["type"];
  error?: string;
  entry?: Transaction;
  match?: Transaction;
  duplicate?: boolean;
  exact?: boolean;
  canReplace?: boolean;
  reason?: string;
};
export function previewCSV(data: Data, input: unknown) {
  const { text, accountId, mapping: requested } = csvInput.parse(input);
  const master = data.accounts.find((a) => a.id === accountId && !a.archived);
  check(master, "Choose an active account.");
  const [headers, ...raw] = parseCSV(text);
  check(
    headers && raw.length && raw.length <= 5000,
    "Include a header and 1–5,000 transactions.",
  );
  const mapping = mappingSchema.parse(requested ?? inferMapping(headers));
  const cols = Object.values(mapping).filter(
    (v): v is number => typeof v === "number",
  );
  check(
    cols.every((c) => c < headers.length) && new Set(cols).size === cols.length,
    "Choose separate columns for each field.",
  );
  const idx = new Map(headers.map((v, i) => [v.toLowerCase().trim(), i]));
  const own =
    idx.has("transaction id") &&
    idx.has("account id") &&
    idx.has("category id");
  const existing = new Map(data.transactions.map((t) => [t.id, t]));
  const byRef = new Map(
    data.transactions
      .filter((t) => t.reference)
      .map((t) => [JSON.stringify([t.accountId, t.reference]), t]),
  );
  const same = new Map(data.transactions.map((t) => [exactKey(t), t]));
  const nearby = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    const k = t.accountId + ":" + t.amount;
    const group = nearby.get(k) ?? [];
    group.push(t);
    nearby.set(k, group);
  }
  const seen = new Set<string>();
  const rows = raw.map((cells, i): Row => {
    const value = (j?: number | null) =>
      j == null ? "" : (cells[j] ?? "").trim().replace(/^'(?=\s*[=+@-])/, "");
    const extra = (s: string) => value(idx.get(s)) || undefined;
    const row: Row = {
      row: i + 2,
      date: "",
      payee: value(mapping.payee) || value(mapping.description),
      amount: 0,
      accountId,
      currency: master.currency,
    };
    try {
      const accountName = value(mapping.account);
      const byId = accountName
        ? data.accounts.find((a) => a.id === accountName && !a.archived)
        : undefined;
      const byName = accountName
        ? data.accounts.filter(
            (a) =>
              !a.archived && a.name.toLowerCase() === accountName.toLowerCase(),
          )
        : [];
      const explicitId = mapping.account === idx.get("account id");
      if (byName.length > 1 && !(explicitId && byId))
        throw Error(
          "Multiple accounts have this name. Choose a unique account or leave Account blank.",
        );
      const a = !accountName
        ? master
        : explicitId
          ? (byId ?? byName[0])
          : (byName[0] ?? byId);
      if (!a)
        throw Error("Choose an existing account or ignore the account column.");
      if (!supportedCurrency(a.currency, a.precision))
        throw Error("The account currency precision is invalid.");
      row.accountId = a.id;
      row.currency = a.currency;
      if (
        value(mapping.currency) &&
        value(mapping.currency).toUpperCase() !== a.currency
      )
        throw Error("Account currency differs from the file.");
      row.date = normalizeDate(value(mapping.date), mapping.dateFormat);
      row.amount =
        statementAmount(value(mapping.amount), a.currency) *
        (mapping.invert ? -1 : 1);
      if (!row.amount) throw Error("Use a nonzero amount.");
      if (!row.payee || row.payee.length > 500)
        throw Error("Use a payee between 1 and 500 characters.");
      const tagText = value(mapping.tags);
      const categoryName = value(mapping.category);
      const categoryId =
        own && mapping.category === idx.get("category")
          ? extra("category id")
          : undefined;
      const category =
        categoryName || categoryId
          ? data.categories.find(
              (c) =>
                !c.archived &&
                (c.id === categoryId ||
                  c.id === categoryName ||
                  c.name.toLowerCase() ===
                    categoryName.split(" › ").at(-1)?.toLowerCase()),
            )
          : undefined;
      if ((categoryName || categoryId) && !category)
        throw Error(
          "Choose an existing category or ignore the category column.",
        );
      const type =
        value(mapping.type).toLowerCase() ||
        (row.amount < 0 ? "expense" : "income");
      if (!["expense", "income", "transfer"].includes(type))
        throw Error("Use Expense, Income or Transfer.");
      if (type === "income" && row.amount < 0)
        throw Error("Use a positive amount for income.");
      const splits = extra("splits");
      const id = own ? extra("transaction id") : undefined;
      const entry: Transaction = {
        ...typed.parse({
          id: id ?? "preview",
          accountId: a.id,
          payee: row.payee,
          date: row.date,
          amount: row.amount,
          type,
          categoryId: category?.id,
          note: value(mapping.notes) || undefined,
          pending: yes(value(mapping.pending)),
          reference: value(mapping.reference) || undefined,
          tags: tagText
            ? tagText.startsWith("[")
              ? JSON.parse(tagText)
              : tagText
                  .split(/[;,]/)
                  .map((t) => t.trim())
                  .filter(Boolean)
            : undefined,
          groupId: extra("group"),
          paymentId: extra("payment id"),
          transferId: extra("transfer id"),
          transferOrigin: extra("transfer allocation")
            ? JSON.parse(extra("transfer allocation")!)
            : undefined,
          refundOf: extra("refund of"),
          refundSplit: extra("refund split")
            ? Number(extra("refund split"))
            : undefined,
          splits: splits ? JSON.parse(splits) : undefined,
          time: extra("time"),
          method: extra("method"),
          location: extra("location"),
          url: extra("url"),
          excluded: yes(extra("excluded")),
          originalCurrency: extra("original currency"),
          originalAmount: extra("original minor units")
            ? Number(extra("original minor units"))
            : undefined,
        }),
        source: "csv",
      };
      if (!id) entry.id = "";
      if (
        entry.type === "transfer" &&
        (!entry.transferId || entry.categoryId || entry.splits?.length)
      )
        throw Error("Include both transfer rows with a matching Transfer ID.");
      if (
        entry.splits?.length &&
        (entry.categoryId ||
          entry.splits.some(
            (s) =>
              !data.categories.some(
                (c) => c.id === s.categoryId && !c.archived,
              ) || Math.sign(s.amount) !== Math.sign(entry.amount),
          ) ||
          entry.splits.reduce((sum, s) => sum + s.amount, 0) !== entry.amount)
      )
        throw Error("Check split categories, signs and total.");
      if (!own && entry.type !== "transfer") {
        const description = value(mapping.description) || entry.payee;
        if (description.length > 500)
          throw Error("Use a description up to 500 characters.");
        Object.assign(entry, statementPayee(data, entry.payee, description));
      }
      annotate(data, entry);
      if (!own) entry.note ??= entry.rawPayee;
      row.entry = entry;
      row.payee = entry.payee;
      row.categoryId = entry.categoryId;
      row.type = entry.type;
      const k = exactKey(entry);
      const reliable =
        existing.get(entry.id) ??
        (entry.reference
          ? byRef.get(JSON.stringify([entry.accountId, entry.reference]))
          : undefined);
      if (reliable && reliable.accountId !== entry.accountId)
        throw Error("Transaction ID belongs to a different account.");
      const match =
        reliable ??
        same.get(k) ??
        nearby
          .get(entry.accountId + ":" + entry.amount)
          ?.find(
            (t) =>
              norm(t.payee) === norm(entry.payee) &&
              Math.abs(Date.parse(t.date) - Date.parse(entry.date)) <=
                3 * 86400000,
          );
      row.match = match;
      row.exact =
        !!reliable &&
        comparison(reliable) === comparison(entry) &&
        (!!entry.id || reliable.source === "csv");
      row.duplicate = !!match || seen.has(k);
      row.canReplace =
        !!match &&
        !match.providerId &&
        !match.paymentId &&
        !match.transferId &&
        !match.occurrence &&
        !entry.transferId;
      row.reason = row.exact
        ? "Already imported"
        : reliable
          ? "Matching ID"
          : match
            ? "Similar payment"
            : seen.has(k)
              ? "Repeated in file"
              : undefined;
      seen.add(k);
    } catch (error) {
      row.error =
        error instanceof z.ZodError || error instanceof SyntaxError
          ? "Check the date, tags and details."
          : error instanceof Error
            ? error.message
            : "Check the row.";
    }
    return row;
  });
  return { headers, mapping, rows, revision: data.revision };
}

export type Staged = Transaction & { replace?: boolean; currency?: string };
export async function prepareImport(data: Data, input: unknown) {
  const { text, accountId, skipRows, decisions, revision } =
    csvInput.parse(input);
  const { rows, mapping } = previewCSV(data, input);
  check(
    revision === undefined || revision === data.revision,
    "The budget changed. Review the file again.",
    409,
  );
  const skip = new Set(skipRows),
    accepted = rows.filter((r) => !skip.has(r.row) && !r.exact);
  check(
    accepted.length && accepted.every((r) => !r.error && r.entry),
    "Resolve or skip invalid rows and select at least one new transaction.",
  );
  const { date, payee, amount, category, dateFormat, invert, ...optional } =
    mapping;
  const extra = Object.entries(optional).filter(([, v]) => v != null);
  const file = await digest(
    JSON.stringify([
      accountId,
      text,
      date,
      payee,
      amount,
      category ?? null,
      dateFormat,
      invert,
      ...extra,
    ]),
  );
  const fingerprint = await digest(
    JSON.stringify([
      file,
      accepted.map((r) => r.row),
      ...Object.entries(decisions).filter(([, v]) => v !== "both"),
    ]),
  );
  const staged: Staged[] = accepted.map((r) => {
    const entry = { ...r.entry!, currency: r.currency },
      match = r.match,
      choice = decisions[r.row] ?? "both";
    if (choice === "both") {
      return {
        ...entry,
        id:
          !entry.id || entry.id === match?.id
            ? "csv-" + file + "-" + r.row
            : entry.id,
        review: r.duplicate || undefined,
      };
    }
    check(
      match && r.canReplace && revision === data.revision,
      "The matching transaction changed. Preview this file again.",
      409,
    );
    if (choice === "merge") {
      return {
        ...match,
        currency: r.currency,
        categoryId:
          match.categoryId ??
          (match.splits?.length ? undefined : entry.categoryId),
        note: match.note ?? entry.note,
        tags: [...new Set([...(match.tags ?? []), ...(entry.tags ?? [])])],
        reference: match.reference ?? entry.reference,
        edited: true,
        replace: true,
      };
    }
    return { ...entry, id: match.id, replace: true };
  });
  check(
    new Set(staged.map((t) => t.id)).size === staged.length,
    "Several rows have the same transaction ID. Select just one.",
  );
  const atomic = staged.some(
    (t) => t.replace || t.transferId || t.paymentId || t.refundOf,
  );
  if (atomic) {
    try {
      applyImport(structuredClone(data), staged, "preview");
    } catch (e) {
      throw new JobError(e instanceof Error ? e.message : "Check linked rows.");
    }
  }
  return { staged, fingerprint, atomic, accountId };
}
export function applyImport(
  data: Data,
  rows: Staged[],
  jobId: string,
  completed = true,
) {
  const existing = new Map(data.transactions.map((t, i) => [t.id, i]));
  for (const row of rows) {
    const { replace, currency, ...t } = row;
    check(
      data.accounts.some(
        (a) =>
          a.id === t.accountId &&
          !a.archived &&
          (currency === undefined || currency === a.currency) &&
          supportedCurrency(a.currency, a.precision),
      ),
      "An account is unavailable.",
      409,
    );
    if (t.categoryId)
      check(
        data.categories.some((c) => c.id === t.categoryId && !c.archived),
        "An import category is unavailable.",
        409,
      );
    const i = existing.get(t.id);
    const item = { ...t, importId: jobId };
    if (replace) {
      check(i !== undefined, "The matching transaction changed.", 409);
      if (data.transactions[i].dismissed)
        item.dismissed = data.transactions[i].dismissed;
      data.transactions[i] = item;
    } else if (i === undefined) data.transactions.push(item);
  }
  matchScheduled(data);
  if (completed) {
    // Include earlier pages. importChanges captures both legs with the final
    // checkpoint so undo restores an existing partner as well as the new row.
    autoMatchTransfers(
      data,
      new Set(
        data.transactions.filter((t) => t.importId === jobId).map((t) => t.id),
      ),
    );
  }
  checkLinks(data);
  validateWealth(data);
}
