import { describe, expect, it, vi } from "vitest";
import {
  DraftWriter,
  activeDraft,
  checkInvoice,
  staleInvoice,
} from "../src/client/draft";
import {
  AppError,
  calculate,
  newDocument,
  type Invoice,
} from "../src/shared/model";

const document = newDocument();
const draft: Invoice = {
  id: "test-invoice",
  status: "draft",
  number: "",
  document,
  totals: calculate(document),
  revision: 1,
  archivedAt: null,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  shared: false,
  overdue: false,
};

describe("draft saves", () => {
  it("validates before writing, including an incomplete line", async () => {
    const request = vi.fn();
    const writer = new DraftWriter(request);
    expect(checkInvoice(document).error).toBe("");
    expect(checkInvoice({ ...document, amountPaid: "2000" }).error).toMatch(
      /exceed total/,
    );
    await expect(
      writer.save({
        ...document,
        items: [{ ...document.items[0], quantity: "" }],
      }),
    ).rejects.toThrow(/valid quantity|quantity/i);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps requests serial and uses the last acknowledged revision", async () => {
    let resolve!: (r: Invoice) => void;
    const first = new Promise<Invoice>((r) => {
      resolve = r;
    });
    const request = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ ...draft, revision: 2 });
    const writer = new DraftWriter(request);
    const saving = writer.save(document);
    await expect(writer.save(document)).rejects.toThrow(/in progress/);
    expect(request).toHaveBeenCalledTimes(1);
    resolve(draft);
    await saving;
    await writer.save({ ...document, notes: "Changed during save" });
    expect(request.mock.calls[1][0]).toBe("/invoices/test-invoice");
    expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({
      revision: 1,
      notes: "Changed during save",
    });
    expect(writer.invoice?.revision).toBe(2);
  });

  it("replays a timed out create with its original key and payload, then sends newer typing", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("connection lost"))
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce({ ...draft, revision: 2 });
    const writer = new DraftWriter(request);
    await expect(writer.save(document)).rejects.toThrow();
    await writer.save({ ...document, terms: "30 days" });
    expect(request.mock.calls[0][1].headers["Idempotency-Key"]).toBeTruthy();
    expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
    expect(request.mock.calls[2][1].method).toBe("PUT");
    expect(JSON.parse(request.mock.calls[2][1].body)).toMatchObject({
      revision: 1,
      terms: "30 days",
    });
  });

  it("uses the corrected document after a rejected create", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(
        new AppError(409, "number_conflict", "Number in use"),
      )
      .mockResolvedValueOnce(draft);
    const writer = new DraftWriter(request);
    await expect(writer.save(document)).rejects.toThrow("Number in use");
    await writer.save({ ...document, invoiceNumber: "INV-2" });
    expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({
      status: "draft",
      invoiceNumber: "INV-2",
    });
    expect(request.mock.calls[0][1].headers["Idempotency-Key"]).not.toBe(
      request.mock.calls[1][1].headers["Idempotency-Key"],
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps the old revision on conflict and never retries automatically", async () => {
    const conflict = new AppError(409, "revision_conflict", "Reload");
    const request = vi.fn().mockRejectedValue(conflict);
    const writer = new DraftWriter(request);
    writer.invoice = draft;
    await expect(
      writer.save({ ...document, notes: "Conflicting change" }),
    ).rejects.toBe(conflict);
    expect(staleInvoice(conflict)).toBe(true);
    expect(
      staleInvoice(new AppError(409, "number_conflict", "Duplicate number")),
    ).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(writer.invoice).toBe(draft);
  });

  it("does not overwrite an intervening update or a locked document", async () => {
    for (const patch of [
      { status: "issued" as const },
      { status: "void" as const },
      { status: "paid" as const },
      { archivedAt: "2026-05-01" },
    ]) {
      const request = vi.fn();
      const writer = new DraftWriter(request);
      writer.invoice = { ...draft, ...patch };
      expect(activeDraft(writer.invoice)).toBe(false);
      await expect(writer.save(document)).rejects.toMatchObject({
        code: "frozen_invoice",
      });
      expect(request).not.toHaveBeenCalled();
    }
    const writer = new DraftWriter(
      vi.fn().mockResolvedValue({ ...draft, revision: 5 }),
    );
    writer.invoice = draft;
    await expect(writer.save(document)).rejects.toMatchObject({
      code: "revision_conflict",
    });
    expect(writer.invoice).toBe(draft);
  });
});
