import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, Split } from "lucide-react";
import { CategorySymbol } from "./CategorySymbol";
import { api } from "./api";
import { useWorkspace } from "./context";
import { FinancePanel, canLeaveTransaction } from "./FinancePanel";
import { Button, ErrorNotice, Loading, useAsync } from "./ui";
import { TransactionEditor } from "./pages/Transactions";
import {
  dateRangeLabel,
  shortDate,
  reportQuery,
  type Selection,
} from "./report-selection";
import { formatMoney } from "../shared/money";
import type { Transaction } from "../shared/models";

type Breakdown = {
  items: Transaction[];
  total: number;
  contributionTotal: number;
  page: number;
  limit: number;
};
type Detail = { selection?: Selection; transaction?: string; page?: number };
type Bookmark = {
  page: string;
  owner: string;
  controls: unknown;
  detail: Detail;
  scroll: number;
};
// Only store an opaque key in browser history. Bookmarks live in this tab
// and expire on reload, sign-out or a change of workspace.
const bookmarks = new Map<string, Bookmark>();
window.addEventListener("finance-sign-out", () => bookmarks.clear());

export function useReportDetails<T>(page: string, defaults: T) {
  const { username, navigate } = useWorkspace();
  const [saved] = useState(() => {
    const item = bookmarks.get(history.state?.reportBookmark);
    return item?.owner === username && item.page === page ? item : null;
  });
  const [detail, setDetail] = useState<Detail>(saved?.detail ?? {});
  const restore = useRef(saved?.scroll);
  useEffect(() => {
    if (restore.current === undefined) return;
    // Async report tables and charts determine the document height.
    const observer = new ResizeObserver(() => {
      if (restore.current === undefined) return;
      window.scrollTo(0, restore.current);
      if (Math.abs(window.scrollY - restore.current) < 2) observer.disconnect();
    });
    observer.observe(document.body);
    const timer = window.setTimeout(() => observer.disconnect(), 1500);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);
  function select(selection: Selection) {
    if (canLeaveTransaction()) setDetail({ selection });
  }
  function openTransaction(transaction: string) {
    if (canLeaveTransaction()) setDetail({ transaction });
  }
  function reset() {
    if (!canLeaveTransaction()) return false;
    setDetail({});
    return true;
  }
  function panel(controls: T): ReactNode {
    const { transaction, selection, page: currentPage = 1 } = detail;
    if (transaction)
      return (
        <TransactionEditor
          key={transaction}
          transactionId={transaction}
          onClose={() => setDetail({ selection, page: currentPage })}
          back={selection ? "Back to breakdown" : undefined}
        />
      );
    if (!selection) return null;
    function ledger() {
      if (!selection) return;
      const key = crypto.randomUUID();
      if (bookmarks.size >= 32)
        bookmarks.delete(bookmarks.keys().next().value!);
      bookmarks.set(key, {
        page,
        owner: username,
        controls,
        detail,
        scroll: window.scrollY,
      });
      history.replaceState({ ...history.state, reportBookmark: key }, "");
      navigate("/transactions?" + reportQuery(selection));
      history.replaceState({ ...history.state, returnToReport: page }, "");
    }
    return (
      <BreakdownPanel
        key={reportQuery(selection)}
        selection={selection}
        page={currentPage}
        onPage={(page) => setDetail({ selection, page })}
        open={(transaction) =>
          setDetail({ selection, transaction, page: currentPage })
        }
        close={() => setDetail({})}
        ledger={ledger}
      />
    );
  }
  return {
    initial: saved ? (saved.controls as T) : defaults,
    detail,
    reset,
    clear: () => setDetail({}),
    panel,
    select,
    openTransaction,
  };
}

function BreakdownPanel({
  selection,
  page,
  onPage,
  open,
  close,
  ledger,
}: {
  selection: Selection;
  page: number;
  onPage: (page: number) => void;
  open: (id: string) => void;
  close: () => void;
  ledger: () => void;
}) {
  const { version, categories } = useWorkspace();
  const { currency, flow, title, from, to } = selection;
  const [retry, setRetry] = useState(0);
  const { data, loading, error } = useAsync(
    () =>
      api<Breakdown>(
        "/transactions?" +
          reportQuery(selection) +
          "&page=" +
          page +
          "&limit=20",
      ),
    [page, version, retry],
  );
  const amount = (value: number) =>
    formatMoney(flow === "expense" ? -value : value, currency);
  const dateRange = dateRangeLabel(from, to);
  useEffect(() => {
    if (!loading && data && !data.items.length && page > 1) onPage(page - 1);
  }, [page, data, loading, onPage]);
  return (
    <FinancePanel title={title} className="report-breakdown" onClose={close}>
      <p className="finance-caption">
        {dateRange} · {currency}
        {selection.business && " · Business only"}
      </p>
      {loading ? (
        <Loading />
      ) : error ? (
        <>
          <ErrorNotice error={error} />
          <Button onClick={() => setRetry((n) => n + 1)}>Retry</Button>
        </>
      ) : (
        data && (
          <>
            <div className="report-total">
              <strong>{amount(data.contributionTotal)}</strong>
              <span>
                {data.total} {data.total === 1 ? "transaction" : "transactions"}
              </span>
            </div>
            {data.items.map((t) => (
              <button
                key={t.id}
                className="contribution"
                onClick={() => open(t.id)}
              >
                {t.split_count ? (
                  <span className="finance-symbol">
                    <Split size={17} />
                  </span>
                ) : (
                  <CategorySymbol
                    name={t.category_name ?? ""}
                    {...categories.find((c) => c.id === t.category_id)}
                  />
                )}
                <span>
                  <strong>{t.description}</strong>
                  <small>
                    {shortDate(t.posted)} · {t.account_name}
                  </small>
                  {t.split_count > 0 && (
                    <small>
                      Split · {formatMoney(Math.abs(t.amount), currency)}{" "}
                      {t.amount < 0 ? "purchase" : "deposit"}
                    </small>
                  )}
                </span>
                <strong>{amount(t.contribution!)}</strong>
                <ChevronRight size={15} />
              </button>
            ))}
            {data.total > data.limit && (
              <div className="detail-paging">
                <button
                  className="icon-button"
                  aria-label="Previous entries"
                  disabled={page === 1}
                  onClick={() => onPage(page - 1)}
                >
                  <ChevronLeft size={18} />
                </button>
                {page} / {Math.ceil(data.total / data.limit)}
                <button
                  className="icon-button"
                  aria-label="Next entries"
                  disabled={page * data.limit >= data.total}
                  onClick={() => onPage(page + 1)}
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            )}
            {!data.total && (
              <p className="finance-caption">
                No posted entries remain for this selection.
              </p>
            )}
            <Button className="open-ledger" onClick={ledger}>
              Open ledger <ArrowRight size={17} />
            </Button>
          </>
        )
      )}
    </FinancePanel>
  );
}
