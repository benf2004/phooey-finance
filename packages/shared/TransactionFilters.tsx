import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CalendarDays,
  Check,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import "./transaction-filters.css";

type Criterion = [
  label: string,
  value: string | null | undefined,
  clear: () => void,
];
export function criteria(...entries: Criterion[]) {
  return entries.filter(([, value]) => !!value);
}

// The selected ID can outlive its account or category catalog entry (for
// example, in a saved view). The query remains active until explicitly cleared.
export function recordFilterLabel(
  id: string | null | undefined,
  name: string | undefined,
  kind: "account" | "category",
) {
  return id ? name || "Unavailable " + kind : "";
}

export function dayRange(from?: string | null, to?: string | null) {
  if (!from && !to) return "";
  const day = (iso: string) =>
    new Date(iso + "T12:00:00").toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  if (from && to) return day(from) + " – " + day(to);
  return from ? "From " + day(from) : "Through " + day(to!);
}

const sections = [
  ["Details", SlidersHorizontal],
  ["Date & amount", CalendarDays],
  ["Advanced", Settings2],
] as const;

export function TransactionFilters({
  open,
  setOpen,
  active,
  reset,
  save,
  groups,
  dates = false,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  active: Criterion[];
  reset: () => void;
  save?: ReactNode;
  groups: [ReactNode, ReactNode, ReactNode];
  dates?: boolean;
}) {
  const [tab, select] = useState(dates ? 1 : 0);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const trigger = () =>
    document.querySelector<HTMLButtonElement>(
      "[aria-controls='transaction-filters']",
    );
  const dismiss = () => {
    setOpen(false);
    trigger()?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const el = panel.current;
    const button = trigger();
    if (!el || !button || !open) return;
    const place = () => {
      const r = button.getBoundingClientRect();
      const right = button.parentElement!.getBoundingClientRect().right;
      const edge = Math.min(innerWidth - 16, right) - el.offsetWidth;
      // Keep the far edge flush with the ledger if the card still meets the trigger.
      const x = edge < r.right ? edge : r.left;
      el.style.setProperty("--filter-x", Math.max(16, x) + "px");
      el.style.setProperty(
        "--filter-y",
        Math.max(12, Math.min(innerHeight - 310, r.bottom + 8)) + "px",
      );
    };
    const outside = (event: Event) => {
      if (getComputedStyle(el).position !== "fixed") return;
      const node = event.target;
      if (
        node instanceof Element &&
        // WebKit focuses the containing main element during a button click.
        !(event.type === "focusin" && node.contains(el)) &&
        !button.contains(node) &&
        !el.contains(node) &&
        !node.closest(".picker-menu,.filter-summary")
      ) {
        // A pointerdown closes the panel before the browser moves focus.
        // Commit any pending blur-based edits while their controls are mounted.
        const focused = document.activeElement;
        if (
          event.type === "pointerdown" &&
          focused instanceof HTMLElement &&
          el.contains(focused)
        )
          focused.blur();
        setOpen(false);
      }
    };
    const observer = new ResizeObserver(place);
    observer.observe(button);
    place();
    if (button === document.activeElement)
      el.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({
        preventScroll: true,
      });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, setOpen]);
  function choose(index: number) {
    select(index);
    document.getElementById(id + index)?.focus();
  }
  return (
    <>
      {open && (
        <div
          className="filter-card floating"
          ref={panel}
          role="region"
          aria-label="Transaction filters"
          id="transaction-filters"
          onKeyDown={(e) => {
            if (
              e.key === "Escape" &&
              !e.defaultPrevented &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              e.stopPropagation();
              dismiss();
            }
          }}
        >
          <div
            className="filter-navigation"
            role="tablist"
            aria-label="Filter groups"
          >
            {sections.map(([name, Icon], index) => (
              <button
                key={name}
                type="button"
                role="tab"
                id={id + index}
                aria-selected={tab === index}
                aria-controls={id + "panel" + index}
                tabIndex={tab === index ? 0 : -1}
                onClick={() => select(index)}
                onKeyDown={(e) => {
                  const next = (
                    {
                      ArrowRight: (tab + 1) % 3,
                      ArrowLeft: (tab + 2) % 3,
                      Home: 0,
                      End: 2,
                    } as Record<string, number>
                  )[e.key];
                  if (next !== undefined) {
                    e.preventDefault();
                    choose(next);
                  }
                }}
              >
                <Icon size={16} aria-hidden />
                {name}
              </button>
            ))}
          </div>
          {groups.map((fields, index) => (
            <div
              key={index}
              className="filter-fields"
              role="tabpanel"
              aria-labelledby={id + index}
              id={id + "panel" + index}
              hidden={index !== tab}
            >
              {fields}
            </div>
          ))}
          <div className="filter-footer">
            <button type="button" onClick={reset} disabled={!active.length}>
              <RotateCcw size={15} aria-hidden />
              Reset all
            </button>
            {save}
            <button type="button" className="filter-done" onClick={dismiss}>
              <Check size={16} aria-hidden />
              Done
            </button>
          </div>
        </div>
      )}
      {!!active.length && (
        <div
          className="filter-summary"
          role="group"
          aria-label="Active filters"
        >
          {active.map(([name, value, remove]) => (
            <button
              type="button"
              key={name}
              title={"Remove " + name}
              aria-label={"Remove " + name + ": " + value}
              onClick={(e) => {
                const next =
                  e.currentTarget.nextElementSibling ??
                  e.currentTarget.previousElementSibling;
                remove();
                (active.length > 1 && next instanceof HTMLButtonElement
                  ? next
                  : trigger()
                )?.focus({ preventScroll: true });
              }}
            >
              <span>{value}</span>
              <X size={14} aria-hidden />
            </button>
          ))}
          {!open && (
            <button
              type="button"
              className="filter-reset"
              onClick={() => {
                reset();
                trigger()?.focus();
              }}
            >
              Reset all
            </button>
          )}
        </div>
      )}
    </>
  );
}
