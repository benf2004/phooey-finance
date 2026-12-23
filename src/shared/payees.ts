import { z } from "zod";
import { tagsSchema } from "./models";
const name = z.string().trim().min(1).max(200);
export const domainPattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const payeeSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  name,
  aliases: z.array(name).max(50),
  tags: tagsSchema,
  category_id: z.string().min(1).max(100).nullable(),
  domain: z.union([
    z.literal(""),
    z.string().toLowerCase().max(253).regex(domainPattern),
  ]),
});
export type Payee = z.infer<typeof payeeSchema>;
export type Purchase = { merchant: string; description: string };
// Strip known card processor decorations. Keep meaningful digits and punctuation,
// e.g. 7-Eleven and C++, and avoid fuzzy matching unrelated businesses.
const bankPrefix =
  /^(?:POS (?:DEBIT|PURCHASE)|DEBIT CARD PURCHASE|CARD PURCHASE|CHECKCARD)\s+/i;
const processor = /^(?:SQ|TST|PAYPAL|SP|PP|SQUARE)\s*\*+\s*/i;
export function extractedMerchant(raw: string) {
  const value = raw.trim();
  return bankPrefix.test(value) || processor.test(value);
}
export function merchantName(raw: string) {
  const value = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  const stripped = value.replace(bankPrefix, "");
  const label = stripped.replace(processor, "").replace(/\s+#\s*\d+$/, "");
  return (
    (processor.test(stripped)
      ? label.replace(/\s+\d{3,}$/, "")
      : label
    ).trim() || value
  );
}
export const matchKey = (s: string) => merchantName(s).toLowerCase();
export function payeeFor(rows: Payee[], tx: Purchase) {
  const key = matchKey(tx.merchant.trim() || tx.description);
  return rows.find(
    (r) =>
      matchKey(r.name) === key ||
      r.aliases.some((alias) => matchKey(alias) === key),
  );
}
export function displayPayee(rows: Payee[], tx: Purchase) {
  return (
    payeeFor(rows, tx)?.name ||
    merchantName(tx.merchant.trim() || tx.description)
  );
}
export function defaults(
  rows: Payee[],
  tx: Purchase & {
    type: string;
    category_id?: string | null;
    tags?: string[];
    splits?: unknown[];
  },
  categories: { id: string; type: string }[],
) {
  if (tx.type === "transfer" || tx.splits?.length) return {};
  const payee = payeeFor(rows, tx);
  if (!payee) return {};
  const category =
    !tx.category_id &&
    categories.find((c) => c.id === payee.category_id && c.type === tx.type);
  return {
    ...(category ? { category_id: category.id } : {}),
    ...(tx.tags === undefined && payee.tags.length ? { tags: payee.tags } : {}),
  };
}
