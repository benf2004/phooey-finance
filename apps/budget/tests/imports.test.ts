import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { initial } from "../src/initial";
import { calculate } from "../src/engine";
import type { Role } from "../src/model";
import { Context, type Workspace } from "../src/client/workspace";
import { Bank, Imports } from "../src/client/Imports";
import { readCSV, excludedRows } from "../src/client/jobs";
import { previewCSV } from "../src/server/imports";

const today = "2026-03-26";
function fixture() {
  const data = initial(today);
  data.accounts = [
    {
      id: "test",
      name: "Groceries",
      kind: "cash",
      currency: "USD",
      date: today,
      balance: 0,
    },
  ];
  return data;
}
function panels(role: Role, demo = false) {
  const data = fixture();
  const household = { id: "demo", name: "Home", role };
  const noop = () => {};
  const value: Workspace = {
    demo,
    data,
    day: today,
    today,
    result: calculate(data, today),
    household,
    owner: role === "owner",
    edit: role !== "viewer",
    session: {
      userId: "guest",
      name: "Housemate",
      hosted: false,
      households: [household],
    },
    go: noop,
    darkMode: false,
    changeDarkMode: noop,
    changeDay: noop,
    notice: noop,
    save: async () => {},
    refresh: async () => {},
    open: noop,
    close: noop,
  };
  return renderToStaticMarkup(
    createElement(
      Context.Provider,
      { value },
      createElement(Imports, { close: noop }),
      createElement(Bank),
    ),
  );
}
describe("CSV and bank controls", () => {
  it("shows private file selection only to signed-in editors and owners", () => {
    for (const role of ["owner", "editor"] as const) {
      const markup = panels(role);
      expect(markup).toContain('type="file"');
      expect(markup).toContain("Groceries");
    }
    expect(panels("viewer")).not.toContain('type="file"');
    const demo = panels("owner", true);
    expect(demo).not.toMatch(/type="file"|type="password"|setup-token/);
    expect(demo).toContain("sample household");
  });
  it("preselects new valid rows only, honoring quoted descriptions and mapped signs", () => {
    const input = readCSV(
      'Amount,Memo,Date\r\n42.50,"Apples, Inc.",03/26/2026\r\n42.50,"Apples, Inc.",03/26/2026\r\ninvalid,Skipped,03/26/2026',
    );
    expect(input.mapping).toMatchObject({ amount: 0, payee: 1, date: 2 });
    const preview = previewCSV(fixture(), {
      text: input.text,
      accountId: "test",
      mapping: { ...input.mapping, invert: true, dateFormat: "mdy" },
    });
    expect(preview.rows[0]).toMatchObject({
      payee: "Apples, Inc.",
      amount: -4250,
      date: today,
    });
    expect([...excludedRows(preview)]).toEqual([3, 4]);
    expect([...excludedRows(preview, true)]).toEqual([4]);
  });
  it("rejects malformed statements before transfer", () => {
    expect(() => readCSV('Date,Payee,Amount\n2026-05-26,"Tea,-1.50')).toThrow(
      /quote/,
    );
    expect(() => readCSV("Date,Payee,Amount")).toThrow(/header/);
    expect(() =>
      readCSV("Date,Payee,Amount\n" + "2026-05-26,Tea,-1.50\n".repeat(5001)),
    ).toThrow(/5,000/);
  });
});
