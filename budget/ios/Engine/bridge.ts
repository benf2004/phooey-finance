import {
  reportCSV,
  breakdown,
  dailyChanges,
} from "../../src/client/reports-data";
import {
  limitOwners,
  limitActions,
  limitSelection,
} from "../../src/client/limit-draft";
import { collisions, compareAssignments } from "../../src/client/limit-review";
import {
  transferMatches,
  transferCandidates,
  autoMatchTransfers,
} from "../../src/transfers";
import { moneyFlow } from "../../src/client/flow";
import { pathAt } from "../../src/planning";
import { allocations } from "../../src/engine-reports";
// The same pure ledger calculations and validation used by Budget on the web.
// No network, DOM, or user-provided scripts enter this context.
import { applyActions } from "../../src/actions";
import { demo } from "../../src/demo";
import { initial, starterCategories } from "../../src/initial";
import { calculate } from "../../src/engine";
import { addDays, periodAt, dateInZone } from "../../src/engine-calendar";
import {
  spendingPlan,
  planQuery,
  budgetOwnerIds,
  budgetConflicts,
} from "../../src/named";
import { envelopeSummary } from "../../src/envelopes";
import { activeTargets, planAccounts } from "../../src/planning";
import { projectSummary, goalScenario } from "../../src/trackers";
import {
  dueDates,
  plannedAmount,
  repeatSuggestions,
} from "../../src/planned-postings";
import { previewRun } from "../../src/server/categorization";
import { paymentMatches } from "../../src/client/edits";
import { previewPaste, cellText, rowFromDraft } from "../../src/client/sheet";
import { baseValue } from "../../src/client/ledger-amount";
import { currencyDigits } from "../../src/currency";
import { balancesAt } from "../../src/engine-reports";
import {
  accountImpact,
  valuation,
  repayment,
  valueChange,
  paymentSchedule,
} from "../../src/wealth";
import {
  datedWealth,
  wealthHistory,
  projectionSeries,
  previewPrices,
} from "../../src/client/wealth-view";
import { reminders } from "../../src/reminders";
import {
  applyImport,
  previewCSV,
  inferMapping,
} from "../../src/server/import-plan";
import {
  statementText,
  normalizeStatement,
} from "../../src/client/file-codecs";
import {
  transactionRows,
  workbook,
  blankTemplate,
} from "../../src/client/portable";
import { parseCSV, encodeCSV } from "../../../packages/shared/csv";
import { unzipSync, strFromU8 } from "fflate";

