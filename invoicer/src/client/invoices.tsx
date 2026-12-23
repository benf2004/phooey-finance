import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  Archive,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  FileText,
  Mail,
  Plus,
  RefreshCw,
  Search,
  X,
  type LucideIcon,
  Leaf,
  Sun,
  Shapes,
  Landmark,
  BriefcaseBusiness,
  Flower2,
} from "lucide-react";
import { money, type Invoice, type SettingsRecord } from "../shared/model";
import { bindPanel } from "../suite/panel";
import { api } from "./api";
import { Empty } from "./components";
import { InvoiceStatus } from "./invoice-status";
import { invoicePath } from "./paths";
import type { PageProps } from "./pages";

const pageSize = 20;
const filters = [
  ["all", "All"],
  ["draft", "Drafts"],
  ["issued", "Issued"],
  ["paid", "Paid"],
  ["overdue", "Overdue"],
  ["void", "Void"],
] as const;
type Filter = (typeof filters)[number][0];

// Retain view state only while this business is open. Refresh the data after
// leaving the document editor, so an issued draft moves out of Drafts.
export interface InvoiceListContext {
  status: Filter;
  search: string;
  archived: boolean;
  page: number;
  selection?: string;
  position: number;
  focus?: string;
}
export const blankList: InvoiceListContext = {
  status: "all",
  search: "",
  archived: false,
  page: 1,
  position: 0,
};

function formattedDate(iso: string, locale: string) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso + "T00:00:00Z"));
}

