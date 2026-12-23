import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Plus,
  Undo2,
  X,
} from "lucide-react";
import type { Category } from "../model";
import { starterCategories } from "../initial";
import { parentAt } from "../planning";
import { budgetOwners } from "../named";
import { useBudget } from "./workspace";
import { categoryOptions, matchingOptions } from "./picker-options";
import { CategoryForm } from "./Targets";
import { CategoryAppearance } from "./CategoryAppearance";
import { CategoryIcon } from "./CategoryIcon";
import { calendarDate, describeError } from "./format";
import { Dialog } from "./shared";

type Editor = { kind: "add" | "rename" | "appearance"; row: Category };
function InlineCategory({
  editor,
  done,
}: {
  editor: Editor;
  done: () => void;
}) {
  const {
    data,
    save,
    result: {
      period: { start },
    },
  } = useBudget();
  const [draft, set] = useState(editor.row);
  const [pending, busy] = useState(false);
  const [error, fail] = useState("");
  const icon = editor.kind === "appearance";
  const label =
    editor.kind === "add" ? "Subcategory name" : "Rename " + editor.row.name;
  return (
    <form
      className={"org-inline" + (icon ? " org-appearance" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !pending) done();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (pending) return;
        busy(true);
        try {
          await save({
            kind: "category",
            effective: start,
            value: { ...draft, name: draft.name.trim() },
          });
          done();
        } catch (error) {
          fail(describeError(error));
          busy(false);
        }
      }}
    >
      {icon ? (
        <CategoryAppearance
          category={draft}
          categories={data.categories}
          day={start}
          resetLabel="Reset icon and color"
          expanded
          onChange={(patch) => set({ ...draft, ...patch })}
        />
      ) : (
        <input
          autoFocus
          aria-label={label}
          placeholder={label}
          value={draft.name}
          maxLength={100}
          required
          onChange={(e) => set({ ...draft, name: e.target.value })}
        />
      )}
      <button
        disabled={pending || !draft.name.trim()}
        aria-label="Save category"
        className="quiet"
      >
        <Check />
        {icon && "Save"}
      </button>
      <button
        type="button"
        aria-label="Cancel"
        disabled={pending}
        onClick={done}
      >
        <X />
        {icon && "Cancel"}
      </button>
      {error && (
        <span role="alert" className="error">
          {error}
        </span>
      )}
    </form>
  );
}

