import {
  transactionCategories,
  transactionPayment,
  transactionTaxSchema,
} from "../shared/transaction-tax";
import {
  displayPayee,
  defaults,
  matchKey,
  payeeSchema,
  type Payee,
} from "../shared/payees";
import { DEFAULT_COMPRESSION } from "../shared/attachments";
import {
  paymentSchema,
  categorySchema,
  type Payment,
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
import {
  defaultTaxProfile,
  estimateTax,
  taxPeriods,
  taxSchema,
  type TaxProfile,
} from "../shared/tax";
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
const seedCategories: Category[] = [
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
// All edits are local to this preview instance. No request falls through to fetch.
export function createPreviewApi(date: string) {
  const categories = seedCategories.slice();
  const plans = new Map<number, { profile: TaxProfile; revision: number }>();
  const recorded: Payment[] = [];
  const category = (id: string | null) => categories.find((c) => c.id === id);

  function sampleRecords(date: string) {
    const year = Number(date.slice(0, 4));
    const rows: RecordInput[] = [];
    for (let y = year - 1; y <= year; y++) {
      for (let m = 1; m <= 12; m++) {
        const month = y + "-" + String(m).padStart(2, "0");
        const project = [
          1650, 2200, 1850, 3400, 2900, 4100, 3180, 3450, 2700, 4450, 3920,
          5300,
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
              category_id === "production"
                ? ["Business", "Print"]
                : ["Business"],
            reviewed: true,
            pending: false,
          });
        }
      }
    }
    // Keep the promotional example explorable in the current year and month.
    const sample = (
      id: string,
      merchant: string,
      amount: number,
    ): RecordInput => ({
      id,
      description: merchant,
      merchant,
      amount,
      revision: 1,
      posted: date,
      account_id: "card",
      category_id: "supplies",
      type: "expense",
      notes: "",
      splits: [],
      tags: ["Business"],
      reviewed: false,
      pending: false,
    });
    rows.push(sample("preview-paper", "Paper & Ink", -5200), {
      ...sample("preview-market", "Studio Market", -10000),
      category_id: null,
      splits: [
        {
          category_id: "supplies",
          type: "expense",
          amount: -3000,
          notes: "Office supplies",
        },
        {
          category_id: "software",
          type: "expense",
          amount: -7000,
          notes: "Software",
        },
      ],
    });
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

  function isBusiness(
    row: RecordInput,
    entry: TransactionInput["splits"][number] | RecordInput,
  ) {
    const treatment = category(entry.category_id)?.tax_treatment ?? "personal";
    return (
      entry.type !== "transfer" &&
      treatment !== "excluded" &&
      treatment !== "tax_payment" &&
      (treatment === "business_income" ||
        treatment === "business_expense" ||
        row.tags.some((tag) => tag.toLowerCase() === "business"))
    );
  }

  function transactions(rows: RecordInput[], params: URLSearchParams) {
    const f = filterSchema.parse(Object.fromEntries(params));
    const words = f.q.toLowerCase().split(/\s+/);
    const contributions = new Map<string, number>();
    const matches = rows
      .filter((r) => {
        if (
          (f.tax || f.paymentCandidate) &&
          recorded.some((p) => p.transaction_id === r.id)
        )
          return false;
        if (
          f.paymentCandidate &&
          (r.pending || r.type === "transfer" || r.amount >= 0)
        )
          return false;
        if (f.flow) {
          if (r.pending) return false;
          const parts = entries(r).filter(
            (e) =>
              (f.flow === "net" ? e.type !== "transfer" : e.type === f.flow) &&
              (!f.category ||
                (e.category_id ?? "uncategorized") === f.category) &&
              (!f.type || e.type === f.type) &&
              (!f.business || isBusiness(r, e)) &&
              (!f.tax ||
                !["excluded", "tax_payment"].includes(
                  category(e.category_id)?.tax_treatment ?? "",
                )),
          );
          if (!parts.length) return false;
          contributions.set(
            r.id,
            parts.reduce((sum, part) => sum + part.amount, 0),
          );
        }
        const text = [
          r.description,
          r.merchant,
          r.notes,
          displayPayee(payees, r),
        ]
          .join(" ")
          .toLowerCase();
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
      .sort((a, b) => {
        const key = (r: RecordInput) => {
          switch (f.sort) {
            case "category":
              return category(r.category_id)?.name ?? "";
            case "account":
              return (
                accounts.find((item) => item.id === r.account_id)?.name ?? ""
              );
            case "payee":
              return displayPayee(payees, r);
            case "notes":
              return r.notes || r.description;
            case "tags":
              return r.tags.join(", ");
            default:
              return r.posted;
          }
        };
        const order =
          f.sort === "amount"
            ? a.amount - b.amount
            : key(a).localeCompare(key(b));
        return (
          order * (f.direction === "asc" ? 1 : -1) || b.id.localeCompare(a.id)
        );
      });
    const { page, limit } = f;
    return {
      items: matches.slice((page - 1) * limit, page * limit).map((r) => ({
        ...transaction(r),
        ...(f.flow ? { contribution: contributions.get(r.id) } : {}),
      })),
      ...(f.flow
        ? {
            contributionTotal: matches.reduce(
              (sum, r) => sum + contributions.get(r.id)!,
              0,
            ),
          }
        : {}),
      total: matches.length,
      page,
      limit,
    };
  }

  function taxReport(
    rows: RecordInput[],
    year: number,
    params: URLSearchParams,
  ) {
    const profile = plans.get(year)?.profile ?? defaultTaxProfile(year);
    const payments = recorded.filter((t) => t.year === year);
    const periods = taxPeriods(year);
    const asOf = params.get("asOf") ?? profile.asOf;
    const tag = params.get("tag") ?? profile.transactionTag;
    for (const row of rows) {
      if (
        row.pending ||
        row.posted > asOf ||
        recorded.some((p) => p.transaction_id === row.id) ||
        !row.tags.some((t) => t.toLowerCase() === tag.toLowerCase())
      )
        continue;
      const period = periods.find(
        (p) => row.posted >= p.start && row.posted <= p.end,
      );
      if (!period) continue;
      for (const e of entries(row)) {
        if (
          e.type === "transfer" ||
          ["excluded", "tax_payment"].includes(
            category(e.category_id)?.tax_treatment ?? "",
          )
        )
          continue;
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
      revision: plans.get(year)?.revision ?? 0,
      payments,
      ledgerProfit: profit,
      estimate: estimateTax(profile, payments, profit, periods),
    };
  }

  const rows = sampleRecords(date);
  const payees: Payee[] = [];
  const corrections = new Map<
    string,
    { tx: RecordInput; prior?: Payee; changed?: Payee }
  >();
  const savePayee = (record: Payee) => {
    const i = payees.findIndex((p) => p.id === record.id);
    if (i >= 0) payees.splice(i, 1);
    payees.push(record);
  };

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
          return categories.slice();
        case "/sync":
          return { connection: null, jobs: [] };
        case "/payees":
          return payees.slice();
        case "/payee-names":
          return rows
            .filter((t) => t.type !== "transfer")
            .map((t) => ({
              name: t.merchant || t.description,
              uses: 1,
              last: t.posted,
            }));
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
      const tax = route.match(/^\/taxes\/(\d{4})(?:\/ledger)?$/);
      if (tax) return taxReport(rows, Number(tax[1]), params);
      if (/^\/transactions\/[^/]+\/attachments$/.test(route)) return [];
    }
    if (
      method === "POST" &&
      ["/settings/profile", "/settings/transaction-appearance"].includes(route)
    )
      return body;
    if (method === "PUT" && /^\/taxes\/\d{4}$/.test(route)) {
      const profile = taxSchema.parse(body.profile);
      const revision = plans.get(profile.year)?.revision ?? 0;
      if (revision !== body.revision)
        throw Error("This plan changed. Reopen the year.");
      plans.set(profile.year, { profile, revision: revision + 1 });
      return taxReport(rows, profile.year, params);
    }
    const editPayment = method === "PUT" && route.startsWith("/tax-payments/");
    if (editPayment || (method === "POST" && route === "/tax-payments")) {
      const previous = editPayment
        ? recorded.find((p) => route === "/tax-payments/" + p.id)
        : undefined;
      if (editPayment && !previous) throw Error("Payment not found.");
      if (
        previous &&
        JSON.stringify(paymentSchema.parse(body.original)) !==
          JSON.stringify(paymentSchema.parse(previous))
      )
        throw Error("This payment changed. Reopen it and try again.");
      const payment = {
        ...paymentSchema.parse(editPayment ? body.payment : body),
        id: previous?.id ?? crypto.randomUUID(),
      };
      if (payment.transaction_id !== null) {
        const tx = rows.find((r) => r.id === payment.transaction_id);
        if (
          !tx ||
          tx.pending ||
          tx.type === "transfer" ||
          tx.amount !== -payment.amount
        )
          throw Error("Choose a posted USD outflow for the same amount.");
        if (
          recorded.some(
            (p) =>
              p.id !== payment.id &&
              p.transaction_id === payment.transaction_id,
          )
        )
          throw Error(
            "This transaction is already linked to another tax payment.",
          );
      }
      if (previous) recorded[recorded.indexOf(previous)] = payment;
      else recorded.push(payment);
      recorded.sort((a, b) => a.paid_on.localeCompare(b.paid_on));
      return payment;
    }
    if (method === "DELETE" && route.startsWith("/tax-payments/")) {
      const index = recorded.findIndex(
        (t) => route === "/tax-payments/" + t.id,
      );
      if (index < 0) throw Error("Payment not found.");
      recorded.splice(index, 1);
      return {};
    }
    if (method === "POST" && route === "/categories") {
      const saved = { ...categorySchema.parse(body), id: crypto.randomUUID() };
      categories.push(saved);
      return saved;
    }
    if (
      (method === "PUT" || method === "PATCH") &&
      route.startsWith("/categories/")
    ) {
      const i = categories.findIndex((c) => route === "/categories/" + c.id);
      if (i < 0) throw Error("Category not found.");
      const old = categories[i];
      const parsed = categorySchema.parse(
        method === "PUT" ? body : { ...old, [body.field]: body.value },
      );
      categories[i] = { ...parsed, id: old.id };
      return categories[i];
    }
    if (method === "POST" && route === "/payees") {
      const prior = payees.find((p) => p.id === body.id);
      if ((prior?.revision ?? 0) !== body.revision)
        throw Error("This payee changed. Refresh and try again.");
      if (!body.value) {
        if (prior) payees.splice(payees.indexOf(prior), 1);
        return { payee: null };
      }
      const value = payeeSchema.parse({
        ...body.value,
        id: body.id,
        revision: body.revision + 1,
      });
      const keys = new Set([value.name, ...value.aliases].map(matchKey));
      if (
        payees.some(
          (p) =>
            p.id !== value.id &&
            [p.name, ...p.aliases].some((s) => keys.has(matchKey(s))),
        )
      )
        throw Error("A payee already uses this name or alias.");
      if (body.correction) {
        const entry = corrections.get(body.correction.id);
        if (
          !entry ||
          !rows.some(
            (r) =>
              r.id === body.correction.id &&
              r.revision === body.correction.revision,
          ) ||
          entry.tx.revision + 1 !== body.correction.revision
        )
          throw Error("This transaction changed.");
        entry.prior = prior;
        entry.changed = value;
      }
      savePayee(value);
      return { payee: value };
    }
    if (method === "POST" && route === "/undo-category") {
      const i = rows.findIndex(
        (r) => r.id === body.id && r.revision === body.revision,
      );
      const entry = corrections.get(body.id);
      if (!entry || i < 0 || entry.tx.revision + 1 !== body.revision)
        throw Error("This transaction changed.");
      if (body.payeeId) {
        const pos = payees.findIndex(
          (p) => p === entry.changed && p.id === body.payeeId,
        );
        if (pos < 0) throw Error("This payee changed.");
        const [removed] = payees.splice(pos, 1);
        if (entry.prior)
          savePayee({ ...entry.prior, revision: removed.revision + 1 });
      }
      rows[i] = { ...entry.tx, revision: body.revision + 1 };
      corrections.delete(body.id);
      return { revision: body.revision + 1 };
    }
    const match = route.match(/^\/transactions\/([^/]+)$/);
    if (match || (method === "POST" && route === "/transactions")) {
      const index = rows.findIndex((r) => r.id === match?.[1]);
      const row = rows[index];
      if (match && !row) throw Error("Transaction not found");
      const linkedPayment = recorded.find((p) => p.transaction_id === row?.id);
      if (method === "GET") return { ...transaction(row), linkedPayment };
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
        if (edit.field === "category_id") corrections.set(row.id, { tx: row });
        if (edit.field === "category_id")
          input.type = category(edit.value)?.type ?? row.type;
      }
      const result = transactionSchema.safeParse(input);
      if (!result.success) throw Error(result.error.issues[0].message);
      const data = result.data;
      if (!row) Object.assign(data, defaults(payees, data, categories));
      if (!accounts.some((a) => a.id === data.account_id))
        throw Error("Choose an account.");
      const saved = {
        ...data,
        tags: data.tags ?? ["Business"],
        id: row?.id ?? crypto.randomUUID(),
        revision: (row?.revision ?? 0) + 1,
      };
      if (
        linkedPayment &&
        !body.taxPayment &&
        (saved.amount !== row.amount ||
          saved.pending ||
          saved.type === "transfer")
      ) {
        throw Error(
          "Unlink this transaction in Payment history before changing its amount or posting status, or linking a transfer.",
        );
      }
      if (body.taxPayment) {
        const cat = transactionCategories(categories).find(
          (c) => c.id === saved.category_id,
        );
        const result = transactionPayment(
          transactionTaxSchema.parse(body.taxPayment),
          saved,
          cat,
          "USD",
          linkedPayment,
        );
        if (!result.payment || !cat) throw Error(result.error);
        const payment = {
          ...result.payment,
          id: linkedPayment?.id ?? crypto.randomUUID(),
        };
        if (
          !linkedPayment &&
          recorded.some(
            (p) =>
              !p.transaction_id &&
              p.year === payment.year &&
              p.jurisdiction === payment.jurisdiction &&
              p.paid_on === payment.paid_on &&
              p.amount === payment.amount,
          )
        )
          throw Error(
            "A matching payment exists. Use Link transaction in Payment history to avoid counting it twice.",
          );
        if (!categories.includes(cat)) categories.push(cat);
        if (linkedPayment) recorded[recorded.indexOf(linkedPayment)] = payment;
        else recorded.push(payment);
        recorded.sort((a, b) => a.paid_on.localeCompare(b.paid_on));
      }
      if (row) rows[index] = saved;
      else rows.push(saved);
      return { id: saved.id, revision: saved.revision };
    }
    requestSignIn?.();
    throw Error("Sign in to use this feature.");
  };
}

export const previewApi = createPreviewApi(today());
