import { reportDates, reportDay } from "../../src/client/report-range";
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
  canLinkTransfer,
  unlinkPair,
} from "../../src/transfers";
import { moneyFlow } from "../../src/client/flow";
import { pathAt } from "../../src/planning";
import { allocations, balancesAt, historicalOpenings } from "../../src/engine-reports";
// The same pure ledger calculations and validation used by Budget on the web.
// No network, DOM, or user-provided scripts enter this context.
import { applyActions } from "../../src/actions";
import { initial, starterCategories } from "../../src/initial";
import { calculate } from "../../src/engine";
import {
  addDays,
  periodAt,
  dateInZone,
  daysBetween,
} from "../../src/engine-calendar";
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
import { parseCSV, encodeCSV } from "../../../../packages/shared/csv";
import { unzipSync, strFromU8 } from "fflate";

// Cash follows the same opening-vs-closing snapshot rules as balancesAt.
// Fold each day's activity once. A bank snapshot already includes that day's entries.
function cashHistory(data, period, today) {
  const accounts = data.accounts.filter(
    (a) =>
      !a.excluded &&
      !a.archived &&
      a.kind === "cash" &&
      a.currency === data.settings.currency,
  );
  const before = addDays(period.start, -1);
  const until = today < period.end ? today : addDays(period.end, -1);
  if (!accounts.length || until <= before) return [];
  const ids = new Set(accounts.map((a) => a.id));
  const posted = data.transactions.filter(
    (t) => !t.pending && ids.has(t.accountId),
  );
  const openings = historicalOpenings(data, accounts, posted);
  const opening = balancesAt(
    { ...data, assets: [] },
    accounts,
    posted,
    before,
    data.settings.currency,
    undefined,
    openings,
  );
  const current = new Map(
    opening.balances.map((b) => [b.accountId, b.balance]),
  );
  const events = new Map();
  function bucket(day) {
    if (!events.has(day)) events.set(day, { open: [], close: [], posted: [] });
    return events.get(day);
  }
  for (const [id, prior] of openings) {
    if (prior.date > before && prior.date <= until)
      bucket(prior.date).close.push([id, prior.balance]);
  }
  for (const a of accounts) {
    if (a.date > before && a.date <= until)
      bucket(a.date)[a.providerId ? "close" : "open"].push([a.id, a.balance]);
  }
  for (const o of data.observations) {
    if (ids.has(o.accountId) && o.date > before && o.date <= until)
      bucket(o.date).close.push([o.accountId, o.balance]);
  }
  for (const t of posted) {
    if (t.date > before && t.date <= until) bucket(t.date).posted.push(t);
  }
  const count = daysBetween(before, until);
  const points = [];
  let balance = opening.cash;
  function save(day) {
    if ([...current.values()].some((v) => v != null))
      points.push({ day, balance });
  }
  function set(id, value) {
    balance += value - (current.get(id) ?? 0);
    current.set(id, value);
  }
  save(before);
  // Bounded samples even for unusual multi-year custom budget periods.
  const dates = [...events.keys()].sort();
  let cursor = 0;
  const samples = Math.min(48, count);
  for (let i = 1; i <= samples; ++i) {
    const date = addDays(before, Math.round((i * count) / samples));
    while (cursor < dates.length && dates[cursor] <= date) {
      const e = events.get(dates[cursor++]);
      for (const [id, value] of e.open) set(id, value);
      for (const t of e.posted) {
        const value = current.get(t.accountId);
        if (value != null) set(t.accountId, value + t.amount);
      }
      for (const [id, value] of e.close) set(id, value);
    }
    save(date);
  }
  return points;
}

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
    cashHistory: cashHistory(data, result.period, today),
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
// The picker previews the same operations the server will commit in one batch.
// Restore just the anchor so its current partner stays out of the choices.
function transferOptions(data, anchor, previous = "", draft = false) {
  if (!anchor) return transferCandidates(data);
  let transactions = data.transactions;
  const row = transactions.find((t) => t.id === anchor.id);
  if (draft) {
    if (row) throw Error("This entry already exists.");
    if (!anchor.amount) {
      const account = data.accounts.find(
        (a) => a.id === anchor.accountId && !a.archived,
      );
      if (!account) return [];
      const accounts = new Set(
        data.accounts
          .filter((a) => a.id !== account.id && a.currency === account.currency)
          .map((a) => a.id),
      );
      const credits = new Set(
        transactions
          .filter((t) => accounts.has(t.accountId) && t.amount > 0)
          .map((t) => t.id),
      );
      return transferCandidates(data).filter((id) => credits.has(id));
    }
    transactions = [...transactions, anchor];
  } else if (previous) {
    const other = transactions.find((t) => t.id === previous);
    if (!row || !other) throw Error("This match changed.");
    const [restored] = unlinkPair(data, row, other);
    transactions = transactions.map((t) => (t.id === row.id ? restored : t));
  }
  return transferCandidates({ ...data, transactions }, anchor.id);
}

// Calendar spending follows Insights filters, even with a weekly or custom plan.
// Cash and plan availability always use the household's current day.
function widgetTotals(data, today) {
  const start = today.slice(0, 8) + "01";
  const result = calculate(data, today, { start, end: today });
  const { currency, report, planned } = result;
  if (!data.accounts.some((a) => a.currency === currency && !a.excluded && !a.archived))
    return null;
  const daily = Array(Number(today.slice(-2))).fill(0);
  for (const t of report.transactions) {
    if (t.type === "expense") daily[Number(t.date.slice(-2)) - 1] -= t.amount;
  }
  const history = cashHistory(data, { start, end: addDays(today, 1) }, today);
  return {
    currency,
    digits: currencyDigits(currency),
    month: Number(today.slice(5, 7)),
    spending: report.expenses,
    income: report.income,
    daily,
    cash: history.length ? result.cash : null,
    worth: result.netWorth,
    history: history.map((point) => point.balance),
    budget: spendingPlan(data, result).budgets.length
      ? { remaining: planned.remaining, spent: planned.spent, capacity: planned.available }
      : null,
  };
}

const methods = {
  widgetTotals,
  transferOptions,
  canLinkTransfer,
  transferMatches,
  transferCandidates,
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
  calculateReport(data, today, selection, filters) {
    const dates = reportDates(today, selection);
    return calculate(data, reportDay(today, dates), { ...filters, ...dates });
  },
  breakdown,
  dailyChanges,
  moneyFlow,
  pivot,
  sheetCells: (data, rows, keys) =>
    rows.map((t) => keys.map((key) => cellText(data, t, key))),
  summary,
  cashHistory,
  preview,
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
