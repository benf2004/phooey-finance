import {
  transactionCategories,
  isTaxCategory,
} from "../shared/transaction-tax";
import { extractedMerchant } from "../shared/payees";
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Link2,
  ReceiptText,
  Shapes,
  Split,
  SquareArrowOutUpRight,
  Undo2,
  X,
} from "lucide-react";
import { useSubmit } from "./api";
import { useWorkspace } from "./context";
import { TransactionAmount } from "./TransactionAmount";
import { TagPills } from "../../../../packages/shared/TagInput";
import { AccountSymbol, CategoryPicker } from "./FinancePicker";
import { PayeeIcon, usePayeeName, rememberPayee, undoCategory } from "./Payees";
import { AttachmentPicker, useAttachmentUpload } from "./AttachmentUpload";
import { formatMoney } from "../shared/money";
import type { Transaction, TransactionFieldEdit } from "../shared/models";
import { shortDate } from "./report-selection";
import "./finance-register.css";

export const registerColumns = [
  ["posted", "Date"],
  ["category", "Category"],
  ["amount", "Amount"],
  ["account", "Account"],
  ["payee", "Payee"],
  ["notes", "Note"],
  ["tags", "Tags"],
] as const;

export function Register({
  items,
  selected,
  check,
  open,
  findMatch,
  editor,
  saved,
  upload,
  sort,
  descending,
  changeSort,
  expense,
}: {
  items: Transaction[];
  selected: Set<string>;
  check: (next: Set<string>) => void;
  open: (id: string, attachments?: boolean, taxCategory?: string) => void;
  findMatch?: (id: string) => void;
  editor: string | null;
  saved: (
    tx: Transaction,
    edit: TransactionFieldEdit,
    revision: number,
  ) => void;
  upload: ReturnType<typeof useAttachmentUpload>;
  sort: string;
  descending: boolean;
  changeSort: (key: string) => void;
  expense: boolean;
}) {
  const { accounts, categories, refresh } = useWorkspace();
  const nameFor = usePayeeName();
  const submit = useSubmit();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const all = items.every((t) => selected.has(t.id));
  const Arrow = descending ? ArrowDown : ArrowUp;
  async function patch(tx: Transaction, edit: TransactionFieldEdit) {
    setBusy(true);
    setError("");
    try {
      const { revision } = await submit<{ revision: number }>(
        "/transactions/" + tx.id,
        { revision: tx.revision, edit },
        "PATCH",
      );
      saved(tx, edit, revision);
    } catch (error) {
      setError((error as Error).message);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <div className="error-notice" role="alert">
          {error}
          <button aria-label="Dismiss error" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      <div className="register-scroll">
        <table className="transactions-table" aria-label="Transactions">
          <thead>
            <tr>
              <th className="pick">
                <input
                  type="checkbox"
                  aria-label="Select page"
                  checked={all}
                  ref={(el) => {
                    if (el)
                      el.indeterminate =
                        !all && items.some((t) => selected.has(t.id));
                  }}
                  onChange={(e) =>
                    check(
                      new Set(e.target.checked ? items.map((t) => t.id) : []),
                    )
                  }
                />
              </th>
              {registerColumns.map(([key, label]) => (
                <th
                  key={key}
                  className={key}
                  scope="col"
                  aria-sort={
                    sort === key
                      ? descending
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  <button
                    onClick={() => changeSort(key)}
                    aria-label={label}
                    title={"Sort by " + label.toLowerCase()}
                  >
                    {key === "category" && sort !== key && (
                      <Shapes className="category-heading" size={15} />
                    )}
                    <span>{label}</span>
                    {sort === key && <Arrow size={13} aria-hidden="true" />}
                  </button>
                </th>
              ))}
              <th className="receipts-column" aria-label="Receipts">
                <ReceiptText size={15} />
              </th>
              <th className="review" aria-label="Review status">
                <CheckCircle2 size={15} />
              </th>
              <th className="open-row" aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {items.map((t) => {
              const name = nameFor(t);
              const date = new Date(t.posted + "T12:00:00").toLocaleDateString(
                "en-US",
                { month: "short", day: "numeric", year: "numeric" },
              );
              const type = t.split_count
                ? t.transfer_id
                  ? "Split transfer"
                  : "Split transaction"
                : t.transfer_id
                  ? "Linked transfer"
                  : t.type === "transfer"
                    ? "Transfer"
                    : "";
              const match =
                type === "Transfer" &&
                !t.pending &&
                t.amount !== 0 &&
                findMatch;
              const partial =
                t.contribution != null && t.contribution !== t.amount;
              const review =
                (t.reviewed ? "Mark for review, " : "Mark reviewed, ") + name;
              const note =
                t.notes || (t.description === name ? "" : t.description);
              return (
                <tr
                  key={t.id}
                  data-current={t.id === editor || undefined}
                  data-checked={selected.has(t.id) || undefined}
                  onClick={(event) => {
                    if (
                      (event.target as Element).closest(
                        "button,input,label,.finance-picker",
                      )
                    )
                      return;
                    event.currentTarget
                      .querySelector<HTMLButtonElement>(".transaction-name")
                      ?.focus({ preventScroll: true });
                    open(t.id);
                  }}
                >
                  <td className="pick">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={"Select " + t.description}
                        checked={selected.has(t.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(t.id);
                          else next.delete(t.id);
                          check(next);
                        }}
                      />
                    </label>
                  </td>
                  <td className="posted">
                    <time dateTime={t.posted} title={date}>
                      {shortDate(t.posted)}
                      <span>, {t.posted.slice(0, 4)}</span>
                    </time>
                  </td>
                  <td className="category">
                    {type ? (
                      <button
                        className="cell-content"
                        title={match ? "Link matching transaction" : type}
                        aria-label={
                          (match ? "Link matching transaction" : type) +
                          " for " +
                          name
                        }
                        onClick={() => (match ? match(t.id) : open(t.id))}
                      >
                        {t.split_count ? (
                          <Split size={16} />
                        ) : (
                          <Link2 size={16} />
                        )}
                        <span>{match ? "Link transfer" : type}</span>
                      </button>
                    ) : (
                      <CategoryPicker
                        includeTax
                        className="register-category"
                        label={
                          "Change category for " +
                          name +
                          ", " +
                          (t.category_name ?? "Uncategorized")
                        }
                        value={t.category_id ?? ""}
                        disabled={busy || editor === t.id}
                        onChange={(value) =>
                          isTaxCategory(
                            transactionCategories(categories).find(
                              (c) => c.id === value,
                            ),
                          )
                            ? open(t.id, false, value)
                            : void patch(t, {
                                field: "category_id",
                                value: value || null,
                              })
                        }
                      />
                    )}
                  </td>
                  <td
                    className="amount money"
                    title={
                      t.type +
                      " · " +
                      formatMoney(t.amount, t.currency) +
                      " " +
                      t.currency
                    }
                  >
                    <TransactionAmount
                      amount={t.amount}
                      currency={t.currency}
                      showPositiveSign
                    />{" "}
                    <span className="amount-code">{t.currency}</span>
                    {partial && (
                      <small className="split-contribution">
                        {formatMoney(
                          expense ? -t.contribution! : t.contribution!,
                          t.currency,
                        )}{" "}
                        matched
                      </small>
                    )}
                  </td>
                  <td className="account" title={t.account_name}>
                    <div className="cell-content">
                      <AccountSymbol
                        kind={
                          accounts.find((a) => a.id === t.account_id)?.kind ??
                          "other"
                        }
                      />
                      <span>{t.account_name}</span>
                    </div>
                  </td>
                  <td className="payee">
                    <button
                      type="button"
                      className="transaction-name cell-content"
                      onClick={() => open(t.id)}
                      title={name}
                      aria-label={name}
                      aria-haspopup="dialog"
                    >
                      <PayeeIcon
                        name={name}
                        search={
                          !!t.merchant.trim() ||
                          extractedMerchant(t.description)
                        }
                      />
                      <span className="payee-text">{name}</span>
                      {!!t.pending && <Clock3 size={13} aria-label="Pending" />}
                    </button>
                  </td>
                  <td className="notes" title={note}>
                    {note}
                  </td>
                  <td className="tags" title={t.tags.join(", ")}>
                    <TagPills value={t.tags} compact />
                  </td>
                  <td className="receipts-column">
                    <ReceiptShortcut tx={t} open={open} upload={upload} />
                  </td>
                  <td className="review">
                    <button
                      type="button"
                      className={
                        "row-control " +
                        (t.reviewed ? "reviewed" : "needs-review")
                      }
                      aria-label={review}
                      title={
                        (t.reviewed ? "Reviewed" : "Needs review") +
                        " · " +
                        review
                      }
                      disabled={busy || editor === t.id}
                      onClick={() =>
                        void patch(t, { field: "reviewed", value: !t.reviewed })
                      }
                    >
                      {t.reviewed ? (
                        <CheckCircle2 size={16} />
                      ) : (
                        <CircleAlert size={16} />
                      )}
                    </button>
                  </td>
                  <td className="open-row">
                    <button
                      className="row-control"
                      title="Open transaction"
                      aria-label={"Open " + name + " details"}
                      onClick={() => open(t.id)}
                    >
                      <SquareArrowOutUpRight size={15} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ReceiptShortcut({
  tx: t,
  open,
  upload,
}: {
  tx: Transaction;
  open: (id: string, attachments?: boolean) => void;
  upload: ReturnType<typeof useAttachmentUpload>;
}) {
  return t.attachment_count ? (
    <button
      className="row-control"
      aria-label={
        "View " +
        t.attachment_count +
        " " +
        (t.attachment_count === 1 ? "attachment" : "attachments") +
        " for " +
        t.description
      }
      title={"View receipts (" + t.attachment_count + ")"}
      aria-haspopup="dialog"
      onClick={() => open(t.id, true)}
    >
      <ReceiptText size={16} />
    </button>
  ) : (
    <AttachmentPicker
      count={0}
      disabled={upload.busy}
      className="row-control receipt-upload"
      label={"Upload receipts for " + t.description}
      onChoose={(files) => upload.choose(t, 0, files)}
    >
      <ReceiptText size={16} />
    </AttachmentPicker>
  );
}

export type Correction = {
  original: Transaction;
  categoryId: string | null;
  revision: number;
};
export function CorrectionNotice({
  correction,
  close,
}: {
  correction: Correction;
  close: (undone: boolean) => void;
}) {
  const { original, categoryId, revision } = correction;
  const { categories, payees, refresh, notify } = useWorkspace();
  const name = usePayeeName()(original);
  const [busy, setBusy] = useState(false);
  const [undoBoth, setUndoBoth] = useState<() => Promise<void>>();
  const [error, setError] = useState("");
  const category = categories.find((c) => c.id === categoryId);
  async function update(undo: boolean) {
    setBusy(true);
    setError("");
    try {
      if (undo) {
        if (undoBoth) await undoBoth();
        else await undoCategory(original, revision);
        close(true);
        notify("Category change undone");
      } else if (categoryId) {
        const restore = await rememberPayee(
          original,
          categoryId,
          payees ?? [],
          revision,
        );
        setUndoBoth(() => restore);
      }
      refresh();
    } catch (error) {
      setError((error as Error).message);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="correction-notice" aria-live="polite">
      <span>{undoBoth ? "Default saved for " + name : "Category updated"}</span>
      {!undoBoth &&
        category &&
        category.type === original.type &&
        name &&
        original.type !== "transfer" && (
          <button
            disabled={busy}
            title="For future purchases. Your rules take priority."
            onClick={() => void update(false)}
          >
            Set {category.name} as default for {name}
          </button>
        )}
      <button disabled={busy} onClick={() => void update(true)}>
        <Undo2 size={15} /> Undo
      </button>
      <button
        aria-label="Dismiss category change"
        disabled={busy}
        onClick={() => close(false)}
      >
        <X size={16} />
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function Pagination({
  page,
  limit,
  total,
  turn,
}: {
  page: number;
  limit: number;
  total: number;
  turn: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;
  return (
    <nav className="ledger-pages" aria-label="Transaction pages">
      <span aria-live="polite">
        {offset + 1}–{Math.min(offset + limit, total)} of {total}
      </span>
      <button
        disabled={page === 1}
        aria-label="Previous page"
        onClick={() => turn(page - 1)}
      >
        <ChevronLeft size={16} />
      </button>
      {Array.from(
        { length: Math.min(5, pages) },
        (_, i) => Math.max(1, Math.min(page - 2, pages - 4)) + i,
      ).map((n) => (
        <button
          key={n}
          aria-label={"Page " + n}
          aria-current={n === page ? "page" : undefined}
          onClick={() => n !== page && turn(n)}
        >
          {n}
        </button>
      ))}
      <button
        disabled={page === pages}
        aria-label="Next page"
        onClick={() => turn(page + 1)}
      >
        <ChevronRight size={16} />
      </button>
    </nav>
  );
}
