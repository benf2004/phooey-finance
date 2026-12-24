import type {
  Envelope,
  Allocation,
  FundingReview,
  FundingSettings,
  EnvelopeAction,
} from "./envelopes";
import type { NamedBudget, BudgetAction } from "./named";
import type { PlanningAction, PlanEvent, Goal, Project } from "./planning";
import type { WealthAction, Asset, Price, Rate, View } from "./wealth";
export type Role = "owner" | "editor" | "viewer";
export type Period = { start: string; end: string };
export type Schedule = {
  anchor: string;
  unit: "day" | "week" | "month" | "year" | "twice-monthly";
  interval: number;
};
export type Settings = {
  activated?: string;
  name: string;
  timeZone: string;
  currency: string;
  schedule: Schedule;
  history?: Schedule[];
};
export type Account = {
  groupId?: string;
  logo?: string;
  creditLimit?: number;
  includeCredit?: boolean;
  excluded?: boolean;
  precision?: number;
  id: string;
  name: string;
  currency: string;
  kind: "cash" | "credit" | "asset" | "loan";
  balance: number;
  date: string;
  archived?: boolean;
  providerId?: string;
};
export type BalanceRecord = { date: string; balance: number; opening: boolean };
export type Observation = { accountId: string; date: string; balance: number };
export type Category = {
  id: string;
  name: string;
  archived?: boolean;
  parentId?: string;
  icon?: string;
  color?: string;
  defaultTags?: string[];
  moves?: { from: string; parentId?: string }[];
  position?: number;
};
export type Split = {
  categoryId: string;
  amount: number;
  tags?: string[];
  note?: string;
};
export type Transaction = {
  tags?: string[];
  payeeId?: string;
  rawPayee?: string;
  ruleId?: string;
  dismissed?: string[];
  ruleFields?: Record<string, string>;
  paymentId?: string;
  groupId?: string;
  importId?: string;
  refundOf?: string;
  refundSplit?: number;
  time?: string;
  method?: string;
  location?: string;
  url?: string;
  reference?: string;
  originalCurrency?: string;
  originalAmount?: number;
  excluded?: boolean;
  id: string;
  accountId: string;
  date: string;
  amount: number;
  payee: string;
  type: "expense" | "income" | "transfer";
  categoryId?: string;
  transferId?: string;
  transferOrigin?: {
    allocated?: number;
    type: "expense" | "income" | "transfer";
    categoryId?: string;
    automatic: boolean;
    edited?: boolean;
  };
  pending?: boolean;
  splits?: Split[];
  note?: string;
  providerId?: string;
  source?: "manual" | "csv" | "simplefin";
  edited?: boolean;
  review?: boolean;
  occurrence?: string;
};
export type Rule = {
  id: string;
  match: string;
  categoryId: string;
  merchant?: string;
  noteMatch?: string;
  accountId?: string;
  groupId?: string;
  type?: Transaction["type"];
  source?: Transaction["source"];
  day?: number;
  minAmount?: number;
  maxAmount?: number;
  tags?: string[];
  setPayee?: string;
  setNote?: string;
  exclude?: boolean;
  paused?: boolean;
  priority?: number;
};
export type Payee = {
  id: string;
  name: string;
  aliases: string[];
  categoryId?: string;
  tags?: string[];
  location?: string;
  logo?: string;
};
export type Tag = { id: string; name: string; reminder?: string };
export type Template = { id: string; name: string; entry: Transaction };
export type TrashItem = { id: string; rows: Transaction[]; date: string };
export type EditBatch = {
  id: string;
  name: string;
  before: Transaction[];
  after: Transaction[];
  undone?: boolean;
};

