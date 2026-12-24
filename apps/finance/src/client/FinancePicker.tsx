import { transactionCategories } from "../shared/transaction-tax";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  Coins,
  CreditCard,
  Landmark,
  PiggyBank,
  Receipt,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { useWorkspace } from "./context";
import { CategorySymbol } from "./CategorySymbol";
import { formatEnumLabel } from "./labels";
import type { Account } from "../shared/models";
import "./finance-picker.css";

export type Choice = {
  value: string;
  label: string;
  icon?: ReactNode;
  detail?: string;
  keywords?: string;
};
type PickerProps = {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  placeholder?: string;
  allowCustom?: boolean;
  className?: string;
};
export function FinancePicker({
  value,
  onChange,
  label,
  choices,
  disabled,
  placeholder,
  allowCustom,
  className = "",
}: PickerProps & { choices: Choice[] }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const selected = choices.find((item) => item.value === value);
  const term = query.toLowerCase().trim();
  const options = term
    ? choices.filter((item) =>
        [item.label, item.detail, item.keywords]
          .join(" ")
          .toLowerCase()
          .includes(term),
      )
    : [...choices];
  if (allowCustom && value && !term)
    options.push({ value: "", label: "Clear " + label.toLowerCase() });
  if (
    allowCustom &&
    term &&
    !options.some((item) => item.label.toLowerCase() === term)
  )
    options.push({ value: query.trim(), label: "Use “" + query.trim() + "”" });
  const active = Math.min(index, options.length - 1);
  function show() {
    setQuery("");
    setIndex(Math.max(0, selected ? choices.indexOf(selected) : 0));
    setOpen(true);
  }
  function close(restore = true) {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  function choose(choice: Choice) {
    close();
    if (choice.value !== value) onChange(choice.value);
  }
  // The top layer avoids clipping inside a scrolling table or nested dialog.
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const menu = popup.current!;
    menu.showPopover();
    function place() {
      const rect = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const width = Math.min(Math.max(rect.width, 266), innerWidth - 16);
      const above = rect.top - top - 12;
      const below = bottom - rect.bottom - 12;
      const up = below < 244 && above > below;
      Object.assign(menu.style, {
        left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + "px",
        width: width + "px",
        maxHeight: Math.max(120, Math.min(338, up ? above : below)) + "px",
        top: up ? "auto" : rect.bottom + 4 + "px",
        bottom: up ? innerHeight - rect.top + 4 + "px" : "auto",
      });
    }
    function outside(event: Event) {
      const target = event.target as Node;
      if (!button.contains(target) && !menu.contains(target)) setOpen(false);
    }
    place();
    menu.querySelector("input")?.focus({ preventScroll: true });
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      if (menu.matches(":popover-open")) menu.hidePopover();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open)
      document
        .getElementById(id + "-" + active)
        ?.scrollIntoView({ block: "nearest" });
  }, [active, open, query, id]);
  return (
    <div
      className={"finance-picker " + className}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="choice-trigger"
        ref={trigger}
        disabled={disabled}
        aria-label={label}
        title={selected?.label || value || placeholder}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        {selected?.icon}
        <span>{selected?.label || value || placeholder || "Choose"}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div
          popover="manual"
          className="choice-popup"
          ref={popup}
          onClick={(e) => e.preventDefault()}
          onInput={(e) => e.stopPropagation()}
        >
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-autocomplete="list"
            aria-label={"Search " + label}
            autoComplete="off"
            placeholder={"Search " + label.toLowerCase()}
            aria-activedescendant={active >= 0 ? id + "-" + active : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Tab") {
                close();
                return;
              }
              if (
                ![
                  "ArrowDown",
                  "ArrowUp",
                  "Enter",
                  "Escape",
                  "Home",
                  "End",
                ].includes(event.key)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Escape") close();
              else if (event.key === "Enter") {
                if (options[active]) choose(options[active]);
              } else if (options.length)
                setIndex(
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? options.length - 1
                      : (active +
                          (event.key === "ArrowUp" ? -1 : 1) +
                          options.length) %
                        options.length,
                );
            }}
          />
          <div id={id} role="listbox" aria-label={label}>
            {!options.length && <p role="status">No matches</p>}
            {options.map((item, i) => (
              <div
                key={item.value}
                role="option"
                id={id + "-" + i}
                aria-selected={item.value === value}
                data-active={i === active || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onPointerMove={(event) => {
                  if (event.pointerType === "mouse") setIndex(i);
                }}
                onClick={() => choose(item)}
              >
                {item.icon}
                <span>
                  {item.label}
                  {item.detail && <small>{item.detail}</small>}
                </span>
                {item.value === value && <Check size={16} aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const accountIcons = {
  checking: Landmark,
  savings: PiggyBank,
  cash: Coins,
  credit: CreditCard,
  investment: TrendingUp,
  loan: Receipt,
  other: Wallet,
};
export function AccountSymbol({ kind }: { kind: Account["kind"] }) {
  const Icon = accountIcons[kind] ?? Landmark;
  return (
    <span className="finance-symbol">
      <Icon size={17} aria-hidden="true" />
    </span>
  );
}
export function AccountPicker({
  empty = "Choose account",
  currency,
  ...props
}: PickerProps & { empty?: string; currency?: string }) {
  const { accounts } = useWorkspace();
  const choices: Choice[] = accounts
    .filter((a) => !currency || currency === a.currency)
    .map((a) => ({
      value: a.id,
      label: a.name + " · " + a.currency,
      detail: a.institution,
      icon: <AccountSymbol kind={a.kind} />,
    }));
  if (empty) choices.unshift({ value: "", label: empty });
  return <FinancePicker {...props} choices={choices} />;
}
export function CategoryPicker({
  empty = "Uncategorized",
  filter = false,
  includeTax = false,
  ...props
}: PickerProps & { empty?: string; filter?: boolean; includeTax?: boolean }) {
  const { categories } = useWorkspace();
  const choices: Choice[] = (
    includeTax ? transactionCategories(categories) : categories
  ).map((c) => ({
    value: c.id,
    label: c.name,
    detail: formatEnumLabel(c.type),
    icon: <CategorySymbol {...c} />,
  }));
  if (filter)
    choices.unshift({
      value: "uncategorized",
      label: "Uncategorized",
      icon: <CategorySymbol name="" />,
    });
  if (empty)
    choices.unshift({
      value: "",
      label: empty,
      icon: empty === "Uncategorized" ? <CategorySymbol name="" /> : undefined,
    });
  return <FinancePicker {...props} choices={choices} />;
}
