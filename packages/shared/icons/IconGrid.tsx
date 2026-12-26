import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { matchingIcons, type iconCatalog } from "./catalog";
import "./grid.css";

const cell = 44;

export function IconGrid({
  icons,
  value,
  onChange,
  renderIcon,
  onClose,
}: {
  icons: ReturnType<typeof iconCatalog>;
  value?: string;
  onChange: (id: string) => void;
  renderIcon: (id: string) => ReactNode;
  onClose?: () => void;
}) {
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(6);
  const [row, setRow] = useState(0);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const matches = useMemo(() => matchingIcons(icons, query), [icons, query]);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setColumns(Math.max(1, Math.floor(entry.contentRect.width / cell)));
    });
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);

  // Five visible rows plus two on either side for smooth scrolling.
  const start = Math.max(0, row - 2) * columns;
  const end = (row + 7) * columns;
  const current = active >= start && active < end ? matches[active] : undefined;

  function search(text: string) {
    setQuery(text);
    setActive(0);
    setRow(0);
    viewport.current!.scrollTop = 0;
  }

  return (
    <div className="icon-search">
      <input
        type="search"
        role="combobox"
        aria-label={onClose ? "Search Category icon" : "Search icons"}
        aria-controls={id}
        aria-expanded="true"
        aria-autocomplete="list"
        aria-activedescendant={current ? id + "-" + active : undefined}
        autoFocus={!!onClose}
        autoComplete="off"
        placeholder="Search icons"
        value={query}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const steps: Record<string, number> = {
            ArrowDown: columns,
            ArrowUp: -columns,
            ArrowLeft: -1,
            ArrowRight: 1,
          };
          if (e.key === "Escape" && (query || onClose)) {
            if (query) search("");
            else onClose?.();
          } else if (e.key === "Enter") {
            if (current) onChange(current.id);
          } else if (
            Object.hasOwn(steps, e.key) &&
            matches.length &&
            !e.shiftKey &&
            !e.metaKey &&
            !e.altKey
          ) {
            const index = Math.max(
              0,
              Math.min(matches.length - 1, active + steps[e.key]),
            );
            const top = Math.floor(index / columns) * cell;
            const list = viewport.current!;
            list.scrollTop = Math.max(
              top - list.clientHeight + cell,
              Math.min(list.scrollTop, top),
            );
            setActive(index);
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div className="icon-caption" role="status">
        {matches.length
          ? query.trim()
            ? matches.length === 1
              ? "1 match"
              : matches.length.toLocaleString() + " matches"
            : "Popular first"
          : "No icons found"}
        <span>{current?.label}</span>
      </div>
      <div
        ref={viewport}
        id={id}
        role="listbox"
        aria-label="Category icons"
        className="icon-viewport"
        onScroll={(e) => setRow(Math.floor(e.currentTarget.scrollTop / cell))}
      >
        <div
          className="icon-options"
          style={{
            gridTemplateColumns: "repeat(" + columns + ", 1fr)",
            gridAutoRows: cell,
            height: Math.ceil(matches.length / columns) * cell,
            paddingTop: (start / columns) * cell,
          }}
        >
          {matches.slice(start, end).map(({ id: key, label }, i) => (
            <button
              type="button"
              key={key}
              id={id + "-" + (start + i)}
              role="option"
              tabIndex={-1}
              title={label}
              aria-label={label + " icon"}
              aria-selected={key === value}
              aria-posinset={start + i + 1}
              aria-setsize={matches.length}
              data-active={start + i === active || undefined}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={(e) => {
                if (e.pointerType === "mouse") setActive(start + i);
              }}
              onClick={() => onChange(key)}
            >
              {renderIcon(key)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
