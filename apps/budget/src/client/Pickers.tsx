import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Plus,
  Search,
  Shapes,
  Store,
  Wallet,
  Coins,
  Globe,
  ReceiptText,
} from "lucide-react";
import type { Category, Account, Payee } from "../model";
import { active } from "./format";
import { useBudget } from "./workspace";
import { CategoryIcon } from "./CategoryIcon";
import { AccountIcon, PayeeIcon } from "./LedgerIcons";
import {
  categoryOptions,
  matchingOptions,
  payeeNames,
  payeeOptions,
  type PickOption,
} from "./picker-options";
import "./pickers.css";

type Field = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  empty?: string;
  "data-focus"?: boolean;
  autoFocus?: boolean;
  onBlur?: () => void;
  onChoose?: (value: string) => void;
  initialQuery?: string;
};
type Create = { onCreate?: (query: string) => void };
type Option = PickOption & {
  icon?: ReactNode;
  payee?: Payee;
  create?: boolean;
};
function optionIcon(
  o: Option,
  kind: PickerProps["kind"],
  fallback?: ReactNode,
) {
  if (o.icon) return o.icon;
  if (kind === "payee")
    return (
      <PayeeIcon
        data={{ payees: o.payee ? [o.payee] : undefined }}
        name={o.label}
        payeeId={o.payee?.id} lookup={!o.create}
      />
    );
  return fallback;
}
type PickerProps = Field &
  Create & {
    options: Option[];
    kind:
      "category" | "account" | "payee" | "currency" | "time zone" | "record";
    fallback: ReactNode;
    freeText?: boolean;
    maxLength?: number;
    known?: Set<string>;
  };

// Render inside the active native dialog's top layer, outside its scrolling form.
function positionMenu(input: HTMLInputElement, menu: HTMLDivElement) {
  const rect = input.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? window.innerHeight);
  const left = viewport?.offsetLeft ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const above = rect.top - top - 12,
    below = bottom - rect.bottom - 12;
  // Leave the following field uncovered while someone types a free-form payee.
  const flip = above > below && (below < 320 || input.dataset.kind === "payee");
  const w = Math.min(
    width - 16,
    Math.max(input.dataset.kind === "record" ? 408 : 264, rect.width),
  );
  menu.style.width = w + "px";
  menu.style.left =
    Math.max(left + 8, Math.min(rect.left, left + width - w - 8)) + "px";
  menu.style.maxHeight =
    Math.max(0, Math.min(320, flip ? above : below)) + "px";
  menu.style.top = (flip ? rect.top - 4 : rect.bottom + 4) + "px";
  menu.style.transform = flip ? "translateY(-100%)" : "";
}

const pageSize = 60;

