import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";
import { bindPanel } from "../../invoicer/src/suite/panel";

// Page navigation, inline filters and row switches use the same draft guard.
const leaveEvent = "finance-before-leave";
export function canLeaveTransaction() {
  return window.dispatchEvent(new Event(leaveEvent, { cancelable: true }));
}

export function useTransactionGuard(changed: boolean, locked: boolean) {
  useLayoutEffect(() => {
    if (!changed && !locked) return;
    function leave(event: Event) {
      if (locked || !window.confirm("Discard unsaved transaction changes?"))
        event.preventDefault();
    }
    function unloading(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener(leaveEvent, leave);
    window.addEventListener("beforeunload", unloading);
    return () => {
      window.removeEventListener(leaveEvent, leave);
      window.removeEventListener("beforeunload", unloading);
    };
  }, [changed, locked]);
}

export function FinancePanel({
  title,
  className = "",
  onClose,
  children,
  back,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
  back?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useRef(onClose);
  useLayoutEffect(() => {
    dismiss.current = onClose;
  });
  useLayoutEffect(() => bindPanel(ref.current!, () => dismiss.current()), []);
  return (
    <dialog
      className={"suite-panel finance-panel " + className}
      ref={ref}
      aria-label={title}
    >
      <header className="detail-title">
        {back ? (
          <button type="button" className="text-link" onClick={onClose}>
            <ChevronLeft size={17} />
            {back}
          </button>
        ) : (
          <h2>{title}</h2>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
