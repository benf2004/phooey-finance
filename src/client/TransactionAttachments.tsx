import { useEffect, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { Paperclip, Download, Trash2, ExternalLink } from "lucide-react";
import { api } from "./api";
import { useWorkspace } from "./context";
import { Button, ErrorNotice, Modal } from "./ui";
import {
  attachmentPath as path,
  AttachmentPicker,
  UploadFeedback,
  useAttachmentUpload,
} from "./AttachmentUpload";
import { fileSize, type Attachment } from "../shared/attachments";
import "./attachments.css";

const url = (attachment: Attachment) =>
  `/api${path(attachment.transaction_id)}/${encodeURIComponent(attachment.id)}`;

export function TransactionAttachments({
  transactionId,
  disabled,
  onBusyChange,
  onPreviewChange,
  autoFocus = false,
}: {
  transactionId?: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onPreviewChange: (open: boolean) => void;
  autoFocus?: boolean;
}) {
  const { refresh } = useWorkspace();
  const section = useRef<HTMLElement>(null);
  const focused = useRef(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(!!transactionId);
  const [removing, setRemoving] = useState(false);
  const upload = useAttachmentUpload((attachment) => {
    setAttachments((current) => [
      ...current.filter((a) => a.id !== attachment.id),
      attachment,
    ]);
  }, onBusyChange);
  const { error, setError, setStatus } = upload;
  const busy = removing || upload.busy;
  const [preview, setPreview] = useState<Attachment | null>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!autoFocus || loading || focused.current || !section.current) return;
    focused.current = true;
    if (attachments.length === 1) {
      previewTrigger.current =
        section.current.querySelector(".attachment-name");
      setPreview(attachments[0]);
    }
    section.current.focus({ preventScroll: true });
    const dialog = section.current.closest("dialog");
    if (dialog)
      dialog.scrollTop +=
        section.current.getBoundingClientRect().top -
        dialog.getBoundingClientRect().top -
        (dialog.querySelector("header")?.getBoundingClientRect().height ?? 0) -
        16;
  }, [autoFocus, loading, attachments]);
  useEffect(() => {
    onPreviewChange(!!preview);
    if (!preview) previewTrigger.current?.focus();
  }, [preview, onPreviewChange]);
  const load = async () => {
    if (!transactionId) return;
    setLoading(true);
    try {
      setAttachments(await api<Attachment[]>(path(transactionId)));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [transactionId]);
  function markBusy(value: boolean) {
    setRemoving(value);
    onBusyChange(value);
  }
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="transaction-attachments"
      aria-label="Receipts and invoices"
    >
      <div className="attachment-heading">
        <h3>
          <Paperclip size={15} /> Receipts & invoices{" "}
          {attachments.length > 0 && (
            <span className="muted">({attachments.length})</span>
          )}
        </h3>
        {transactionId && (
          <AttachmentPicker
            label="Add files"
            className="button secondary"
            count={attachments.length}
            disabled={disabled || busy || loading}
            onChoose={(files) =>
              upload.choose({ id: transactionId }, attachments.length, files)
            }
          >
            Add files
          </AttachmentPicker>
        )}
      </div>
      {!transactionId ? (
        <p className="inline-note">
          Save this transaction, then add receipts from the Transactions table.
        </p>
      ) : (
        <>
          <p className="inline-note">
            Images or PDFs · 20 MB per stored file · Photos optimized using your
            Settings. PDFs kept unchanged.
          </p>
          {loading && <p role="status">Loading attachments…</p>}
          {attachments.length > 0 && (
            <ul className="attachment-list">
              {attachments.map((attachment) => (
                <li key={attachment.id}>
                  <button
                    type="button"
                    className="attachment-name"
                    onClick={(e) => {
                      previewTrigger.current = e.currentTarget;
                      setPreview(attachment);
                    }}
                    title={`Preview ${attachment.filename}`}
                  >
                    <span>{attachment.filename}</span>
                    <small>
                      {fileSize(attachment.size)}
                      {attachment.original_size > attachment.size
                        ? ` · ${Math.round((1 - attachment.size / attachment.original_size) * 100)}% smaller`
                        : " · original size"}
                    </small>
                  </button>
                  <a
                    className="icon-button"
                    href={url(attachment) + "?download=1"}
                    download
                    aria-label={`Download ${attachment.filename}`}
                  >
                    <Download size={16} />
                  </a>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={disabled || busy}
                    aria-label={`Remove ${attachment.filename}`}
                    onClick={async () => {
                      if (
                        !confirm(
                          `Remove ${attachment.filename} from this transaction?`,
                        )
                      )
                        return;
                      markBusy(true);
                      setError(null);
                      try {
                        await api(path(transactionId) + "/" + attachment.id, {
                          method: "DELETE",
                        });
                        setAttachments((current) =>
                          current.filter((a) => a.id !== attachment.id),
                        );
                        setStatus("Attachment removed.");
                        refresh();
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        markBusy(false);
                      }
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <UploadFeedback upload={upload} disabled={disabled || removing} />
          {error && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => void load()}
            >
              Refresh attachments
            </Button>
          )}
          <small className="muted">Attachments save immediately.</small>
        </>
      )}
      {preview &&
        createPortal(
          <AttachmentPreview
            key={preview.id}
            attachment={preview}
            onClose={() => setPreview(null)}
          />,
          document.body,
        )}
    </section>
  );
}

export function AttachmentPreview({
  attachment,
  onClose,
  standalone = false,
}: {
  attachment: Attachment;
  onClose: () => void;
  standalone?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [preview, setPDFPreview] = useState<{
    Renderer: ComponentType<{ bytes: Uint8Array; filename: string }>;
    bytes: Uint8Array;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actualSize, setActualSize] = useState(false);
  const pdf = attachment.content_type === "application/pdf";
  useEffect(() => {
    const dialog = container.current?.querySelector("dialog");
    dialog?.setAttribute("aria-label", attachment.filename);
    const cancel = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    dialog?.addEventListener("cancel", cancel);
    // The transaction editor moves into the native modal top layer when
    // crossing its compact breakpoint. Reassert this child dialog afterward
    // so the editor cannot cover the receipt controls during orientation or
    // window changes.
    const compact = window.matchMedia("(max-width: 800px)");
    let frame = 0;
    const present = () => {
      frame = requestAnimationFrame(() => {
        if (!dialog?.open) return;
        const focus = document.activeElement;
        const scroll = dialog.scrollTop;
        dialog.close();
        dialog.showModal();
        dialog.scrollTop = scroll;
        if (focus instanceof HTMLElement && dialog.contains(focus))
          focus.focus({ preventScroll: true });
      });
    };
    compact.addEventListener("change", present);
    return () => {
      compact.removeEventListener("change", present);
      cancelAnimationFrame(frame);
      dialog?.removeEventListener("cancel", cancel);
    };
  }, [onClose]);
  useEffect(() => {
    if (!pdf) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
      setError("The preview took too long to load. Open the file in a new tab or download it instead.");
      setLoading(false);
    }, 15000);
    void (async () => {
      try {
        const response = await fetch(url(attachment), {
          signal: abort.signal,
          credentials: "same-origin",
        });
        const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
        if (!response.ok) {
          const data = type === "application/json"
            ? await response.json().catch(() => null) as { error?: unknown } | null
            : null;
          throw new Error(typeof data?.error === "string" ? data.error : response.status === 401 || response.status === 403
            ? "Sign in again to preview this PDF."
            : "This PDF is unavailable. Open or download the original instead.");
        }
        if (response.redirected || type !== "application/pdf")
          throw new Error("The server did not return a PDF. Sign in again or open the original file.");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-")
          throw new Error("The file is not a valid PDF. Open or download the original instead.");
        if (abort.signal.aborted) return;
        const { default: Renderer } = await import("./AttachmentPDFPreview");
        if (abort.signal.aborted) return;
        setPDFPreview({ Renderer, bytes });
        setLoading(false);
      } catch (e) {
        if (!abort.signal.aborted) {
          setError(e instanceof Error ? e.message : "Preview unavailable.");
          setLoading(false);
        }
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => { clearTimeout(timer); abort.abort(); };
  }, [attachment.id, pdf]);
  // Images can be read directly from the authenticated same-origin URL;
  // do not manufacture a blob frame or loosen the site's content policy.
  useEffect(() => {
    if (pdf || !loading || error) return;
    const timer = setTimeout(() => {
      setError("The preview took too long to load. Open or download the original instead.");
      setLoading(false);
    }, 15000);
    return () => clearTimeout(timer);
  }, [pdf, loading, error]);
  const content = (
    <>
        <div className="actions attachment-preview-actions">
          {!standalone && (
            <a
              className="button secondary"
              href={pdf ? "/transactions?" + new URLSearchParams({
                previewAttachment: attachment.id,
                transaction: attachment.transaction_id,
              }) : url(attachment)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={15} />
              Open in new tab
            </a>
          )}
          <a
            className="button secondary"
            href={url(attachment) + "?download=1"}
            download
          >
            <Download size={15} />
            Download
          </a>
          <span className="muted">{fileSize(attachment.size)}</span>
          {!pdf && !loading && !error && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setActualSize((value) => !value)}
            >
              {actualSize ? "Fit image" : "Actual size"}
            </Button>
          )}
        </div>
        {loading && <p role="status">Loading preview…</p>}
        <ErrorNotice error={error} />
        {!error && pdf && preview && (
          <preview.Renderer bytes={preview.bytes} filename={attachment.filename} />
        )}
        {!error && !pdf && (
          <div
            className={`attachment-image-scroll ${actualSize ? "actual-size" : ""}`}
            tabIndex={actualSize ? 0 : undefined}
            aria-label="Image preview"
          >
            <img
              className="attachment-image"
              src={url(attachment)}
              alt={attachment.filename}
              onLoad={() => setLoading(false)}
              onError={() => {
                setError("This image could not be previewed. Download it to open in another app.");
                setLoading(false);
              }}
            />
          </div>
        )}
    </>
  );
  if (standalone) return (
    <main className="attachment-document-page">
      <header className="attachment-document-header">
        <h1>{attachment.filename}</h1>
        <a className="button secondary" href="/transactions">Transactions</a>
      </header>
      {content}
    </main>
  );
  return (
    <div ref={container}>
      <Modal title={attachment.filename} onClose={onClose} className="attachment-preview" wide>
        {content}
      </Modal>
    </div>
  );
}