export type Target = {
  once?: boolean;
  branches?: string[];
  limits?: { categoryId: string; amount: number }[];
  categoryId: string;
  from: string;
  amount: number;
  rollover: boolean;
  deficit?: boolean;
  inactive?: boolean;
  include?: string[];
  accounts?: string[];
  priority?: number;
  coverFrom?: string;
  strategy?: "fixed" | "refill" | "balance";
  by?: string;
  snooze?: string;
  schedule?: Schedule;
};
export type Override = { categoryId: string; period: string; amount: number };
export type Bill = {
  id: string;
  name: string;
  accountId: string;
  categoryId?: string;
  amount: number;
  due: string;
  repeat?: Schedule;
  from: string;
  mode: "spread" | "due" | "scheduled";
  toAccountId?: string;
  reminderDays?: number;
  autoPost?: boolean;
  paused?: boolean;
  pausedFrom?: string;
  skipped?: string[];
  pauses?: Period[];
  changed?: { date: string; amount: number }[];
  versions?: { from: string; amount: number }[];
  reverted?: string[];
  autoStart?: string;
  ends?: string;
};
export type Data = {
  budgets?: NamedBudget[];
  envelopes?: Envelope[];
  allocations?: Allocation[];
  reviews?: FundingReview[];
  funding?: FundingSettings[];
  assets?: Asset[];
  prices?: Price[];
  rates?: Rate[];
  views?: View[];
  payees?: Payee[];
  tags?: Tag[];
  templates?: Template[];
  trash?: TrashItem[];
  edits?: EditBatch[];
  plans?: PlanEvent[];
  goals?: Goal[];
  projects?: Project[];
  revision: number;
  settings: Settings;
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  rules: Rule[];
  observations: Observation[];
  targets: Target[];
  overrides: Override[];
  bills: Bill[];
};
export type Filters = {
  start?: string;
  end?: string;
  accountId?: string;
  categoryId?: string;
  payee?: string;
  type?: Transaction["type"];
  currency?: string;
  horizon?: number;
};
export type Action =
  | EnvelopeAction
  | BudgetAction
  | WealthAction
  | { kind: "payee"; value: Payee }
  | { kind: "mergePayees"; from: string; to: string }
  | { kind: "tag"; value: Tag }
  | { kind: "template"; value: Template }
  | { kind: "removeTemplate"; id: string }
  | { kind: "moveRule"; id: string; direction: 1 | -1 }
  | { kind: "applyRule"; ruleId: string; ids: string[] }
  | { kind: "editRows"; rows: Transaction[]; label: string }
  | { kind: "undoRows" | "redoRows"; id: string }
  | { kind: "dismissMatch"; left: string; right: string }
  | {
      kind: "splitTransfer";
      id: string;
      amount: number;
      parts: { id: string; amount: number }[];
    }
  | { kind: "unlinkGroup"; transferId: string }
  | { kind: "linkTransfer"; left: string; right: string }
  | { kind: "unlinkTransfer"; left: string; right: string }
  | { kind: "matchTransfers" }
  | { kind: "mergeDuplicate"; keep: string; remove: string }
  | { kind: "resolvePending"; id: string }
  | { kind: "trashRows"; ids: string[] }
  | { kind: "restoreRows" | "purgeRows"; id: string }
  | {
      kind: "fundPayment";
      value: Transaction;
      payments: { accountId: string; amount: number }[];
    }
  | PlanningAction
  | { kind: "settings"; value: Settings }
  | { kind: "account"; value: Account }
  | { kind: "category"; value: Category; effective?: string }
  | { kind: "transaction"; value: Transaction }
  | { kind: "rule"; value: Rule }
  | { kind: "bill"; value: Bill }
  | { kind: "target"; value: Target }
  | { kind: "clearTarget"; categoryId: string; from: string }
  | { kind: "override"; value: Override }
  | { kind: "clearOverride"; categoryId: string; period: string }
  | { kind: "delete"; entity: "transaction" | "rule" | "bill"; id: string }
  | {
      kind: "transfer";
      toAmount?: number;
      from: string;
      to: string;
      date: string;
      amount: number;
      occurrence?: string;
    }
  | { kind: "categorize"; ids: string[]; categoryId: string }
  | { kind: "reconcile"; accountId: string; balance: number; date: string };
export type Member = { id: string; name: string; role: Role };
export type Household = { id: string; name: string; role: Role };
export type Session = {
  logoDevKey?: string;
  userId: string;
  name: string;
  hosted: boolean;
  ownUnavailable?: boolean;
  households: Household[];
  portal?: string;
  accountUrl?: string;
  budgetOnly?: boolean;
  financeUrl?: string;
};

export type LimitBalance = {
  categoryId: string;
  name: string;
  amount: number;
  carry: number;
  spent: number;
  remaining: number;
};
export type CategoryBalance = {
  limits?: LimitBalance[];
  reportCategory?: string | null;
  budgetId?: string;
  coveredBy?: string;
  unplanned?: boolean;
  directSpent?: number;
  moved?: number;
  committed?: number;
  reserved?: number;
  categoryId: string;
  name: string;
  target: number;
  carry: number;
  available: number;
  spent: number;
  remaining: number;
  rollover: boolean;
  override: boolean;
  bills: number;
};
export type Totals = {
  income: number;
  expenses: number;
  net: number;
  savingsRate: number | null;
};
export type Flow = { name: string; amount: number; id: string };
export type ForecastDay = {
  date: string;
  scheduled: number;
  budget: number;
  historical: number | null;
};
export type DueEvent = {
  occurrence: string;
  billId: string;
  date: string;
  name: string;
  amount: number;
};
export type Result = {
  planned?: {
    target: number;
    carry: number;
    available: number;
    spent: number;
    remaining: number;
  };
  outsideSpent?: number;
  envelopeSpent?: number;
  period: Period;
  rows: CategoryBalance[];
  currency: string;
  target: number;
  carry: number;
  available: number;
  spent: number;
  remaining: number;
  report: Totals & {
    start: string;
    end: string;
    categories: Flow[];
    payees: Flow[];
    transactions: Transaction[];
  };
  trend: (Period & Totals & { netWorth: number | null; cash: number | null })[];
  balances: {
    accountId: string;
    balance: number | null;
    date: string | null;
    reconstructedFrom?: BalanceRecord;
  }[];
  netWorth: number | null;
  cash: number;
  forecast: {
    days: ForecastDay[];
    events: DueEvent[];
    dailyAverage: number | null;
  };
};
