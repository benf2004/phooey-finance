import { merchantName } from "../../../../packages/shared/merchants";
import type { Data, Payee, Rule, Transaction } from "../model";

export function cleanList(items: string[] = []) {
  const seen = new Set<string>();
  return items
    .map((s) => s.trim())
    .filter((s) => {
      const key = s.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
export function parseTags(value: string) {
  return cleanList(value.split(","));
}

export function findPayee(payees: Payee[] = [], description: string) {
  const text = description.toLowerCase().trim();
  const exact = payees.find((p) => p.name.toLowerCase() === text);
  if (exact) return exact;
  // A bank description may include a location or reference after the alias.
  // Prefer longer aliases, with a word boundary to avoid matching e.g. Gas in Gaslight.
  let best: Payee | undefined;
  let length = 0;
  for (const p of payees)
    for (const alias of p.aliases) {
      const n = alias.length;
      if (
        n > length &&
        text.startsWith(alias.toLowerCase()) &&
        (n === text.length || /[\s#*._/-]/.test(text[n]))
      ) {
        best = p;
        length = n;
      }
    }
  return best;
}

export function orderedRules(data: Data) {
  return [...data.rules].sort(
    (a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity),
  );
}
export function matches(data: Data, r: Rule, t: Transaction) {
  const has = (value?: string, search?: string) =>
    !search || !!value?.toLowerCase().includes(search.toLowerCase());
  return (
    has(t.payee, r.match) &&
    has(t.rawPayee || t.payee, r.merchant) &&
    has(t.note, r.noteMatch) &&
    (!r.type || t.type === r.type) &&
    (!r.source || r.source === (t.source || "manual")) &&
    (!r.accountId || t.accountId === r.accountId) &&
    (!r.groupId ||
      data.accounts.find((a) => a.id === t.accountId)?.groupId === r.groupId) &&
    (!r.day || Number(t.date.slice(-2)) === r.day) &&
    (r.minAmount === undefined || Math.abs(t.amount) >= r.minAmount) &&
    (r.maxAmount === undefined || Math.abs(t.amount) <= r.maxAmount) &&
    (!r.categoryId ||
      data.categories.some((c) => c.id === r.categoryId && !c.archived))
  );
}
function apply(data: Data, t: Transaction, rule?: Rule, manual = false) {
  const before = { ...t };
  const name = rule?.setPayee || t.payee;
  const payee = findPayee(data.payees, name);
  const canonical = payee?.name || name;
  if (canonical !== t.payee) {
    t.rawPayee ??= t.payee;
    t.payee = canonical;
  }
  if (payee) t.payeeId = payee.id;
  else if (rule?.setPayee) delete t.payeeId;
  if (!t.categoryId && !t.splits?.length && t.type !== "transfer") {
    const choice =
      rule?.categoryId || (!manual ? payee?.categoryId : undefined);
    if (choice && data.categories.some((c) => c.id === choice && !c.archived))
      t.categoryId = choice;
  } else if (
    manual &&
    rule?.categoryId &&
    !t.splits?.length &&
    t.type !== "transfer"
  )
    t.categoryId = rule.categoryId;
  if (!t.location && payee?.location) t.location = payee.location;
  const defaults = (id?: string) =>
    data.categories.find((c) => c.id === id)?.defaultTags || [];
  const tags = cleanList([
    ...(t.tags || []),
    ...(rule?.tags || []),
    ...(payee?.tags || []),
    ...defaults(t.categoryId),
  ]);
  if (tags.length) t.tags = tags;
  if (t.splits?.length)
    t.splits = t.splits.map((s) => {
      const tags = cleanList([...(s.tags || []), ...defaults(s.categoryId)]);
      return tags.length ? { ...s, tags } : s;
    });
  if (rule) {
    if (rule.setNote && (!t.note || manual)) t.note = rule.setNote;
    if (rule.exclude !== undefined && (manual || t.excluded === undefined))
      t.excluded = rule.exclude;
    const fields = (
      ["payee", "categoryId", "note", "tags", "excluded"] as const
    ).filter((k) => JSON.stringify(t[k]) !== JSON.stringify(before[k]));
    if (fields.length) {
      t.ruleId = rule.id;
      t.ruleFields = {
        ...t.ruleFields,
        ...Object.fromEntries(fields.map((k) => [k, rule.id])),
      };
    }
  }
}

// Resolve the original label before stripping a branch or processor so
// explicit aliases still win. Keep the statement for rules and search.
export function statementPayee(
  data: Pick<Data, "payees">,
  label: string,
  description = label,
) {
  const cleaned = merchantName(label);
  const saved =
    findPayee(data.payees, label) ?? findPayee(data.payees, cleaned);
  const payee = saved?.name || (cleaned.length <= 500 ? cleaned : label);
  return {
    payee,
    payeeId: saved?.id,
    rawPayee: description !== payee ? description : undefined,
  };
}

// Called only for new entries. Explicit fields win over automatic assignments.
export function annotate(data: Data, t: Transaction) {
  if (t.type === "transfer") return;
  const payee = findPayee(data.payees, t.payee);
  if (payee && payee.name !== t.payee) {
    t.rawPayee ??= t.payee;
    t.payee = payee.name;
  }
  const rule = orderedRules(data).find(
    (r) =>
      !r.paused &&
      matches(data, r, t) &&
      (!r.categoryId ||
        (!t.categoryId && !t.splits?.length) ||
        r.setPayee ||
        r.setNote ||
        r.tags?.length ||
        r.exclude !== undefined),
  );
  apply(data, t, rule);
}

export function previewRun(data: Data, rule: Rule) {
  return data.transactions.flatMap((before) => {
    if (
      before.type === "transfer" ||
      before.paymentId ||
      !matches(data, rule, before) ||
      (before.splits?.length && rule.categoryId)
    )
      return [];
    const after = { ...before };
    apply(data, after, rule, true);
    if (
      JSON.stringify({ ...after, ruleId: undefined }) ===
      JSON.stringify({ ...before, ruleId: undefined })
    )
      return [];
    after.edited = true;
    return [{ before, after }];
  });
}
