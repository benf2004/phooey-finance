import { useId, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import type { Category } from "../model";
import type { BudgetRow } from "../named";
import { descendants } from "../planning";
import { CategoryIcon } from "./CategoryIcon";
import { money } from "./format";
import type { Selection } from "./limit-draft";
import { categoryChoices } from "./PlanFields";
import { matchingOptions } from "./picker-options";

type Props = {
  day: string;
  currency: string;
  catalog: Category[];
  taken: ReadonlyMap<string, string>;
  picked: string[];
  onPick: (ids: string[]) => void;
  onCreate: (name: string) => void;
  selection: Selection;
  inputs: ReadonlyMap<string, string>;
  onInput: (id: string, value: string) => void;
  preview?: BudgetRow[];
  editing?: string;
  balance: boolean;
};

export function LimitPicker({
  day,
  currency,
  catalog,
  taken,
  picked,
  onPick,
  onCreate,
  selection,
  inputs,
  onInput,
  preview,
  editing,
  balance,
}: Props) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const { selected, within, defaults, byId, existing } = selection;
  // Reuse the branch conflict checks for envelopes and shared limits only.
  // Individual limits can coexist with a cap on any of their descendants.
  const options = useMemo(() => {
    const choices = categoryChoices(catalog, [], taken, day);
    if (!editing) return choices;
    const branch = new Set(descendants(catalog, editing, day));
    return choices.filter((o) => branch.has(o.value));
  }, [catalog, taken, editing, day]);
  const query = search.trim();
  const canCreate =
    !editing &&
    query &&
    query.length <= 100 &&
    !catalog.some(
      (c) => c.name.toLocaleLowerCase() === query.toLocaleLowerCase(),
    );
  function create() {
    if (!canCreate) return;
    onCreate(query);
    setSearch("");
    setSelectedOnly(true);
  }
  const shown = matchingOptions(options, query).filter(
    (o) => !selectedOnly || !selected.size || selected.has(o.value),
  );
  const amounts = new Map<string, { carry: number; remaining: number }>();
  for (const row of preview ?? []) {
    amounts.set(row.categories[0], row);
    for (const child of row.limits ?? []) amounts.set(child.categoryId, child);
  }
  function locked(key: string) {
    return (
      editing === key ||
      (selected.has(key) &&
        (!picked.includes(key) ||
          (!editing &&
            picked.includes(within.get(key) ?? "") &&
            defaults.has(key))))
    );
  }
  function toggle(key: string) {
    if (locked(key)) return;
    const next = selected.has(key)
      ? picked.filter((k) => k !== key)
      : [...picked, key];
    if (!next.length) setSelectedOnly(false);
    onPick(next);
  }
  return (
    <div className="pf-select">
      <div className="pf-label">
        <label htmlFor={id}>Categories</label>
        {selected.size ? (
          <button
            type="button"
            className="quiet pf-filter"
            aria-pressed={selectedOnly}
            onClick={() => {
              setSearch("");
              setSelectedOnly(!selectedOnly);
            }}
          >
            {selectedOnly
              ? "Show all categories"
              : "Show selected (" + selected.size + ")"}
          </button>
        ) : (
          <small>Select one or more categories</small>
        )}
      </div>
      <div className="pf-search">
        <Search aria-hidden />
        <input
          id={id}
          data-focus
          type="search"
          autoComplete="off"
          maxLength={100}
          placeholder={
            editing ? "Search categories" : "Search or create a category"
          }
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setSelectedOnly(false);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const first = shown.find((o) => !o.owner && !locked(o.value));
            if (first) {
              toggle(first.value);
              setSearch("");
            } else if (!shown.length) create();
          }}
        />
        {canCreate && (
          <button
            type="button"
            className="quiet"
            onClick={create}
            aria-label={"Create category " + query}
          >
            <Plus aria-hidden />
            Create
          </button>
        )}
      </div>
      <div className="pf-limits" role="group" aria-label="Choose categories">
        <div className="pf-limit-row pf-limit-header">
          <span>Category</span>
          <span>
            {balance ? "Target" : "Limit"} ({currency})
          </span>
          <span className="pf-roll">Rollover</span>
          <span>Left</span>
        </div>
        {shown.map((o) => {
          const key = o.value;
          const checked = selected.has(key);
          const auto = locked(key);
          const parent = within.get(key);
          const amount = amounts.get(key);
          const detail = o.owner
            ? "In " + o.owner
            : parent
              ? (defaults.has(key) && !editing
                  ? "Existing limit in "
                  : "Within ") + byId.get(parent)?.name
              : !editing && existing.has(key)
                ? "Existing limit"
                : o.depth && (query || selectedOnly)
                  ? o.path?.slice(0, -o.label.length - 3)
                  : "";
          const subcategories = selection.unselected.get(key) ?? [];
          return (
            <div
              className="pf-limit-row"
              key={key}
              data-selected={checked}
              data-depth={o.depth}
            >
              <div className="pf-category">
                <label className="check" data-muted={!!o.owner} title={o.path}>
                  <input
                    type="checkbox"
                    aria-label={o.path}
                    checked={checked}
                    disabled={!!o.owner || auto}
                    onChange={() => toggle(key)}
                  />
                  <CategoryIcon
                    category={o.category}
                    categories={catalog}
                    day={day}
                  />
                  <span>
                    {o.label}
                    {detail && <small>{detail}</small>}
                  </span>
                </label>
                {!!subcategories.length && (
                  <button
                    type="button"
                    className="quiet"
                    aria-label={"Select all subcategories of " + o.label}
                    onClick={() => {
                      onPick([...picked, ...subcategories]);
                      setSearch("");
                      setSelectedOnly(true);
                    }}
                  >
                    Select all subcategories
                  </button>
                )}
              </div>
              {checked ? (
                <input
                  inputMode="decimal"
                  aria-label={o.label + " limit"}
                  placeholder="0"
                  required
                  value={inputs.get(key) ?? defaults.get(key) ?? ""}
                  onChange={(e) => onInput(key, e.target.value)}
                />
              ) : (
                <span className="muted">—</span>
              )}
              <span className="pf-roll">
                {amount?.carry ? money(amount.carry, currency) : "—"}
              </span>
              <span
                className={
                  (amount?.remaining ?? 0) < 0 ? "negative" : "pf-left"
                }
              >
                {money(amount?.remaining ?? null, currency)}
                {!!amount?.carry && (
                  <small>Rollover {money(amount.carry, currency)}</small>
                )}
              </span>
            </div>
          );
        })}
        {!shown.length && (
          <small className="pf-empty">
            {query
              ? "No matching categories."
              : "Type a category name to get started."}
          </small>
        )}
      </div>
      {balance && within.size > 0 && (
        <small>
          Enter a target balance for each parent and a spending limit per period
          for its subcategories.
        </small>
      )}
      {selection.groups.some((g) => g.absorb.length) && (
        <small>
          Existing limits move under their parent this period. Their rollover
          counts once in the total.
        </small>
      )}
    </div>
  );
}