const symbols: LucideIcon[] = [
  Leaf,
  Sun,
  Shapes,
  Landmark,
  BriefcaseBusiness,
  Flower2,
];
function CustomerIcon({ name }: { name: string }) {
  const index =
    [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % symbols.length;
  const Icon = name ? symbols[index] : FileText;
  return (
    <span className={`customer-mark tone-${index}`} aria-hidden="true">
      <Icon size={18} />
    </span>
  );
}

function InvoicePreview({
  invoice,
  dismiss,
  open,
}: {
  invoice: Invoice;
  dismiss: () => void;
  open: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const latest = useRef(dismiss);
  useLayoutEffect(() => {
    latest.current = dismiss;
  });
  useLayoutEffect(() => bindPanel(panel.current!, () => latest.current()), []);
  useLayoutEffect(() => {
    panel.current!.scrollTop = 0;
  }, [invoice.id]);
  const { document: doc, totals } = invoice;
  const format = (value: number) =>
    money(value, doc.currency, doc.locale, "symbol");
  return (
    <dialog
      className="suite-panel invoice-preview"
      aria-label="Invoice preview"
      ref={panel}
    >
      <div className="peek-head">
        <CustomerIcon name={doc.billTo.name} />
        <div>
          <h2>{doc.billTo.name || "No customer yet"}</h2>
          <span>{invoice.number || "Unnumbered draft"}</span>
        </div>
        <button
          className="icon-button"
          aria-label="Close invoice preview"
          onClick={dismiss}
        >
          <X size={19} />
        </button>
      </div>
      <div className="peek-amount">
        <strong>{format(totals.balanceDue)}</strong>
        <InvoiceStatus invoice={invoice} />
        <span>
          {invoice.status === "void" ? "Voided balance" : "Balance due"} ·{" "}
          {doc.currency}
        </span>
      </div>
      <dl className="peek-figures">
        <div>
          <dt>Invoice total</dt>
          <dd>{format(totals.total)}</dd>
        </div>
        <div>
          <dt>Amount paid</dt>
          <dd>{format(totals.amountPaid)}</dd>
        </div>
        <div>
          <dt>Invoice date</dt>
          <dd>{formattedDate(doc.date, doc.locale)}</dd>
        </div>
        <div>
          <dt>Due date</dt>
          <dd>{formattedDate(doc.dueDate, doc.locale)}</dd>
        </div>
      </dl>
      {doc.billTo.email && (
        <div className="peek-email">
          <Mail size={15} />
          {doc.billTo.email}
        </div>
      )}
      <div className="peek-lines">
        <h3>Line items</h3>
        {doc.items.slice(0, 3).map((line, i) => (
          <div key={i}>
            <span>{line.description}</span>
            <b>{format(totals.lines[i])}</b>
          </div>
        ))}
        {doc.items.length > 3 && <small>+ {doc.items.length - 3} more</small>}
      </div>
      <button className="button primary full" onClick={open}>
        Open invoice <ArrowUpRight size={16} />
      </button>
    </dialog>
  );
}

export function Invoices({
  navigate,
  view,
}: PageProps & { view: RefObject<InvoiceListContext> }) {
  const [state, setState] = useState(view.current);
  const { page, search, archived, status, selection } = state;
  const [query, setQuery] = useState(search);
  const [items, setItems] = useState<Invoice[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [businessReady, setBusinessReady] = useState(true);
  const restore = useRef(true);
  const focusRow = useRef<string | undefined>(undefined);
  const selected = items.find((i) => i.id === selection);
  const filtered = search || status !== "all" || archived;

  function filter(changes: Partial<InvoiceListContext>) {
    setState((previous) => ({
      ...previous,
      selection: undefined,
      page: 1,
      ...changes,
    }));
  }
  function openInvoice(id: string) {
    view.current = { ...state, position: window.scrollY, focus: id };
    navigate(`/invoices/${id}`);
  }
  useLayoutEffect(() => {
    if (loading) return;
    if (restore.current) {
      restore.current = false;
      if (view.current.focus)
        document
          .getElementById(`number-${view.current.focus}`)
          ?.focus({ preventScroll: true });
      window.scrollTo(0, view.current.position);
    }
    if (focusRow.current && !selection) {
      document
        .getElementById(`preview-${focusRow.current}`)
        ?.focus({ preventScroll: true });
      focusRow.current = undefined;
    }
    const capture = () => {
      view.current = { ...state, position: window.scrollY, focus: undefined };
    };
    capture();
    window.addEventListener("scroll", capture, { passive: true });
    return () => window.removeEventListener("scroll", capture);
  }, [state, loading]);
  useEffect(() => {
    if (search === query) return;
    const timer = window.setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search, query]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api<{ items: Invoice[]; total: number }>(
      `/invoices?page=${page}&limit=${pageSize}&q=${encodeURIComponent(query)}&status=${status}&archived=${archived}`,
    )
      .then((result) => {
        if (!active) return;
        const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
        if (page > lastPage) {
          filter({ page: lastPage });
          return;
        }
        setItems(result.items);
        setTotal(result.total);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message);
        setItems([]);
        setTotal(0);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, query, status, archived, retry]);
  useEffect(() => {
    let active = true;
    api<SettingsRecord>("/settings")
      .then((record) => {
        if (active) setBusinessReady(!!record.settings.business.name);
      })
      .catch(() => {
        /* Editing remains available if defaults are unavailable. */
      });
    return () => {
      active = false;
    };
  }, []);
  const outstanding = new Map<string, number>();
  for (const i of items)
    if (i.status === "issued")
      outstanding.set(
        i.document.currency,
        (outstanding.get(i.document.currency) || 0) + i.totals.balanceDue,
      );
  const first = (page - 1) * pageSize + 1;
  return (
    <>
      <div className="page-heading">
        <h1>Invoices</h1>
        <button className="button primary" onClick={() => navigate("/new")}>
          <Plus size={18} /> New invoice
        </button>
      </div>
      {!businessReady && (
        <div className="setup-banner">
          <Building2 size={22} />
          <div>
            <strong>Add your business details</strong>
            <p>Reuse your name and address on every new invoice.</p>
          </div>
          <button className="button" onClick={() => navigate("/settings")}>
            Set up business <ArrowUpRight size={15} />
          </button>
        </div>
      )}
      <div className="list-toolbar">
        <div
          className="tabs status-filters"
          role="group"
          aria-label="Filter by status"
        >
          {filters.map(([key, name]) => (
            <button
              key={key}
              aria-label={key === "all" ? "All invoices" : undefined}
              aria-pressed={status === key}
              onClick={() => filter({ status: key })}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="list-tools">
          <label className="search-field">
            <Search size={17} />
            <input
              type="search"
              aria-label="Search invoices"
              placeholder="Customer or invoice #"
              maxLength={100}
              value={search}
              onChange={(e) => filter({ search: e.target.value })}
            />
          </label>
          <button
            className="archive-toggle"
            aria-pressed={archived}
            onClick={() => filter({ archived: !archived })}
          >
            <Archive size={16} /> Archived
          </button>
        </div>
      </div>
      <div
        className={`invoice-register${selected && !loading ? " has-preview" : ""}`}
      >
        <section
          className="panel invoice-list"
          aria-label="Invoice list"
          aria-busy={loading}
        >
          {loading ? (
            <div className="loading-state" role="status">
              Loading invoices…
            </div>
          ) : error ? (
            <Empty title="Couldn’t load invoices" description={error}>
              <button className="button" onClick={() => setRetry((n) => n + 1)}>
                <RefreshCw size={16} />
                Retry
              </button>
            </Empty>
          ) : !items.length ? (
            <Empty
              title={filtered ? "No matching invoices" : "No invoices yet"}
              description={
                filtered
                  ? archived
                    ? "Try a different search or check active invoices."
                    : "Try a different status, customer or invoice number."
                  : "Add your first customer and line items to create an invoice."
              }
            >
              {filtered ? (
                <button
                  className="button"
                  onClick={() => {
                    setState(blankList);
                    setQuery("");
                  }}
                >
                  Clear filters
                </button>
              ) : (
                <button
                  className="button primary"
                  onClick={() => navigate("/new")}
                >
                  <Plus size={16} /> Create your first invoice
                </button>
              )}
            </Empty>
          ) : (
            <>
              <div className="rows-label" aria-hidden="true">
                <span>Customer</span>
                <span className="row-date">Invoice date</span>
                <span className="row-due">Due date</span>
                <span className="row-status">Status</span>
                <span className="row-total">Total</span>
              </div>
              <ul className="invoice-rows">
                {items.map((i) => {
                  const doc = i.document;
                  return (
                    <li
                      key={i.id}
                      className={selection === i.id ? "chosen" : ""}
                    >
                      <button
                        type="button"
                        className="invoice-row"
                        id={`preview-${i.id}`}
                        aria-haspopup="dialog"
                        aria-expanded={selection === i.id}
                        aria-label={`Preview ${i.number || "draft"} for ${doc.billTo.name || "new customer"}, ${i.overdue ? "overdue" : i.status}, ${money(i.totals.total, doc.currency, doc.locale)}`}
                        onClick={(e) => {
                          e.currentTarget.focus({ preventScroll: true });
                          setState({
                            ...state,
                            selection: selection === i.id ? undefined : i.id,
                          });
                        }}
                      >
                        <span className="row-client">
                          <CustomerIcon name={doc.billTo.name} />
                          <strong>
                            {doc.billTo.name || "No customer yet"}
                          </strong>
                        </span>
                        <span className="row-date">
                          {formattedDate(doc.date, doc.locale)}
                        </span>
                        <span className="row-due">
                          {formattedDate(doc.dueDate, doc.locale)}
                        </span>
                        <span className="row-status">
                          <InvoiceStatus invoice={i} />
                        </span>
                        <span className="row-total">
                          {money(i.totals.total, doc.currency, doc.locale)}
                        </span>
                        <ChevronRight className="row-chevron" size={16} />
                      </button>
                      <a
                        className="invoice-link"
                        id={`number-${i.id}`}
                        href={invoicePath(`/invoices/${i.id}`)}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
                            return;
                          e.preventDefault();
                          openInvoice(i.id);
                        }}
                      >
                        <span>{i.number || "Unnumbered draft"}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
              <div className="pagination">
                <span>
                  {first}–{first + items.length - 1} of {total}
                </span>
                {total > pageSize && (
                  <div>
                    <button
                      className="icon-button"
                      aria-label="Previous page"
                      disabled={page === 1}
                      onClick={() => filter({ page: page - 1 })}
                    >
                      <ChevronLeft size={18} />
                    </button>
                    Page {page}
                    <button
                      className="icon-button"
                      aria-label="Next page"
                      disabled={page * pageSize >= total}
                      onClick={() => filter({ page: page + 1 })}
                    >
                      <ChevronRight size={18} />
                    </button>
                  </div>
                )}
              </div>
              <div className="page-totals" aria-label="Invoice summary">
                <span>
                  <CircleDollarSign size={17} />
                  Outstanding on this page{" "}
                  <strong>
                    {[...outstanding]
                      .map(([c, amount]) => money(amount, c))
                      .join(" · ") || "—"}
                  </strong>
                </span>
                <span>
                  <CheckCircle2 size={17} />
                  Paid on this page{" "}
                  <strong>
                    {items.filter((i) => i.status === "paid").length}
                  </strong>
                </span>
              </div>
            </>
          )}
        </section>
        {selected && !loading && (
          <InvoicePreview
            invoice={selected}
            dismiss={() => {
              focusRow.current = selected.id;
              setState({ ...state, selection: undefined });
            }}
            open={() => openInvoice(selected.id)}
          />
        )}
      </div>
    </>
  );
}
