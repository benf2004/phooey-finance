import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Link2,
  Search,
  Unlink2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  TransferCandidate,
  TransferCandidates,
  TransferEntry,
  TransferMatches,
  TransferPair,
} from "../shared/transfers";
import { api, post } from "./api";
import { useWorkspace } from "./context";
import { requestSignIn, workspaceLocation } from "./preview";
import { TransactionAmount } from "./TransactionAmount";
import {
  Button,
  Empty,
  ErrorNotice,
  Loading,
  PageHeading,
  useAsync,
} from "./ui";
import "./transfers.css";

type Side = Pick<TransferEntry, "id" | "revision">;
type Change =
  | [action: "link" | "dismiss", first: Side, second: Side]
  | [action: "unlink", first: Side, second?: Side];
const success = {
  link: "Transfer linked",
  dismiss: "Match dismissed",
  unlink: "Transfer unlinked",
};
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function changeTransfer(...[action, first, second]: Change) {
  if (action === "unlink") {
    return post(
      "/transfers/" + encodeURIComponent(first.id),
      {
        revision: first.revision,
        otherRevision: second?.revision,
      },
      "DELETE",
    );
  }
  return post(action === "link" ? "/transfers" : "/transfers/dismiss", {
    first: first.id,
    second: second.id,
    revisions: [first.revision, second.revision],
  });
}

function Entry({
  entry,
  open,
}: {
  entry: TransferEntry;
  open?: (id: string) => void;
}) {
  const source =
    entry.source === "csv"
      ? "CSV"
      : entry.source === "simplefin"
        ? "Bank sync"
        : "Manual entry";
  const content = (
    <>
      <span className="transfer-account">{entry.account_name}</span>
      <span className="transfer-value">
        <TransactionAmount
          amount={entry.amount}
          currency={entry.currency}
          showPositiveSign
        />
        <small>{entry.currency}</small>
      </span>
      <span className="transfer-description">{entry.description}</span>
      <span className="muted">
        <time dateTime={entry.posted}>
          {dateFormat.format(new Date(entry.posted + "T12:00:00"))}
        </time>{" "}
        · {source}
      </span>
    </>
  );
  return open ? (
    <button
      className="transfer-entry"
      type="button"
      onClick={() => open(entry.id)}
      aria-haspopup="dialog"
    >
      {content}
    </button>
  ) : (
    <div className="transfer-entry">{content}</div>
  );
}