function summary(data, day, today) {
  const result = calculate(data, day);
  const start = result.period.start;
  const plan = spendingPlan(data, result);
  const conflicts = budgetConflicts(data);
  for (const row of [
    ...plan.budgets,
    ...plan.budgets.flatMap((row) => row.limits ?? []),
    ...plan.outside,
    ...plan.envelopes,
  ]) {
    row.principal = planQuery(data, result, row).principal;
  }
  return {
    ...result,
    plan,
    conflicts,
    collisions: conflicts.length ? collisions(data) : [],
    transferMatches: transferMatches(data),
    envelope: envelopeSummary(data, today),
    targets: Object.fromEntries(activeTargets(data, start)),
    owners: Object.fromEntries(budgetOwnerIds(data, start)),
    planAccounts: planAccounts(data, start),
    projectStats: Object.fromEntries(
      (data.projects ?? []).map((p) => [p.id, projectSummary(data, p)]),
    ),
    nextOccur: Object.fromEntries(
      data.bills.map((b) => [
        b.id,
        dueDates(
          b,
          addDays(today, -31),
          addDays(b.due > today ? b.due : today, 366),
        )
          .slice(0, 100)
          .map((date) => ({ date, amount: plannedAmount(b, date) })),
      ]),
    ),
    suggestions: repeatSuggestions(data),
    currentPeriod: periodAt(data, today),
  };
}
// The mobile sample also demonstrates a nested limit, a matched card
// payment and two same-size transfers that require a choice. None of these
// fixtures enters the hosted household or changes the sample's monthly plan.
function sampleHousehold() {
  const data = demo();
  const today = dateInZone(data.settings.timeZone);
  const start = periodAt(data, today).start;
  const first = data.settings.schedule.anchor;
  const housing = activeTargets(data, start).get("cat0");
  if (housing) {
    housing.limits = [
      { categoryId: "rent", amount: 154000 },
      { categoryId: "repairs", amount: 25000 },
      { categoryId: "plumbing", amount: 10000 },
    ];
    for (const t of data.transactions) {
      if (t.categoryId === "cat0" && t.payee === "Oak Street Rentals")
        t.categoryId = "rent";
    }
  }
  data.accounts.push({
    id: "card",
    name: "Everyday card",
    kind: "credit",
    date: addDays(first, -1),
    currency: "USD",
    balance: -50000,
  });
  const entries = [
    ["card-out", "checking", "Card payment", -50000, addDays(today, -6)],
    ["card-in", "card", "Payment received", 50000, addDays(today, -5)],
    ["savings-out-1", "checking", "Savings deposit", -7500, addDays(first, 4)],
    ["savings-out-2", "checking", "Savings deposit", -7500, addDays(first, 6)],
    [
      "savings-in-1",
      "savings",
      "Transfer from checking",
      7500,
      addDays(first, 5),
    ],
    [
      "savings-in-2",
      "savings",
      "Transfer from checking",
      7500,
      addDays(first, 7),
    ],
  ];
  for (const [id, accountId, payee, amount, date] of entries) {
    data.transactions.push({
      id,
      accountId,
      payee,
      amount,
      date,
      type: amount < 0 ? "expense" : "income",
    });
  }
  autoMatchTransfers(data);
  return data;
}
function preview(data, action, day, today) {
  applyActions(data, action);
  data.revision++;
  return { data, result: summary(data, day, today) };
}
import { readCSV } from "../../src/client/jobs";
function binary(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 16384)
    out += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return out;
}
function unpack(bytes) {
  let total = 0,
    count = 0;
  const files = unzipSync(
    typeof bytes === "string"
      ? Uint8Array.from(bytes, (ch) => ch.charCodeAt(0))
      : Uint8Array.from(bytes),
    {
      filter: (f) => {
        if (++count > 500 || (total += f.originalSize) > 24_000_000)
          throw Error("Use a smaller workbook.");
        if (/\.bin$|macrosheet|externalLinks/i.test(f.name))
          throw Error("Save a workbook without macros or external links.");
        return /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml|workbook\.xml|_rels\/workbook\.xml\.rels)$/.test(
          f.name,
        );
      },
    },
  );
  return Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k, strFromU8(v)]),
  );
}
const methods = {
  transferMatches,
  transferCandidates,
  sampleHousehold,
  limitOwners,
  limitSelection,
  compareAssignments,
  collisions,
  limitActions(
    data,
    catalog,
    start,
    picked,
    editing,
    inputs,
    id,
    settings,
    editName,
  ) {
    const selection = limitSelection(
      data,
      catalog,
      start,
      picked,
      editing || undefined,
    );
    return limitActions(
      data,
      selection,
      new Map(Object.entries(inputs)),
      id,
      settings,
      editName || undefined,
    );
  },
  reportCSV,
  breakdown,
  dailyChanges,
  moneyFlow,
  pivot,
  sheetCells: (data, rows, keys) =>
    rows.map((t) => keys.map((key) => cellText(data, t, key))),
  summary,
  preview,
  demo,
  initial,
  starterCategories,
  calculate,
  addDays,
  dateInZone,
  periodAt,
  goalScenario,
  previewRun,
  paymentMatches,
  previewPaste,
  cellText,
  rowFromDraft,
  baseValue,
  currencyDigits,
  balancesAt,
  accountImpact,
  reminders,
  datedWealth,
  wealthHistory,
  valuation,
  projectionSeries,
  repayment,
  valueChange,
  paymentSchedule,
  previewPrices,
  readCSV,
  demoImport(data, staged, jobID) {
    applyImport(data, staged, jobID);
    return data;
  },
  previewCSV,
  inferMapping,
  statementText,
  parseCSV,
  normalizeStatement,
  encodeCSV,
  unpack,
  exportRows: (data, rows, format) =>
    format === "csv"
      ? encodeCSV(transactionRows(data, rows))
      : binary(workbook(transactionRows(data, rows), sheets(data, rows))),
  template: (format) =>
    format === "csv" ? blankTemplate(format) : binary(blankTemplate(format)),
};
export function call(name, raw) {
  try {
    if (!Object.hasOwn(methods, name)) throw Error("Unknown Budget operation.");
    const value = methods[name](...JSON.parse(raw));
    return JSON.stringify({ value }, (_, v) =>
      v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v,
    );
  } catch (error) {
    return JSON.stringify({
      error:
        error.issues
          ?.map((i) =>
            [i.path.join(" "), i.message].filter(Boolean).join(" — "),
          )
          .join("\n") ||
        error.message ||
        String(error),
    });
  }
}

// Keep the transaction IDs and the contribution of each split for drill-down.
function pivot(data, result, row, column) {
  const cells = new Map();
  const columns = new Set();
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));
  for (const entry of result.report.transactions) {
    if (entry.type !== "expense") continue;
    for (const part of allocations(entry)) {
      const fields = {
        category: part.categoryId
          ? pathAt(data.categories, part.categoryId, entry.date)
          : "Uncategorized",
        payee: entry.payee,
        account: accounts.get(entry.accountId) || "Unknown",
        month: entry.date.slice(0, 7),
        type: entry.type,
      };
      const name = fields[row],
        key = fields[column];
      columns.add(key);
      if (!cells.has(name)) cells.set(name, new Map());
      const line = cells.get(name);
      const cell = line.get(key) || { amount: 0, parts: new Map() };
      cell.amount -= part.amount;
      cell.parts.set(entry.id, (cell.parts.get(entry.id) || 0) + part.amount);
      line.set(key, cell);
    }
  }
  return { cells, columns: [...columns].sort() };
}

function sheets(data, transactions) {
  const ids = new Set(transactions.map((t) => t.accountId));
  const categoryIds = new Set(
    transactions.flatMap((t) => [
      t.categoryId,
      ...(t.splits ?? []).map((s) => s.categoryId),
    ]),
  );
  return [
    {
      name: "Accounts",
      rows: [
        ["Account ID", "Account", "Currency"],
        ...data.accounts
          .filter((a) => ids.has(a.id))
          .map((a) => [a.id, a.name, a.currency]),
      ],
    },
    {
      name: "Categories",
      rows: [
        ["Category ID", "Category", "Parent ID"],
        ...data.categories
          .filter((c) => categoryIds.has(c.id))
          .map((c) => [c.id, c.name, c.parentId]),
      ],
    },
    {
      name: "Splits",
      rows: [
        [
          "Transaction ID",
          "Split index",
          "Category ID",
          "Minor units",
          "Notes",
          "Tags",
        ],
        ...transactions.flatMap((t) =>
          (t.splits ?? []).map((s, i) => [
            t.id,
            i,
            s.categoryId,
            s.amount,
            s.note,
            s.tags ? JSON.stringify(s.tags) : "",
          ]),
        ),
      ],
    },
  ];
}
