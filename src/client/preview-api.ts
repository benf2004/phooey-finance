import { DEFAULT_COMPRESSION } from "../shared/attachments";
import {
  filterSchema,
  transactionFieldSchema,
  transactionSchema,
  type Account,
  type Category,
  type Transaction,
  type TransactionInput,
} from "../shared/models";
import { today } from "../shared/money";
import { summarizeReport } from "../shared/report";
import { defaultTaxProfile, estimateTax, taxPeriods } from "../shared/tax";
import { defaultTransactionAppearance } from "../shared/transaction-appearance";

type RecordInput = TransactionInput & { id: string; revision: number };
const accounts: Account[] = (
  [
    {
      id: "checking",
      name: "Business checking",
      kind: "checking",
      balance: 1842500,
    },
    { id: "savings", name: "Tax savings", kind: "savings", balance: 675000 },
    { id: "card", name: "Business card", kind: "credit", balance: -82450 },
  ] as const
).map((a): Account => ({
  ...a,
  currency: "USD",
  institution: "Example Bank",
  source: "manual",
  provider_id: null,
  balance_at: null,
  archived: 0,
}));
const categories: Category[] = [
  {
    id: "services",
    name: "Client services",
    type: "income",
    tax_treatment: "business_income",
    color: "#337347",
  },
  {
    id: "supplies",
    name: "Office supplies",
    type: "expense",
    tax_treatment: "business_expense",
    color: "#ab694a",
  },
  {
    id: "production",
    name: "Production",
    type: "expense",
    tax_treatment: "business_expense",
    color: "#755271",
  },
  {
    id: "software",
    name: "Software",
    type: "expense",
    tax_treatment: "business_expense",
    color: "#45688f",
  },
  {
    id: "travel",
    name: "Travel",
    type: "expense",
    tax_treatment: "business_expense",
    color: "#887340",
  },
];
const category = (id: string | null) => categories.find((c) => c.id === id);

function sampleRecords(date: string) {
  const year = Number(date.slice(0, 4));
  const rows: RecordInput[] = [];
  for (let y = year - 1; y <= year; y++) {
    for (let m = 1; m <= 12; m++) {
      const month = y + "-" + String(m).padStart(2, "0");
      const project = [
        1650, 2200, 1850, 3400, 2900, 4100, 3180, 3450, 2700, 4450, 3920, 5300,
      ][m - 1];
      for (const [day, description, category_id, amount, account_id] of [
        [
          "01",
          "Studio North",
          "services",
          y === year ? 320000 : 280000,
          "checking",
        ],
        ["05", "Studio software", "software", -12500, "card"],
        ["09", "Paper & Ink", "supplies", -6250 - m * 240, "card"],
        ["12", "Cedar Print", "production", -project * 24, "checking"],
        ["18", "Tern Design", "services", project * 100, "checking"],
        ["22", "Workshop travel", "travel", -23500 - (m % 3) * 8900, "card"],
      ] as const) {
        const posted = month + "-" + day;
        if (posted > date) continue;
        rows.push({
          id: posted,
          revision: 1,
          posted,
          description,
          account_id,
          amount,
          category_id,
          type: category(category_id)!.type,
          merchant: description,
          notes: "",
          splits: [],
          tags:
            category_id === "production" ? ["Business", "Print"] : ["Business"],
          reviewed: true,
          pending: false,
        });
      }
    }
  }
  for (const row of rows.filter((r) => r.amount < 0).slice(-2))
    row.reviewed = false;
  return rows;
}

function transaction(row: RecordInput) {
  const account = accounts.find((a) => a.id === row.account_id)!;
  return {
    ...row,
    account_name: account.name,
    currency: account.currency,
    category_name: category(row.category_id)?.name ?? null,
    reviewed: Number(row.reviewed),
    pending: Number(row.pending),
    source: "manual",
    rule_name: null,
    transfer_id: null,
    user_edited: Number(row.revision > 1),
    split_count: row.splits.length,
    attachment_count: 0,
    history: [],
  } satisfies Transaction & {
    splits: TransactionInput["splits"];
    history: unknown[];
  };
}

function entries(row: RecordInput) {
  return row.splits.length ? row.splits : [row];
}

function transactions(rows: RecordInput[], params: URLSearchParams) {
  const f = filterSchema.parse(Object.fromEntries(params));
  const words = f.q.toLowerCase().split(/\s+/);
  const matches = rows
    .filter((r) => {
      const text = [r.description, r.merchant, r.notes].join(" ").toLowerCase();
      return (
        words.every((w) => text.includes(w)) &&
        (!f.from || r.posted >= f.from) &&
        (!f.to || r.posted <= f.to) &&
        (!f.account || f.account === r.account_id) &&
        (!f.tag ||
          r.tags.some((t) => t.toLowerCase() === f.tag?.toLowerCase())) &&
        (!f.category ||
          entries(r).some(
            (e) => (e.category_id ?? "uncategorized") === f.category,
          )) &&
        (!f.type || entries(r).some((e) => e.type === f.type)) &&
        (!f.reviewed || r.reviewed === (f.reviewed === "1")) &&
        (!f.pending || r.pending === (f.pending === "1")) &&
        (!f.source || f.source === "manual") &&
        (!f.currency || f.currency === "USD") &&
        (f.min === undefined || r.amount >= f.min) &&
        (f.max === undefined || r.amount <= f.max)
      );
    })
    .sort(
      (a, b) => b.posted.localeCompare(a.posted) || b.id.localeCompare(a.id),
    );
  const { page, limit } = f;
  return {
    items: matches.slice((page - 1) * limit, page * limit).map(transaction),
    total: matches.length,
    page,
    limit,
  };
}

