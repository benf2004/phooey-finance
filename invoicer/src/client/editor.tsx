import { InvoiceOptions, InvoiceSheet } from "./invoice-sheet";
import { PresetPicker, InvoicePicker } from "./pickers";
import { downloadBytes } from "./local-files";
import { InvoiceStatus } from "./invoice-status";
import {
  DraftWriter,
  activeDraft,
  autosaveDelay,
  staleInvoice,
  checkInvoice,
} from "./draft";
import { invoicePath } from "./paths";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  lazy,
  Suspense,
} from "react";
import {
  ArrowLeft,
  Download,
  Eye,
  Check,
  Copy,
  Archive,
  RotateCcw,
  Ban,
  Save,
  RefreshCw,
  AlertTriangle,
  CircleCheck,
  Clock3,
  LoaderCircle,
  FileText,
  Building2,
  ArrowUpRight,
} from "lucide-react";
import { api, allPages, body, businessHeaders, assetPath } from "./api";
import { LogoField, Field, Modal, Empty } from "./components";
import {
  documentSchema,
  money,
  newDocument,
  type Customer,
  type Invoice,
  type InvoiceDocument,
  type Preset,
  type SettingsRecord,
} from "../shared/model";

const PdfViewer = lazy(() => import("./pdf-viewer"));
const fontCache = new Map<string, Promise<Uint8Array>>();
function loadFont(name: string) {
  let promise = fontCache.get(name);
  if (!promise) {
    promise = fetch(invoicePath(`/fonts/${name}`)).then(async (r) => {
      if (!r.ok) throw new Error("PDF fonts are unavailable");
      return new Uint8Array(await r.arrayBuffer());
    });
    fontCache.set(name, promise);
    promise.catch(() => fontCache.delete(name));
  }
  return promise;
}
async function makePdf(doc: InvoiceDocument, state?: Invoice["status"]) {
  const parsed = documentSchema.parse(doc);
  let logo: Uint8Array | undefined;
  if (parsed.branding.logoAssetId) {
    const res = await fetch(
      invoicePath(`/api/v1/assets/${parsed.branding.logoAssetId}`),
      { headers: businessHeaders() },
    );
    if (!res.ok) throw new Error("Logo could not be loaded");
    logo = new Uint8Array(await res.arrayBuffer());
  }
  const { renderPdf } = await import("../shared/pdf");
  return renderPdf(parsed, { font: loadFont, logo, state });
}
export function Editor({
  id,
  navigate,
  onDirtyChange,
  onDraftCreated,
  businessName,
  notify,
}: {
  id?: string;
  navigate: (path: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onDraftCreated: (path: string) => void;
  businessName: string;
  notify: (m: string, error?: boolean) => void;
}) {
  const [doc, setDoc] = useState<InvoiceDocument>(() => newDocument());
  const [saved, setSaved] = useState<Invoice>();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array>();
  const [pdfError, setPdfError] = useState("");
  const [payment, setPayment] = useState(false);
  const [paidValue, setPaidValue] = useState("");
  const [confirmIssue, setConfirmIssue] = useState(false);
  const [presetId, setPresetId] = useState("");
  const mounted = useRef(false);
  const [writer] = useState(
    () =>
      new DraftWriter((path, init) => {
        if (!mounted.current) throw new Error("The draft is no longer open.");
        return api<Invoice>(path, init);
      }),
  );
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const issueMessage = useRef<HTMLDivElement>(null);
  const [saveError, setSaveError] = useState<{
    message: string;
    conflict: boolean;
  }>();
  const [retryLoad, setRetryLoad] = useState(0);
  const [selectedCustomer, setSelectedCustomer] = useState("");
  const latest = useRef(doc);
  const editable = !saved || activeDraft(saved);
  const { totals, error: calculationError } = checkInvoice(doc);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    latest.current = doc;
  }, [doc]);
  useEffect(() => {
    let active = true;
    Promise.all([
      api<SettingsRecord>("/settings"),
      allPages<Customer>("/customers"),
      allPages<Preset>("/presets"),
      id || writer.invoice
        ? api<Invoice>(`/invoices/${id || writer.invoice!.id}`)
        : Promise.resolve(undefined),
    ])
      .then(([record, clients, styles, invoice]) => {
        if (!active) return;
        setCustomers(clients);
        setPresets(styles);
        if (invoice) {
          const billTo = invoice.document.billTo;
          const matches = clients.filter(({ party }) =>
            (Object.keys(billTo) as (keyof typeof billTo)[]).every(
              (k) => party[k] === billTo[k],
            ),
          );
          setSelectedCustomer(matches.length === 1 ? matches[0].id : "");
          writer.invoice = invoice;
          setSaved(invoice);
          setDoc(invoice.document);
        } else {
          const initial = newDocument(record.settings);
          const preset = styles.find(
            (p) => p.id === record.settings.defaultPresetId,
          );
          if (preset) {
            initial.branding = {
              ...initial.branding,
              ...preset.branding,
              labels: { ...initial.branding.labels, ...preset.branding.labels },
            };
            setPresetId(preset.id);
          }
          setDoc(initial);
        }
        setLoading(false);
      })
      .catch((e) => {
        if (active) {
          notify(e.message, true);
          setLoadError(e.message);
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [id, retryLoad]);
  useLayoutEffect(() => {
    onDirtyChange(dirty || saving || uploading);
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty || saving || uploading) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => {
      onDirtyChange(false);
      window.removeEventListener("beforeunload", handler);
    };
  }, [dirty, saving, uploading]);
  useEffect(() => {
    if (!preview || loading || calculationError) return;
    let active = true;
    setPdfError("");
    setPdfBytes(undefined);
    const timer = setTimeout(() => {
      makePdf(doc, saved?.status)
        .then((bytes) => {
          if (!active) return;
          setPdfBytes(bytes);
        })
        .catch((e) => {
          if (active) setPdfError(e.message);
        });
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [doc, preview, loading, saved?.status, calculationError]);
  const update = <K extends keyof InvoiceDocument>(
    key: K,
    value: InvoiceDocument[K],
  ) => {
    setDoc((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };
  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
      return true;
    } catch (e) {
      notify((e as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(issue = false) {
    if (
      !mounted.current ||
      latest.current !== doc ||
      saving ||
      uploading ||
      busy ||
      calculationError ||
      !editable ||
      saveError?.conflict
    )
      return;
    setSaving(true);
    setSaveError(undefined);
    try {
      let invoice = saved;
      if (!invoice || dirty) {
        invoice = await writer.save(doc);
        if (!mounted.current) return;
        if (!saved) onDraftCreated(`/invoices/${invoice.id}`);
        setSaved(invoice);
        // A response can arrive after the user has edited another field.
        // Keep that input and debounce the next write against the new revision.
        if (latest.current !== doc) return;
        setDirty(false);
      }
      if (!issue) return;
      const result = await api<Invoice>(`/invoices/${invoice.id}/issue`, {
        method: "POST",
        body: body({ revision: invoice.revision }),
      });
      if (!mounted.current) return;
      writer.invoice = result;
      setSaved(result);
      setDoc(result.document);
      notify("Invoice issued.");
    } catch (err) {
      if (!mounted.current) return;
      if (!saved && writer.invoice) {
        onDraftCreated(`/invoices/${writer.invoice.id}`);
        setSaved(writer.invoice);
      }
      setSaveError({
        message: (err as Error).message,
        conflict: staleInvoice(err),
      });
    } finally {
      if (mounted.current) {
        setSaving(false);
        if (issue) setConfirmIssue(false);
      }
    }
  }
  useEffect(() => {
    if (
      !activeDraft(saved) ||
      !dirty ||
      busy ||
      saving ||
      uploading ||
      loading ||
      saveError ||
      calculationError ||
      confirmIssue
    )
      return;
    const timer = window.setTimeout(() => void save(), autosaveDelay);
    return () => window.clearTimeout(timer);
  }, [
    doc,
    saved,
    dirty,
    busy,
    saving,
    uploading,
    loading,
    saveError,
    calculationError,
    confirmIssue,
  ]);

  async function action(name: string, extra: object = {}) {
    if (!saved || saving || busy || saveError?.conflict) return false;
    return run(async () => {
      const result = await api<Invoice>(`/invoices/${saved.id}/${name}`, {
        method: "POST",
        body: body({ revision: saved.revision, ...extra }),
      });
      if (!mounted.current) return;
      if (name === "duplicate") {
        navigate(`/invoices/${result.id}`);
        notify("A fresh draft is ready.");
      } else {
        writer.invoice = result;
        setSaved(result);
        setSaveError(undefined);
        setDoc(result.document);
        setDirty(false);
        notify(
          `Invoice ${name === "payment" ? "payment updated" : name === "archive" ? "archived" : name === "restore" ? "restored" : "voided"}.`,
        );
      }
    });
  }
  const format = (n: number) => money(n, doc.currency, doc.locale, "symbol");
  const back = () => {
    if (
      (!dirty && !saving && !uploading) ||
      window.confirm("Leave this invoice? Unsaved changes will be lost.")
    )
      navigate("/");
  };
  if (loading)
    return <div className="loading-state">Preparing your invoice…</div>;
  if (loadError)
    return (
      <div className="panel">
        <Empty title="Invoice could not be opened" description={loadError}>
          <button
            className="button"
            onClick={() => {
              setLoadError("");
              setLoading(true);
              setRetryLoad((n) => n + 1);
            }}
          >
            <RefreshCw size={16} /> Retry
          </button>
          <button className="button" onClick={() => navigate("/")}>
            Back to invoices
          </button>
        </Empty>
      </div>
    );
  return (
    <>
      <div className="editor-heading">
        <button className="text-button" onClick={back}>
          <ArrowLeft size={16} /> All invoices
        </button>
        <h1>
          {saved?.number ||
            saved?.document.billTo.name ||
            (saved ? "Invoice" : "New invoice")}
        </h1>
        <InvoiceStatus invoice={saved} />
      </div>
      <div className="editor-bar">
        <div className="editor-meta">
          <span className="editor-owner">
            <Building2 size={16} />
            {businessName}
          </span>
          {editable && (
            <span className="save-state" role="status">
              {uploading ? (
                <>
                  <LoaderCircle size={15} />
                  Uploading logo…
                </>
              ) : saving ? (
                <>
                  <LoaderCircle size={15} />
                  Saving…
                </>
              ) : saveError || calculationError ? (
                <button
                  className="review-error"
                  onClick={() => issueMessage.current?.focus()}
                >
                  <AlertTriangle size={15} />
                  Review error
                </button>
              ) : dirty || !saved ? (
                <>
                  <Clock3 size={15} />
                  Unsaved changes
                </>
              ) : (
                <>
                  <CircleCheck size={15} />
                  Saved
                </>
              )}
            </span>
          )}
        </div>
        <div className="heading-actions">
          <button
            className="button"
            disabled={busy || uploading || (!!calculationError && !preview)}
            onClick={() => setPreview(!preview)}
          >
            {preview ? (
              <>
                <FileText size={16} />
                {editable ? "Edit invoice" : "Invoice"}
              </>
            ) : (
              <>
                <Eye size={16} />
                Preview PDF
              </>
            )}
          </button>
          <button
            className="button"
            aria-label="Download PDF"
            title="Download PDF"
            disabled={busy || uploading || !!calculationError}
            onClick={() =>
              void run(async () => {
                downloadBytes(
                  await makePdf(doc, saved?.status),
                  `${doc.invoiceNumber || "invoice"}.pdf`,
                );
              })
            }
          >
            <Download size={16} />
            <span className="download-text">Download</span>
          </button>
          {editable && (
            <button
              className="button primary"
              disabled={
                busy ||
                uploading ||
                saving ||
                !!calculationError ||
                saveError?.conflict ||
                (!!saved && !dirty)
              }
              onClick={() => void save()}
            >
              <Save size={16} />
              {saving ? "Saving…" : "Save draft"}
            </button>
          )}
        </div>
      </div>
      {saveError && (
        <div
          role="alert"
          ref={issueMessage}
          tabIndex={-1}
          className="save-error inline-error"
        >
          <strong>
            {saveError.conflict
              ? "This invoice changed elsewhere."
              : dirty || !saved
                ? "Draft could not be saved."
                : "Invoice could not be issued."}
          </strong>
          <span>
            {saveError.conflict
              ? "Your changes are still here. Review the saved version before reloading."
              : saveError.message}
          </span>
          {saveError.conflict && saved ? (
            <>
              <a
                href={invoicePath(`/invoices/${saved.id}`)}
                target="_blank"
                rel="noreferrer"
                className="button"
              >
                Review saved version <ArrowUpRight size={15} />
              </a>
              <button
                className="button"
                onClick={() => {
                  if (
                    window.confirm(
                      "Discard your local edits and open the saved version?",
                    )
                  ) {
                    onDirtyChange(false);
                    setDirty(false);
                    setSaveError(undefined);
                    setPreview(false);
                    setSelectedCustomer("");
                    setPresetId("");
                    setLoading(true);
                    setRetryLoad((n) => n + 1);
                  }
                }}
              >
                Reload
              </button>
            </>
          ) : (
            <button
              className="button"
              disabled={busy || uploading || saving || !!calculationError}
              onClick={() =>
                dirty || !saved ? void save() : setConfirmIssue(true)
              }
            >
              <RotateCcw size={15} />
              Retry
            </button>
          )}
        </div>
      )}
      {calculationError && (
        <div
          ref={saveError ? undefined : issueMessage}
          tabIndex={-1}
          className="inline-error"
          role="alert"
        >
          {calculationError}
        </div>
      )}
      <div className="editor-layout">
        <div className="invoice-workspace">
          {preview ? (
            <div className="pdf-preview">
              {calculationError ? (
                <div className="loading-state">
                  Fix the invoice to preview it.
                </div>
              ) : pdfError ? (
                <div role="alert" className="inline-error">
                  {pdfError}
                </div>
              ) : pdfBytes ? (
                <Suspense
                  fallback={
                    <div className="loading-state">Loading PDF viewer…</div>
                  }
                >
                  <PdfViewer data={pdfBytes} />
                </Suspense>
              ) : (
                <div className="loading-state">Rendering your PDF…</div>
              )}
            </div>
          ) : (
            <InvoiceSheet
              doc={doc}
              update={update}
              totals={totals}
              editable={editable}
              disabled={!editable || busy || (confirmIssue && saving)}
              logo={
                editable ? (
                  <LogoField
                    onUploading={setUploading}
                    value={doc.branding}
                    onChange={(value) => {
                      setPresetId("");
                      update("branding", value);
                    }}
                    onError={(m) => notify(m, true)}
                  />
                ) : doc.branding.logoData || doc.branding.logoAssetId ? (
                  <img
                    className="paper-logo"
                    alt="Business logo"
                    src={
                      doc.branding.logoData ||
                      assetPath(doc.branding.logoAssetId!)
                    }
                  />
                ) : (
                  <span className="paper-logo" />
                )
              }
              customerPicker={
                customers.length > 0 && (
                  <InvoicePicker
                    label="Choose customer"
                    searchLabel="Search customers"
                    value={selectedCustomer}
                    choices={customers.map(({ id, party }) => ({
                      id,
                      label: party.name,
                      detail: party.email,
                    }))}
                    onChange={(id) => {
                      setSelectedCustomer(id);
                      const customer = customers.find((c) => c.id === id);
                      if (customer) update("billTo", { ...customer.party });
                    }}
                  />
                )
              }
              onCustomerEdit={() => setSelectedCustomer("")}
            />
          )}
        </div>
        <aside className="editor-aside" aria-label="Invoice controls">
          <div className="editor-balance">
            <span>
              {saved?.status === "void" ? "Voided balance" : "Balance due"} ·{" "}
              {doc.currency}
            </span>
            <strong>{totals ? format(totals.balanceDue) : "—"}</strong>
            {totals && (
              <small>
                {format(totals.amountPaid)} paid of {format(totals.total)}
              </small>
            )}
          </div>
          <div className="panel actions-panel">
            <h2>
              {saved?.archivedAt
                ? "Archived invoice"
                : editable
                  ? "Issue invoice"
                  : "Invoice actions"}
            </h2>
            {editable ? (
              <>
                <p>
                  Issuing locks the billing details. You can download the PDF
                  and send it yourself.
                </p>
                <button
                  className="button primary full"
                  disabled={
                    busy ||
                    uploading ||
                    !!calculationError ||
                    saveError?.conflict
                  }
                  onClick={() => setConfirmIssue(true)}
                >
                  <Check size={16} /> Issue invoice
                </button>
              </>
            ) : (
              <>
                <p>
                  {saved?.archivedAt
                    ? "Restore it to make it available again."
                    : saved?.status === "void"
                      ? "Download the voided invoice or create a new draft from it."
                      : "Download the invoice, record a payment, or create a new draft from it."}
                </p>
                {saved?.archivedAt ? (
                  <button
                    className="button full"
                    disabled={busy}
                    onClick={() => void action("restore")}
                  >
                    <RotateCcw size={16} /> Restore invoice
                  </button>
                ) : (
                  <>
                    {saved?.status !== "void" && (
                      <button
                        className="button full"
                        disabled={busy}
                        onClick={() => {
                          setPaidValue(doc.amountPaid);
                          setPayment(true);
                        }}
                      >
                        <Check size={16} /> Record payment
                      </button>
                    )}
                  </>
                )}
              </>
            )}
            {saved && (
              <>
                <button
                  className="button full"
                  disabled={busy || uploading || saving || saveError?.conflict}
                  onClick={() => {
                    if (
                      !dirty ||
                      window.confirm(
                        "Duplicate the last saved version and leave this draft?",
                      )
                    )
                      void action("duplicate");
                  }}
                >
                  <Copy size={16} /> Duplicate as draft
                </button>
                {!saved.archivedAt && (
                  <>
                    <button
                      className="button full subtle"
                      disabled={
                        busy || uploading || saving || saveError?.conflict
                      }
                      onClick={() => {
                        if (
                          !dirty ||
                          window.confirm(
                            "Archive this invoice without saving your changes?",
                          )
                        )
                          void action("archive");
                      }}
                    >
                      <Archive size={16} /> Archive invoice
                    </button>
                    {saved.status !== "draft" && saved.status !== "void" && (
                      <button
                        className="text-button danger"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Void this invoice? Its details will be preserved.",
                            )
                          )
                            void action("void");
                        }}
                      >
                        <Ban size={15} /> Void invoice
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          <InvoiceOptions
            doc={doc}
            update={update}
            disabled={
              !editable || busy || uploading || (confirmIssue && saving)
            }
            onCustomize={() => setPresetId("")}
            preset={
              <Field label="Branding preset">
                <PresetPicker
                  label="Branding preset"
                  value={presetId}
                  presets={presets}
                  onChange={(id) => {
                    setPresetId(id);
                    const p = presets.find((p) => p.id === id);
                    if (p) update("branding", p.branding);
                  }}
                />
              </Field>
            }
          />
        </aside>
      </div>
      {confirmIssue && (
        <Modal
          title="Issue this invoice?"
          onClose={() => {
            if (!saving) setConfirmIssue(false);
          }}
        >
          <p>
            {doc.billTo.name && totals ? (
              <>
                Issue {format(totals.total)} to{" "}
                <strong>{doc.billTo.name}</strong>?{" "}
              </>
            ) : null}
            This locks billing details and assigns a number if needed. You’ll
            send the invoice yourself.
          </p>
          {(!doc.business.name.trim() || !doc.billTo.name.trim()) && (
            <p className="inline-error">
              Enter both the business and customer names before issuing.
            </p>
          )}
          {saving && <p role="status">Saving the latest changes…</p>}
          <div className="modal-actions">
            <button
              className="button"
              disabled={saving}
              onClick={() => setConfirmIssue(false)}
            >
              Keep editing
            </button>
            <button
              className="button primary"
              disabled={
                saving ||
                busy ||
                saveError?.conflict ||
                !!calculationError ||
                !doc.business.name.trim() ||
                !doc.billTo.name.trim()
              }
              onClick={() => void save(true)}
            >
              Issue invoice
            </button>
          </div>
        </Modal>
      )}
      {payment && (
        <Modal title="Record a payment" onClose={() => setPayment(false)}>
          <p className="muted">
            Enter the total received so far. The invoice total is{" "}
            {format(saved!.totals.total)}.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action("payment", { amountPaid: paidValue }).then((ok) => {
                if (ok) setPayment(false);
              });
            }}
          >
            <Field label={`Amount paid (${doc.currency})`}>
              <input
                autoFocus
                inputMode="decimal"
                value={paidValue}
                onChange={(e) => setPaidValue(e.target.value)}
              />
            </Field>
            <div className="modal-actions">
              <button
                type="button"
                className="button"
                onClick={() => setPayment(false)}
              >
                Cancel
              </button>
              <button className="button primary" disabled={busy}>
                Save payment
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
