import { SplitTransfer } from "./SplitTransfer";
import { canLinkTransfer, allocationCandidates } from "../transfers";
import {
  TransactionFilters,
  criteria,
  dayRange,
  recordFilterLabel,
} from "../../../../packages/shared/TransactionFilters";
import {
  useCallback,
  useMemo,
  useState,
  useEffect,
  useDeferredValue,
  useId,
  useRef,
} from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Search,
  Files,
  CopyPlus,
  Trash2,
  Upload,
  SlidersHorizontal,
  Table2,
  Maximize2,
  Minimize2,
  Ellipsis,
} from "lucide-react";
import { Register, visibleAmount } from "./Register";
import { baseValue, ledgerIndex, quickCategory } from "./ledger-amount";
import { Spreadsheet } from "./Spreadsheet";
import { cellText, settingsFor, type SheetSettings } from "./sheet";
import { MatchReview, Templates, Trash, BatchEdit } from "./RegisterActions";
import { HistoryControls, tagNames } from "./LedgerFields";
import { exportTransactions } from "./portable";
import { CurrencyPicker, CategoryPicker, AccountPicker } from "./Pickers";
import {
  describeError,
  calendarDate,
  inputFor,
  registerRows,
  type RegisterQuery,
} from "./format";
import { Dialog } from "./shared";
import { useBudget, type Page } from "./workspace";
import { TransactionForm } from "./TransactionForm";
import { Imports } from "./Imports";
export { TransactionForm };

