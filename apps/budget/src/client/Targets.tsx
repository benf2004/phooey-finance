import { TagField } from "./LedgerFields";
import { parseTags } from "../server/categorization";
import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Settings2,
  Plus,
  Archive,
  Replace,
  Undo2,
} from "lucide-react";
import type { Action, Category, CategoryBalance, Data } from "../model";
import { budgetOwners, spendingPlan } from "../named";

import { allocations } from "../engine-reports";
import { previewRows } from "./PlanEditor";
import {
  activeTargets,
  descendants,
  parentAt,
  pathAt,
  splitCarry,
} from "../planning";
import {
  active,
  amountFor,
  calendarDate,
  describeError,
  inputFor,
  money,
} from "./format";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import { CategoryPicker } from "./Pickers";
import { CategoryIcon } from "./CategoryIcon";
import { CategoryAppearance } from "./CategoryAppearance";

import "./target-dialog.css";

export function childCategories(
  data: Data,
  id: string | undefined,
  start: string,
) {
  return data.categories
    .filter((c) => parentAt(c, start) === id)
    .sort(
      (a, b) =>
        (a.position ?? data.categories.indexOf(a)) -
        (b.position ?? data.categories.indexOf(b)),
    );
}
export function CategoryForm({
  category,
  parent,
  action,
}: {
  category?: Category;
  parent?: string;
  action?: "archive" | "replace";
}) {
  const { data, result, save, close, open } = useBudget();
  const { period } = result;
  const { start } = period;
  const [id] = useState(() => category?.id ?? crypto.randomUUID());
  const owners = budgetOwners(data, start);
  const [name, setName] = useState(category?.name ?? "");
  const initialParent = category ? parentAt(category, start) : parent;
  const [parentId, setParent] = useState(initialParent ?? "");
  const [icon, setIcon] = useState(category?.icon ?? "");
  const [color, setColor] = useState(category?.color ?? "");
  const [tags, setTags] = useState(category?.defaultTags?.join(", ") ?? "");
  const [replacement, setReplacement] = useState("");
  const [confirm, setConfirm] = useState<"archive" | "replace" | undefined>(
    action,
  );
  const ids = descendants(data.categories, id, start);
  const parents = active(data.categories).filter((c) => !ids.includes(c.id));
  const children = childCategories(data, id, start).filter((c) => !c.archived);
  const ancestor = data.categories.find((c) => c.id === parentId);
  const canNest = !ancestor || !parentAt(ancestor, start);
  const categoryValue: Category = {
    ...category,
    id,
    name: name.trim(),
    parentId: parentId || undefined,
    icon: icon || undefined,
    color: color || undefined,
    defaultTags: parseTags(tags),
  };
  const affected = category && (
    <p className="muted">
      {ids.length - 1} subcategories ·{" "}
      {data.rules.filter((r) => ids.includes(r.categoryId)).length} rules ·{" "}
      {data.targets.filter((t) => ids.includes(t.categoryId)).length} target
      versions ·{" "}
      {
        (data.templates ?? []).filter((t) =>
          ids.includes(t.entry.categoryId ?? ""),
        ).length
      }{" "}
      templates ·{" "}
      {
        data.transactions.filter((t) =>
          allocations(t).some((s) => ids.includes(s.categoryId)),
        ).length
      }{" "}
      transactions
    </p>
  );
  if (confirm && category) {
    const text = {
      archive: "Archive category",
      replace: "Replace category",
    }[confirm];
    return (
      <Dialog
        title={text}
        action={text}
        close={close}
        danger={confirm === "replace"}
        onSave={async () => {
          const owner = ids.map((key) => owners.get(key)).find(Boolean);
          if (owner)
            throw Error("Remove this category from " + owner + " first.");
          if (confirm === "replace")
            return save({ kind: "removeCategory", id, replace: replacement });
          const changes: Action[] = [];
          for (const key of [...ids].reverse()) {
            const c = data.categories.find((x) => x.id === key)!;
            if (c.archived) continue;
            if (
              data.bills.some(
                (b) => b.categoryId === key && (b.repeat || b.due >= start),
              ) ||
              data.rules.some((r) => r.categoryId === key) ||
              data.targets.some(
                (t) => t.from > start && t.categoryId === key,
              ) ||
              data.overrides.some(
                (o) => o.categoryId === key && o.period > start,
              )
            )
              throw Error(
                "Move scheduled items and rules and clear future targets for this branch first.",
              );
            changes.push({
              kind: "category",
              value: { ...c, archived: true, parentId: parentAt(c, start) },
              effective: start,
            });
          }
          await save(changes);
        }}
      >
        {affected}
        {confirm === "archive" ? (
          <p>
            Archive {category.name} and its subcategories from{" "}
            {calendarDate(start, true)}? Past transactions stay in place.
          </p>
        ) : (
          <>
            <p>
              This changes all dates, including earlier periods. Replace{" "}
              {category.name} on existing transactions, rules, payees, templates
              and scheduled items. The archived name stays available for old
              plans.
            </p>
            <label>
              Replacement
              <CategoryPicker
                label="Replacement"
                categories={parents}
                value={replacement}
                onChange={setReplacement}
                empty="Choose category"
                day={start}
                required
              />
            </label>
          </>
        )}
        <button
          type="button"
          className="quiet"
          onClick={() => setConfirm(undefined)}
        >
          Back to editing
        </button>
      </Dialog>
    );
  }
  const categoryTitle = category ? "Edit category" : "Add category";
  const resetLabel = parentId
    ? "Inherit icon and color"
    : "Reset icon and color";
  return (
    <Dialog
      panel
      title={categoryTitle}
      action={category ? "Save category" : "Add category"}
      close={close}
      onSave={async () => {
        await save({
          kind: "category",
          value: categoryValue,
          effective: start,
        });
      }}
    >
      <div className="pair target-fields">
        <label>
          Category name
          <input
            required
            data-focus
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Parent
          <CategoryPicker
            label="Parent"
            categories={parents}
            value={parentId}
            onChange={setParent}
            empty="Main category"
            day={start}
          />
        </label>
      </div>
      {category && (initialParent ?? "") !== parentId && (
        <>
          <p>
            Move this branch from {calendarDate(start, true)}. Older periods
            keep the previous path.
          </p>
          {affected}
        </>
      )}
      {category && (
        <div className="pp-actions">
          {canNest && (
            <button
              className="quiet"
              type="button"
              onClick={() =>
                open(<CategoryForm key={"new-" + id} parent={id} />)
              }
            >
              <Plus aria-hidden />
              Add subcategory
            </button>
          )}
          {owners.has(id) && <small>In {owners.get(id)}</small>}
        </div>
      )}
      <CategoryAppearance
        category={categoryValue}
        categories={data.categories}
        day={start}
        resetLabel={resetLabel}
        onChange={(patch) => {
          if ("icon" in patch) setIcon(patch.icon ?? "");
          if ("color" in patch) setColor(patch.color ?? "");
        }}
      >
        <TagField label="Default tags" value={tags} onChange={setTags} />
      </CategoryAppearance>

      {category && (
        <details className="dialog-fold">
          <summary>
            <Settings2 /> Manage category
          </summary>
          <div className="stack">
            <div className="plan-inline">
              <button
                type="button"
                className="quiet"
                onClick={() => setConfirm("archive")}
              >
                <Archive /> Archive category
              </button>
              {!children.length && (
                <button
                  type="button"
                  className="quiet negative"
                  onClick={() => setConfirm("replace")}
                >
                  <Replace /> Replace and remove
                </button>
              )}
            </div>
          </div>
        </details>
      )}
    </Dialog>
  );
}

