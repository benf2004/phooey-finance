import type { Category, Data } from "../model";
import { parentAt } from "../planning";
import { CategoryIcon } from "./CategoryIcon";
import { CategoryAppearance } from "./CategoryAppearance";
import { PayeeIcon } from "./LedgerIcons";
import { CategoryPicker } from "./Pickers";
import type { Addition } from "./transaction-additions";
import "./planning.css";
import "./target-dialog.css";

export type Creation = {
  kind: "category" | "payee";
  query: string;
  split?: number;
  parentId?: string;
  color?: string;
  icon?: string;
};

function asCategory(
  { query, parentId, icon, color }: Creation,
  id: string,
): Category {
  return { id, name: query.trim(), parentId, icon, color };
}

export function newAddition(creation: Creation): Addition {
  const id = crypto.randomUUID();
  return creation.kind === "category"
    ? { kind: "category", value: asCategory(creation, id) }
    : {
        kind: "payee",
        value: { id, name: creation.query.trim(), aliases: [] },
      };
}

export function TransactionCreate({
  data,
  creation,
  day,
  update,
}: {
  data: Data;
  creation: Creation;
  day: string;
  update: (creation: Creation) => void;
}) {
  const category = asCategory(creation, "");
  const { categories } = data;
  const parents = categories.filter((c) => {
    if (c.archived) return false;
    const id = parentAt(c, day);
    if (!id) return true;
    const ancestor = categories.find((p) => p.id === id);
    return ancestor && !parentAt(ancestor, day);
  });
  const isCategory = creation.kind === "category";
  return (
    <section
      className="stack entry-options entry-create"
      aria-labelledby="entry-create-heading"
    >
      <h3 id="entry-create-heading">
        {isCategory ? "New category" : "New payee"}
      </h3>
      <label>
        {isCategory ? "Category name" : "Payee name"}
        <span className="icon-control">
          {isCategory ? (
            <CategoryIcon
              category={category}
              categories={categories}
              day={day}
            />
          ) : (
            <PayeeIcon lookup={false} data={data} name={creation.query} />
          )}
          <input
            data-focus
            required
            maxLength={100}
            value={creation.query}
            onChange={(e) => update({ ...creation, query: e.target.value })}
          />
        </span>
      </label>
      {isCategory && (
        <>
          <label>
            Parent category
            <CategoryPicker
              label="Parent category"
              value={creation.parentId ?? ""}
              onChange={(parentId) =>
                update({ ...creation, parentId: parentId || undefined })
              }
              empty="Main category"
              categories={parents}
              day={day}
            />
          </label>
          <CategoryAppearance
            category={category}
            categories={categories}
            day={day}
            resetLabel="Reset"
            onChange={(patch) => update({ ...creation, ...patch })}
          />
        </>
      )}
      <small>
        {isCategory
          ? "This category will be saved with your transaction."
          : "Saving this transaction adds the payee and links past entries with the same name."}
      </small>
    </section>
  );
}
