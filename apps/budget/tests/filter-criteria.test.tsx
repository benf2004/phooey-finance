import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import type { RegisterQuery } from "../src/client/format";
import { registerRows } from "../src/client/format";
import { transactionRows } from "../src/client/portable";
import { Transactions } from "../src/client/Transactions";
import { Context, type Workspace } from "../src/client/workspace";

const today = "2026-12-23";
function render(query: RegisterQuery, layout: string) {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("document", {
    documentElement: { dataset: { filterLayout: layout } },
  });
  const data = initial(today);
  data.accounts = [
    {
      id: "a",
      name: "Checking",
      currency: "USD",
      kind: "cash",
      date: today,
      balance: 0,
    },
  ];
  data.categories = [{ id: "food", name: "Food" }];
  data.transactions = [
    {
      id: "t",
      accountId: "a",
      categoryId: "food",
      type: "expense",
      date: today,
      payee: "Market",
      amount: -1234,
    },
  ];
  const ctx = {
    data,
    today,
    day: today,
    result: calculate(data, today),
    household: { id: "test" },
    session: { userId: "test" },
    owner: true,
    edit: true,
    demo: true,
  } as Workspace;
  const markup = renderToStaticMarkup(
    <Context.Provider value={ctx}>
      <Transactions initial={query} />
    </Context.Provider>,
  );
  return { markup, data };
}
afterEach(() => vi.unstubAllGlobals());

describe("stale Budget register filters", () => {
  for (const layout of ["floating", "inline"]) {
    it(
      "counts unavailable account and category IDs and offers Reset all (" +
        layout +
        ")",
      () => {
        const query = {
          account: "deleted-account",
          category: "deleted-category",
        };
        const { markup, data } = render(query, layout);
        expect(markup).toContain('class="filter-count">2</span>');
        expect(markup).toContain(
          'aria-label="Remove account: Unavailable account"',
        );
        expect(markup).toContain(
          'aria-label="Remove category: Unavailable category"',
        );
        const reset = markup.match(
          /<button[^>]*>(?:(?!<button|<\/button>)[\s\S])*?Reset all<\/button>/,
        )?.[0];
        expect(reset).toBeDefined();
        expect(reset).not.toContain("disabled");
        expect(registerRows(data, query)).toHaveLength(0);
        expect(transactionRows(data, registerRows(data, query))).toHaveLength(
          1,
        );
        expect(transactionRows(data, registerRows(data, {}))).toHaveLength(2);
      },
    );

    it(
      "keeps report selection active alongside an unavailable category (" +
        layout +
        ")",
      () => {
        const query = {
          category: "deleted-category",
          sourceIds: ["t"],
          principal: { t: 0 },
        };
        const { markup, data } = render(query, layout);
        expect(markup).toContain('class="filter-count">2</span>');
        expect(markup).toContain(
          'aria-label="Remove category: Unavailable category"',
        );
        expect(markup).toContain(
          'aria-label="Remove report: Report selection"',
        );
        expect(registerRows(data, query)).toHaveLength(0);
        expect(registerRows(data, { ...query, category: "" })).toHaveLength(1);
      },
    );
  }
});
