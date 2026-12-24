import { describe, expect, it } from "vitest";
import { ledgerDate, configureFormat } from "../src/client/format";
import { baseValue } from "../src/client/ledger-amount";
import { initial } from "../src/initial";
import type { Transaction } from "../src/model";

const date = "2026-12-21";
const purchase: Transaction = {
  id: "tea",
  accountId: "JPY",
  date,
  amount: -800,
  payee: "Tea shop",
  type: "expense",
};

function ledger() {
  const data = initial(date);
  data.settings.currency = "EUR";
  data.accounts = ["EUR", "JPY"].map((currency) => ({
    id: currency,
    name: currency,
    currency,
    kind: "cash",
    balance: 0,
    date: "2026-12-01",
  }));
  const quote = { from: "EUR", to: "JPY", source: "ecb" } as const;
  data.rates = [
    { ...quote, id: "a", date: "2026-12-20", value: "160" },
    { ...quote, id: "b", date: "2026-12-22", value: "200" },
  ];
  return data;
}

describe("Ledger base amounts", () => {
  it("keeps signed amounts and filtered allocations in the planning currency", () => {
    const data = ledger();
    const euros = { ...purchase, accountId: "EUR" };
    expect(baseValue(data, euros)).toBe(-800);
    expect(baseValue(data, euros, -125)).toBe(-125);
  });

  it("uses the last rate as of the transaction, converting yen to euro cents", () => {
    const data = ledger();
    expect(baseValue(data, purchase)).toBe(-500);
    expect(baseValue(data, purchase, -240)).toBe(-150);
    expect(baseValue(data, { ...purchase, date: "2026-12-22" })).toBe(-400);
  });

  it("leaves base amounts unavailable before the first quote or for an unknown account", () => {
    const data = ledger();
    expect(baseValue(data, { ...purchase, date: "2026-12-19" })).toBeNull();
    expect(baseValue(data, { ...purchase, accountId: "missing" })).toBeNull();
  });

  it("uses the actual proceeds for both transfer entries when the bank rate differs", () => {
    const data = ledger();
    const transfer = {
      date,
      type: "transfer",
      transferId: "fx",
      payee: "Exchange",
    } as const;
    const debit = { ...transfer, id: "out", accountId: "JPY", amount: -800 };
    const credit = { ...transfer, id: "in", accountId: "EUR", amount: 487 };
    data.transactions = [credit, debit];
    expect(baseValue(data, debit)).toBe(-487);
    expect(baseValue(data, credit)).toBe(487);
    expect(baseValue(data, debit, -240)).toBe(-150);
  });
});

it("formats ledger dates as day, short month and year without a timezone shift", () => {
  expect(ledgerDate(date)).toBe("21 Dec 2026");
  expect(ledgerDate("2027-01-01")).toBe("1 Jan 2027");
  expect(ledgerDate(date, true)).toBe("21 Dec");
  try {
    configureFormat("fr-FR", "symbol");
    expect(ledgerDate(date)).toBe("21 déc. 2026");
  } finally {
    configureFormat("", "symbol");
  }
});