export function BranchTarget({
  category,
  budgetId = category.id,
}: {
  category: Category;
  budgetId?: string;
}) {
  const { result, data, close, save } = useBudget();
  const { period, currency } = result;
  const children = childCategories(data, category.id, period.end).filter(
    (c) => !c.archived,
  );
  const target = activeTargets(data, period.start).get(budgetId);
  const rows = spendingPlan(data, result).budgets.filter((r) =>
    target
      ? r.budgetId === budgetId
      : r.categories.length === 1 &&
        children.some((c) => c.id === r.categories[0]),
  );
  const carry = rows.reduce(
    (s, r) =>
      s +
      (!r.rollover
        ? 0
        : activeTargets(data, period.start).get(r.categoryId)?.deficit
          ? r.remaining - (r.reserved ?? 0)
          : Math.max(0, r.remaining - (r.reserved ?? 0))),
    0,
  );
  const [amounts, setAmounts] = useState(() =>
    target
      ? splitCarry(
          Math.max(
            0,
            (rows[0]?.target ?? target.amount) - (rows[0]?.bills ?? 0),
          ),
          children.map(() => 1),
        ).map((n) => inputFor(n, currency))
      : children.map((c) =>
          inputFor(
            rows.find((r) => r.categories[0] === c.id)?.target ?? 0,
            currency,
          ),
        ),
  );
  const [combined, setCombined] = useState(
    inputFor(
      rows.reduce((s, r) => s + Math.max(0, r.target - r.bills), 0),
      currency,
    ),
  );
  const [weights, setWeights] = useState<string[]>();
  const parse = (s: string) => amountFor(s, currency, true);
  let shares: number[] = [];
  try {
    const input = (weights ?? amounts).map(parse);
    if (input.some(Boolean)) shares = splitCarry(carry, input);
  } catch {
    /* Show a validation error on save. */
  }
  const action = target ? "Split limit" : "Combine limits";
  return (
    <Dialog
      title={action}
      close={close}
      action={action}
      onSave={async () => {
        const lines = children.map((c, i) => ({
          categoryId: c.id,
          amount: parse(amounts[i]),
          weight: parse(weights?.[i] ?? amounts[i]),
        }));
        const event = {
          id: crypto.randomUUID(),
          categoryId: category.id,
          period: period.end,
          lines,
        };
        if (
          target &&
          weights &&
          carry &&
          lines.reduce((s, l) => s + l.weight, 0) !== Math.abs(carry)
        )
          throw Error(
            "Rollover amounts must total " +
              money(Math.abs(carry), currency) +
              ".",
          );
        await save({
          kind: "plan",
          value: target
            ? { ...event, type: "split" }
            : { ...event, type: "merge", amount: parse(combined) },
        });
      }}
    >
      <div className="plan-inline">
        <CategoryIcon
          category={category}
          categories={data.categories}
          day={period.end}
        />
        <strong>{category.name}</strong>
        <small>Starts {calendarDate(period.end, true)}</small>
      </div>
      <small>New limits repeat each household period.</small>
      <small>
        Estimated rollover {money(carry, currency)} excludes bill reserves and
        updates with late transactions.
      </small>
      {target ? (
        <>
          {children.map((c, i) => (
            <div key={c.id} className="pair target-fields">
              <label>
                {c.name}
                <input
                  inputMode="decimal"
                  value={amounts[i]}
                  onChange={(e) =>
                    setAmounts(
                      amounts.map((n, j) => (j === i ? e.target.value : n)),
                    )
                  }
                />
              </label>
              {weights ? (
                <label>
                  {carry ? "Rollover share" : "Weight"}
                  <input
                    inputMode="decimal"
                    value={weights[i]}
                    onChange={(e) =>
                      setWeights(
                        weights.map((n, j) => (j === i ? e.target.value : n)),
                      )
                    }
                  />
                </label>
              ) : (
                <span>
                  Rollover
                  <strong className="plan-preview">
                    {money(shares[i] ?? 0, currency)}
                  </strong>
                </span>
              )}
            </div>
          ))}
          <label className="check">
            <input
              type="checkbox"
              checked={!!weights}
              onChange={(e) =>
                setWeights(
                  e.target.checked
                    ? children.map((_, i) =>
                        inputFor(Math.abs(shares[i] ?? 0), currency),
                      )
                    : undefined,
                )
              }
            />
            Adjust rollover shares
          </label>
          <small>
            Later corrections keep the same proportions. With zero limits, enter
            manual shares.
          </small>
        </>
      ) : (
        <label>
          Combined limit
          <input
            required
            inputMode="decimal"
            value={combined}
            onChange={(e) => setCombined(e.target.value)}
          />
        </label>
      )}
    </Dialog>
  );
}

