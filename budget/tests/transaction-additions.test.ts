import { expect, test } from "vitest";
import { applyDemo } from "../src/api";
import { initial } from "../src/initial";
import type { Transaction } from "../src/model";
import {
  type Addition,
  selectedAdditions,
  validateAddition,
  withAdditions,
} from "../src/client/transaction-additions";

const parent: Addition = {
  kind: "category",
  value: { id: "parent", name: "Household" },
};
const child: Addition = {
  kind: "category",
  value: {
    id: "child",
    name: "Garden",
    parentId: "parent",
    icon: "garden",
    color: "#336622",
  },
};
const merchant: Addition = {
  kind: "payee",
  value: { id: "store", name: "Plant store", aliases: [] },
};
const additions = [parent, child, merchant];
const entry: Transaction = {
  id: "entry",
  accountId: "cash",
  date: "2026-09-01",
  payee: "Plant store",
  categoryId: "child",
  amount: -600,
  type: "expense",
};
const draft = {
  type: entry.type,
  payee: entry.payee,
  categoryId: "child",
  parts: [],
};
function example() {
  const data = initial(entry.date);
  data.accounts = ["cash", "card"].map((id) => ({
    id,
    name: id,
    kind: "cash",
    currency: "USD",
    balance: 1000,
    date: entry.date,
  }));
  data.transactions = [{ ...entry, id: "old", categoryId: undefined }];
  return data;
}

test("staging and validation do not create records or link historical transactions", () => {
  const original = example();
  const data = structuredClone(original);
  let catalog = data;
  for (const addition of additions) {
    validateAddition(catalog, addition);
    catalog = withAdditions(catalog, [addition]);
  }
  expect(catalog.categories.map((c) => c.id)).toEqual(["parent", "child"]);
  expect(catalog.payees?.[0].name).toBe("Plant store");
  expect(data).toEqual(original);
  expect(() =>
    applyDemo(data, [
      ...selectedAdditions(additions, draft),
      { kind: "transaction", value: { ...entry, amount: 0 } },
    ]),
  ).toThrow(/nonzero/);
  expect(data).toEqual(original);
  const next = applyDemo(data, [
    ...selectedAdditions(additions, draft),
    { kind: "template", value: { id: "t", name: "Seedlings", entry } },
    { kind: "transaction", value: entry },
  ]);
  expect(next.revision).toBe(1);
  expect(next.categories[1]).toMatchObject(child.value);
  expect(next.transactions[1]).toMatchObject({ ...entry, payeeId: "store" });
  expect(next.transactions[0].payeeId).toBe("store");
  expect(next.templates?.[0].entry.categoryId).toBe("child");
});

test("only selected split categories, their ancestors, and the final payee are saved", () => {
  const other: Addition = {
    kind: "category",
    value: { id: "unused", name: "Unused" },
  };
  const staged = [...additions, other];
  expect(selectedAdditions(staged, { ...draft, type: "transfer" })).toEqual([]);
  expect(
    selectedAdditions(staged, { ...draft, categoryId: "", payee: "Other" }),
  ).toEqual([]);
  const selected = selectedAdditions(staged, {
    ...draft,
    categoryId: "unused",
    payee: "  PLANT store ",
    parts: [
      { categoryId: "child", value: "4" },
      { categoryId: "parent", value: "2" },
    ],
  });
  expect(selected).toEqual(additions);
  const next = applyDemo(example(), [
    ...selected,
    {
      kind: "fundPayment",
      value: {
        ...entry,
        categoryId: undefined,
        splits: [
          { categoryId: "child", amount: -400 },
          { categoryId: "parent", amount: -200 },
        ],
      },
      payments: [
        { accountId: "cash", amount: 400 },
        { accountId: "card", amount: 200 },
      ],
    },
  ]);
  expect(next.transactions.slice(1).map((t) => t.payeeId)).toEqual([
    "store",
    "store",
  ]);
  expect(next.categories).toHaveLength(2);
});

test("inline choices use ledger validation for aliases, archived names and hierarchy", () => {
  const data = withAdditions(example(), [
    parent,
    child,
    {
      kind: "category",
      value: { id: "leaf", name: "Tools", parentId: "child" },
    },
    {
      kind: "category",
      value: { id: "former", name: "Games", archived: true },
    },
    {
      kind: "payee",
      value: { id: "existing", name: "Plants", aliases: ["PLANT STORE"] },
    },
  ]);
  expect(() => validateAddition(data, merchant)).toThrow(/alias/);
  expect(() =>
    validateAddition(data, {
      kind: "category",
      value: { id: "new", name: " games " },
    }),
  ).toThrow(/unique/);
  expect(() =>
    validateAddition(data, {
      kind: "category",
      value: { id: "new", name: "Seeds", parentId: "leaf" },
    }),
  ).toThrow(/three/);
  expect(() =>
    validateAddition(data, {
      kind: "category",
      value: { id: "new", name: "Seeds", parentId: "former" },
    }),
  ).toThrow(/active parent/);
  expect(() =>
    validateAddition(data, {
      kind: "payee",
      value: { id: "new", name: " ", aliases: [] },
    }),
  ).toThrow(/name/);
});