function Categorize({ ids, reset }: { ids: string[]; reset: () => void }) {
  const { close, save } = useBudget();
  const [categoryId, setCategory] = useState("");
  return (
    <Dialog
      title={"Categorize " + ids.length + " selected"}
      action="Apply category"
      close={close}
      onSave={async () => {
        await save({ kind: "categorize", ids, categoryId });
        reset();
      }}
    >
      <label>
        New category
        <CategoryPicker
          label="New category"
          required
          value={categoryId}
          onChange={setCategory}
          empty="Choose category"
        />
      </label>
    </Dialog>
  );
}
export function Transactions({
  initial = {},
  backTo,
}: {
  initial?: RegisterQuery;
  backTo?: Page;
}) {
  const { data, open, close, edit, household, session, go, save, demo } =
    useBudget();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    error?: string;
    target?: string;
    revision?: number;
    id?: string;
  }>();
  const undo = data.edits?.at(-1);
  const corrected =
    feedback?.target &&
    undo?.name === "Categorize" &&
    !undo.undone &&
    undo.after.length === 1 &&
    undo.after[0].id === feedback.id &&
    undo.after[0].categoryId === feedback.target &&
    data.revision === feedback.revision;
  async function correct(id: string, target: string, revision: number) {
    if (revision !== data.revision) {
      setFeedback({
        id,
        target,
        revision,
        error:
          "The budget changed. Review this purchase before changing its category.",
      });
      return;
    }
    setSaving(true);
    setFeedback(undefined);
    try {
      await save({ kind: "categorize", ids: [id], categoryId: target });
      setFeedback({ id, target, revision: revision + 1 });
    } catch (error) {
      setFeedback({ id, target, revision, error: describeError(error) });
    } finally {
      setSaving(false);
    }
  }
  const failed = feedback?.error
    ? data.transactions.find((t) => t.id === feedback.id)
    : undefined;
  const suggested = feedback?.error
    ? data.categories.find((c) => c.id === feedback.target && !c.archived)
    : undefined;
  const [small, narrow] = useState(
    () => matchMedia("(max-width: 700px)").matches,
  );
  const key =
    "budget-sheet:" +
    household.id +
    ":" +
    session.userId +
    ":" +
    (small ? "small" : "wide");
  const [prefs, configure] = useState(() =>
    settingsFor(localStorage.getItem(key)),
  );
  const [full, expand] = useState(false);
  const [menu, showMenu] = useState(false);
  const toolsId = useId();
  const toolsButton = useRef<HTMLButtonElement>(null);
  const change = useCallback(
    (patch: Partial<SheetSettings>) => {
      const next = { ...prefs, ...patch };
      configure(next);
      localStorage.setItem(key, JSON.stringify(next));
    },
    [key, prefs],
  );
  useEffect(() => {
    const screen = matchMedia("(max-width: 700px)");
    const resize = () => narrow(screen.matches);
    screen.addEventListener("change", resize);
    return () => screen.removeEventListener("change", resize);
  }, []);
  useEffect(() => configure(settingsFor(localStorage.getItem(key))), [key]);
  useEffect(() => {
    if (!full) return;
    const exit = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        expand(false);
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [full]);
  type Filter = RegisterQuery & {
    tag?: string;
    group?: string;
    source?: string;
    min?: string;
    max?: string;
    extra?: string;
  };
  const [query, setQuery] = useState<Filter>(initial);
  const [requested, setPage] = useState(1);
  const [panel, setPanel] = useState("");
  const [filters, showFilters] = useState(
    !initial.budgetScope && !!Object.keys(initial).length,
  );
  const [checked, setChecked] = useState<string[]>([]);
  const activeQuery = useDeferredValue(query);
  const filtered = useMemo(() => {
    const query = activeQuery;
    const { accounts } = ledgerIndex(data);
    const entries = registerRows(data, query).filter((t) => {
      if (
        query.tag &&
        !t.tags?.includes(query.tag) &&
        !t.splits?.some((s) => s.tags?.includes(query.tag!))
      )
        return false;
      if (query.group && query.group !== t.groupId) return false;
      if (query.source && (t.source || "manual") !== query.source) return false;
      if (query.min || query.max) {
        const value = Number(
          inputFor(Math.abs(t.amount), accounts.get(t.accountId)!.currency),
        );
        if (
          (query.min && value < Number(query.min)) ||
          (query.max && value > Number(query.max))
        )
          return false;
      }
      if (
        (query.extra === "excluded" && !t.excluded) ||
        (query.extra === "split" &&
          !t.splits?.length &&
          !t.transferOrigin?.allocated) ||
        (query.extra === "refund" && !(t.type === "expense" && t.amount > 0)) ||
        (query.extra === "linked" &&
          !(t.transferId || t.refundOf || t.paymentId))
      )
        return false;
      return true;
    });
    return entries;
  }, [data, activeQuery]);
  const { sort, reverse, grid } = prefs;
  const rows = useMemo(() => {
    if (sort === "date" && reverse) return filtered;
    // Compute expensive category paths and currency conversions once per row.
    const { accounts } = ledgerIndex(data);
    const keyed = filtered.map((t) => {
      const amount = grid ? t.amount : visibleAmount(t, activeQuery);
      const value =
        sort === "baseAmount"
          ? baseValue(data, t, amount)
          : sort === "amount"
            ? Number(inputFor(amount, accounts.get(t.accountId)!.currency))
            : cellText(data, t, sort);
      return { t, value };
    });
    keyed.sort(({ value: a }, { value: b }) => {
      if (a === null || b === null)
        return Number(a === null) - Number(b === null);
      return (
        (reverse ? -1 : 1) *
        (typeof a === "number" && typeof b === "number"
          ? a - b
          : String(a).localeCompare(String(b)))
      );
    });
    return keyed.map((entry) => entry.t);
  }, [data, activeQuery, filtered, sort, reverse, grid]);
  const size = 50;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(requested, pages);
  const offset = (page - 1) * size;
  const visible = useMemo(
    () => rows.slice(offset, offset + size),
    [rows, offset],
  );
  // Retain the requested page if a correction temporarily empties its last row.
  // Undo can then restore the exact page. Selection never crosses pages.
  useEffect(() => setChecked([]), [page, sort, reverse]);
  function turn(next: number) {
    setPage(next);
    setChecked([]);
    requestAnimationFrame(() => {
      document
        .querySelector(".register-count")
        ?.scrollIntoView({ block: "start" });
    });
  }
  const tags = useMemo(() => (filters ? tagNames(data) : []), [filters, data]);
  const changes = (patch: Filter, clear = false) => {
    setPage(1);
    if (checked.length) setChecked([]);
    setQuery(clear ? {} : { ...query, ...patch });
  };
  const toggle = (id: string) => setPanel(panel === id ? "" : id);
  const { batch, selected } = useMemo(() => {
    const checkedIds = new Set(checked);
    const batch = visible.filter((t) => checkedIds.has(t.id));
    return { batch, selected: batch.map((t) => t.id) };
  }, [visible, checked]);
  const splitSource = useMemo(() => {
    if (batch.length < 2 || batch.length > 31) return;
    const debits = batch.filter((t) => t.amount < 0),
      credits = batch.filter((t) => t.amount > 0);
    const source =
      debits.length === 1
        ? debits[0]
        : credits.length === 1
          ? credits[0]
          : undefined;
    if (!source || !canLinkTransfer(data, source.id)) return;
    const ids = new Set(allocationCandidates(data, source).map((t) => t.id));
    if (batch.every((t) => t === source || ids.has(t.id))) return source;
  }, [data, batch]);
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const groups = useMemo(
    () => [
      ...new Set(
        data.transactions.flatMap((t) => (t.groupId ? [t.groupId] : [])),
      ),
    ],
    [data],
  );
  const activeFilters = criteria(
    [
      "search",
      query.search && "“" + query.search + "”",
      () => changes({ search: "" }),
    ],
    [
      "account",
      recordFilterLabel(
        query.account,
        data.accounts.find((a) => a.id === query.account)?.name,
        "account",
      ),
      () => changes({ account: "" }),
    ],
    [
      "category",
      query.category === "uncategorized"
        ? "Uncategorized"
        : recordFilterLabel(
            query.category,
            data.categories.find((c) => c.id === query.category)?.name,
            "category",
          ),
      () => changes({ category: "" }),
    ],
    ["tag", query.tag && "#" + query.tag, () => changes({ tag: "" })],
    [
      "type",
      query.type &&
        {
          expense: "Expense or refund",
          income: "Income",
          transfer: "Transfer",
        }[query.type],
      () => changes({ type: "" }),
    ],
    [
      "date",
      dayRange(query.start, query.end),
      () => changes({ start: "", end: "" }),
    ],
    ["minimum", query.min && "Min " + query.min, () => changes({ min: "" })],
    ["maximum", query.max && "Max " + query.max, () => changes({ max: "" })],
    ["currency", query.currency, () => changes({ currency: "" })],
    ["group", query.group, () => changes({ group: "" })],
    [
      "status",
      query.status &&
        { review: "Needs review", pending: "Pending", posted: "Posted" }[
          query.status
        ],
      () => changes({ status: "" }),
    ],
    [
      "source",
      query.source &&
        {
          manual: "Manual",
          csv: "File",
          simplefin: "SimpleFIN",
        }[query.source],
      () => changes({ source: "" }),
    ],
    [
      "details",
      query.extra &&
        {
          refund: "Refunds",
          linked: "Linked entries",
          split: "Splits",
          excluded: "Excluded",
        }[query.extra],
      () => changes({ extra: "" }),
    ],
    [
      "report",
      query.budgetScope ||
        (query.sourceIds ||
        query.categoryIds ||
        query.allowed ||
        query.principal
          ? "Report selection"
          : ""),
      () =>
        changes({
          sourceIds: undefined,
          categoryIds: undefined,
          allowed: undefined,
          budgetScope: undefined,
          principal: undefined,
        }),
    ],
  );
  return (
    <div
      className={"stack ledger-main" + (full ? " expanded" : "")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !menu) return;
        if (
          event.target !== toolsButton.current &&
          !(
            event.target instanceof Element &&
            event.target.closest(".ledger-tools")
          )
        )
          return;
        event.preventDefault();
        showMenu(false);
        toolsButton.current?.focus();
      }}
    >
      {(query.budgetScope || backTo) && (
        <div className="row register-scope">
          <button className="quiet" onClick={() => go(backTo ?? "plan")}>
            <ArrowLeft /> Back to{" "}
            {backTo === "reports"
              ? "Reports"
              : backTo === "budget"
                ? "Dashboard"
                : backTo === "plan"
                  ? "Budget"
                  : backTo === "wealth"
                    ? "Assets & debt"
                    : "Organize"}
          </button>
          <strong>{query.budgetScope}</strong>
          {initial.start && initial.end && (
            <span>
              {calendarDate(initial.start)} – {calendarDate(initial.end, true)}
            </span>
          )}
        </div>
      )}
      <div className="toolbar row">
        <div className="register-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label="Search transactions"
            placeholder="Search transactions"
            value={query.search ?? ""}
            onChange={(e) => changes({ search: e.target.value })}
          />
        </div>
        <button
          className="secondary"
          title="Filters"
          aria-label="Filters"
          aria-expanded={filters}
          aria-controls="transaction-filters"
          onClick={() => showFilters(!filters)}
        >
          <SlidersHorizontal />
          <span className="view-label">Filters</span>
          {!!activeFilters.length && (
            <span className="filter-count">{activeFilters.length}</span>
          )}
        </button>
        <div
          className="sheet-switch"
          role="group"
          aria-label="Transactions view"
        >
          <button
            aria-label="List"
            title="List"
            aria-pressed={!prefs.grid}
            onClick={() => change({ grid: false })}
          >
            <List />
            <span className="view-label">List</span>
          </button>
          <button
            aria-label="Spreadsheet"
            title="Spreadsheet"
            aria-pressed={prefs.grid}
            onClick={() => change({ grid: true })}
          >
            <Table2 />
            <span className="view-label">Spreadsheet</span>
          </button>
        </div>
        {edit && (
          <button
            className="secondary"
            title="Import"
            aria-label="Import"
            aria-expanded={panel === "import"}
            onClick={() => toggle("import")}
          >
            <Upload />
            <span>Import</span>
          </button>
        )}
        <button
          className="secondary"
          title={full ? "Exit full screen" : "Full screen"}
          aria-label={full ? "Exit full screen" : "Full screen"}
          onClick={() => expand(!full)}
        >
          {full ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button
          ref={toolsButton}
          className="secondary"
          title="Transaction tools"
          aria-label="Transaction tools"
          aria-expanded={menu}
          aria-controls={menu ? toolsId : undefined}
          onClick={() => showMenu(!menu)}
        >
          <Ellipsis />
        </button>
      </div>
      {menu && (
        <div
          id={toolsId}
          className="row ledger-tools"
          role="group"
          aria-label="Transaction tools"
        >
          {edit &&
            [
              ["matches", "Review matches"],
              ["templates", "Templates"],
              ["trash", "Trash"],
            ].map(([id, name]) => (
              <button
                key={id}
                className="quiet"
                aria-pressed={panel === id}
                onClick={() => toggle(id)}
              >
                {id === "trash" ? (
                  <Trash2 />
                ) : id === "templates" ? (
                  <CopyPlus />
                ) : (
                  <Files />
                )}
                {name}
              </button>
            ))}
          <div className="row">
            <select
              aria-label="Export format"
              value={format}
              onChange={(e) => setFormat(e.target.value as typeof format)}
            >
              <option value="csv">CSV</option>
              <option value="xlsx">Excel</option>
            </select>
            <button
              className="secondary"
              disabled={!rows.length}
              onClick={() => exportTransactions(data, rows, format)}
            >
              <Download />
              Export {rows.length}
            </button>
          </div>
        </div>
      )}
      <TransactionFilters
        open={filters}
        setOpen={showFilters}
        active={activeFilters}
        reset={() => changes({}, true)}
        dates={!!(initial.start || initial.end)}
        groups={[
          <>
            <label>
              Account
              <AccountPicker
                label="Account"
                accounts={data.accounts}
                empty="All accounts"
                value={query.account ?? ""}
                onChange={(account) => changes({ account })}
              />
            </label>
            <label>
              Category
              <CategoryPicker
                label="Category"
                categories={data.categories}
                empty={
                  query.categoryIds
                    ? "Selected report categories"
                    : "All categories"
                }
                extra={[{ value: "uncategorized", label: "Uncategorized" }]}
                value={query.category ?? ""}
                onChange={(category) =>
                  changes({ category, categoryIds: undefined })
                }
              />
            </label>
            <label>
              Tag
              <select
                value={query.tag ?? ""}
                onChange={(e) => changes({ tag: e.target.value })}
              >
                <option value="">All tags</option>
                {tags.map((tag) => (
                  <option key={tag}>{tag}</option>
                ))}
              </select>
            </label>
            <label>
              Type
              <select
                value={query.type ?? ""}
                onChange={(e) => changes({ type: e.target.value })}
              >
                <option value="">All types</option>
                <option value="expense">Expense or refund</option>
                <option value="income">Income</option>
                <option value="transfer">Transfer</option>
              </select>
            </label>
          </>,
          <>
            <label>
              From
              <input
                type="date"
                value={query.start ?? ""}
                onChange={(e) => changes({ start: e.target.value })}
              />
            </label>
            <label>
              Through
              <input
                type="date"
                value={query.end ?? ""}
                onChange={(e) => changes({ end: e.target.value })}
              />
            </label>
            <label>
              Minimum
              <input
                type="number"
                step="any"
                min={0}
                value={query.min ?? ""}
                onChange={(e) => changes({ min: e.target.value })}
              />
            </label>
            <label>
              Maximum
              <input
                type="number"
                step="any"
                min={0}
                value={query.max ?? ""}
                onChange={(e) => changes({ max: e.target.value })}
              />
            </label>
            <label>
              Currency
              <CurrencyPicker
                label="Currency"
                value={query.currency ?? ""}
                empty="All currencies"
                choices={data.accounts.map((a) => a.currency)}
                onChange={(currency) => changes({ currency })}
              />
            </label>
          </>,
          <>
            <label>
              Group
              <select
                value={query.group ?? ""}
                onChange={(e) => changes({ group: e.target.value })}
              >
                <option value="">All groups</option>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                value={query.status ?? ""}
                onChange={(e) => changes({ status: e.target.value })}
              >
                <option value="">All statuses</option>
                <option value="pending">Pending</option>
                <option value="posted">Posted</option>
                <option value="review">Needs review</option>
              </select>
            </label>
            <label>
              Source
              <select
                value={query.source ?? ""}
                onChange={(e) => changes({ source: e.target.value })}
              >
                <option value="">All sources</option>
                <option value="manual">Manual</option>
                <option value="csv">File</option>
                {!demo && (
                  <>
                    <option value="simplefin">SimpleFIN</option>
                  </>
                )}
              </select>
            </label>
            <label>
              Details
              <select
                value={query.extra ?? ""}
                onChange={(e) => changes({ extra: e.target.value })}
              >
                <option value="">Any</option>
                <option value="refund">Refunds</option>
                <option value="split">Splits</option>
                <option value="linked">Linked entries</option>
                <option value="excluded">Excluded</option>
              </select>
            </label>
          </>,
        ]}
      />
      {edit && panel === "matches" && <MatchReview />}
      {edit && panel === "templates" && <Templates />}
      {edit && panel === "trash" && <Trash />}
      {panel === "import" && <Imports close={() => setPanel("")} />}
      <div
        className="row muted register-count"
        aria-busy={query !== activeQuery}
      >
        {rows.length} {rows.length === 1 ? "transaction" : "transactions"}
        {query.sourceIds && !query.budgetScope ? " from report" : ""}
        {saving && <span role="status">Saving category…</span>}
        {feedback?.error && (
          <div className="category-error" role="alert">
            <span>{feedback.error}</span>
            {failed && suggested && (
              <>
                <span>
                  {failed.payee} ·{" "}
                  {data.categories.find((c) => c.id === failed.categoryId)
                    ?.name ?? "Uncategorized"}{" "}
                  → {suggested.name}
                </span>
                {feedback.revision === data.revision &&
                quickCategory(data, failed) ? (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() =>
                      correct(failed.id, suggested.id, data.revision)
                    }
                  >
                    Retry
                  </button>
                ) : (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() =>
                      open(<TransactionForm transaction={failed} />)
                    }
                  >
                    Review purchase
                  </button>
                )}
              </>
            )}
            <button
              className="quiet"
              type="button"
              onClick={() => setFeedback(undefined)}
            >
              Dismiss
            </button>
          </div>
        )}
        {corrected && (
          <span role="status" className="corrected">
            Moved to{" "}
            {data.categories.find((c) => c.id === feedback.target)?.name ??
              "category"}
          </span>
        )}
        <HistoryControls />
        {!!selected.length && edit && (
          <>
            {splitSource && (
              <button
                className="secondary"
                onClick={() =>
                  open(
                    <SplitTransfer
                      source={splitSource}
                      initial={batch.filter((t) => t !== splitSource)}
                      back={close}
                      done={() => setChecked([])}
                    />,
                  )
                }
              >
                Split and link
              </button>
            )}
            <button
              className="secondary"
              disabled={batch.some((t) => t.transferId)}
              onClick={() =>
                open(<BatchEdit rows={batch} reset={() => setChecked([])} />)
              }
            >
              Edit {selected.length}
            </button>
            <button
              className="quiet negative"
              disabled={batch.some((t) => !!t.transferOrigin?.allocated)}
              onClick={() =>
                open(
                  <BatchEdit
                    rows={batch}
                    reset={() => setChecked([])}
                    remove
                  />,
                )
              }
            >
              Delete
            </button>
          </>
        )}
        {!!selected.length &&
          edit &&
          batch.every(
            (t) => !t.splits?.length && t.type !== "transfer" && !t.refundOf,
          ) && (
            <button
              className="secondary"
              onClick={() =>
                open(<Categorize ids={selected} reset={() => setChecked([])} />)
              }
            >
              Categorize {selected.length} selected
            </button>
          )}
      </div>
      {prefs.grid ? (
        <Spreadsheet
          prefs={prefs}
          change={change}
          selected={selected}
          check={setChecked}
          rows={visible}
          offset={offset}
          all={rows}
          accountId={query.account}
        />
      ) : !rows.length ? (
        <p className="empty">
          {data.transactions.length
            ? "No transactions match these filters."
            : "No transactions yet. Add one manually or import a CSV."}
        </p>
      ) : (
        <Register
          correct={correct}
          saving={saving}
          compact={small}
          rows={visible}
          query={activeQuery}
          prefs={prefs}
          change={change}
          selected={selected}
          check={setChecked}
        />
      )}
      {!!rows.length && (
        <div
          className="ledger-pages"
          role="navigation"
          aria-label="Transaction pages"
        >
          <span aria-live="polite">
            {offset + 1}–{offset + visible.length} of {rows.length}
          </span>
          <button
            disabled={page === 1}
            aria-label="Previous page"
            onClick={() => turn(page - 1)}
          >
            <ChevronLeft />
          </button>
          {Array.from(
            { length: Math.min(5, pages) },
            (_, i) => Math.max(1, Math.min(page - 2, pages - 4)) + i,
          ).map((n) => (
            <button
              key={n}
              aria-label={"Page " + n}
              aria-current={n === page ? "page" : undefined}
              onClick={() => n !== page && turn(n)}
            >
              {n}
            </button>
          ))}
          <button
            disabled={page === pages}
            aria-label="Next page"
            onClick={() => turn(page + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
    </div>
  );
}