function MorePages({
  page,
  more,
  onPage,
}: {
  page: number;
  more: boolean;
  onPage: (page: number) => void;
}) {
  if (page === 1 && !more) return null;
  return (
    <div className="pagination">
      <span>Page {page}</span>
      <div className="actions">
        <Button
          type="button"
          variant="ghost"
          aria-label="Previous matches"
          disabled={page === 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft size={16} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          aria-label="Next matches"
          disabled={!more}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight size={16} />
        </Button>
      </div>
    </div>
  );
}

type TransferContext = {
  transaction: TransferEntry & { linked: boolean };
  isTransfer: boolean;
  disabled: boolean;
  startFinding?: boolean;
  onBusyChange: (busy: boolean) => void;
  onConfirming: (confirming: boolean) => void;
  onLinkChange: () => void;
};
type View = "all" | "suggestions" | "linked" | "find";

// Both views share the same server-side pairs. The editor shows only the other side.
function Review({
  context,
  open,
  view = "all",
}: {
  context?: TransferContext;
  open?: (id: string) => void;
  view?: View;
}) {
  const { accounts, refresh, version, notify } = useWorkspace();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState<string | null>(
    context?.startFinding || view === "find" ? "" : null,
  );
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState("");
  const [selection, setSelection] = useState<{
    first: TransferEntry;
    other: TransferCandidate;
  } | null>(null);
  const confirmation = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const current = context?.transaction;
  const manual = !!current && !current.linked && search !== null;
  const finding = view === "find";
  const filtering = (manual || finding) && query.trim() !== search;
  const onConfirming = context?.onConfirming;
  useEffect(() => {
    if (!selection || current?.linked) return;
    onConfirming?.(true);
    confirmation.current?.focus({ preventScroll: true });
    confirmation.current?.scrollIntoView({ block: "nearest" });
    return () => onConfirming?.(false);
  }, [selection, current?.linked, onConfirming]);
  useEffect(() => {
    if (!filtering) return;
    const timer = window.setTimeout(() => find(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [filtering, query]);
  const params = new URLSearchParams({
    page: String(page),
    limit: current ? "4" : "20",
  });
  if (current) params.set("transaction_id", current.id);
  if (manual && account) params.set("account_id", account);
  if (search !== null && (manual || finding)) params.set("q", search);
  if (!manual) params.set("view", view);
  const path = (manual ? "/transfers/candidates?" : "/transfers?") + params;
  const result = useAsync(async () => {
    if (manual) {
      const { items, more } = await api<TransferCandidates>(path);
      return { candidates: items, pairs: [], more };
    }
    const { items, more } = await api<TransferMatches>(path);
    return { candidates: [], pairs: items, more };
  }, [path, version]);
  const disabled = busy || context?.disabled || result.loading || filtering;
  function find(value: string | null) {
    setSelection(null);
    setSearch(value);
    if (value === null) {
      setQuery("");
      setAccount("");
    }
    setPage(1);
    setError(null);
    setStatus("");
  }

  async function apply(...args: Change) {
    const [action] = args;
    if (disabled) return;
    if (requestSignIn) return requestSignIn();
    setError(null);
    setStatus("");
    setBusy(true);
    context?.onBusyChange(true);
    try {
      await changeTransfer(...args);
      if (context && action !== "dismiss") {
        context.onLinkChange();
        find(null);
      }
      if (context) setStatus(success[action]);
      else notify(success[action]);
      if (
        (!current || action === "dismiss") &&
        page > 1 &&
        result.data?.pairs.length === 1 &&
        !result.data.more
      )
        setPage(page - 1);
    } catch (e) {
      setSelection(null);
      setError((e as Error).message);
    } finally {
      refresh();
      setBusy(false);
      context?.onBusyChange(false);
    }
  }

  function pairRow(pair: TransferPair) {
    const { outgoing, incoming, kind } = pair;
    const first = current ?? outgoing;
    const other = first.id === outgoing.id ? incoming : outgoing;
    const linked = kind !== "suggestion";
    const days =
      Math.abs(Date.parse(outgoing.posted) - Date.parse(incoming.posted)) /
      86400000;
    return (
      <li className="transfer-pair" key={outgoing.id + ":" + incoming.id}>
        {current ? (
          <Entry entry={other} />
        ) : (
          <>
            <Entry entry={outgoing} open={open} />
            <ArrowRight
              className="transfer-direction"
              size={18}
              aria-hidden="true"
            />
            <Entry entry={incoming} open={open} />
          </>
        )}
        <div className="transfer-actions">
          {linked ? (
            <>
              <span className="badge neutral">
                {kind === "automatic" ? "Auto-linked" : "Linked manually"}
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={disabled}
                onClick={() => apply("unlink", first, other)}
              >
                <Unlink2 size={15} />
                {current ? "Unlink transfer" : "Unlink"}
              </Button>
            </>
          ) : (
            <>
              {pair.tax_payment && (
                <span className="badge amber">Tax payment</span>
              )}
              {finding ? (
                <small className="muted">
                  {pair.dismissed && "Previously dismissed · "}
                  {days === 0
                    ? "Same day"
                    : days === 1
                      ? "1 day apart"
                      : days + " days apart"}
                </small>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => apply("dismiss", first, other)}
                >
                  Dismiss
                </Button>
              )}
              <Button
                type="button"
                disabled={disabled}
                onClick={() =>
                  current
                    ? setSelection({
                        first: current,
                        other: {
                          ...other,
                          tax_payment: pair.tax_payment,
                          dismissed: !!pair.dismissed,
                        },
                      })
                    : apply("link", first, other)
                }
              >
                {current ? (
                  "Select"
                ) : (
                  <>
                    <Link2 size={15} /> {finding ? "Link transfer" : "Link"}
                  </>
                )}
              </Button>
            </>
          )}
        </div>
      </li>
    );
  }

  const { candidates = [], pairs = [], more = false } = result.data ?? {};
  const empty = !candidates.length && !pairs.length;
  if (current && selection && !current.linked) {
    const { first, other } = selection;
    const [debit, credit] = first.amount < 0 ? [first, other] : [other, first];
    const changed =
      first.revision !== current.revision || first.id !== current.id;
    return (
      <section
        className="transfer-detail"
        aria-label="Transfer"
        ref={confirmation}
        tabIndex={-1}
      >
        <h3>Link these transactions?</h3>
        <Entry entry={debit} />
        <Entry entry={credit} />
        {other.dismissed && <p>Previously dismissed match.</p>}
        {other.tax_payment && <span className="badge amber">Tax payment</span>}
        <p className="muted">
          Both entries will be marked as transfers and excluded from income and
          expenses. You can unlink them to restore their saved categories.
        </p>
        {changed && (
          <p role="alert">This transaction changed. Choose the match again.</p>
        )}
        <div className="transfer-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setSelection(null)}
          >
            Back to matches
          </Button>
          <Button
            type="button"
            disabled={disabled || changed}
            onClick={() => apply("link", first, other)}
          >
            <Link2 size={15} /> Confirm link
          </Button>
        </div>
      </section>
    );
  }
  return (
    <section
      className={
        current
          ? "transfer-detail"
          : finding
            ? "panel transfer-list transfer-finder"
            : "panel transfer-list"
      }
      aria-label={current ? "Transfer" : "Transfer results"}
    >
      {current && (
        <div className="transfer-heading">
          <h3>
            {current.linked
              ? "Other side of transfer"
              : manual
                ? "Link matching transaction"
                : pairs.length
                  ? "Possible transfers"
                  : "Transfer"}
          </h3>
          {!current.linked && (
            <Button
              type="button"
              variant={manual || !context?.isTransfer ? "secondary" : "primary"}
              disabled={busy || context?.disabled}
              onClick={() => find(manual ? null : "")}
            >
              {manual ? (
                "Back to suggestions"
              ) : (
                <>
                  <Link2 size={16} /> Link matching transaction
                </>
              )}
            </Button>
          )}
        </div>
      )}
      {manual && (
        <select
          aria-label="Matching account"
          value={account}
          disabled={busy}
          onChange={(e) => {
            setAccount(e.target.value);
            find(query.trim());
          }}
        >
          <option value="">All other accounts</option>
          {accounts
            .filter(
              (a) =>
                !a.archived &&
                a.id !== current.account_id &&
                a.currency === current.currency,
            )
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      )}
      {(manual || finding) && (
        <div className="transfer-search">
          <input
            type="search"
            value={query}
            maxLength={200}
            aria-label={
              finding
                ? "Search transfer pairs"
                : "Search for the other transaction"
            }
            placeholder={
              finding
                ? "Account, description, date or amount"
                : "Description, date or amount"
            }
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                find(query.trim());
              }
            }}
          />
          <Button
            type="button"
            variant="secondary"
            aria-label="Search"
            disabled={busy}
            onClick={() => find(query.trim())}
          >
            <Search size={15} /> <span>Search</span>
          </Button>
        </div>
      )}
      {manual && (
        <p className="muted">
          Equal and opposite amounts across all dates, closest dates first.
        </p>
      )}
      <ErrorNotice error={error ?? result.error} />
      {current && (status || current.linked) && (
        <p role={status ? "status" : undefined} className="muted">
          {status ? status + ". " : ""}Transfer changes save immediately.
        </p>
      )}
      {result.loading ? (
        current ? (
          <p role="status" className="muted">
            Checking matches…
          </p>
        ) : (
          <Loading />
        )
      ) : (
        !result.error && (
          <>
            {empty ? (
              current?.linked ? (
                <div className="transfer-heading">
                  <p className="muted">The other transaction is unavailable.</p>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => apply("unlink", current)}
                  >
                    <Unlink2 size={15} /> Unlink transfer
                  </Button>
                </div>
              ) : current ? (
                <p className="muted">
                  {manual
                    ? search || account
                      ? "No results. Try another account, description, date or amount."
                      : "No posted, unlinked transaction in another account has the opposite amount in this currency."
                    : "No suggestions within three days. You can search all dates."}
                </p>
              ) : finding ? (
                <Empty
                  title={
                    search
                      ? "No pairs match your search"
                      : "No matching transactions"
                  }
                  detail={
                    search
                      ? "Try another account, amount or description."
                      : "Both sides must be posted in different accounts with equal and opposite amounts in the same currency. Pending, split and already linked entries are excluded."
                  }
                  action={
                    search ? (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setQuery("");
                          find("");
                        }}
                      >
                        Clear search
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <Empty
                  title={
                    view === "linked"
                      ? "No linked transfers"
                      : view === "suggestions"
                        ? "No suggestions to review"
                        : "No transfer matches"
                  }
                  detail="Choose Find a match to link two transactions across all dates."
                />
              )
            ) : (
              <ul className="transfer-pairs">
                {pairs.map(pairRow)}
                {current &&
                  candidates.map((candidate) => (
                    <li className="transfer-pair" key={candidate.id}>
                      <Entry entry={candidate} />
                      <div className="transfer-actions">
                        {candidate.dismissed && (
                          <small className="muted">Previously dismissed</small>
                        )}
                        {candidate.tax_payment && (
                          <span className="badge amber">Tax payment</span>
                        )}
                        <Button
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            setSelection({ first: current, other: candidate })
                          }
                        >
                          Select
                        </Button>
                      </div>
                    </li>
                  ))}
              </ul>
            )}
            <MorePages page={page} more={more} onPage={setPage} />
          </>
        )
      )}
    </section>
  );
}

