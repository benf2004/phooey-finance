import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { Ledger } from "../apps/finance/src/server/ledger";
import { reportQuery } from "../apps/finance/src/client/report-selection";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";
import { flowDetails } from "../apps/finance/src/client/pages/CashFlowChart";

function fixture() {
  const db = new DatabaseSync(":memory:");
  for (const migration of readdirSync("apps/finance/migrations")
    .filter((name) => name.endsWith(".sql"))
    .sort())
    db.exec(readFileSync("apps/finance/migrations/" + migration, "utf8"));
  db.exec(`
    INSERT INTO accounts(id,name,currency) VALUES('a','Checking','USD'),('b','Travel','EUR');
    INSERT INTO categories(id,name,type,tax_treatment) VALUES
      ('paper','Supplies','expense','business_expense'), ('private','Personal','expense','personal');
    INSERT INTO transactions(id,account_id,posted,amount,description,category_id,type,pending,tags) VALUES
      ('one','a','2026-02-01',-5200,'Paper','paper','expense',0,'[]'),
      ('two','a','2026-02-02',-10000,'Store',null,'expense',0,'[]'),
      ('three','b','2026-02-02',-4200,'Other currency','paper','expense',0,'[]'),
      ('four','a','2026-02-03',-2000,'Pending','paper','expense',1,'[]'),
      ('five','a','2026-02-04',-1300,'Between accounts',null,'transfer',0,'[]'),
      ('six','a','2026-02-05',10000,'Deposit',null,'income',0,'["Business"]'),
      ('seven','a','2026-03-05',-8100,'March','paper','expense',0,'[]');
    INSERT INTO splits(id,transaction_id,amount,category_id,type) VALUES
      ('s1','two',-3000,'paper','expense'), ('s2','two',-7000,'private','expense');
  `);
  const ledger = new Ledger({
    prepare(sql: string) {
      const statement = db.prepare(sql);
      const run = (...args: (string | number)[]) => ({
        all: async () => ({ results: statement.all(...args) }),
        first: async () => statement.get(...args),
      });
      return { ...run(), bind: run };
    },
  } as unknown as D1Database);
  return { ledger, db };
}

describe("Finance Overview breakdowns", () => {
  it("returns matched portions only, even on a paged ledger, and retains the whole purchase", async () => {
    const { ledger, db } = fixture();
    try {
      const period = { from: "2026-02-01", to: "2026-02-28", currency: "USD" };
      const report = await ledger.report(period.from, period.to);
      expect(report.groups.USD.categories.paper.amount).toBe(8200);
      expect(report.groups.EUR.categories.paper.amount).toBe(4200);
      const result = await ledger.transactions({
        ...period,
        flow: "expense",
        category: "paper",
        limit: 1,
      });
      expect(result).toMatchObject({
        total: 2,
        contributionTotal: -8200,
        items: [{ id: "two", amount: -10000, contribution: -3000 }],
      });
      expect(
        await ledger.transactions({ ...period, flow: "net" }),
      ).toMatchObject({
        total: 3,
        contributionTotal: report.groups.USD.net,
      });
      expect(
        await ledger.transactions({ ...period, flow: "net", business: "1" }),
      ).toMatchObject({
        total: 3,
        contributionTotal: 1800,
      });
      expect(
        await ledger.transactions({
          ...period,
          flow: "expense",
          category: "private",
          business: "1",
        }),
      ).toMatchObject({
        total: 0,
        contributionTotal: 0,
      });
    } finally {
      db.close();
    }
  });

  it("keeps a named Uncategorized category separate from unassigned entries", async () => {
    const { ledger, db } = fixture();
    try {
      db.exec(`
        INSERT INTO categories(id,name,type) VALUES('custom','Uncategorized','income');
        INSERT INTO transactions(id,account_id,posted,amount,description,category_id,type,pending)
          VALUES('eight','a','2026-02-05',600,'Small deposit','custom','income',0);
      `);
      for (const [category, amount] of [
        ["custom", 600],
        ["uncategorized", 10000],
      ] as const) {
        const query = new URLSearchParams(
          reportQuery({
            title: "Uncategorized",
            category,
            flow: "income",
            currency: "USD",
            from: "2026-02-01",
            to: "2026-02-28",
          }),
        );
        const matches = await ledger.transactions(Object.fromEntries(query));
        expect(matches.total).toBe(1);
        expect(matches.contributionTotal).toEqual(amount);
      }
    } finally {
      db.close();
    }
  });

  it("explains the sample supplies total and refreshes after reclassifying a split", () => {
    const api = createPreviewApi("2026-06-28");
    const flow = () =>
      api("/transactions?flow=expense&category=supplies&currency=USD");
    expect(flow()).toMatchObject({ total: 2, contributionTotal: -8200 });
    const purchase = api("/transactions/preview-market") as {
      revision: number;
      splits: { category_id: string }[];
      reviewed: number;
      pending: number;
    };
    const splits = purchase.splits.map((part, i) =>
      i === 0 ? { ...part, category_id: "software" } : part,
    );
    api("/transactions/preview-market", {
      method: "PUT",
      body: JSON.stringify({
        revision: purchase.revision,
        transaction: { ...purchase, splits, pending: false, reviewed: true },
      }),
    });
    expect(flow()).toMatchObject({ total: 1, contributionTotal: -5200 });
  });

  it("clips calendar periods to the chosen dates and distinguishes a refund from inactivity", () => {
    const periods = flowDetails(
      { "2026-01": { income: 0, expenses: 0, hasExpenses: true } },
      "2026-01-12",
      "2026-04-07",
      "Quarterly",
    );
    expect(periods[0]).toMatchObject({
      from: "2026-01-12",
      to: "2026-03-31",
      hasExpenses: true,
    });
    expect(periods[1]).toMatchObject({
      from: "2026-04-01",
      to: "2026-04-07",
      hasExpenses: false,
    });
  });
});
