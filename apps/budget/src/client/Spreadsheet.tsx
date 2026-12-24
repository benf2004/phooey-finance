import {
  useLayoutEffect,
  useState,
  useMemo,
  useRef,
  type KeyboardEvent,
} from "react";
import {
  ArrowUp,
  ArrowDown,
  Columns3,
  LockKeyhole,
  Keyboard,
  Plus,
  ClipboardPaste,
} from "lucide-react";
import { createCellAutosave } from "../../../../packages/shared/cell-autosave";
import { TagInput, TagPills } from "../../../../packages/shared/TagInput";
import {
  columnLetter,
  gridDestination,
  sameCell,
  type Cell,
} from "../../../../packages/shared/grid";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";
import { AccountPicker, CategoryPicker, PayeePicker } from "./Pickers";
import { describeError, ledgerDate, money, transactionLabel } from "./format";
import { AccountIcon, PayeeIcon, TransactionIcon } from "./LedgerIcons";
import { baseValue, ledgerIndex } from "./ledger-amount";
import { pathAt } from "../planning";
import { TransactionForm } from "./TransactionForm";
import { TransferCell, useLinkableTransfers } from "./Register";
import { tagNames, tone } from "./LedgerFields";
import { parseTags } from "../server/categorization";
import type { Transaction } from "../model";
import {
  cellText,
  headings,
  allColumns,
  lockedCell,
  rowFromDraft,
  previewPaste,
  clipboardCell,
  parseRange,
  type Column,
  type SheetSettings,
} from "./sheet";
import "./sheet-compact.css";