export function TransactionTransfer(context: TransferContext) {
  return <Review context={context} />;
}

export function TransferMatchesView({
  onOpen,
}: {
  onOpen: (id: string) => void;
}) {
  const { navigate } = useWorkspace();
  const params = workspaceLocation().searchParams;
  const mode = params.get("transfers");
  const view: View =
    mode === "suggestions" || mode === "linked" || mode === "find"
      ? mode
      : "all";
  function change(next?: View) {
    if (next === view) return;
    if (next) params.set("transfers", next);
    else params.delete("transfers");
    navigate("/transactions" + (params.size ? "?" + params : ""), {
      replace: !!history.state?.returnToReport,
    });
  }
  return (
    <>
      <PageHeading
        title="Transfer matches"
        actions={
          <Button type="button" variant="secondary" onClick={() => change()}>
            <ArrowLeft size={16} /> Back to transactions
          </Button>
        }
      />
      <div className="transfer-toolbar">
        <div className="view-switch" role="group" aria-label="Transfer matches">
          {(["all", "suggestions", "linked"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => change(key)}
            >
              {key === "all"
                ? "All"
                : key === "suggestions"
                  ? "Suggestions"
                  : "Linked"}
            </button>
          ))}
        </div>
        <Button
          type="button"
          variant={view === "find" ? "secondary" : "primary"}
          aria-pressed={view === "find"}
          onClick={() => change(view === "find" ? "all" : "find")}
        >
          <Search size={16} />{" "}
          {view === "find" ? "Close search" : "Find a match"}
        </Button>
      </div>
      <p className="transfer-caption muted">
        {view === "find"
          ? "Compare equal and opposite amounts across all dates. Choose Link transfer only if both entries are the same transfer."
          : "Suggestions cover three days either side of the posting date. Use Find a match to link entries farther apart."}
      </p>
      <Review key={view} view={view} open={onOpen} />
    </>
  );
}
