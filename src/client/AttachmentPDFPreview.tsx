import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getDocument, GlobalWorkerOptions, AnnotationMode, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { Button, ErrorNotice } from "./ui";

// Both the library and worker are local, version-matched build assets. The
// file itself is fetched with the user's existing same-origin authorization
// before this component mounts. No document URLs, embeds or external viewer.
GlobalWorkerOptions.workerSrc = workerSrc;
const assets = new URL("/assets/pdfjs/", window.location.origin).href;
const maxCanvasPixels = 8_000_000;
const maxCanvasSide = 4096;

export default function AttachmentPDFPreview({
  bytes,
  filename,
}: {
  bytes: Uint8Array;
  filename: string;
}) {
  const [pdf, setPDF] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [width, setWidth] = useState(0);
  const [actualSize, setActualSize] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const visible = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState("");

  useEffect(() => {
    let closed = false;
    const task = getDocument({
      data: bytes.slice(),
      cMapUrl: assets + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: assets + "standard_fonts/",
      iccUrl: assets + "iccs/",
      wasmUrl: assets + "wasm/",
      useWasm: false, // No executable PDF scripts, WASM or weakened CSP.
      enableXfa: false,
    });
    void task.promise.then((document) => {
      if (!closed) setPDF(document);
    }).catch((reason: unknown) => {
      if (!closed) setError(
        reason instanceof Error && reason.name === "PasswordException"
          ? "This PDF is password-protected. Open or download it to enter its password."
          : "This PDF could not be read. Open or download the original instead.",
      );
    });
    return () => { closed = true; void task.destroy().catch(() => {}); };
  }, [bytes]);

  useEffect(() => {
    const container = scroll.current;
    if (!container) return;
    const measure = () => setWidth(Math.max(1, container.clientWidth - 24));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf || !width) return;
    let closed = false;
    let render: RenderTask | undefined;
    const canvas = visible.current;
    // Never show the last page while another one is rendering.
    if (canvas) canvas.width = canvas.height = 0;
    setReady(false);
    setText("");
    setError(null);
    void (async () => {
      try {
        const pdfPage = await pdf.getPage(page);
        if (closed || !canvas) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const fit = width / base.width;
        const scale = actualSize ? Math.max(1, fit * 1.5) : Math.min(fit, 1.5);
        const display = pdfPage.getViewport({ scale });
        const pixels = Math.min(
          Math.max(1, window.devicePixelRatio || 1),
          2,
          Math.sqrt(maxCanvasPixels / (display.width * display.height)),
          maxCanvasSide / Math.max(display.width, display.height),
        );
        const viewport = pdfPage.getViewport({ scale: scale * pixels });
        const staging = document.createElement("canvas");
        staging.width = Math.max(1, Math.ceil(viewport.width));
        staging.height = Math.max(1, Math.ceil(viewport.height));
        render = pdfPage.render({
          canvas: staging,
          viewport,
          background: "#fff",
          // Static appearance only: no link/annotation layer or scripting.
          annotationMode: AnnotationMode.ENABLE,
        });
        await render.promise;
        if (closed) return;
        canvas.width = staging.width;
        canvas.height = staging.height;
        canvas.style.width = display.width + "px";
        canvas.style.height = display.height + "px";
        const context = canvas.getContext("2d");
        if (!context) throw Error("Canvas is unavailable.");
        context.drawImage(staging, 0, 0);
        setReady(true);
        const content = await pdfPage.getTextContent().catch(() => null);
        if (!closed && content)
          setText(content.items.map((item) => "str" in item ? item.str : "").join(" "));
      } catch {
        if (!closed) {
          setError("This PDF page could not be rendered. Open or download the original instead.");
          setReady(false);
        }
      }
    })();
    return () => { closed = true; render?.cancel(); };
  }, [pdf, page, width, actualSize]);

  const choosePage = (next: number) => {
    setReady(false);
    setText("");
    setPage(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  return (
    <section className="attachment-pdf-panel" aria-label="PDF preview">
      {pdf && (
        <div className="attachment-pdf-controls">
          <Button type="button" variant="secondary" disabled={page === 1} onClick={() => choosePage(page - 1)} aria-label="Previous PDF page">
            <ChevronLeft size={16} />
          </Button>
          <span className="muted" aria-live="polite">Page {page} of {pdf.numPages}</span>
          <Button type="button" variant="secondary" disabled={page === pdf.numPages} onClick={() => choosePage(page + 1)} aria-label="Next PDF page">
            <ChevronRight size={16} />
          </Button>
          <Button type="button" variant="ghost" className="pdf-zoom" onClick={() => setActualSize((value) => !value)}>
            {actualSize ? "Fit width" : "Zoom in"}
          </Button>
        </div>
      )}
      <ErrorNotice error={error} />
      {!ready && !error && <p role="status">Loading PDF preview…</p>}
      <div ref={scroll} className="attachment-pdf-scroll" aria-busy={!ready && !error}>
        <canvas ref={visible} role="img" aria-label={`Page ${page} of ${filename}`} hidden={!ready || !!error} data-rendered-page={ready ? page : undefined} />
        {ready && text && <div className="sr-only">{text}</div>}
      </div>
    </section>
  );
}