export function CategoryTree({
  query,
  branch,
  archived = false,
}: {
  query: string;
  branch?: string;
  archived?: boolean;
}) {
  const {
    data,
    edit,
    result: {
      period: { start },
    },
    open,
    close,
    save,
  } = useBudget();
  const owners = useMemo(() => budgetOwners(data, start), [data, start]);
  const catalog = useMemo(
    () =>
      categoryOptions(
        data.categories,
        data.categories.filter((c) => !!c.archived === archived),
        start,
      ),
    [data, start, archived],
  );
  const index = new Map(catalog.map((o) => [o.value, o]));
  const children = new Map<string, number>();
  for (const { category: c } of catalog) {
    const parent = parentAt(c, start);
    if (parent) children.set(parent, (children.get(parent) ?? 0) + 1);
  }
  const ancestors = (id: string) => {
    const path: string[] = [];
    let row = index.get(id);
    while (row) {
      const parent = parentAt(row.category, start);
      if (!parent || !index.has(parent)) break;
      path.unshift(parent);
      row = index.get(parent);
    }
    return path;
  };
  const [opened, expand] = useState<string[]>(() =>
    branch ? [...ancestors(branch), branch] : [],
  );
  const [menu, show] = useState<string>();
  const [editor, change] = useState<Editor>();
  const tree = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    change(undefined);
    show(undefined);
  }, [start]);
  useEffect(() => {
    if (!branch) return;
    const node = tree.current?.querySelector<HTMLElement>(
      '[data-highlight="true"]',
    );
    node?.scrollIntoView({ block: "center" });
    node?.querySelector("button")?.focus({ preventScroll: true });
  }, [branch]);
  const matching = query.trim()
    ? new Set(
        matchingOptions(catalog, query).flatMap((o) => [
          o.value,
          ...ancestors(o.value),
        ]),
      )
    : null;
  const shown = catalog.filter((o) =>
    matching
      ? matching.has(o.value)
      : ancestors(o.value).every((id) => opened.includes(id)),
  );
  function toggle(id: string) {
    const path = ancestors(id);
    expand(opened.includes(id) ? path : [...path, id]);
  }
  function begin(kind: Editor["kind"], c: Category) {
    trigger.current = document.activeElement as HTMLElement;
    show(undefined);
    if (kind === "add") expand([...ancestors(c.id), c.id]);
    change({
      kind,
      row:
        kind === "add"
          ? { id: crypto.randomUUID(), parentId: c.id, name: "" }
          : { ...c, parentId: parentAt(c, start) },
    });
  }
  function done() {
    change(undefined);
    requestAnimationFrame(() => {
      const target =
        editor?.kind === "rename"
          ? Array.from(
              tree.current?.querySelectorAll<HTMLButtonElement>(
                "[data-rename]",
              ) ?? [],
            ).find((b) => b.dataset.rename === editor.row.id)
          : trigger.current;
      target?.focus({ preventScroll: true });
    });
  }
  function restore(c: Category) {
    const parentId = parentAt(c, start);
    open(
      <Dialog
        title={"Restore " + c.name + "?"}
        close={close}
        action="Restore category"
        onSave={() =>
          save({
            kind: "category",
            effective: start,
            value: { ...c, parentId, archived: false },
          })
        }
      >
        <p>
          Make {c.name} available again for new transactions from{" "}
          {calendarDate(start, true)}. Existing purchases stay in place.
        </p>
        {parentId &&
          data.categories.find((a) => a.id === parentId)?.archived && (
            <p>Restore the parent category first.</p>
          )}
      </Dialog>,
    );
  }
  if (!data.categories.length) {
    const items = starterCategories();
    return (
      <div className="pp-empty">
        <p>No categories yet.</p>
        {edit && (
          <button
            className="secondary"
            onClick={() =>
              open(
                <Dialog
                  title="Use starter categories?"
                  close={close}
                  action="Add categories"
                  onSave={() =>
                    save(
                      items.map((value) => ({
                        kind: "category" as const,
                        value,
                        effective: start,
                      })),
                    )
                  }
                >
                  <p>{items.map((c) => c.name).join(", ")}</p>
                </Dialog>,
              )
            }
          >
            Use starter categories
          </button>
        )}
      </div>
    );
  }
  return (
    <div
      className="org-list"
      ref={tree}
      onKeyDown={(e) => {
        if (e.key === "Escape") show(undefined);
      }}
    >
      {!shown.length && <p className="empty">No matching categories.</p>}
      {shown.map(({ category: c, depth = 0, path }) => {
        const count = children.get(c.id) ?? 0;
        const expanded = !!matching || opened.includes(c.id);
        const icon = (
          <CategoryIcon category={c} categories={data.categories} day={start} />
        );
        const current = editor?.row.id === c.id;
        return (
          <Fragment key={c.id}>
            <div
              className="org-category"
              data-level={depth}
              data-highlight={branch === c.id}
            >
              {count && !matching ? (
                <button
                  className="org-square"
                  aria-label={(expanded ? "Collapse " : "Expand ") + c.name}
                  aria-expanded={expanded}
                  onClick={() => toggle(c.id)}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                </button>
              ) : (
                <span className="org-square" />
              )}
              {edit && !archived ? (
                <button
                  className="org-square"
                  aria-label={"Change icon and color for " + c.name}
                  onClick={() => begin("appearance", c)}
                >
                  {icon}
                </button>
              ) : (
                icon
              )}
              {current && editor.kind === "rename" ? (
                <InlineCategory key={c.id} editor={editor} done={done} />
              ) : (
                <>
                  {edit && !archived ? (
                    <button
                      className="org-name"
                      data-rename={c.id}
                      title={path}
                      aria-label={"Rename " + path}
                      onClick={() => begin("rename", c)}
                    >
                      {c.name}
                    </button>
                  ) : (
                    <span className="org-name" title={path}>
                      {c.name}
                    </span>
                  )}
                  {!!count && (
                    <span
                      className="org-count"
                      aria-label={count + " subcategories"}
                    >
                      {count}
                    </span>
                  )}
                  <small className="org-owner">
                    {owners.has(c.id) && owners.get(c.id) !== c.name
                      ? "In " + owners.get(c.id)
                      : ""}
                  </small>
                  {edit && !archived && depth < 2 && (
                    <button
                      className="org-square"
                      aria-label={"Add subcategory under " + c.name}
                      onClick={() => begin("add", c)}
                    >
                      <Plus />
                    </button>
                  )}
                  {edit && (
                    <button
                      className="org-square"
                      aria-label={"Actions for " + c.name}
                      aria-expanded={menu === c.id}
                      onClick={() => show(menu === c.id ? undefined : c.id)}
                    >
                      <Ellipsis />
                    </button>
                  )}
                </>
              )}
            </div>
            {editor &&
              ((editor.kind === "add" && editor.row.parentId === c.id) ||
                (editor.kind === "appearance" && current)) && (
                <InlineCategory
                  editor={editor}
                  key={editor.row.id}
                  done={done}
                />
              )}
            {menu === c.id && edit && (
              <div className="org-actions">
                {archived ? (
                  <button className="quiet" onClick={() => restore(c)}>
                    <Undo2 />
                    Restore
                  </button>
                ) : (
                  <>
                    <button
                      className="quiet"
                      onClick={() => open(<CategoryForm category={c} />)}
                    >
                      Move or edit
                    </button>
                    <button
                      onClick={() =>
                        open(<CategoryForm category={c} action="archive" />)
                      }
                    >
                      <Archive />
                      Archive
                    </button>
                    {!count && (
                      <button
                        className="negative"
                        onClick={() =>
                          open(<CategoryForm category={c} action="replace" />)
                        }
                      >
                        Replace
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
