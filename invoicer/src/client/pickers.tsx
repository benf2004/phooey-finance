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
    const node = list.current?.children[index];
    node?.scrollIntoView({ block: "nearest" });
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
        <div className="picker-menu">
          <div className="picker-search">
            <Search size={16} aria-hidden="true" />
            <input
              autoFocus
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