export function PlanSettings() {
  const { data, result, close, save } = useBudget();
  const { period } = result;
  const [order, setOrder] = useState(() =>
    data.categories
      .slice()
      .sort(
        (a, b) =>
          (a.position ?? data.categories.indexOf(a)) -
          (b.position ?? data.categories.indexOf(b)),
      ),
  );
  const [trash, setTrash] = useState(false);
  if (trash)
    return (
      <Dialog
        title="Move budget to trash?"
        action="Move to trash"
        danger
        close={close}
        onSave={() =>
          save({
            kind: "plan",
            value: {
              id: crypto.randomUUID(),
              type: "trash",
              period: period.start,
            },
          })
        }
      >
        <p>
          You can restore your limits and rollover here. Accounts, scheduled
          payments and transactions stay in place.
        </p>
      </Dialog>
    );
  function shift(c: Category, step: number) {
    const siblings = order.filter(
      (x) => parentAt(x, period.start) === parentAt(c, period.start),
    );
    const peer = siblings[siblings.indexOf(c) + step];
    if (peer) setOrder(order.map((x) => (x === peer ? c : x === c ? peer : x)));
  }
  return (
    <Dialog
      title="Category order & trash"
      close={close}
      onSave={async () => {
        const changes: Action[] = [];
        const initial = data.categories
          .slice()
          .sort(
            (a, b) =>
              (a.position ?? data.categories.indexOf(a)) -
              (b.position ?? data.categories.indexOf(b)),
          );
        if (initial.some((c, i) => order[i] !== c))
          changes.push({
            kind: "orderCategories",
            ids: order.map((c) => c.id),
          });
        if (changes.length) await save(changes);
      }}
    >
      <div className="plan-picks">
        {order.map((c) => (
          <div key={c.id} className="plan-inline">
            <CategoryIcon
              category={c}
              categories={data.categories}
              day={period.start}
            />
            <span className="plan-name">
              {pathAt(data.categories, c.id, period.start)}
            </span>
            <button
              type="button"
              className="quiet"
              aria-label={"Move " + c.name + " up"}
              onClick={() => shift(c, -1)}
            >
              <ArrowUp />
            </button>
            <button
              type="button"
              className="quiet"
              aria-label={"Move " + c.name + " down"}
              onClick={() => shift(c, 1)}
            >
              <ArrowDown />
            </button>
          </div>
        ))}
      </div>
      <button
        className="quiet negative"
        type="button"
        onClick={() => setTrash(true)}
      >
        Move budget to trash
      </button>
    </Dialog>
  );
}
export function moveRows(rows: CategoryBalance[], categories: Category[]) {
  const active = new Set(
    categories.filter((c) => !c.archived).map((c) => c.id),
  );
  return rows.filter(
    (r) =>
      !r.coveredBy &&
      !r.unplanned &&
      (!!r.budgetId || active.has(r.categoryId)),
  );
}

