import { detectCSVMapping } from "../packages/shared/csv";
import { describe, expect, it, vi, afterEach } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { Ledger } from "../apps/finance/src/server/ledger";
import { readPayees, savePayee, undoCorrection } from "../apps/finance/src/server/payees";
import { defaults, payeeFor, merchantName } from "../apps/finance/src/shared/payees";
import { brandResponse, resolveBrand } from "../packages/shared/brand-server";
import { brandQuery } from "../packages/shared/brands";
import { backup } from "../apps/finance/src/server/files";

const draft = {
  account_id: "a",
  description: "SQ *JUNIPER BOOKS 042",
  amount: -4250,
  type: "expense",
  posted: "2026-01-10",
};
const payee = {
  name: "Juniper Books",
  aliases: ["JB store"],
  category_id: "books",
  tags: ["Business", "Books"],
  domain: "",
};
async function fixture() {
  const db = sqlite("apps/finance/migrations");
  const ledger = new Ledger(db as unknown as D1Database);
  await ledger.saveAccount({ name: "Checking" });
  db.raw.exec(
    "INSERT INTO accounts(id,name,currency) VALUES ('a','Wallet','USD'); INSERT INTO categories(id,name,type) VALUES ('books','Books','expense'),('travel','Travel','expense')",
  );
  return { ledger, db };
}
describe("Finance payees", () => {
  it("blocks deletion while a category is a payee default", async () => {
    const { ledger, db } = await fixture();
    try {
      const id = crypto.randomUUID();
      await savePayee(ledger, { id, revision: 0, value: payee });
      await expect(
        ledger.deleteCategory("books", "remove-books"),
      ).rejects.toThrow("in use");
      await savePayee(ledger, {
        id,
        revision: 1,
        value: { ...payee, category_id: null },
      });
      await expect(
        ledger.deleteCategory("books", "remove-books"),
      ).resolves.toEqual({ deleted: true });
    } finally {
      db.raw.close();
    }
  });
  it("recognizes aliases and preserves explicit values, split data and existing transactions", async () => {
    const { ledger, db } = await fixture();
    try {
      const a = await ledger.saveTransaction(draft);
      const id = crypto.randomUUID();
      await savePayee(ledger, { id, revision: 0, value: payee });
      expect((await ledger.transaction(a.id)).category_id).toBe(null);
      const b = await ledger.saveTransaction(
        { ...draft, merchant: "JB store" },
        { auto: true, source: "csv" },
      );
      expect(await ledger.transaction(b.id)).toMatchObject({
        category_id: "books",
        tags: payee.tags,
        description: draft.description,
      });
      expect(
        (
          await ledger.transactions({
            sort: "category",
            direction: "desc",
            limit: 1,
          })
        ).items[0].id,
      ).toBe(b.id);
      const c = await ledger.saveTransaction({
        ...draft,
        category_id: "travel",
        tags: [],
      });
      expect(await ledger.transaction(c.id)).toMatchObject({
        category_id: "travel",
        tags: [],
      });
      const saved = (await readPayees(ledger.db)).rows;
      expect(
        payeeFor(saved, { merchant: "", description: "Juniper Booksellers" }),
      ).toBeUndefined();
      expect(
        defaults(saved, { ...draft, merchant: "", splits: [{}] }, []),
      ).toEqual({});
      expect(
        defaults(saved, { ...draft, merchant: "", type: "transfer" }, []),
      ).toEqual({});
      await ledger.saveRule({
        name: "Travel wins",
        category_id: "travel",
        pattern: "JUNIPER",
      });
      expect(
        await ledger.transaction((await ledger.saveTransaction(draft)).id),
      ).toMatchObject({ category_id: "travel" });
      await expect(
        savePayee(ledger, {
          id: crypto.randomUUID(),
          revision: 0,
          value: { ...payee, name: "Different" },
        }),
      ).rejects.toThrow();
      await ledger.saveCategory(
        { name: "Books", type: "expense", icon: "Book" },
        "books",
      );
      expect(
        (await ledger.categories()).find((c) => c.id === "books")?.icon,
      ).toBe("Book");
      expect(
        ((await backup(ledger)).tables.settings as { key: string }[]).map(
          (s) => s.key,
        ),
      ).toEqual(
        expect.arrayContaining(["finance-payees", "category-icon/books"]),
      );
    } finally {
      db.raw.close();
    }
  });
  it("finds and sorts canonical names without changing original bank text", async () => {
    const { ledger, db } = await fixture();
    try {
      const tx = await ledger.saveTransaction(draft);
      await ledger.saveTransaction({ ...draft, description: "Home Store" });
      await savePayee(ledger, {
        id: crypto.randomUUID(),
        revision: 0,
        value: { ...payee, name: "Aster", aliases: ["Juniper Books"] },
      });
      expect(
        (await ledger.transactions({ q: "Aster" })).items.map((x) => x.id),
      ).toEqual([tx.id]);
      expect(
        (await ledger.transactions({ q: "juniper" })).items[0].description,
      ).toBe(draft.description);
      expect(
        (
          await ledger.transactions({
            sort: "payee",
            direction: "asc",
            limit: 1,
          })
        ).items[0].id,
      ).toBe(tx.id);
    } finally {
      db.raw.close();
    }
  });
  it("maps a Payee column alongside a statement description", () => {
    expect(
      detectCSVMapping(["Date", "Payee", "Description", "Amount"]),
    ).toMatchObject({ merchant: 1, description: 2 });
    expect(detectCSVMapping(["Date", "Payee", "Amount"])).toMatchObject({
      description: 1,
    });
  });
  it("undoes a correction and remembered default together and guards newer edits", async () => {
    const { ledger, db } = await fixture();
    try {
      const original = await ledger.saveTransaction(draft);
      const id = crypto.randomUUID();
      const correct = async (revision: number) => {
        const tx = await ledger.editTransactionField(
          original.id,
          { field: "category_id", value: "books" },
          revision,
        );
        const correction = { id: original.id, revision: tx.revision };
        await savePayee(ledger, { id, revision: 0, value: payee, correction });
        return { ...correction, payeeId: id };
      };
      const undo = await correct(1);
      await undoCorrection(ledger, undo);
      expect((await ledger.transaction(original.id)).category_id).toBe(null);
      expect((await readPayees(ledger.db)).rows).toEqual([]);
      const second = await correct(3);
      await savePayee(ledger, {
        id,
        revision: 1,
        value: { ...payee, category_id: "travel" },
      });
      await expect(undoCorrection(ledger, second)).rejects.toThrow();
      expect((await ledger.transaction(original.id)).category_id).toBe("books");
      expect((await readPayees(ledger.db)).rows[0].category_id).toBe("travel");
    } finally {
      db.raw.close();
    }
  });
});
describe("logos", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("checks known names locally, ignores sensitive descriptors and makes conservative choices", async () => {
    const provider = vi.fn().mockResolvedValueOnce(
      Response.json({
        data: [
          { name: "Juniper Books", domain: "juniper.com" },
          { name: "Juniper Books", domain: "juniper.net" },
        ],
      }),
    );
    vi.stubGlobal("fetch", provider);
    expect(merchantName(draft.description)).toBe("JUNIPER BOOKS");
    expect(brandQuery(draft.description)).toEqual({ name: "JUNIPER BOOKS" });
    expect(brandQuery("ACH PAYMENT 012345")).toBeNull();
    expect(brandQuery("ben@example.com")).toBeNull();
    expect(brandQuery("Therapy for Jane Doe", undefined, false)).toBeNull();
    expect(brandQuery("Booking.com", undefined, false)).toEqual({
      domain: "booking.com",
    });
    expect(brandQuery("1Password")).toEqual({ domain: "1password.com" });
    expect(await resolveBrand({ name: "Netflix" }, "test")).toBe("netflix.com");
    expect(await resolveBrand({ domain: "custom.test" }, "test")).toBe(
      "custom.test",
    );
    expect(provider).not.toHaveBeenCalled();
    expect(
      await resolveBrand({ name: "Juniper Books" }, "test"),
    ).toBeUndefined();
    expect(new URL(provider.mock.calls[0][0]).searchParams.get("q")).toBe(
      "Juniper Books",
    );
  });
  it("uses a server-only key and restricts download URLs", async () => {
    const provider = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ data: { url: "https://example.org/logo" } }),
      )
      .mockResolvedValueOnce(
        Response.json({ data: { url: "https://download.logo.dev/short" } }),
      )
      .mockResolvedValueOnce(
        new Response("fake", { headers: { "Content-Type": "image/webp" } }),
      );
    vi.stubGlobal("fetch", provider);
    expect(await (await brandResponse({ name: "Netflix" })).json()).toEqual({
      logo: null,
    });
    expect(
      await (await brandResponse({ name: "Netflix" }, "key")).json(),
    ).toEqual({ logo: null });
    expect(
      await (await brandResponse({ name: "Netflix" }, "key")).json(),
    ).toEqual({ logo: "data:image/webp;base64,ZmFrZQ==" });
    expect(provider.mock.calls[2][1].headers).toBeUndefined();
  });
});
