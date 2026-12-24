import { useId, useMemo, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import type { Account, Category } from "../model";
import { parentAt } from "../planning";
import { active } from "./format";
import { categoryOptions, matchingOptions } from "./picker-options";
import { CategoryIcon } from "./CategoryIcon";
import { AccountIcon } from "./LedgerIcons";
import { useBudget } from "./workspace";
import "./plan.css";

// Picking a parent replaces its selected descendants. A parent with even
// one branch already assigned to another destination cannot be picked.
export function categoryChoices(
  catalog: Category[],
  selected: string[],
  taken: ReadonlyMap<string, string>,
  day: string,
) {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const parents = new Map<string, string[]>();
  const blocked = new Map(taken);
  for (const c of catalog) {
    const ids: string[] = [];
    let id = parentAt(c, day);
    while (id && ids.length < 3) {
      ids.push(id);
      const parent = byId.get(id);
      if (!parent) break;
      id = parentAt(parent, day);
    }
    parents.set(c.id, ids);
    const owner = taken.get(c.id);
    if (owner)
      for (const pid of ids) if (!blocked.has(pid)) blocked.set(pid, owner);
  }
  const picked = new Set(selected);
  return categoryOptions(
    catalog,
    catalog.filter((c) => !c.archived || picked.has(c.id)),
    day,
  ).map((o) => {
    const branch = parents.get(o.value) ?? [];
    const inherited = branch.find((id) => picked.has(id));
    const owner =
      taken.get(o.value) ??
      branch.map((id) => taken.get(id)).find(Boolean) ??
      blocked.get(o.value);
    const checked = picked.has(o.value);
    return {
      ...o,
      checked,
      inherited,
      owner,
      detail: owner
        ? "In " + owner
        : inherited
          ? "Included in " + byId.get(inherited)?.name
          : "",
      next: () =>
        checked
          ? selected.filter((id) => id !== o.value)
          : [
              ...selected.filter((id) => !parents.get(id)?.includes(o.value)),
              o.value,
            ],
    };
  });
}
export type PlanPickerProps = {
  value: string[];
  onChange: (ids: string[]) => void;
  day: string;
  taken: ReadonlyMap<string, string>;
  categories?: Category[];
  onCreate?: (name: string) => void;
};
export function PlanCategoryPicker({
  value,
  onChange,
  day,
  taken,
  categories,
  onCreate,
}: PlanPickerProps) {
  const { data } = useBudget();
  // Between the save response and closing the form a draft category can
  // also be present in the updated household snapshot.
  const catalog = useMemo(
    () =>
      categories
        ? [...new Map(categories.map((c) => [c.id, c])).values()]
        : data.categories,
    [categories, data.categories],
  );
  const [q, setQ] = useState("");
  const id = useId();
  const options = useMemo(
    () => categoryChoices(catalog, value, taken, day),
    [catalog, value, taken, day],
  );
  const shown = matchingOptions(options, q);
  const selected = options.filter((o) => o.checked);
  const query = q.trim();
  const canCreate =
    onCreate &&
    query.length > 0 &&
    !catalog.some(
      (c) => c.name.toLocaleLowerCase() === query.toLocaleLowerCase(),
    );
  function create() {
    if (canCreate) {
      onCreate!(query);
      setQ("");
    }
  }
  return (
    <div className="pf-select">
      <div className="pf-label">
        <label htmlFor={id}>Categories</label>
        {value.length ? (
          <div className="pf-picks">
            {selected.map((o) => (
              <button
                type="button"
                key={o.value}
                onClick={() => onChange(o.next())}
                aria-label={"Remove " + o.label}
              >
                <span>{o.label}</span>
                <X aria-hidden />
              </button>
            ))}
          </div>
        ) : (
          <small>0 selected</small>
        )}
      </div>
      <div className="pf-search">
        <Search aria-hidden />
        <input
          id={id}
          type="search"
          maxLength={100}
          autoComplete="off"
          placeholder={
            onCreate ? "Search or create a category" : "Search categories"
          }
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const first = shown.find((o) => !o.inherited && !o.owner);
            if (first) {
              onChange(first.next());
              setQ("");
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
      <div role="group" aria-label="Choose categories" className="pf-list">
        {shown.map((o) => (
          <label
            key={o.value}
            className="check"
            data-muted={!!o.owner || !!o.inherited}
            title={o.path}
            data-selected={o.checked}
          >
            <input
              type="checkbox"
              aria-label={o.path}
              checked={o.checked || !!o.inherited}
              disabled={!o.checked && (!!o.owner || !!o.inherited)}
              onChange={() => onChange(o.next())}
            />
            <CategoryIcon
              category={o.category}
              categories={catalog}
              day={day}
            />
            <span>
              {o.label}
              {(o.detail || !!o.depth) && (
                <small>
                  {o.detail || o.path?.slice(0, -o.label.length - 3)}
                </small>
              )}
            </span>
          </label>
        ))}
        {!shown.length && (
          <small className="pf-empty">
            {query
              ? "No matching categories."
              : "Type a category name to get started."}
          </small>
        )}
      </div>
    </div>
  );
}

export function PlanAccountList({
  accounts,
  selected,
  onChange,
}: {
  accounts: Account[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const options = matchingOptions(
    active(accounts).map((a) => ({
      account: a,
      value: a.id,
      label: a.name,
      keywords: a.kind,
    })),
    search,
  );
  return (
    <div className="pf-select">
      <div className="pf-label">
        <span id={id}>Included accounts</span>
        <small>{selected.length} selected</small>
      </div>
      {accounts.length > 6 && (
        <input
          aria-label="Search accounts"
          type="search"
          value={search}
          placeholder="Search accounts"
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
        />
      )}
      <div role="group" aria-labelledby={id} className="pf-list">
        {options.map(({ account: a }) => (
          <label
            key={a.id}
            className="check"
            data-selected={selected.includes(a.id)}
          >
            <input
              type="checkbox"
              checked={selected.includes(a.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...selected, a.id]
                    : selected.filter((i) => i !== a.id),
                )
              }
            />
            <AccountIcon account={a} />
            <span>{a.name}</span>
          </label>
        ))}
        {!options.length && (
          <small className="pf-empty">No matching accounts.</small>
        )}
      </div>
    </div>
  );
}
