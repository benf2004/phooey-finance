import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Account, Category, Payee } from "../src/model";
import { Context, type Workspace } from "../src/client/workspace";
import { categoryAppearance } from "../src/client/CategoryIcon";
import { initial } from "../src/initial";
import {
  AccountPicker,
  CategoryPicker,
  PayeePicker,
  PayeeSelect,
} from "../src/client/Pickers";
import {
  categoryOptions,
  matchingOptions,
  payeeNames,
  payeeOptions,
} from "../src/client/picker-options";

const categories: Category[] = [
  {
    id: "books",
    name: "Books",
    moves: [
      { from: "2026-01-01", parentId: "home" },
      { from: "2027-01-01", parentId: "study" },
    ],
  },
  { id: "study", name: "Education", position: 2 },
  { id: "home", name: "Home", color: "#128358", icon: "house", position: 1 },
];
const records: Payee[] = [
  { id: "cafe", name: "Le Café", aliases: ["LA CAFETERIA"] },
];
const date = "2026-12-22";
const account: Account = {
  id: "euro",
  currency: "EUR",
  name: "Checking",
  date,
  balance: 0,
  kind: "cash",
};

describe("Searchable ledger fields", () => {
  it("groups children in plan order and searches the path as of the transaction date", () => {
    const options = categoryOptions(categories, categories, date);
    expect(options.map((o) => [o.label, o.depth])).toEqual([
      ["Home", 0],
      ["Books", 1],
      ["Education", 0],
    ]);
    expect(
      matchingOptions(options, " BOOK   homE ").map((o) => o.value),
    ).toEqual(["books"]);
    const limited = categoryOptions(categories, [categories[0]], "2027-01-01");
    expect(limited.map((o) => [o.path, o.depth])).toEqual([
      ["Education › Books", 0],
    ]);
    expect(matchingOptions(limited, "home")).toHaveLength(0);
    expect(matchingOptions(limited, "edu")).toHaveLength(1);
  });

  it("deduplicates payees against names, aliases and history without dropping one-off purchases", () => {
    const options = payeeOptions(records, [
      { type: "expense", payee: " le café " },
      { type: "expense", payee: "la cafeteria" },
      { type: "transfer", payee: "Cash" },
      { type: "income", payee: "Store " },
      { type: "expense", payee: " STORE " },
      { type: "expense", payee: "" },
    ]);
    expect(options.map((o) => o.value)).toEqual(["Le Café", "Store"]);
    expect(matchingOptions(options, "LE CAFE")[0].value).toBe("Le Café");
    expect(matchingOptions(options, "cafeteria")[0].value).toBe("Le Café");
    expect(payeeNames(records).has("la cafeteria")).toBe(true);
    expect(payeeNames(records).has("store")).toBe(false);
  });

  it("uses the parent’s default color and icon unless explicitly overridden", () => {
    const parent = { id: "gift", name: "Gifts" };
    const child = { id: "flowers", name: "Flowers", parentId: parent.id };
    const inherited = categoryAppearance({
      category: child,
      categories: [parent],
    });
    expect(inherited).toEqual(categoryAppearance({ category: parent }));
    expect(
      categoryAppearance({
        category: { ...child, icon: "car", color: "#2056d9" },
        categories: [parent],
      }).color,
    ).toBe("#2056d9");
  });
  it("searches currencies and account kinds even past the first menu page", () => {
    const choices = Array.from({ length: 300 }, (_, i) => ({
      value: String(i),
      label: "Travel " + i,
      detail: i === 299 ? "JPY" : "EUR",
      keywords: "asset",
    }));
    expect(matchingOptions(choices, "JPY asset tra")).toEqual([choices[299]]);
    expect(matchingOptions(choices, "   ")).toBe(choices);
  });

  it("renders accessible, colored selections and keeps transfer restrictions and saved-only merges", () => {
    const data = initial(date);
    data.accounts = [
      account,
      { ...account, id: "card", name: "Card", kind: "credit", currency: "USD" },
    ];
    data.categories = categories;
    data.payees = records;
    const attrs = { onChange: () => {} };
    const render = (entry: React.ReactNode) =>
      renderToStaticMarkup(
        <Context.Provider value={{ data } as Workspace}>
          {entry}
        </Context.Provider>,
      );
    const html = render(
      <>
        <CategoryPicker {...attrs} label="Category" day={date} value="books" />
        <AccountPicker {...attrs} label="Account" value="euro" />
        <PayeePicker {...attrs} label="Payee" value="Le Café" />
      </>,
    );
    expect(html.match(/role="combobox"/g)).toHaveLength(3);
    expect(html.match(/class="ledger-icon"/g)).toHaveLength(3);
    expect(html).toContain("Home › Books");
    expect(html).toContain("#128358");
    const destination = (
      <AccountPicker {...attrs} label="To" value="card" except="euro" />
    );
    expect(render(destination)).not.toContain('value="Card"');
    expect(
      render(
        <AccountPicker
          {...attrs}
          label="To"
          value="card"
          except="euro"
          crossCurrency
        />,
      ),
    ).toContain('value="Card"');
    expect(
      render(<PayeeSelect {...attrs} label="Merge" payees={[]} value="cafe" />),
    ).not.toContain("Le Café");
  });
});
