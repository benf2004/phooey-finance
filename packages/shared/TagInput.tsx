import { useId, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import "./tag-input.css";

export function TagPills({
  value,
  compact = false,
}: {
  value: string[];
  compact?: boolean;
}) {
  if (!value.length) return null;
  return (
    <span
      className={"tag-pills" + (compact ? " compact" : "")}
      title={value.join(", ")}
    >
      {(compact ? value.slice(0, 1) : value).map((tag) => (
        <span key={tag} className="tag-pill">
          {tag}
        </span>
      ))}
      {compact && value.length > 1 && (
        <span className="tag-count" aria-label={value.slice(1).join(", ")}>
          +{value.length - 1}
        </span>
      )}
    </span>
  );
}

type Props = {
  label: string;
  inputLabel?: string;
  groupLabel?: string;
  hint?: string;
  value: string[];
  onChange: (tags: string[]) => void;
  suggestions: string[];
  maxTags?: number;
  maxLength?: number;
  autoFocus?: boolean;
  initialQuery?: string;
};
const keyOf = (name: string) => name.trim().toLowerCase();
export function TagInput({
  label,
  inputLabel,
  groupLabel,
  hint,
  value,
  onChange,
  suggestions,
  maxTags = 20,
  maxLength = 50,
  autoFocus,
  initialQuery = "",
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const [draft, setDraft] = useState(initialQuery);
  const [show, setShow] = useState(false);
  const [index, setIndex] = useState(-1);
  const [notice, setNotice] = useState("");
  const full = value.length >= maxTags;
  const selected = new Set(value.map(keyOf));
  const known = new Map(suggestions.map((t) => [keyOf(t), t]));
  const query = draft.trim();
  const choices = Array.from(known)
    .filter(([key]) => !selected.has(key) && key.includes(keyOf(query)))
    .map(([, tag]) => tag);
  const create =
    query &&
    !known.has(keyOf(query)) &&
    !selected.has(keyOf(query)) &&
    query.length <= maxLength;
  if (create) choices.push(query);
  const open = show && !full && choices.length > 0;
  const active = open && index >= 0 && index < choices.length ? index : -1;
  useLayoutEffect(() => {
    if (active >= 0)
      menu.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);
  function hide() {
    setShow(false);
    setIndex(-1);
  }
  function commit(text: string) {
    hide();
    const names = (known.has(keyOf(text)) ? [text] : text.split(/[,\r\n]/))
      .map((t) => t.trim())
      .filter(Boolean);
    const next = [...value];
    const pending: string[] = [];
    const seen = new Set(selected);
    for (const name of names) {
      const key = keyOf(name);
      if (seen.has(key)) continue;
      seen.add(key);
      if (next.length >= maxTags || name.length > maxLength) pending.push(name);
      else next.push(known.get(key) ?? name);
    }
    if (next.length !== value.length) onChange(next);
    setDraft(pending.join(", "));
    const error = pending.length
      ? next.length >= maxTags
        ? "Up to " + maxTags + " tags."
        : "Use up to " + maxLength + " characters per tag."
      : "";
    input.current?.setCustomValidity(error);
    setNotice(
      error ||
        (names.length && next.length === value.length
          ? "Tag already added."
          : ""),
    );
  }
  function remove(tag: string) {
    hide();
    input.current?.setCustomValidity("");
    setNotice("");
    onChange(value.filter((t) => t !== tag));
    input.current?.focus();
  }
  return (
    <div
      className="pill-field"
      role={groupLabel ? "group" : undefined}
      aria-label={groupLabel}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          if (query) commit(query);
          else hide();
        }
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div
        className="pill-control"
        onClick={(e) => {
          if (e.target === e.currentTarget) input.current?.focus();
        }}
      >
        {value.map((tag) => (
          <span className="tag-pill" key={tag}>
            <span className="tag-name">{tag}</span>
            <button
              type="button"
              className="tag-remove"
              aria-label={"Remove tag " + tag}
              onPointerDown={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") e.stopPropagation();
              }}
              onClick={() => remove(tag)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={id}
          role="combobox"
          autoComplete="off"
          autoFocus={autoFocus}
          aria-label={inputLabel}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? id + "-options" : undefined}
          aria-activedescendant={active >= 0 ? id + "-" + active : undefined}
          aria-describedby={hint ? id + "-hint" : undefined}
          placeholder={
            full
              ? "Tag limit reached"
              : value.length
                ? "Add tag…"
                : "Type a tag and press Enter"
          }
          value={draft}
          readOnly={full && !draft}
          enterKeyHint="enter"
          maxLength={maxLength}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!draft && /[,\n\r]/.test(text)) {
              e.preventDefault();
              commit(text);
            }
          }}
          onChange={(e) => {
            const text = e.currentTarget.value;
            e.currentTarget.setCustomValidity("");
            setNotice("");
            if (
              !(e.nativeEvent as InputEvent).isComposing &&
              /[,\n]$/.test(text)
            ) {
              commit(text);
              return;
            }
            setDraft(text);
            setShow(!!text.trim());
            setIndex(-1);
          }}
          onClick={() => {
            setShow(true);
            setIndex(-1);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              e.stopPropagation();
              return;
            }
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              e.stopPropagation();
              commit(active >= 0 ? choices[active] : query);
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              e.stopPropagation();
              setShow(true);
              const last = choices.length - 1;
              setIndex(
                e.key === "ArrowDown"
                  ? Math.min(last, active + 1)
                  : active < 0
                    ? last
                    : Math.max(0, active - 1),
              );
            } else if (e.key === "Escape" && (open || draft)) {
              e.preventDefault();
              e.stopPropagation();
              if (!open) {
                setDraft("");
                e.currentTarget.setCustomValidity("");
              }
              setNotice("");
              hide();
            } else if (
              e.key === "Backspace" &&
              !draft &&
              value.length &&
              !e.repeat
            ) {
              e.preventDefault();
              e.stopPropagation();
              remove(value[value.length - 1]);
            } else if (e.key === "Tab") {
              // A parent spreadsheet may save and close before blur fires.
              if (query) commit(query);
              else hide();
            }
          }}
        />
      </div>
      {open && (
        <ul
          ref={menu}
          className="pill-options"
          role="listbox"
          id={id + "-options"}
          aria-label="Tag suggestions"
        >
          {choices.map((tag, i) => (
            <li
              key={tag}
              id={id + "-" + i}
              role="option"
              aria-selected={active === i}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                commit(tag);
                input.current?.focus();
              }}
            >
              {create && i === choices.length - 1
                ? "Create “" + tag + "”"
                : tag}
            </li>
          ))}
        </ul>
      )}
      {notice && <small role="status">{notice}</small>}
      {hint && <small id={id + "-hint"}>{hint}</small>}
    </div>
  );
}
