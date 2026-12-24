import {
  cardLabel,
  extractedMerchant,
  merchantName,
} from "../../../../packages/shared/merchants";
import { z } from "zod";
import { tagsSchema } from "./models";
export { extractedMerchant, merchantName };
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
export const matchKey = (s: string) => cardLabel(s).toLowerCase();
export function payeeFor(rows: Payee[], tx: Purchase) {
  const raw = tx.merchant.trim() || tx.description;
  const find = (key: string) =>
    rows.find(
      (r) =>
        matchKey(r.name) === key ||
        r.aliases.some((alias) => matchKey(alias) === key),
    );
  const key = matchKey(raw);
  const exact = find(key);
  if (exact) return exact;
  const cleaned = matchKey(merchantName(raw));
  return cleaned === key ? undefined : find(cleaned);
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
