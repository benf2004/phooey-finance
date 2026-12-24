import { useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { currencies, type Preset } from "../shared/model";

interface Choice {
  id: string;
  label: string;
  detail?: string;
  color?: string;
}
interface PickerProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchLabel?: string;
}

function Swatch({ color }: { color?: string }) {
  return color ? (
    <span className="picker-swatch" style={{ backgroundColor: color }} />
  ) : null;
}

export function InvoicePicker({
  choices,
  label,
  value,
  onChange,
  placeholder = label,
  searchLabel,
}: PickerProps & { choices: Choice[] }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState(0);
  const selected = choices.find((item) => item.id === value);
  const query = search.trim().toLowerCase();
  const results = query
    ? choices.filter((item) =>
        (item.label + " " + (item.detail || "")).toLowerCase().includes(query),
      )
    : choices;
  function show() {
    setSearch("");
    setIndex(selected ? choices.indexOf(selected) : 0);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function choose(item: Choice) {
    onChange(item.id);
    close();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const popup = menu.current!;
    const options = list.current!;
    const viewport = window.visualViewport;

    function positionMenu() {
      const anchor = button.getBoundingClientRect();
      const dialog = button.closest("dialog")?.getBoundingClientRect();
      const app = button.closest(".invoice-app, #invoice-demo");
      const nav = app?.querySelector(".mobile-tabs")?.getBoundingClientRect();
      const toolbar = app
        ?.querySelector(".editor-bar, .settings-heading, .demo-tools")
        ?.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? innerHeight);
      const top = Math.max(
        viewportTop,
        dialog?.top ??
          (toolbar && toolbar.top < anchor.top ? toolbar.bottom : 0),
      );
      const bottom = Math.min(
        viewportBottom,
        dialog?.bottom ?? (nav?.height ? nav.top : viewportBottom),
      );
      const above = anchor.top - top;
      const below = bottom - anchor.bottom;
      // Reserve the search field, border and gap between the trigger and menu.
      const menuInsets = popup.offsetHeight - options.offsetHeight + 6;
      const maxListHeight = 240;
      const requiredSpace =
        menuInsets + Math.min(maxListHeight, options.scrollHeight);
      const openAbove = below < requiredSpace && above > below;
      const optionSpace = Math.floor((openAbove ? above : below) - menuInsets);
      popup.dataset.placement = openAbove ? "above" : "below";
      options.style.maxHeight =
        Math.max(44, Math.min(maxListHeight, optionSpace)) + "px";
    }

    positionMenu();
    searchInput.current?.focus({ preventScroll: true });
    viewport?.addEventListener("resize", positionMenu);
    viewport?.addEventListener("scroll", positionMenu);
    return () => {
      viewport?.removeEventListener("resize", positionMenu);
      viewport?.removeEventListener("scroll", positionMenu);
    };
  }, [open]);

  useLayoutEffect(() => {
    const container = list.current;
    const option = container?.children[index];
    if (!container || !option) return;
    const viewport = container.getBoundingClientRect();
    const bounds = option.getBoundingClientRect();
    if (bounds.top < viewport.top)
      container.scrollTop += bounds.top - viewport.top;
    if (bounds.bottom > viewport.bottom)
      container.scrollTop += bounds.bottom - viewport.bottom;
  }, [open, index, search]);

  return (
    <div
      className="invoice-picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="picker-trigger"
        aria-label={label}
        aria-describedby={id + "-value"}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        title={selected?.label || placeholder}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show();
          }
        }}
      >
        <Swatch color={selected?.color} />
        <span id={id + "-value"}>{selected?.label ?? placeholder}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="picker-menu" ref={menu}>
          <div className="picker-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchInput}
              role="combobox"
              autoComplete="off"
              aria-autocomplete="list"
              aria-label={searchLabel || "Search " + label.toLowerCase()}
              aria-controls={id}
              aria-expanded="true"
              aria-activedescendant={
                results[index] ? id + "-" + index : undefined
              }
              placeholder="Search…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (results[index]) choose(results[index]);
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (results.length)
                    setIndex(
                      (index +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        results.length) %
                        results.length,
                    );
                }
              }}
            />
          </div>
          <div
            ref={list}
            id={id}
            role="listbox"
            aria-label={label}
            className="picker-options"
          >
            {results.map((item, i) => (
              <div
                key={item.id}
                id={id + "-" + i}
                role="option"
                aria-selected={item.id === value}
                data-active={i === index}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(item)}
              >
                <Swatch color={item.color} />
                <span>
                  {item.label}
                  {item.detail && <small>{item.detail}</small>}
                </span>
                {item.id === value && <Check size={16} aria-hidden="true" />}
              </div>
            ))}
          </div>
          {!results.length && <p role="status">No matches</p>}
        </div>
      )}
    </div>
  );
}

const names = new Intl.DisplayNames(["en"], { type: "currency" });
const currencyChoices = currencies.map((code) => ({
  id: code,
  label: code,
  detail: names.of(code),
}));

export function CurrencyPicker(props: Omit<PickerProps, "label">) {
  return (
    <InvoicePicker {...props} label="Currency" choices={currencyChoices} />
  );
}

export function PresetPicker({
  presets,
  ...props
}: PickerProps & { presets: Preset[] }) {
  return (
    <InvoicePicker
      {...props}
      choices={[
        { id: "", label: props.placeholder || "Custom style" },
        ...presets.map((p) => ({
          id: p.id,
          label: p.name,
          color: p.branding.accentColor,
        })),
      ]}
    />
  );
}
