import { z } from "zod";
export const moneySchema = z.number().int().safe().min(-1e12).max(1e12);
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Use a valid date",
  );
export const typeSchema = z.enum(["income", "expense", "transfer"]);
export const tagSchema = z.string().trim().min(1).max(50);
export const tagsSchema = z
  .array(tagSchema)
  .max(20)
  .transform((tags) =>
    tags.filter(
      (tag, i) =>
        tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase()) === i,
    ),
  );
