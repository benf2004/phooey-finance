import { z } from "zod";
import type { Data } from "./model";
import { validateSchedule } from "./engine-calendar";
import { parentAt } from "./planning";

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const date = z.iso.date();
const money = z.number().int().min(0).max(1e12);
const ids = z
  .array(id)
  .max(5000)
  .refine((a) => new Set(a).size === a.length, "Choose each item once.");
const recurring = z
  .object({
    anchor: date,
    unit: z.enum(["day", "week", "month", "year", "twice-monthly"]),
    interval: z.number().int().positive().max(366),
  })
  .refine(validateSchedule, "Choose a valid funding schedule.");
export const envelope = z
  .object({
    id,
    name: z.string().trim().min(1).max(100),
    target: money.positive(),
    from: date,
    categories: ids,
    due: date.optional(),
    contribution: money.positive().optional(),
    schedule: recurring.optional(),
    goalId: id.optional(),
    priorProgress: z.number().int().nullable().optional(),
    archived: z.boolean().optional(),
    // Only written by the scheduler and archival action, never taken from user input.
    checkedThrough: date.optional(),
    until: date.optional(),
  })
  .refine(
    (e) => !!e.schedule === !!e.contribution,
    "Set both a schedule and an amount for automatic funding.",
  );
export const fundingSettings = z.object({
  id: z.literal("household"),
  accounts: ids,
  days: z.number().int().min(1).max(366).default(30),
  skipped: ids.optional(),
  skippedProgress: z
    .array(z.object({ goalId: id, progress: z.number().int().nullable() }))
    .optional(),
  // A changed source requires confirmation before another automatic reservation.
  confirmed: z
    .array(
      z.object({ accountId: id, providerId: z.string().max(512).optional() }),
    )
    .optional(),
});
const occurrence = z.string().regex(/^[A-Za-z0-9_.-]{1,128}:\d{4}-\d\d-\d\d$/);
export const allocation = z.object({
  id,
  envelopeId: id,
  date,
  amount: z
    .number()
    .int()
    .min(-1e12)
    .max(1e12)
    .refine((v) => v !== 0),
  source: z.enum(["manual", "automatic", "review", "opening", "adjustment"]),
  occurrence: occurrence.optional(),
  adjusts: id.optional(),
});
export const fundingReview = z.object({
  id,
  date,
  items: z
    .array(
      z.object({
        envelopeId: id,
        occurrence,
        requested: money.positive(),
        suggested: money,
        approved: money.optional(),
      }),
    )
    .min(1)
    .max(5000),
  status: z.enum(["pending", "resolved"]),
  reason: z.string().max(500).optional(),
});

export type Envelope = z.infer<typeof envelope>;
export type FundingSettings = z.infer<typeof fundingSettings>;
export type Allocation = z.infer<typeof allocation>;
export type FundingReview = z.infer<typeof fundingReview>;
export type EnvelopeAction =
  | { kind: "envelope"; value: Envelope; opening?: number }
  | { kind: "funding"; value: FundingSettings }
  | {
      kind: "allocate";
      id: string;
      envelopeId: string;
      amount: number;
      adjusts?: string;
    }
  | {
      kind: "reviewFunding";
      id: string;
      items: { envelopeId: string; amount: number }[];
    }
  | { kind: "skipGoal"; id: string };

// A parent covers its branch on the transaction date. The plan validator
// rejects overlapping ownership across envelopes and spending budgets.
export function envelopeFor(
  data: Data,
  categoryId: string,
  date: string,
): Envelope | undefined {
  if (!categoryId || !data.envelopes?.length) return;
  let category: string | undefined = categoryId;
  for (let level = 0; category && level < 3; level++) {
    const found = data.envelopes.find(
      (e) =>
        e.from <= date &&
        (e.until ? date < e.until : !e.archived) &&
        e.categories.includes(category!),
    );
    if (found) return found;
    const node = data.categories.find((c) => c.id === category);
    category = node ? parentAt(node, date) : undefined;
  }
}
