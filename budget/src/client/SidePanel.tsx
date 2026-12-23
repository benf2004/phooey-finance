import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { bindPanel } from "../../../invoicer/src/suite/panel";

export function SidePanel({
  title,
  onClose,
  children,
  className = "",
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  const id = useId();
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => bindPanel(dialog.current!, () => close.current()), []);
  return (
    <dialog
      ref={dialog}
      className={"suite-panel budget-panel " + className}
      aria-labelledby={id}
    >
      <div className="heading">
        <h2 id={id}>{title}</h2>
        <button type="button" aria-label="Close details" onClick={onClose}>
          <X aria-hidden />
        </button>
      </div>
      {children}
    </dialog>
  );
}
