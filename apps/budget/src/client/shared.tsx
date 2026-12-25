import {
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import type { Schedule } from "../model";
import { describeError } from "./format";
import logo from "./assets/phooey.svg";

export function Brand({
  home = "#",
  onHome,
}: {
  home?: string;
  onHome?: () => void;
}) {
  return (
    <div className="brand">
      <a href="https://phooey.foo/" aria-label="Phooey home">
        <img src={logo} alt="phooey!" />
      </a>
      <a
        href={home}
        onClick={(event) => {
          if (!onHome) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          onHome();
        }}
      >
        budget
      </a>
    </div>
  );
}

type DialogProps = {
  title: string;
  children: ReactNode;
  close: () => void;
  onSave?: () => Promise<void | boolean>;
  action?: string;
  danger?: boolean;
  saveDisabled?: boolean;
  wide?: boolean;
  panel?: boolean;
  step?: string;
  secondaryActions?: ReactNode;
};
export function Dialog({
  title,
  children,
  close,
  onSave,
  action = "Save changes",
  danger,
  saveDisabled,
  wide,
  panel,
  step,
  secondaryActions,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // A step may change while submit still has the form disabled.
  const needsFocus = useRef(true);
  useLayoutEffect(() => {
    setError("");
    needsFocus.current = true;
  }, [step]);
  useLayoutEffect(() => {
    if (pending || !needsFocus.current) return;
    needsFocus.current = false;
    ref.current
      ?.querySelector<HTMLElement>("[data-focus]:not(:disabled)")
      ?.focus();
  }, [step, pending]);
  async function submit() {
    if (!onSave || pending || saveDisabled) return;
    setPending(true);
    setError("");
    try {
      if ((await onSave()) !== false) close();
      else setPending(false);
    } catch (e) {
      setError(describeError(e));
      setPending(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className={
        panel
          ? "dialog-edit edit-drawer"
          : wide
            ? "dialog-wide"
            : onSave && !danger
              ? "dialog-edit"
              : undefined
      }
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) close();
      }}
    >
      <form
        onInvalidCapture={(event) => {
          // Reveal nested optional fields before the browser focuses a validation error.
          for (
            let node = event.target as HTMLElement | null;
            node;
            node = node.parentElement
          ) {
            if (node instanceof HTMLDetailsElement) node.open = true;
            if (node === event.currentTarget) break;
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="heading">
          <h2 id={heading}>{title}</h2>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={pending}
            onClick={close}
          >
            <X />
          </button>
        </div>
        {/* A fieldset can let its anonymous content box overflow into the
            footer in a constrained flex layout. Scroll a regular box. */}
        <div className="dialog-body">
          <fieldset disabled={pending} className="stack">
            {children}
          </fieldset>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {onSave && (
          <div className="actions row">
            {secondaryActions && (
              <fieldset className="secondary-actions" disabled={pending}>
                {secondaryActions}
              </fieldset>
            )}
            <button type="button" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || saveDisabled}
              className={danger ? "danger" : "primary"}
            >
              {pending ? "Saving…" : action}
            </button>
          </div>
        )}
      </form>
    </dialog>
  );
}

type ScheduleProps = {
  value: Schedule;
  onChange: (s: Schedule) => void;
  min?: string;
  hideAnchor?: boolean;
  lockAnchor?: boolean;
};
export function ScheduleFields({
  value,
  onChange,
  min,
  hideAnchor,
  lockAnchor,
}: ScheduleProps) {
  return (
    <>
      {!hideAnchor && (
        <label>
          Start date
          <input
            type="date"
            required
            disabled={lockAnchor}
            min={min}
            value={value.anchor}
            onChange={(e) => onChange({ ...value, anchor: e.target.value })}
          />
        </label>
      )}
      <div className="pair">
        <label>
          Repeat every
          <input
            type="number"
            required
            min="1"
            max="366"
            value={value.interval || ""}
            disabled={value.unit === "twice-monthly"}
            onChange={(e) =>
              onChange({ ...value, interval: Number(e.target.value) })
            }
          />
        </label>
        <label>
          Frequency
          <select
            value={value.unit}
            onChange={(e) =>
              onChange({
                ...value,
                unit: e.target.value as Schedule["unit"],
                interval:
                  e.target.value === "twice-monthly" ? 1 : value.interval,
              })
            }
          >
            <option value="day">Day(s)</option>
            <option value="week">Week(s)</option>
            <option value="month">Month(s)</option>
            <option value="year">Year(s)</option>
            <option value="twice-monthly">Twice a month</option>
          </select>
        </label>
      </div>
    </>
  );
}