function Picker({
  label,
  value,
  onChange,
  options,
  empty,
  kind,
  fallback,
  disabled,
  required,
  freeText,
  onCreate,
  maxLength,
  known,
  autoFocus,
  onBlur,
  onChoose,
  initialQuery,
  "data-focus": focus,
}: PickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, show] = useState(false);
  const [search, filter] = useState<string | null>(initialQuery ?? null);
  const [cursor, point] = useState(-1);
  const [limit, more] = useState(pageSize);
  const chosen = options.find((o) => o.value === value);
  const text = freeText
    ? value
    : chosen?.subtitle && kind === "record"
      ? [chosen.label, chosen.subtitle.split(" · ")[0], chosen.detail].join(
          " · ",
        )
      : (chosen?.path ?? chosen?.label ?? "");
  const query = (search ?? "").trim();
  const matches = useMemo(
    () => (open ? matchingOptions(options, query) : []),
    [open, options, query],
  );
  const rows: Option[] = matches.slice(0, limit);
  if (!query && !required && empty && !freeText)
    rows.unshift({ value: "", label: empty, icon: fallback });
  const newName =
    query ||
    (freeText && !known?.has(value.trim().toLowerCase()) ? value.trim() : "");
  const canCreate =
    onCreate && newName.length <= 100 && !known?.has(newName.toLowerCase());
  if (canCreate)
    rows.push({
      create: true,
      value: newName,
      label: newName ? "Create " + kind + " “" + newName + "”" : "New " + kind,
    });
  const current = cursor < rows.length ? cursor : -1;
  const icon = chosen ? optionIcon(chosen, kind, fallback) : fallback;
  const hint =
    empty ?? (freeText ? "Search or type a payee" : "Choose " + kind);
  const target =
    open && input.current && (input.current.closest("dialog") ?? document.body);
  function dismiss() {
    show(false);
    filter(null);
    point(-1);
    more(pageSize);
  }
  function choose(option: Option) {
    dismiss();
    if (option.create) onCreate?.(option.value);
    else {
      onChange(option.value);
      onChoose?.(option.value);
    }
  }
  useLayoutEffect(() => {
    const node = input.current,
      popup = menu.current;
    if (!open || !node || !popup) return;
    const place = () => positionMenu(node, popup);
    place();
    const viewport = window.visualViewport;
    const handleScroll = (e: Event) => {
      if (e.target instanceof Node && !popup.contains(e.target)) place();
    };
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    const observer = new ResizeObserver(place);
    observer.observe(node);
    const dialog = node.closest("dialog");
    if (dialog) observer.observe(dialog);
    return () => {
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      observer.disconnect();
    };
  }, [open]);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const option = box.children[current] as HTMLElement | undefined;
    if (!option) return;
    const y = option.offsetTop;
    if (y < box.scrollTop) box.scrollTop = y;
    else if (y + option.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = y + option.offsetHeight - box.clientHeight;
  }, [current, open]);
  return (
    <span className="picker">
      <span className="picker-icon" aria-hidden="true">
        {open && search !== null ? <Search /> : icon}
      </span>
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? id : undefined}
        aria-activedescendant={
          open && current >= 0 ? id + "-" + current : undefined
        }
        data-kind={kind}
        data-focus={focus}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        maxLength={maxLength}
        required={required}
        title={text || hint}
        placeholder={
          open
            ? "Search " +
              (kind === "category"
                ? "categories"
                : kind === "currency"
                  ? "currencies"
                  : kind + "s")
            : hint
        }
        value={freeText ? value : (search ?? text)}
        onFocus={(e) => {
          if (!focus || autoFocus) show(true);
          if (initialQuery === undefined) e.currentTarget.select();
        }}
        onClick={(e) => {
          if (!open || (!freeText && search === null)) e.currentTarget.select();
          show(true);
        }}
        onChange={(e) => {
          const term = e.target.value;
          filter(term);
          show(true);
          more(pageSize);
          point(-1);
          if (list.current) list.current.scrollTop = 0;
          if (freeText) onChange(term);
        }}
        onBlur={() => {
          dismiss();
          onBlur?.();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const key = e.key;
          if (key === "ArrowDown" || key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            show(true);
            if (!open) {
              point(0);
              return;
            }
            const next = current + (key === "ArrowDown" ? 1 : -1);
            if (next >= limit - 1 && limit < matches.length)
              more(limit + pageSize);
            point(next < 0 ? rows.length - 1 : next >= rows.length ? 0 : next);
          } else if (open && key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            dismiss();
          } else if (open && key === "Enter") {
            const option =
              rows[current] ?? (!freeText && query ? rows[0] : undefined);
            if (!freeText || option || !onChoose) {
              e.preventDefault();
              e.stopPropagation();
              if (option) choose(option);
              else if (freeText || !query) dismiss();
            } else dismiss();
          }
        }}
      />
      <ChevronDown className="picker-caret" aria-hidden="true" />
      {target &&
        createPortal(
          <div
            ref={menu}
            className="picker-menu"
            data-kind={kind}
            id={id}
            role="listbox"
            aria-label={label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div
              role="presentation"
              className="picker-list"
              ref={list}
              onScroll={(e) => {
                const box = e.currentTarget;
                if (
                  matches.length > limit &&
                  box.scrollHeight - box.scrollTop - box.clientHeight < 64
                )
                  more(limit + pageSize);
              }}
            >
              {rows.map((o, index) => {
                if (o.create) return null;
                const selected = o.value === value;
                const path =
                  o.path && o.path !== o.label && (query || !o.depth)
                    ? o.path.slice(0, -o.label.length - 3)
                    : "";
                return (
                  <div
                    key={o.value}
                    id={id + "-" + index}
                    role="option"
                    aria-label={
                      o.subtitle
                        ? [o.label, o.subtitle, o.detail].join(" · ")
                        : (o.path ?? o.label)
                    }
                    aria-description={o.detail}
                    aria-selected={selected}
                    className="picker-option"
                    data-active={index === current}
                    data-level={!query ? o.depth : 0}
                    onPointerMove={(e) => {
                      if (e.pointerType === "mouse") point(index);
                    }}
                    onClick={() => choose(o)}
                  >
                    {optionIcon(o, kind, fallback)}
                    <span className="picker-label">
                      {o.label}
                      {path && <small>{path}</small>}
                      {o.subtitle && <small>{o.subtitle}</small>}
                    </span>
                    {o.detail && (
                      <span className="picker-detail">{o.detail}</span>
                    )}
                    {selected && (
                      <Check className="picker-check" aria-hidden="true" />
                    )}
                  </div>
                );
              })}
              {!matches.length && (
                <div className="picker-message" role="status">
                  {query
                    ? "No matches"
                    : "No " +
                      (kind === "category" ? "categories" : kind + "s") +
                      " yet"}
                </div>
              )}
            </div>
            {canCreate && (
              <div
                role="option"
                aria-selected="false"
                id={id + "-" + (rows.length - 1)}
                className="picker-option picker-create"
                data-active={current === rows.length - 1}
                onPointerMove={(e) => {
                  if (e.pointerType === "mouse") point(rows.length - 1);
                }}
                onClick={() => choose(rows[rows.length - 1])}
              >
                <Plus aria-hidden="true" />
                <span>{rows[rows.length - 1].label}</span>
              </div>
            )}
          </div>,
          target,
        )}
    </span>
  );
}