function taxReport(rows: RecordInput[], year: number, params: URLSearchParams) {
  const profile = defaultTaxProfile(year);
  const periods = taxPeriods(year);
  const asOf = params.get("asOf") ?? profile.asOf;
  const tag = params.get("tag") ?? profile.transactionTag;
  for (const row of rows) {
    if (
      row.pending ||
      row.posted > asOf ||
      !row.tags.some((t) => t.toLowerCase() === tag.toLowerCase())
    )
      continue;
    const period = periods.find(
      (p) => row.posted >= p.start && row.posted <= p.end,
    );
    if (!period) continue;
    for (const e of entries(row)) {
      if (e.type === "transfer") continue;
      if (e.type === "income") period.income += e.amount;
      else period.expenses -= e.amount;
      period.profit += e.amount;
    }
  }
  const profit = periods.reduce((sum, p) => sum + p.profit, 0);
  const ledger = { periods, profit, excludedCurrencies: [] };
  if (params.has("asOf")) return ledger;
  return {
    ...ledger,
    profile,
    revision: 0,
    payments: [],
    ledgerProfit: profit,
    estimate: estimateTax(profile, [], profit, periods),
  };
}

// This module loads only for the public preview. No request falls through to fetch.
export function createPreviewApi(date: string) {
  const rows = sampleRecords(date);
  return (
    path: string,
    init?: RequestInit,
    requestSignIn?: () => void,
  ): unknown => {
    const [route, query] = path.split("?");
    const params = new URLSearchParams(query);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (method === "GET") {
      switch (route) {
        case "/session":
          return {
            hosted: true,
            demo: true,
            username: "hello@example.test",
            displayName: "Northline Studio",
            invoicerUrl: "/invoicer/",
            mcpUrl: "https://finance.phooey.foo/mcp",
            transactionAppearance: defaultTransactionAppearance,
            sourceUrl: "/source.tar.gz",
          };
        case "/accounts":
          return accounts;
        case "/categories":
          return categories;
        case "/sync":
          return { connection: null, jobs: [] };
        case "/tokens":
        case "/rules":
        case "/preferences/saved-filters":
          return [];
        case "/settings/attachment-compression":
          return DEFAULT_COMPRESSION;
        case "/tags":
          return [...new Set(rows.flatMap((r) => r.tags))].sort();
        case "/transactions":
          return transactions(rows, params);
        case "/report": {
          const from = params.get("from")!;
          const to = params.get("to")!;
          const posted = rows.filter(
            (r) => !r.pending && r.posted >= from && r.posted <= to,
          );
          const report = summarizeReport(
            posted.flatMap((r) =>
              entries(r).map((e) => {
                const c = category(e.category_id);
                return {
                  posted: r.posted,
                  currency: "USD",
                  type: e.type,
                  amount: e.amount,
                  category_id: e.category_id,
                  category_name: c?.name ?? null,
                  tax_treatment: c?.tax_treatment ?? "personal",
                };
              }),
            ),
          );
          return {
            from,
            to,
            ...report,
            reviewCount: rows.filter((r) => !r.reviewed).length,
          };
        }
      }
      const foundation = route.match(/^\/foundation\/(\d{4})$/);
      if (foundation) {
        const year = Number(foundation[1]);
        const posted = rows.filter(
          (r) => !r.pending && r.posted.startsWith(year + "-"),
        );
        return {
          year,
          accounts,
          categories,
          rules: [],
          history: [],
          budgets: {},
          entries: posted
            .sort((a, b) => b.posted.localeCompare(a.posted))
            .flatMap((row) =>
              entries(row).map((entry) => ({
                posted: row.posted,
                description: row.description,
                amount: entry.amount,
                type: entry.type,
                category: category(entry.category_id)?.name ?? "",
                account: transaction(row).account_name,
                currency: "USD",
                business: Number(
                  entry.type !== "transfer" &&
                    (!!entry.category_id ||
                      row.tags.some((t) => t.toLowerCase() === "business")),
                ),
              })),
            ),
        };
      }
      const tax = route.match(/^\/taxes\/(\d{4})(?:\/ledger)?$/);
      if (tax) return taxReport(rows, Number(tax[1]), params);
      if (/^\/transactions\/[^/]+\/attachments$/.test(route)) return [];
    }
    if (
      method === "POST" &&
      ["/settings/profile", "/settings/transaction-appearance"].includes(route)
    )
      return body;
    const match = route.match(/^\/transactions\/([^/]+)$/);
    if (match || (method === "POST" && route === "/transactions")) {
      const index = rows.findIndex((r) => r.id === match?.[1]);
      const row = rows[index];
      if (match && !row) throw Error("Transaction not found");
      if (method === "GET") return transaction(row);
      if (row && row.revision !== body.revision)
        throw Error("Reopen the transaction to see its latest changes.");
      if (method === "DELETE") {
        rows.splice(index, 1);
        return {};
      }
      let input = row ? body.transaction : body;
      if (method === "PATCH") {
        const edit = transactionFieldSchema.parse(body.edit);
        input = { ...row, [edit.field]: edit.value };
        if (edit.field === "category_id")
          input.type = category(edit.value)?.type ?? row.type;
      }
      const result = transactionSchema.safeParse(input);
      if (!result.success) throw Error(result.error.issues[0].message);
      const data = result.data;
      if (!accounts.some((a) => a.id === data.account_id))
        throw Error("Choose an account.");
      const saved = {
        ...data,
        tags: data.tags ?? ["Business"],
        id: row?.id ?? crypto.randomUUID(),
        revision: (row?.revision ?? 0) + 1,
      };
      if (row) rows[index] = saved;
      else rows.push(saved);
      return { id: saved.id, revision: saved.revision };
    }
    requestSignIn?.();
    throw Error("Sign in to use this feature.");
  };
}

export const previewApi = createPreviewApi(today());
