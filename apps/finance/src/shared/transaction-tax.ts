import { z } from "zod";
import { paymentSchema, type Payment, type Category } from "./models";

// Offer the built-in choice even on an empty or reset ledger. Create it
// only when first used, without renaming or reclassifying existing categories.
export function transactionCategories(categories: Category[]): Category[] {
  if (
    categories.some(
      (c) => isTaxCategory(c) && /^tax payments?( \(\d+\))?$/i.test(c.name),
    )
  )
    return categories;
  let name = "Tax payments",
    id = "tax-payments";
  for (
    let n = 2;
    categories.some(
      (c) => c.name.toLowerCase() === name.toLowerCase() || c.id === id,
    );
    n++
  ) {
    name = "Tax payments (" + n + ")";
    id = "tax-payments-" + n;
  }
  return [
    ...categories,
    {
      id,
      name,
      type: "expense",
      tax_treatment: "tax_payment",
      color: "#b88a43",
    },
  ];
}
export function isTaxCategory(category?: Category) {
  return (
    category?.type === "expense" && category.tax_treatment === "tax_payment"
  );
}
export const transactionTaxSchema = paymentSchema
  .pick({ year: true, jurisdiction: true })
  .extend({
    original: paymentSchema
      .pick({ year: true, jurisdiction: true })
      .extend({ id: z.string().min(1) })
      .nullable(),
  });

export function transactionPayment(
  selection: ReturnType<typeof transactionTaxSchema.parse>,
  tx: {
    id: string;
    posted: string;
    amount: number;
    type: string;
    pending: boolean;
    splits: unknown[];
  },
  category: Category | undefined,
  currency: string,
  previous?: Payment | null,
) {
  if (
    !isTaxCategory(category) ||
    tx.amount >= 0 ||
    tx.pending ||
    tx.splits.length ||
    tx.type !== "expense" ||
    currency !== "USD"
  )
    return {
      error: "Choose a posted, unsplit USD expense for a tax payment.",
    } as const;
  const { original, year, jurisdiction } = selection;
  if (
    original?.id !== previous?.id ||
    original?.year !== previous?.year ||
    original?.jurisdiction !== previous?.jurisdiction ||
    (previous && previous.amount !== -tx.amount)
  )
    return {
      error:
        "The linked payment changed or its amount differs. Check Payment history before saving.",
    } as const;
  return {
    payment: paymentSchema.parse({
      year,
      jurisdiction,
      transaction_id: tx.id,
      amount: -tx.amount,
      paid_on: previous?.paid_on ?? tx.posted,
      notes: previous?.notes ?? "",
    }),
  } as const;
}
