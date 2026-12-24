import {
  AppError,
  calculate,
  documentSchema,
  type Invoice,
  type InvoiceDocument,
} from "../shared/model";

export const autosaveDelay = 850;

export function activeDraft(
  invoice?: Invoice,
): invoice is Invoice & { status: "draft"; archivedAt: null } {
  return !!invoice && invoice.status === "draft" && !invoice.archivedAt;
}

export function staleInvoice(error: unknown) {
  return (
    error instanceof AppError &&
    [
      "revision_conflict",
      "frozen_invoice",
      "archived_invoice",
      "idempotency_conflict",
    ].includes(error.code)
  );
}

export function checkInvoice(doc: InvoiceDocument, action = "saving") {
  try {
    const parsed = documentSchema.safeParse(doc);
    if (parsed.success) return { totals: calculate(parsed.data), error: "" };
    const { path } = parsed.error.issues[0];
    let field = String(path[0]).replace(
      /[A-Z]/g,
      (letter) => " " + letter.toLowerCase(),
    );
    if (field === "items")
      field = `item ${Number(path[1]) + 1} ${String(path[2])}`;
    if (field === "branding") field = "invoice branding and labels";
    return { error: `Check the ${field} before ${action}.` };
  } catch (error) {
    return {
      error:
        error instanceof Error && !error.message.startsWith("[DecimalError]")
          ? error.message
          : "Enter a valid quantity and rate for every line.",
    };
  }
}

type RequestInvoice = (path: string, init: RequestInit) => Promise<Invoice>;

// One writer per mounted editor. Only the server's last confirmed revision is
// eligible for the next write. Keep a failed create's payload with its key
// so a retry after a lost response cannot create a second invoice.
export class DraftWriter {
  invoice?: Invoice;
  private creation?: { key: string; document: InvoiceDocument };
  private writing = false;

  constructor(private request: RequestInvoice) {}

  async save(doc: InvoiceDocument) {
    if (this.writing) throw new Error("A save is already in progress.");
    this.writing = true;
    try {
      const { error } = checkInvoice(doc);
      if (error) throw new Error(error);
      if (!this.invoice) {
        const creation = (this.creation ??= {
          key: crypto.randomUUID(),
          document: doc,
        });
        try {
          this.invoice = await this.request("/invoices", {
            method: "POST",
            headers: { "Idempotency-Key": creation.key },
            body: JSON.stringify({ ...creation.document, status: "draft" }),
          });
        } catch (err) {
          // A rejected input was not stored and must be corrected before retry.
          if (
            err instanceof AppError &&
            ([400, 413, 422].includes(err.status) ||
              err.code === "number_conflict")
          )
            this.creation = undefined;
          throw err;
        }
        this.creation = undefined;
        if (!activeDraft(this.invoice) || this.invoice.revision !== 1)
          throw new AppError(
            409,
            "revision_conflict",
            "The draft changed before this save could be confirmed.",
          );
        if (creation.document === doc) return this.invoice;
      }
      if (!activeDraft(this.invoice))
        throw new AppError(
          409,
          "frozen_invoice",
          "Only active drafts can be edited.",
        );
      const revision = this.invoice.revision;
      const updated = await this.request(`/invoices/${this.invoice.id}`, {
        method: "PUT",
        body: JSON.stringify({ ...doc, revision }),
      });
      if (!activeDraft(updated) || updated.revision !== revision + 1)
        throw new AppError(
          409,
          "revision_conflict",
          "The invoice changed elsewhere during the save.",
        );
      this.invoice = updated;
      return updated;
    } finally {
      this.writing = false;
    }
  }
}