type Preferences = {
  prefs: SheetSettings;
  change: (next: Partial<SheetSettings>) => void;
};
function Columns({ prefs, change }: Preferences) {
  const { close } = useBudget();
  const [cols, set] = useState(prefs.columns);
  const shift = (i: number, d: number) => {
    const next = [...cols];
    next.splice(i + d, 0, ...next.splice(i, 1));
    set(next);
  };
  return (
    <Dialog
      title="Spreadsheet columns"
      close={close}
      action="Apply"
      onSave={async () => change({ columns: cols })}
    >
      <div className="column-choices">
        {[...cols, ...allColumns.filter((c) => !cols.includes(c))].map(
          (c, i) => (
            <div className="heading" key={c}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={cols.includes(c)}
                  disabled={["date", "payee", "accountId", "amount"].includes(
                    c,
                  )}
                  onChange={(e) =>
                    set(
                      e.target.checked
                        ? [...cols, c]
                        : cols.filter((k) => c !== k),
                    )
                  }
                />
                {headings[c]}
              </label>
              {cols.includes(c) && (
                <div className="row">
                  <button
                    type="button"
                    disabled={!i}
                    aria-label={"Move " + headings[c] + " left"}
                    onClick={() => shift(i, -1)}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    disabled={i === cols.length - 1}
                    aria-label={"Move " + headings[c] + " right"}
                    onClick={() => shift(i, 1)}
                  >
                    <ArrowDown />
                  </button>
                </div>
              )}
            </div>
          ),
        )}
      </div>
    </Dialog>
  );
}
function Paste({
  start,
  rowOffset,
  columns,
  rows,
  raw,
  accountId,
}: {
  start: number;
  rowOffset: number;
  columns: Column[];
  rows: Transaction[];
  raw: string;
  accountId?: string;
}) {
  const { data, today, save, close } = useBudget();
  const [revision] = useState(data.revision);
  const [text, set] = useState(raw);
  const [exclude, skip] = useState(false);
  const [page, show] = useState(0);
  const [incoming, parseError] = useMemo(() => {
    try {
      return [text ? parseRange(text) : [], ""] as const;
    } catch (e) {
      return [[] as string[][], describeError(e)] as const;
    }
  }, [text]);
  const items = useMemo(
    () =>
      parseError || incoming.length > 5000
        ? []
        : previewPaste(data, rows, columns, incoming, today, accountId),
    [incoming, rows, columns, data, today, accountId, parseError],
  );
  const errors = items.filter((r) => r.error).length;
  const valid = items.flatMap((r) => (r.value ? [r.value] : []));
  const problem =
    parseError ||
    (incoming.length > 5000
      ? "Paste at most 5,000 rows at once."
      : revision !== data.revision
        ? "This ledger changed. Select the destination and paste again."
        : "");
  return (
    <Dialog
      title="Review paste"
      close={close}
      action={"Apply " + valid.length + " rows"}
      onSave={
        valid.length && (!errors || exclude) && !problem
          ? () => save({ kind: "editRows", label: "Paste", rows: valid })
          : undefined
      }
    >
      <label>
        Start at {columnLetter(start)}
        {rowOffset + 1} · {headings[columns[0]]}
        <textarea
          rows={4}
          data-focus
          value={text}
          onChange={(e) => {
            set(e.target.value);
            skip(false);
            show(0);
          }}
          placeholder="Paste tab-separated rows here"
        />
      </label>
      <small>
        {columns
          .map((c) =>
            c === "baseAmount" ? "Base amount (calculated)" : headings[c],
          )
          .join(" · ")}
      </small>
      {problem && (
        <p role="alert" className="negative">
          {problem}
        </p>
      )}
      {!!errors && (
        <label className="check">
          <input
            type="checkbox"
            checked={exclude}
            onChange={(e) => skip(e.target.checked)}
          />
          Exclude {errors} invalid {errors === 1 ? "row" : "rows"} and keep
          positions
        </label>
      )}
      <div className="paste-preview">
        {items.slice(page, page + 50).map(({ original, value, error }, i) => (
          <div className="paste-row" key={i}>
            <strong>
              {rowOffset + page + i + 1} ·{" "}
              {original ? "Update " + original.payee : "New row"}
            </strong>
            {value ? (
              <>
                <span>
                  {value.date} · {value.payee} ·{" "}
                  {money(
                    value.amount,
                    data.accounts.find((a) => a.id === value.accountId)!
                      .currency,
                  )}
                </span>
                <small>
                  {columns
                    .slice(0, incoming[i + page].length)
                    .map(
                      (c) =>
                        headings[c] +
                        " = " +
                        (cellText(data, value, c) || "empty"),
                    )
                    .join(" · ")}
                </small>
              </>
            ) : (
              <span className="negative">{error}</span>
            )}
          </div>
        ))}
      </div>
      {items.length > 50 && (
        <div className="row">
          <button
            type="button"
            disabled={!page}
            onClick={() => show(page - 50)}
          >
            Previous
          </button>
          <span>
            {page + 1}–{Math.min(page + 50, items.length)} of {items.length}
          </span>
          <button
            type="button"
            disabled={page + 50 >= items.length}
            onClick={() => show(page + 50)}
          >
            Next
          </button>
        </div>
      )}
    </Dialog>
  );
}
type Props = Preferences & {
  rows: Transaction[];
  all: Transaction[];
  offset: number;
  selected: string[];
  check: (ids: string[]) => void;
  accountId?: string;
};
type Draft = Partial<Record<Column, string>>;
const NEW = "__blank__";
const columnWidths: Partial<Record<Column, number>> = {
  date: 105,
  categoryId: 126,
  amount: 98,
  baseAmount: 126,
  accountId: 151,
  payee: 134,
  note: 96,
  tags: 116,
  time: 96,
};
function widthOf(column: Column) {
  return columnWidths[column] ?? 124;
}
function numeric(column: Column) {
  return column === "amount" || column === "baseAmount";
}
export function Spreadsheet({
  rows,
  all,
  offset,
  prefs,
  change,
  check,
  selected,
  accountId,
}: Props) {
  const { data, household, session, edit, notice, open, save, today } =
    useBudget();
  const { columns: cols } = prefs;
  const transferColumn = cols.includes("categoryId") ? "categoryId" : "type";
  const linkable = useLinkableTransfers(rows);
  const { accounts } = ledgerIndex(data);
  const table = useRef<HTMLTableElement>(null);
  const [autosave] = useState(createCellAutosave);
  const [busy, wait] = useState(false);
  const [focus, setFocus] = useState<Cell | null>(null);
  const [anchor, setAnchor] = useState<Cell | null>(null);
  const [editing, setEdit] = useState<{
    cell: Cell;
    draft: string;
    original: string;
    initialQuery?: string;
    revision: number;
  } | null>(null);
  const editingTags = editing?.cell.column === "tags";
  const tagOptions = useMemo(
    () => (editingTags ? tagNames(data) : []),
    [editingTags, data],
  );
  // Tab and blur add the pending tag and commit the cell in the same event.
  const tagDraft = useRef("");
  const tagEditor = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const editor = tagEditor.current;
    if (!editor) return;
    // The last row can sit flush against the scrolling edge of the sheet.
    const reveal = () => {
      editor.scrollIntoView({ block: "nearest", inline: "nearest" });
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && editor.contains(active)) {
        editor.scrollTop = editor.scrollHeight;
        active.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(editor);
    if (editor.firstElementChild) resize.observe(editor.firstElementChild);
    return () => resize.disconnect();
  }, [editingTags]);
  const cancel = useRef(false);
  const [error, fail] = useState("");
  const current =
    accountId ||
    data.accounts.find(
      (a) =>
        a.id ===
          localStorage.getItem(
            "budget-default:" + household.id + ":" + session.userId,
          ) && !a.archived,
    )?.id ||
    data.accounts.find((a) => !a.archived)?.id;
  const fresh = (): Draft => ({
    date: today,
    type: "Expense",
    accountId: data.accounts.find((a) => a.id === current)?.name,
    pending: "Posted",
    excluded: "Include",
  });
  const [blank, write] = useState<Draft>(fresh);
  const columns = cols.map((key) => ({ key }));
  const slots = edit ? [...rows, { id: NEW }] : rows;
  const active =
    focus &&
    slots.some((t) => t.id === focus.row) &&
    cols.includes(focus.column as Column)
      ? focus
      : { row: slots[0]?.id, column: cols[0] };
  const pos = (cell: Cell) => ({
    r: slots.findIndex((t) => t.id === cell.row),
    c: cols.indexOf(cell.column as Column),
  });
  const here = pos(active),
    other = anchor ? pos(anchor) : here;
  const left = Math.max(0, Math.min(here.c, other.c)),
    right = Math.max(here.c, other.c);
  const upper = Math.max(0, Math.min(here.r, other.r)),
    lower = Math.max(here.r, other.r);
  const text = (i: number, c: Column) =>
    rows[i] ? cellText(data, rows[i], c) : (blank[c] ?? "");
  const choices = (key: Column) => {
    switch (key) {
      case "type":
        return ["Expense", "Income", "Refund"];
      case "pending":
        return ["Pending", "Posted"];
      case "excluded":
        return ["Include", "Exclude"];
      default:
        return null;
    }
  };
  function focusCell(cell: Cell, extend = false) {
    if (!extend) setAnchor(cell);
    else if (!anchor) setAnchor(active);
    setFocus(cell);
    requestAnimationFrame(() => {
      const { r, c } = pos(cell);
      // A fast double-click can open the editor before this frame.
      const target = table.current?.querySelector<HTMLElement>(
        '[data-slot="' + r + "-" + c + '"]',
      );
      if (!target?.contains(document.activeElement)) target?.focus();
    });
  }
  function begin(cell: Cell, replacement?: string) {
    if (!edit || busy || editing) return;
    const { r } = pos(cell),
      key = cell.column as Column;
    if (lockedCell(rows[r], key)) {
      fail(
        key === "baseAmount"
          ? "Base amount is calculated from the amount and exchange rate."
          : "This field is linked or bank-controlled. Open the row to review it.",
      );
      return;
    }
    cancel.current = false;
    fail("");
    const value = text(r, key);
    if (key === "tags") tagDraft.current = value;
    setEdit({
      cell,
      original: value,
      // The first keystroke starts a search. A fixed choice only changes on selection.
      initialQuery: replacement,
      draft:
        key === "accountId" || key === "categoryId" || key === "tags"
          ? value
          : (replacement ?? value),
      revision: data.revision,
    });
  }
  function commit(next?: Cell, picked?: string) {
    if (!editing || cancel.current) return;
    const { cell, original, revision } = editing;
    const key = cell.column as Column;
    const invalid =
      tagEditor.current?.querySelector<HTMLInputElement>("input:invalid");
    if (invalid) {
      requestAnimationFrame(() => invalid.focus());
      return;
    }
    const draft = key === "tags" ? tagDraft.current : (picked ?? editing.draft);
    const done = () => {
      setEdit(null);
      fail("");
      if (next) focusCell(next);
    };
    if (draft === original) {
      done();
      return;
    }
    if (cell.row === NEW) {
      write({ ...blank, [key]: draft });
      done();
      return;
    }
    wait(true);
    void autosave.save(
      async () => {
        const before = rows.find((t) => t.id === cell.row);
        if (!before || revision !== data.revision)
          throw Error(
            "This row changed. Press Escape, then review it before editing.",
          );
        const value = rowFromDraft(data, before, { [key]: draft }, today);
        await save({
          kind: "editRows",
          rows: [value],
          label: "Edit " + headings[key],
        });
      },
      {
        saved: done,
        failed: (e) => {
          fail(describeError(e));
          requestAnimationFrame(() =>
            table.current
              ?.querySelector<HTMLElement>(".editing :is(input,select)")
              ?.focus(),
          );
        },
        settled: () => wait(false),
      },
    );
  }
  function cellPicker(key: Column) {
    if (!editing) return null;
    if (key === "tags")
      return (
        <fieldset
          ref={tagEditor}
          className="sheet-tag-editor"
          disabled={busy}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) commit();
          }}
        >
          <TagInput
            autoFocus
            initialQuery={editing.initialQuery}
            label={headings.tags}
            inputLabel={headings.tags}
            value={parseTags(editing.draft)}
            suggestions={tagOptions}
            maxTags={100}
            maxLength={70}
            onChange={(tags) => {
              tagDraft.current = tags.join(", ");
              setEdit({ ...editing, draft: tagDraft.current });
            }}
          />
        </fieldset>
      );
    if (!["accountId", "categoryId", "payee"].includes(key)) return null;
    // Pasted and edited cells share the same name/path validation in rowFromDraft.
    const { cell, draft, original } = editing;
    const props = {
      autoFocus: true,
      label: headings[key],
      initialQuery: editing.initialQuery,
      onBlur: () => commit(),
    };
    if (key === "payee")
      return (
        <PayeePicker
          {...props}
          value={draft}
          maxLength={500}
          onChange={(value) => setEdit({ ...editing, draft: value })}
          onChoose={(name) => commit(cell, name)}
        />
      );
    if (key === "categoryId") {
      const selected = data.categories.find(
        (c) => pathAt(data.categories, c.id) === original,
      );
      return (
        <CategoryPicker
          {...props}
          value={selected?.id ?? ""}
          include={selected?.id}
          empty="Uncategorized"
          onChange={(id) => commit(cell, id ? pathAt(data.categories, id) : "")}
        />
      );
    }
    const selected = data.accounts.find((a) => a.name === original);
    return (
      <AccountPicker
        {...props}
        required
        value={selected?.id ?? ""}
        include={selected?.id}
        onChange={(id) =>
          commit(cell, data.accounts.find((a) => a.id === id)?.name)
        }
      />
    );
  }
  const add = async () => {
    wait(true);
    fail("");
    try {
      // Expense remains the default, with a signed shortcut when Type is hidden.
      const draft =
        !cols.includes("type") && blank.amount?.trim().startsWith("+")
          ? { ...blank, type: "Income" }
          : blank;
      const value = rowFromDraft(data, undefined, draft, today, current);
      await save({ kind: "editRows", rows: [value], label: "Add row" });
      write(fresh());
      notice("Transaction added.");
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  };
  function keyDown(e: KeyboardEvent<HTMLTableCellElement>, cell: Cell) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape" && editing) {
      e.stopPropagation();
      cancel.current = true;
      setEdit(null);
      fail("");
      focusCell(cell);
      return;
    }
    const input = e.currentTarget !== e.target;
    if (input && !["Tab", "Enter"].includes(e.key)) return;
    let target: Cell | undefined;
    if (e.key === "Tab" || (input && e.key === "Enter")) {
      const d = e.shiftKey ? -1 : 1;
      target = gridDestination(
        slots,
        columns,
        cell,
        e.key === "Enter" ? d : 0,
        e.key === "Tab" ? d : 0,
        true,
      );
      if (sameCell(target, cell) && e.key === "Tab") return;
    } else if (e.key.startsWith("Arrow")) {
      target = gridDestination(
        slots,
        columns,
        cell,
        e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0,
        e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0,
      );
    }
    if (target) {
      e.preventDefault();
      if (input) commit(target);
      else focusCell(target, e.key !== "Tab" && e.shiftKey);
      return;
    }
    if (
      (e.key === "Enter" ||
        e.key === "F2" ||
        (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) &&
      edit
    ) {
      e.preventDefault();
      begin(
        cell,
        e.key.length === 1 && !choices(cell.column as Column)
          ? e.key
          : undefined,
      );
    }
  }
  const paste = (raw: string) =>
    open(
      <Paste
        start={left}
        rowOffset={offset + upper}
        columns={cols.slice(left)}
        rows={upper >= rows.length ? [] : all.slice(offset + upper)}
        raw={raw}
        accountId={current}
      />,
    );
  return (
    <div className="stack tight budget-grid compact-sheet">
      <div className="heading">
        <div className="sheet-status muted">
          {here.r >= 0
            ? columnLetter(here.c) + (offset + here.r + 1)
            : "No rows"}
          {busy ? (
            " · Saving…"
          ) : !edit ? (
            " · Read only"
          ) : (
            <button
              type="button"
              className="sheet-tips"
              aria-label="Keyboard shortcuts"
              aria-describedby="sheet-shortcuts"
              onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.blur();
              }}
            >
              <Keyboard />
              <span role="tooltip" id="sheet-shortcuts">
                Enter to edit · Shift + arrows to select · Esc to cancel
                {!cols.includes("type") && " · Use + for new income"}
              </span>
            </button>
          )}
        </div>
        <div className="row">
          {edit && (
            <button className="quiet" disabled={busy} onClick={() => paste("")}>
              <ClipboardPaste />
              Paste
            </button>
          )}
          <button
            className="quiet"
            onClick={() => open(<Columns prefs={prefs} change={change} />)}
          >
            <Columns3 />
            Columns
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
      <div className="sheet-scroll">
        <table
          ref={table}
          aria-label="Transactions spreadsheet"
          role="grid"
          style={{ minWidth: cols.reduce((px, key) => px + widthOf(key), 66) }}
          aria-readonly={!edit}
          onCopy={(e) => {
            if (editing) return;
            const output = slots
              .slice(upper, lower + 1)
              .map((_, i) =>
                cols
                  .slice(left, right + 1)
                  .map((key) => clipboardCell(text(i + upper, key)))
                  .join("\t"),
              )
              .join("\n");
            e.preventDefault();
            e.clipboardData.setData("text/plain", output);
          }}
          onPaste={(e) => {
            if (!edit || editing || busy) return;
            e.preventDefault();
            paste(e.clipboardData.getData("text/plain"));
          }}
        >
          <colgroup>
            <col style={{ width: 66 }} />
            {cols.map((c) => (
              <col key={c} style={{ width: widthOf(c) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>
                {edit && (
                  <input
                    type="checkbox"
                    disabled={!rows.length}
                    aria-label="Select page"
                    checked={
                      !!rows.length &&
                      rows.every((t) => selected.includes(t.id))
                    }
                    onChange={(e) =>
                      check(e.target.checked ? rows.map((t) => t.id) : [])
                    }
                  />
                )}
              </th>
              {cols.map((c, i) => (
                <th
                  key={c}
                  className={numeric(c) ? "numeric" : undefined}
                  title={
                    c === "baseAmount"
                      ? "Calculated in " +
                        data.settings.currency +
                        " on the transaction date"
                      : undefined
                  }
                  aria-sort={
                    prefs.sort === c
                      ? prefs.reverse
                        ? "descending"
                        : "ascending"
                      : "none"
                  }
                >
                  <button
                    onClick={() =>
                      change({
                        sort: c,
                        reverse: prefs.sort === c && !prefs.reverse,
                      })
                    }
                  >
                    <small>{columnLetter(i)}</small>
                    {headings[c]}
                    {prefs.sort === c &&
                      (prefs.reverse ? <ArrowDown /> : <ArrowUp />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slots.map(({ id }, i) => {
              const t = rows[i];
              const account = t && accounts.get(t.accountId);
              return (
                <tr
                  key={id}
                  className={
                    t
                      ? selected.includes(id)
                        ? "checked"
                        : undefined
                      : "new-entry"
                  }
                >
                  <th scope="row">
                    {t ? (
                      <div className="row">
                        {edit && (
                          <input
                            aria-label={"Select " + t.payee}
                            type="checkbox"
                            checked={selected.includes(id)}
                            onChange={(e) =>
                              check(
                                e.target.checked
                                  ? [...selected, id]
                                  : selected.filter((s) => s !== id),
                              )
                            }
                          />
                        )}
                        <button
                          className="link"
                          aria-label={"Open " + t.payee}
                          onClick={() =>
                            open(<TransactionForm transaction={t} />)
                          }
                        >
                          {offset + i + 1}
                        </button>
                      </div>
                    ) : (
                      <button
                        className="link"
                        aria-label="Save new row"
                        title="Save new row"
                        disabled={busy}
                        onClick={add}
                      >
                        <Plus />
                      </button>
                    )}
                  </th>
                  {cols.map((key, j) => {
                    const cell = { row: id, column: key };
                    const editingNow = editing && sameCell(editing.cell, cell);
                    const select = editingNow && choices(key);
                    const locked = lockedCell(t, key);
                    const transfer =
                      t?.type === "transfer" && key === transferColumn;
                    const amount =
                      t && numeric(key)
                        ? key === "amount"
                          ? t.amount
                          : baseValue(data, t)
                        : null;
                    const value =
                      t && numeric(key)
                        ? money(
                            amount,
                            key === "amount" && account
                              ? account.currency
                              : data.settings.currency,
                          )
                        : text(i, key);
                    const label = !t
                      ? value || (key === "baseAmount" ? "—" : headings[key])
                      : key === "date"
                        ? ledgerDate(t.date)
                        : key === "categoryId"
                          ? transactionLabel(t, data.categories)
                          : value;
                    const choice =
                      i >= upper && i <= lower && j >= left && j <= right;
                    return (
                      <td
                        key={key}
                        role="gridcell"
                        data-slot={i + "-" + j}
                        aria-selected={choice}
                        aria-readonly={!edit || !!locked}
                        title={
                          key === "baseAmount"
                            ? t && amount === null
                              ? "No exchange rate for this date"
                              : "Calculated · " + value
                            : locked
                              ? "Protected · " + value
                              : value
                        }
                        data-field={key}
                        tabIndex={sameCell(active, cell) ? 0 : -1}
                        className={
                          (editingNow ? "editing " : "") +
                          (numeric(key)
                            ? "numeric " + (amount !== null ? tone(t) : "muted")
                            : "")
                        }
                        onPointerDown={(e) => {
                          if (e.button || editingNow || busy || editing) return;
                          // Keep range selection without pulling focus out of the dialog.
                          if (transfer && !e.shiftKey) {
                            setAnchor(cell);
                            setFocus(cell);
                            return;
                          }
                          focusCell(cell, e.shiftKey);
                        }}
                        onPointerEnter={(e) => {
                          if (
                            !editing &&
                            e.pointerType === "mouse" &&
                            e.buttons === 1
                          )
                            focusCell(cell, true);
                        }}
                        onDoubleClick={() => {
                          if (!transfer) begin(cell);
                        }}
                        onKeyDownCapture={(e) => {
                          if (
                            editingNow &&
                            key === "tags" &&
                            e.key === "Escape"
                          )
                            keyDown(e, cell);
                        }}
                        onKeyDown={(e) => {
                          if (
                            transfer &&
                            ["Enter", " ", "F2"].includes(e.key)
                          ) {
                            e.preventDefault();
                            if (!editing && !busy)
                              open(<TransactionForm transaction={t} />);
                          } else keyDown(e, cell);
                        }}
                      >
                        {editingNow ? (
                          (cellPicker(key) ??
                          (select ? (
                            <select
                              autoFocus
                              aria-label={headings[key]}
                              value={editing.draft}
                              onChange={(e) =>
                                setEdit({ ...editing, draft: e.target.value })
                              }
                              onBlur={() => commit()}
                            >
                              {select.map((s, n) => (
                                <option key={n} value={s}>
                                  {s || "Uncategorized"}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              autoFocus
                              aria-label={headings[key]}
                              type={
                                key === "date"
                                  ? "date"
                                  : key === "time"
                                    ? "time"
                                    : "text"
                              }
                              placeholder={
                                key === "amount" && !t && !cols.includes("type")
                                  ? "+ income"
                                  : undefined
                              }
                              inputMode={
                                key === "amount" ? "decimal" : undefined
                              }
                              value={editing.draft}
                              onFocus={(e) => {
                                if (
                                  editing.original === editing.draft &&
                                  e.target.type === "text"
                                )
                                  e.target.select();
                              }}
                              onChange={(e) =>
                                setEdit({ ...editing, draft: e.target.value })
                              }
                              onBlur={() => commit()}
                            />
                          )))
                        ) : transfer ? (
                          <TransferCell
                            transaction={t}
                            linkable={linkable?.has(t.id)}
                            grid
                            disabled={busy || !!editing}
                          />
                        ) : (
                          <div className="sheet-value">
                            {t && key === "categoryId" && (
                              <TransactionIcon data={data} transaction={t} />
                            )}
                            {t && key === "payee" && (
                              <PayeeIcon
                                data={data}
                                name={t.payee}
                                payeeId={t.payeeId}
                              />
                            )}
                            {account && key === "accountId" && (
                              <AccountIcon account={account} />
                            )}
                            {locked && key !== "baseAmount" && (
                              <LockKeyhole
                                className="sheet-lock"
                                aria-hidden
                                size={11}
                              />
                            )}
                            {key === "tags" && value ? (
                              <TagPills
                                compact
                                value={t?.tags ?? parseTags(value)}
                              />
                            ) : (
                              <bdi>{label}</bdi>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
