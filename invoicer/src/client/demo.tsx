import { lazy, Suspense, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Download, Eye, PencilLine, RotateCcw } from "lucide-react";
import { documentSchema, money, type InvoiceDocument } from "../shared/model";
import { LogoInput } from "./branding";
import { checkInvoice } from "./draft";
import { InvoiceOptions, InvoiceSheet } from "./invoice-sheet";
import { downloadBytes } from "./local-files";
import "../suite/shell.css";
import "./styles.css";
import "./invoice-editor.css";
import "./pickers.css";
import "./demo.css";

const PdfViewer = lazy(() => import("./pdf-viewer"));
const fonts = import.meta.glob<string>("../../public/fonts/Noto*.ttf", {
  query: "?url",
  import: "default",
  eager: true,
});

async function font(name: string) {
  const resource = fonts["../../public/fonts/" + name];
  if (!resource) throw new Error("The selected font is unavailable.");
  const response = await fetch(resource, { credentials: "omit" });
  if (!response.ok) throw new Error("Couldn’t load PDF fonts. Try again.");
  return new Uint8Array(await response.arrayBuffer());
}

async function localLogo(blob: Blob) {
  const reader = new FileReader();
  const logoData = await new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Choose a different logo."));
    reader.readAsDataURL(blob);
  });
  return { logoData, logoAssetId: null };
}

function sampleInvoice() {
  return documentSchema.parse({
    business: {
      name: "Northline Studio",
      address: "Portland, OR",
      email: "accounts@example.com",
    },
    billTo: { name: "Cedar & Co.", address: "Salem, OR" },
    invoiceNumber: "0024",
    date: "2026-11-12",
    dueDate: "2026-12-12",
    paymentTerms: "Net 30",
    items: [
      { description: "Design consultation", quantity: "8", rate: "125" },
      { description: "Print files", quantity: "1", rate: "250" },
    ],
    amountPaid: "400",
    notes: "Thank you for working with Northline Studio.",
    terms: "Please include the invoice number with your payment.",
    branding: { accentColor: "#4b2948" },
  });
}

function Demo() {
  const [doc, setDoc] = useState(sampleInvoice);
  const [pdf, setPdf] = useState<Uint8Array>();
  const [preview, setPreview] = useState(false);
  const [failure, setFailure] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [processingLogo, setProcessingLogo] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const { totals, error } = checkInvoice(doc, "creating the PDF");
  const disabled = preparing || processingLogo;
  function update<K extends keyof InvoiceDocument>(
    key: K,
    value: InvoiceDocument[K],
  ) {
    setPdf(undefined);
    setFailure("");
    setDoc((current) => ({ ...current, [key]: value }));
  }
  function reset() {
    setPreview(false);
    setPdf(undefined);
    setFailure("");
    setDoc(sampleInvoice());
    setResetCount((n) => n + 1);
    host.scrollIntoView({ block: "start" });
  }
  async function exportPdf(action: "preview" | "download") {
    if (disabled || error) return;
    setFailure("");
    setPreparing(true);
    try {
      // Cache only the current revision. All editing controls are locked until
      // this render completes, and any subsequent edit discards the bytes.
      const data =
        pdf ??
        (await (
          await import("../shared/pdf")
        ).renderPdf(documentSchema.parse(doc), { font, demo: true }));
      setPdf(data);
      if (action === "download") {
        downloadBytes(data, "demo-invoice.pdf");
      } else {
        setPreview(true);
        host.scrollIntoView({ block: "start" });
      }
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "Couldn’t create the PDF. Try again.",
      );
    } finally {
      setPreparing(false);
    }
  }
  return (
    <>
      <div className="demo-tools">
        <div className="demo-total" aria-live="polite">
          <span>Balance due · {doc.currency}</span>
          <strong>
            {totals
              ? money(totals.balanceDue, doc.currency, doc.locale, "symbol")
              : "—"}
          </strong>
        </div>
        <div className="demo-buttons">
          <button className="text-button" disabled={disabled} onClick={reset}>
            <RotateCcw size={16} /> Reset
          </button>
          <button
            className="button"
            disabled={disabled || !!error}
            onClick={() =>
              preview ? setPreview(false) : void exportPdf("preview")
            }
          >
            {preview ? (
              <>
                <PencilLine size={16} /> Edit invoice
              </>
            ) : (
              <>
                <Eye size={16} /> Preview PDF
              </>
            )}
          </button>
          <button
            className="button primary"
            aria-label="Download PDF"
            disabled={disabled || !!error}
            onClick={() => void exportPdf("download")}
          >
            <Download size={16} /> Download
            <span className="pdf-label"> PDF</span>
          </button>
        </div>
        {(error || failure) && (
          <div className="inline-error" role="alert">
            {error || failure}
          </div>
        )}
        {disabled && (
          <div role="status">
            {preparing ? "Creating PDF…" : "Preparing logo…"}
          </div>
        )}
      </div>
      <div className="editor-layout" key={resetCount}>
        <div className="invoice-workspace">
          {preview && pdf ? (
            <Suspense fallback={<div role="status">Opening preview…</div>}>
              <PdfViewer data={pdf} />
            </Suspense>
          ) : (
            <InvoiceSheet
              demo
              doc={doc}
              update={update}
              totals={totals}
              disabled={preparing}
              logo={
                <LogoInput
                  value={doc.branding}
                  image={doc.branding.logoData || undefined}
                  onChange={(value) => update("branding", value)}
                  onError={setFailure}
                  onUploading={(pending) => {
                    setProcessingLogo(pending);
                    if (pending) setFailure("");
                  }}
                  store={localLogo}
                />
              }
            />
          )}
        </div>
        <aside className="editor-aside" aria-label="Invoice controls">
          {!preview && (
            <InvoiceOptions doc={doc} update={update} disabled={disabled} />
          )}
          <div className="demo-note">
            <h3>{preview ? "Ready to download" : "Make it yours"}</h3>
            <p>
              {preview
                ? "Download this exact PDF or go back to change the invoice."
                : "Click a label to rename it. Choose Branding & format to change the color, fonts or paper size."}
            </p>
            <p>Every sample page carries the Demo watermark.</p>
          </div>
        </aside>
      </div>
    </>
  );
}

// Isolate the actual app controls from the marketing page's typography and layout.
const host = document.getElementById("invoice-demo")!;
const shadow = host.attachShadow({ mode: "open" });
const stylesheet = document.createElement("link");
stylesheet.rel = "stylesheet";
stylesheet.href = import.meta.env.BASE_URL + "editor.css";
const mount = document.createElement("div");
shadow.append(stylesheet, mount);
const root = createRoot(mount);
root.render(<Demo />);
// A history traversal can restore an entire page from the browser cache.
// Clear the document synchronously before the page is frozen.
window.addEventListener("pagehide", () => flushSync(() => root.render(null)));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) root.render(<Demo />);
});