export function freeToMove(r: CategoryBalance) {
  return Math.max(0, r.remaining - (r.reserved ?? 0));
}

export function MoneyMove({ from, to }: { from?: string; to?: string }) {
  const { result, close, save, data } = useBudget();
  const { period, currency } = result;
  const choices = spendingPlan(data, result).budgets;
  const funds = choices.filter(freeToMove);
  const balances = new Map(
    funds.map((r) => [r.categoryId, money(freeToMove(r), currency)]),
  );
  const [source, setSource] = useState(from ?? funds[0]?.categoryId ?? "");
  const [destination, setDestination] = useState(
    to ?? choices.find((r) => r.remaining < 0)?.categoryId ?? "",
  );
  const sender = funds.find((r) => r.categoryId === source);
  const recipient = choices.find((r) => r.categoryId === destination);
  const available = sender ? freeToMove(sender) : 0;
  const [value, setValue] = useState(() => {
    if (!to || !recipient || !available || recipient.remaining >= 0) return "";
    return inputFor(Math.min(available, -recipient.remaining), currency);
  });
  const options = (items: CategoryBalance[]) => {
    const ids = new Set(items.map((r) => r.categoryId));
    return choices
      .filter((r) => ids.has(r.budgetId))
      .map((r) => {
        const first = data.categories.find((c) => c.id === r.categories[0]);
        return {
          id: r.budgetId,
          name: r.name,
          icon: first?.icon,
          color: first?.color,
        };
      });
  };
  const [undo, setUndo] = useState("");
  const [moveId] = useState(() => crypto.randomUUID());
  const moves =
    data.plans?.filter((p) => p.type === "move" && p.period === period.start) ??
    [];
  const path = (id: string) =>
    choices.find((r) => r.budgetId === id)?.name ??
    data.budgets?.find((b) => b.id === id)?.name ??
    pathAt(data.categories, id, period.start);
  // Re-run the plan including automatic cover rules. A simple subtraction
  // would miss a third limit that changes when a deficit is covered.
  const move = useMemo(() => {
    try {
      if (!sender || !recipient || source === destination)
        throw Error("Choose two different limits.");
      const amount = amountFor(value, currency);
      if (amount > available)
        throw Error("Choose an amount within the unreserved balance.");
      const action: Action = {
        kind: "plan",
        value: {
          id: moveId,
          type: "move",
          period: period.start,
          source,
          destination,
          amount,
        },
      };
      const before = new Map(choices.map((r) => [r.budgetId, r]));
      const changes = previewRows(data, [action], period).flatMap((after) => {
        const row = before.get(after.budgetId);
        return row &&
          (row.remaining !== after.remaining ||
            row.budgetId === source ||
            row.budgetId === destination)
          ? [{ row, after }]
          : [];
      });
      return { action, changes };
    } catch (e) {
      return { error: describeError(e) };
    }
  }, [
    source,
    destination,
    moveId,
    value,
    period,
    data,
    currency,
    available,
    !!sender,
    !!recipient,
  ]);
  const canMove = choices.length > 1 && funds.length > 0;
  return (
    <Dialog
      title="Move limit"
      close={close}
      action={undo ? "Undo move" : "Move limit"}
      onSave={
        canMove || undo
          ? async () => {
              if (undo)
                return save({
                  kind: "removePlanning",
                  entity: "plans",
                  id: undo,
                });
              if (!move.action) throw Error(move.error);
              await save(move.action);
            }
          : undefined
      }
    >
      {!canMove && !undo && (
        <p>
          {choices.length < 2
            ? "Add a second limit to move money between categories."
            : "No unreserved money is available to move this period."}
        </p>
      )}
      {canMove && !undo && (
        <>
          <div className="pair move-fields">
            <label>
              From
              <CategoryPicker
                label="From"
                required
                value={source}
                onChange={(id) => {
                  setSource(id);
                  if (destination === id) setDestination("");
                }}
                empty="Choose a limit"
                day={period.start}
                categories={options(funds)}
                hint={(category) => balances.get(category.id) ?? ""}
              />
              {sender && (
                <small>{money(available, currency)} available to move</small>
              )}
            </label>
            <label>
              To
              <CategoryPicker
                label="To"
                required
                value={destination}
                onChange={setDestination}
                empty="Choose a limit"
                day={period.start}
                categories={options(
                  choices.filter((r) => r.categoryId !== source),
                )}
              />
              {recipient && (
                <small>{money(recipient.remaining, currency)} remaining</small>
              )}
            </label>
          </div>
          <label>
            Amount ({currency})
            <input
              required
              value={value}
              inputMode="decimal"
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          {sender &&
            recipient &&
            value &&
            (move.changes ? (
              <div className="pf-move" aria-live="polite">
                <small>Remaining after this move</small>
                {move.changes.map(({ row, after }) => (
                  <div key={row.budgetId}>
                    <span>{row.name}</span>
                    <strong>
                      {money(row.remaining, currency)} →{" "}
                      {money(after.remaining, currency)}
                    </strong>
                  </div>
                ))}
              </div>
            ) : (
              <small className="negative">{move.error}</small>
            ))}
          <small>Only this period changes. Bill reserves stay in place.</small>
        </>
      )}
      {!!moves.length && (
        <details className="dialog-fold">
          <summary>
            <Undo2 /> Undo a move {undo && <small>Selected</small>}
          </summary>
          <div className="stack">
            {moves.map(
              (p) =>
                p.type === "move" && (
                  <label className="check" key={p.id}>
                    <input
                      type="checkbox"
                      checked={p.id === undo}
                      onChange={() => setUndo(undo === p.id ? "" : p.id)}
                    />
                    Undo {money(p.amount, currency)} from {path(p.source)} to{" "}
                    {path(p.destination)}
                  </label>
                ),
            )}
          </div>
        </details>
      )}
    </Dialog>
  );
}