export function CategoryPicker({
  categories,
  day,
  include,
  suggested,
  extra = [],
  hint,
  ...field
}: Field &
  Create & {
    categories?: Category[];
    day?: string;
    include?: string;
    suggested?: Category;
    extra?: PickOption[];
    hint?: (c: Category) => string;
  }) {
  const { data } = useBudget();
  const choices = categories ?? active(data.categories, include);
  const catalog = categories
    ? [
        ...new Map(
          [...data.categories, ...categories].map((c) => [c.id, c]),
        ).values(),
      ]
    : data.categories;
  const options = categoryOptions(catalog, choices, day).map(
    ({ category, ...o }) => ({
      ...o,
      detail: hint?.(category),
      icon: <CategoryIcon category={category} categories={catalog} day={day} />,
    }),
  );
  const known = new Set(catalog.map((c) => c.name.trim().toLowerCase()));
  return (
    <Picker
      {...field}
      known={known}
      kind="category"
      options={[...extra, ...options]}
      fallback={
        suggested ? (
          <CategoryIcon category={suggested} categories={catalog} day={day} />
        ) : (
          <Shapes />
        )
      }
    />
  );
}

export function AccountPicker({
  accounts,
  include,
  except,
  crossCurrency,
  ...field
}: Field & {
  accounts?: Account[];
  include?: string;
  except?: string;
  crossCurrency?: boolean;
}) {
  const { data } = useBudget();
  const currency = data.accounts.find((a) => a.id === except)?.currency;
  const options = (accounts ?? active(data.accounts, include))
    .filter(
      (a) =>
        !except ||
        (a.id !== except && (crossCurrency || a.currency === currency)),
    )
    .map((a) => ({
      value: a.id,
      label: a.name,
      detail: a.currency,
      keywords: a.kind,
      icon: <AccountIcon account={a} />,
    }));
  return (
    <Picker {...field} kind="account" options={options} fallback={<Wallet />} />
  );
}

export function PayeeSelect({ payees, ...field }: Field & { payees: Payee[] }) {
  const options = payees.map((p) => ({
    value: p.id,
    label: p.name,
    keywords: p.aliases.join(" "),
    payee: p,
  }));
  return (
    <Picker {...field} kind="payee" options={options} fallback={<Store />} />
  );
}

const noPayees: Payee[] = [];
export function PayeePicker({
  payees,
  ...field
}: Field & Create & { payees?: Payee[]; maxLength?: number }) {
  const { data } = useBudget();
  const records = payees ?? data.payees ?? noPayees;
  const known = useMemo(() => payeeNames(records), [records]);
  const options = useMemo(
    () =>
      payeeOptions(records, data.transactions).filter(
        (o) => !field.maxLength || o.label.length <= field.maxLength,
      ),
    [records, data.transactions, field.maxLength],
  );
  return (
    <Picker
      {...field}
      kind="payee"
      freeText
      options={options}
      known={known}
      fallback={
        field.value ? (
          <PayeeIcon lookup={false} data={{ payees: records }} name={field.value} />
        ) : (
          <Store />
        )
      }
    />
  );
}

export function RecordPicker(props: Field & { options: Option[] }) {
  return <Picker {...props} kind="record" fallback={<ReceiptText />} />;
}

const names = new Intl.DisplayNames(["en"], { type: "currency" });
const currencies = Intl.supportedValuesOf("currency").map((value) => ({
  value,
  label: value,
  subtitle: names.of(value),
}));
export function CurrencyPicker({
  choices,
  ...field
}: Field & { choices?: string[] }) {
  const options = choices
    ? currencies.filter((o) => choices.includes(o.value))
    : currencies;
  return (
    <Picker {...field} options={options} kind="currency" fallback={<Coins />} />
  );
}
export function ZonePicker(field: Field) {
  const options = [
    ...new Set([field.value, "UTC", ...Intl.supportedValuesOf("timeZone")]),
  ].map((value) => ({
    value,
    label: value,
    keywords: value.replaceAll("_", " "),
  }));
  return (
    <Picker
      {...field}
      options={options}
      kind="time zone"
      fallback={<Globe />}
    />
  );
}
