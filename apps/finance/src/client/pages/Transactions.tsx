import { TransactionTaxFields } from "../TransactionTaxFields";
import {
  transactionCategories,
  isTaxCategory,
} from "../../shared/transaction-tax";
import {
  TransactionFilters,
  criteria,
  dayRange,
  recordFilterLabel,
} from "../../../../../packages/shared/TransactionFilters";
import { amountFilterText } from "../amount-filter";
import { canLeaveTransaction, useTransactionGuard } from "../FinancePanel";
import { dateRangeLabel, flowNames, type Flow } from "../report-selection";
import { privateLink, requestSignIn, workspaceLocation } from "../preview";
import { ViewSwitch, useGridView } from "../LedgerGrid";
import {
  changeTransfer,
  TransactionTransfer,
  TransferMatchesView,
} from "../TransferReview";
import { TransactionGrid } from "../TransactionGrid";
import { useEffect, useState, useRef } from "react";
import {
  Plus,
  Download,
  Upload,
  Search,
  SlidersHorizontal,
  ChevronLeft,
  Trash2,
  Split,
  Link2,
  Bookmark,
} from "lucide-react";
import { useWorkspace } from "../context";
import { api, post } from "../api";
import {
  Button,
  Field,
  MoneyInput,
  Modal,
  Empty,
  PageHeading,
  ErrorNotice,
  Loading,
  useAsync,
} from "../ui";
import { formatMoney, today } from "../../shared/money";
import type {
  Payment,
  Transaction,
  TransactionFieldEdit,
  TransactionInput,
} from "../../shared/models";
import { TransferAllocationPicker } from "../TransferAllocationPicker";
import {
  maxTransferParts,
  type TransferAllocation,
  type TransferCandidate,
} from "../../shared/transfers";
import ImportDialog from "./ImportDialog";
import TransactionTags from "../TransactionTags";
import {
  DateRangeSelect,
  calendarRanges,
  type CalendarPeriod,
} from "../DateRangeSelect";
import AmountFilter from "../AmountFilter";
import { AccountPicker, CategoryPicker } from "../FinancePicker";
import { defaults } from "../../shared/payees";
import { PayeePicker } from "../Payees";
import {
  Register,
  Pagination,
  CorrectionNotice,
  type Correction,
  registerColumns,
} from "../FinanceRegister";
import { UploadFeedback, useAttachmentUpload } from "../AttachmentUpload";
import { TransactionAttachments } from "../TransactionAttachments";
const fresh = (account: string): TransactionInput => ({
  account_id: account,
  posted: today(),
  amount: 0,
  description: "",
  merchant: "",
  category_id: null,
  type: "expense",
  notes: "",
  tags: ["Business"],
  reviewed: true,
  pending: false,
  splits: [],
});
export function TransactionEditor({
  transactionId,
  onClose,
  focusAttachments = false,
  startFinding = false,
  taxCategory,
  onMatchSaved,
  back,
  preselected,
}: {
  transactionId?: string;
  onClose: () => void;
  focusAttachments?: boolean;
  startFinding?: boolean;
  taxCategory?: string;
  onMatchSaved?: (id: string) => void;
  back?: string;
  preselected?: Transaction[];
}) {
  const {
    accounts,
    categories,
    payees = [],
    refresh,
    version,
    notify,
  } = useWorkspace();
  const [blank, setBlank] = useState(() => fresh(accounts[0]?.id ?? "")),
    [draft, setDraft] = useState<Partial<TransactionInput>>({}),
    [findAfterSave, setFindAfterSave] = useState(false),
    [candidate, setCandidate] = useState<TransferCandidate | null>(null),
    [transferBusy, setTransferBusy] = useState(false),
    [confirmingLink, setConfirmingLink] = useState(false),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [attachmentBusy, setAttachmentBusy] = useState(false),
    [attachmentPreviewOpen, setAttachmentPreviewOpen] = useState(false);
  const [allocating, setAllocating] = useState(!!preselected);
  const [tagsChanged, setTagsChanged] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [attempt, retry] = useState(0);
  // A direct link to Add transaction can mount before the accounts arrive.
  useEffect(() => {
    if (!transactionId && !blank.account_id && accounts[0])
      setBlank({ ...blank, account_id: accounts[0].id });
  }, [transactionId, blank, accounts]);
  const details = useAsync(async () => {
    if (!transactionId) return null;
    const tx = await api<
      Transaction & {
        splits: TransactionInput["splits"];
        linkedPayment?: Payment | null;
        history: { action: string; actor: string; created_at: string }[];
      }
    >("/transactions/" + transactionId);
    return { ...tx, reviewed: !!tx.reviewed, pending: !!tx.pending };
  }, [transactionId, version, attempt]);
  const saved = details.data;
  const choices = transactionCategories(categories);
  const [jurisdiction, setJurisdiction] = useState<string>();
  const [taxYear, setTaxYear] = useState<string>();
  const [markPayment, setMarkPayment] = useState(!!taxCategory);
  const initialTax = useRef(taxCategory);
  useEffect(() => {
    if (!saved || !initialTax.current) return;
    update({ category_id: initialTax.current, type: "expense" });
    initialTax.current = undefined;
    setDirty(true);
  }, [saved]);
  const revision = saved?.revision ?? 0;
  const linked = !!saved?.transfer_id;
  const history = saved?.history ?? [];
  // Only overlay edited fields. Linking or undoing can replace both the type
  // and category, while unsaved notes and tags should survive that refresh.
  const base = saved ?? blank;
  const data = { ...base, ...draft };
  const original = saved?.linkedPayment;
  const taxSelected =
    !data.splits.length &&
    isTaxCategory(choices.find((c) => c.id === data.category_id));
  const showTax = taxSelected && (markPayment || !!original);
  const jurisdictionValue = jurisdiction ?? original?.jurisdiction ?? "";
  const yearValue =
    taxYear ?? String(original?.year ?? data.posted.slice(0, 4));
  const beforeEdit = useRef<Partial<TransactionInput>>({});
  const fields = Object.keys(draft) as (keyof TransactionInput)[];
  const transferChanged = fields.some(
    (key) =>
      ["amount", "account_id", "pending", "splits"].includes(key) ||
      (key === "category_id" && data.type !== "transfer") ||
      (key === "type" && draft.type !== "transfer"),
  );
  const needsSave = !saved || transferChanged || draft.posted !== undefined;
  const isTransfer = data.type === "transfer";
  const draftTransfer = isTransfer && (needsSave || !data.amount) && !linked;
  const directionChanged =
    saved &&
    saved.type !== "transfer" &&
    (!saved.amount ||
      (data.amount !== 0 &&
        Math.sign(saved.amount) !== Math.sign(data.amount)));
  const matchUnavailable = requestSignIn
    ? "Sign in to link transactions."
    : data.pending
      ? "You can link this transaction once it posts."
      : data.splits.length
        ? "Only unsplit transactions can be linked."
        : !data.account_id || !data.posted
          ? "Choose an account and date first."
          : directionChanged
            ? "Save the change in payment direction before linking a transfer."
            : !isTransfer && (needsSave || !data.amount)
              ? "Save your changes before matching an exact amount."
              : null;
  const canFindAfterSave =
    !!(transactionId || onMatchSaved) &&
    draftTransfer &&
    !!data.amount &&
    !matchUnavailable;
  const conflict =
    (linked && (transferChanged || !!candidate)) ||
    fields.some(
      (key) =>
        JSON.stringify(beforeEdit.current[key]) !== JSON.stringify(base[key]) &&
        JSON.stringify(draft[key]) !== JSON.stringify(base[key]),
    );
  const locked =
    transferBusy ||
    !!(transactionId && (details.loading || details.error || conflict));
  function update(changes: Partial<TransactionInput>) {
    for (const key of Object.keys(changes) as (keyof TransactionInput)[]) {
      if (
        candidate &&
        [
          "amount",
          "account_id",
          "pending",
          "splits",
          "type",
          "posted",
        ].includes(key) &&
        changes[key] !== data[key]
      )
        setCandidate(null);
      if (!(key in draft))
        Object.assign(beforeEdit.current, { [key]: base[key] });
    }
    setDraft((current) => {
      const next = { ...current, ...changes };
      for (const key of Object.keys(changes) as (keyof TransactionInput)[]) {
        if (JSON.stringify(next[key]) === JSON.stringify(base[key]))
          delete next[key];
      }
      return next;
    });
  }
  const set = <K extends keyof TransactionInput>(
    key: K,
    value: TransactionInput[K],
  ) => {
    if (data[key] !== value) setDirty(true);
    update({ [key]: value });
  };
  const account = accounts.find((a) => a.id === data.account_id);
  const currency = account?.currency ?? "USD";
  useTransactionGuard(
    dirty || allocating,
    attachmentBusy || attachmentPreviewOpen || busy || transferBusy,
  );
  function dismiss() {
    if (canLeaveTransaction()) onClose();
  }
  const submission = useRef<{ json: string; key: string } | null>(null);
  async function save(allocation?: TransferAllocation) {
    if (busy || attachmentBusy || locked || confirmingLink) return;
    if (
      showTax &&
      (data.pending ||
        currency !== "USD" ||
        data.amount >= 0 ||
        data.type !== "expense")
    ) {
      setError(
        "Choose a posted USD expense with a negative amount to record a tax payment.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    const match =
      allocation ??
      (candidate
        ? { id: candidate.id, revision: candidate.revision }
        : undefined);
    const taxPayment =
      showTax &&
      (markPayment ||
        jurisdiction !== undefined ||
        taxYear !== undefined ||
        data.amount !== saved?.amount)
        ? {
            year: Number(yearValue),
            jurisdiction: jurisdictionValue,
            original: original ?? null,
          }
        : undefined;
    const json = JSON.stringify({ data, revision, match, taxPayment });

    if (submission.current?.json !== json)
      submission.current = { json, key: crypto.randomUUID() };
    try {
      const result = await post<{ id: string }>(
        transactionId ? "/transactions/" + transactionId : "/transactions",
        transactionId
          ? { transaction: data, revision, match, taxPayment }
          : {
              ...data,
              tags: tagsChanged ? data.tags : undefined,
              match,
              taxPayment,
            },
        transactionId ? "PUT" : "POST",
        submission.current!.key,
      );
      refresh();
      notify(
        taxPayment
          ? "Tax payment saved"
          : match
            ? "Transfer linked"
            : "Transaction saved",
      );
      if (canFindAfterSave && !allocation) {
        setDraft({});
        setCandidate(null);
        setDirty(false);
        // Embedded editors stay in their report or transfer list. The ledger
        // also replaces the Add route with the saved transaction's ID.
        if (onMatchSaved) onMatchSaved(result.id);
        else setFindAfterSave(true);
      } else onClose();
    } catch (e) {
      setError((e as Error).message);
      if (match) refresh();
    } finally {
      setBusy(false);
    }
  }
  const source = {
    id: saved?.id ?? "",
    account_id: data.account_id,
    account_name: account?.name ?? "",
    currency,
    amount: data.amount,
    description: data.description,
    merchant: data.merchant,
    posted: data.posted,
    source: saved?.source ?? "manual",
    revision,
    transfer_id: saved?.transfer_id ?? null,
    linked,
  };
  const canAllocate =
    !showTax &&
    !requestSignIn &&
    !linked &&
    !data.pending &&
    !data.splits.length &&
    !saved?.splits.length &&
    !directionChanged &&
    !!data.amount &&
    !!data.account_id &&
    !!data.posted;
  const form = useRef<HTMLFormElement>(null);
  function beginAllocation() {
    if (busy || attachmentBusy || locked || !form.current?.reportValidity())
      return;
    setError(null);
    setAllocating(true);
  }
  const originalType = data.type === "transfer" ? saved?.type : data.type;
  const remainderType =
    !originalType || originalType === "transfer"
      ? data.amount < 0
        ? "expense"
        : "income"
      : originalType;
  return (
    <Modal
      title={
        allocating
          ? "Split and link transfer"
          : transactionId
            ? "Transaction details"
            : "Add a transaction"
      }
      onClose={dismiss}
      className="transaction-editor"
    >
      {transactionId && !saved && details.loading ? (
        <Loading />
      ) : transactionId && !saved && details.error ? (
        <>
          <ErrorNotice error={details.error} />
          <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
        </>
      ) : allocating ? (
        <TransferAllocationPicker
          source={source}
          initial={preselected ?? []}
          remainderType={remainderType === "expense" ? "an expense" : "income"}
          busy={busy}
          disabled={locked || !canAllocate}
          error={
            error ??
            details.error ??
            (!canAllocate
              ? "This transaction is no longer available to link."
              : null)
          }
          onCancel={() => {
            setAllocating(false);
            setError(null);
          }}
          onSave={save}
        />
      ) : (
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            // Enter in an input must never confirm a selected match.
            if (!candidate) void save();
          }}
          className="form-stack"
        >
          {back && (
            <button type="button" className="text-link" onClick={dismiss}>
              <ChevronLeft size={17} />
              {back}
            </button>
          )}
          {transactionId && (
            <div className="transaction-summary">
              <strong>{data.description}</strong>
              <span>{formatMoney(data.amount, currency)}</span>
              <small>
                {accounts.find((a) => a.id === data.account_id)?.name} ·{" "}
                {data.posted} · {currency} ·{" "}
                {data.pending ? "Pending" : "Posted"}
              </small>
            </div>
          )}
          <div className="transaction-columns">
            <fieldset
              className="transaction-fields"
              disabled={busy || transferBusy || confirmingLink}
              onInput={() => setDirty(true)}
            >
              <div className="field-row transaction-classification">
                <Field label="Amount" hint="Use a minus sign for money out.">
                  <MoneyInput
                    disabled={linked}
                    value={data.amount}
                    onChange={(v) => set("amount", v)}
                    required
                  />
                </Field>
                <Field label="Type">
                  <select
                    disabled={linked}
                    value={data.type}
                    onChange={(e) =>
                      set("type", e.target.value as TransactionInput["type"])
                    }
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </Field>
              </div>
              <div className="field-row">
                <Field label="Description">
                  <input
                    required
                    value={data.description}
                    onChange={(e) => set("description", e.target.value)}
                  />
                </Field>
                <Field label="Payee">
                  <PayeePicker
                    value={data.merchant}
                    onChange={(value) => set("merchant", value)}
                  />
                </Field>
              </div>
              <div className="field-row">
                <Field label="Account">
                  <AccountPicker
                    disabled={linked || saved?.source === "simplefin"}
                    label="Account"
                    empty=""
                    value={data.account_id}
                    onChange={(id) => set("account_id", id)}
                  />
                </Field>
                <Field label="Date">
                  <input
                    type="date"
                    value={data.posted}
                    required
                    onChange={(e) => set("posted", e.target.value)}
                  />
                </Field>
              </div>
              {data.splits.length === 0 && (
                <Field label="Category">
                  <CategoryPicker
                    includeTax
                    value={data.category_id ?? ""}
                    disabled={linked}
                    empty={
                      linked
                        ? "Linked transfer"
                        : data.type === "transfer"
                          ? "Transfer"
                          : "Uncategorized"
                    }
                    label="Category"
                    onChange={(value) => {
                      const cat = choices.find((c) => c.id === value);
                      setMarkPayment(isTaxCategory(cat));
                      setDirty(true);
                      update({
                        category_id: cat?.id ?? null,
                        type: cat?.type ?? data.type,
                      });
                    }}
                  />
                </Field>
              )}
              {showTax ? (
                <TransactionTaxFields
                  jurisdiction={jurisdictionValue}
                  year={yearValue}
                  setJurisdiction={setJurisdiction}
                  setTaxYear={setTaxYear}
                />
              ) : taxSelected ? (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setMarkPayment(true);
                    setDirty(true);
                  }}
                >
                  Record tax payment
                </button>
              ) : original ? (
                <span className="muted">
                  Linked to a {original.year} {original.jurisdiction} payment.
                  Manage the link in Payment history.
                </span>
              ) : null}
              <div className="actions">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={data.reviewed}
                    onChange={(e) => set("reviewed", e.target.checked)}
                  />
                  Reviewed
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    disabled={linked}
                    checked={data.pending}
                    onChange={(e) => set("pending", e.target.checked)}
                  />
                  Pending
                </label>
                {!linked && !showTax && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      set("splits", [
                        ...data.splits,
                        {
                          amount:
                            data.amount -
                            data.splits.reduce((s, x) => s + x.amount, 0),
                          category_id: null,
                          type: data.type,
                          notes: "",
                        },
                      ])
                    }
                  >
                    <Split size={15} />
                    {data.splits.length ? "Add split" : "Split transaction"}
                  </Button>
                )}
              </div>
            </fieldset>
            <div className="transaction-options">
              <fieldset
                className="transaction-fields"
                disabled={busy || transferBusy || confirmingLink}
                onInput={() => setDirty(true)}
              >
                <div className="field-row transaction-annotations">
                  <TransactionTags
                    hint="Tags select which transactions count toward a quarterly tax estimate. New transactions start with Business."
                    value={
                      transactionId || tagsChanged
                        ? data.tags
                        : (defaults(
                            payees,
                            { ...data, tags: undefined },
                            categories,
                          ).tags ?? data.tags)
                    }
                    onChange={(tags) => {
                      setTagsChanged(true);
                      set("tags", tags);
                    }}
                  />
                  <Field label="Notes">
                    <textarea
                      rows={3}
                      value={data.notes}
                      onChange={(e) => set("notes", e.target.value)}
                    />
                  </Field>
                </div>
              </fieldset>
              <TransactionAttachments
                transactionId={transactionId}
                disabled={busy || transferBusy || confirmingLink}
                onBusyChange={setAttachmentBusy}
                onPreviewChange={setAttachmentPreviewOpen}
                autoFocus={focusAttachments}
              />
              {saved?.source === "simplefin" && (
                <p className="notice">
                  Your changes are preserved during bank sync. Original provider
                  details remain in the audit data.
                </p>
              )}
              {history.length > 0 && (
                <details className="details">
                  <summary>Edit history</summary>
                  <div>
                    {history.map((h, i) => (
                      <div className="audit-entry" key={i}>
                        {h.action} · {h.actor}
                        <small> · {h.created_at}</small>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>
          <fieldset
            className="transaction-fields"
            disabled={busy || transferBusy || confirmingLink}
            onInput={() => setDirty(true)}
          >
            {!linked && data.splits.length > 0 && (
              <section>
                <h3>
                  <Split size={16} /> Split allocation
                </h3>
                {data.splits.map((s, i) => (
                  <div className="split-row" key={i}>
                    <MoneyInput
                      aria-label={`Split ${i + 1} amount`}
                      value={s.amount}
                      onChange={(v) =>
                        set(
                          "splits",
                          data.splits.map((x, j) =>
                            j === i ? { ...x, amount: v } : x,
                          ),
                        )
                      }
                    />
                    <CategoryPicker
                      label={`Split ${i + 1} category`}
                      value={s.category_id ?? ""}
                      onChange={(value) => {
                        const cat = categories.find((c) => c.id === value);
                        set(
                          "splits",
                          data.splits.map((x, j) =>
                            j === i
                              ? {
                                  ...x,
                                  category_id: cat?.id ?? null,
                                  type: cat?.type ?? x.type,
                                }
                              : x,
                          ),
                        );
                      }}
                    />
                    <input
                      aria-label={`Split ${i + 1} note`}
                      placeholder="Note"
                      value={s.notes}
                      onChange={(e) =>
                        set(
                          "splits",
                          data.splits.map((x, j) =>
                            j === i ? { ...x, notes: e.target.value } : x,
                          ),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Remove split"
                      onClick={() =>
                        set(
                          "splits",
                          data.splits.filter((_, j) => j !== i),
                        )
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                <p className="inline-note">
                  Unallocated:{" "}
                  {formatMoney(
                    data.amount - data.splits.reduce((s, x) => s + x.amount, 0),
                    currency,
                  )}
                </p>
              </section>
            )}
          </fieldset>
          {!showTax &&
            (isTransfer || (saved && !requestSignIn)) &&
            (!requestSignIn && (linked || !matchUnavailable) ? (
              <TransactionTransfer
                key={draftTransfer ? "draft" : "saved"}
                transaction={source}
                onAllocate={canAllocate ? beginAllocation : undefined}
                isTransfer={isTransfer}
                draft={
                  draftTransfer
                    ? {
                        candidate,
                        error,
                        choose: (other) => {
                          setError(null);
                          if (other && !data.amount)
                            set("amount", -other.amount);
                          setCandidate(other);
                        },
                        confirm: save,
                      }
                    : undefined
                }
                startFinding={(startFinding || findAfterSave) && !linked}
                disabled={busy || attachmentBusy || locked}
                onBusyChange={setTransferBusy}
                onConfirming={setConfirmingLink}
                onLinkChange={() => {
                  // Linking replaces the transfer classification on both entries.
                  setDraft(({ type, category_id, ...edits }) => edits);
                  if (
                    fields.every(
                      (key) => key === "type" || key === "category_id",
                    )
                  )
                    setDirty(false);
                }}
              />
            ) : (
              <section className="transfer-detail" aria-label="Transfer">
                <h3>Matching transaction</h3>
                <Button type="button" disabled>
                  <Link2 size={16} /> Link the other side
                </Button>
                {canAllocate && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={beginAllocation}
                  >
                    Split and link
                  </Button>
                )}
                <p className="muted">{matchUnavailable}</p>
              </section>
            ))}
          {!isTransfer && !saved && canAllocate && (
            <Button type="button" variant="secondary" onClick={beginAllocation}>
              <Link2 size={16} />
              Split and link
            </Button>
          )}
          <ErrorNotice
            error={
              details.error ??
              (conflict
                ? "Another edit changed this transaction. Reopen it to review the latest values before saving."
                : candidate
                  ? null
                  : error)
            }
          />
          {!confirmingLink && !candidate && (
            <div className="form-footer">
              {transactionId && (
                <Button
                  type="button"
                  variant="danger"
                  disabled={busy || attachmentBusy || linked || locked}
                  onClick={async () => {
                    if (
                      !confirm(
                        "Delete this transaction? Bank sync will preserve this deletion.",
                      )
                    )
                      return;
                    setBusy(true);
                    try {
                      await post(
                        "/transactions/" + transactionId,
                        { revision },
                        "DELETE",
                      );
                      refresh();
                      notify("Transaction deleted");
                      onClose();
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Trash2 size={15} />
                  Delete
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                disabled={busy || attachmentBusy || transferBusy}
                onClick={dismiss}
              >
                Cancel
              </Button>
              <Button
                busy={busy}
                disabled={attachmentBusy || locked || !data.account_id}
                type="submit"
              >
                {canFindAfterSave
                  ? "Save and find a match"
                  : showTax
                    ? "Save tax payment"
                    : "Save transaction"}
              </Button>
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}
export default function Transactions() {
  const route = workspaceLocation();
  if (
    !requestSignIn &&
    route.pathname === "/transactions" &&
    route.searchParams.has("transfers")
  )
    return <TransferWorkspace key={route.search} />;
  return <TransactionLedger />;
}

function TransferWorkspace() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="finance-layout">
      <div className="ledger-workspace">
        <TransferMatchesView
          onOpen={(id) => {
            if (id !== open && canLeaveTransaction()) setOpen(id);
          }}
        />
      </div>
      {open && (
        <TransactionEditor
          key={open}
          transactionId={open}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function TransactionLedger() {
  const route = workspaceLocation();
  const tagsOnly = route.pathname === "/tags";
  const view = useGridView("transactions");
  const { accounts, categories, version, refresh, navigate, notify } =
    useWorkspace();
  const receiptUpload = useAttachmentUpload();
  const [correction, setCorrection] = useState<
    (Correction & { page: number; filter: string }) | null
  >(null);
  const params = new URLSearchParams(route.search);
  const period = params.get("period") ?? "";
  const customDates =
    period === "custom" || params.has("from") || params.has("to");
  const showDates = customDates && (!params.has("flow") || period === "custom");
  const [query, setQuery] = useState(params.get("q") ?? ""),
    [filtersOpen, setFiltersOpen] = useState(showDates),
    [editor, setEditor] = useState<string | null>(
      params.has("new") ? "new" : params.get("edit"),
    ),
    [taxCategory, setTaxCategory] = useState<string>(),
    [focusAttachments, setFocusAttachments] = useState(false),
    [focusMatch, setFocusMatch] = useState(params.get("focus") === "match"),
    [importing, setImporting] = useState(false),
    [preselected, setPreselected] = useState<Transaction[]>(),
    [linking, setLinking] = useState(false),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [bulk, setBulk] = useState(""),
    [error, setError] = useState<string | null>(null),
    [saved, setSaved] = useState<{ name: string; query: string }[]>([]);
  const openImport = requestSignIn ?? (() => setImporting(true));
  const queryString = params.toString();
  const ranges = calendarRanges();
  const range = Object.hasOwn(ranges, period)
    ? ranges[period as CalendarPeriod]
    : undefined;
  const requestParams = new URLSearchParams(params);
  for (const key of ["period", "focus", "new", "edit"])
    requestParams.delete(key);
  if (range) {
    requestParams.set("from", range.from);
    requestParams.set("to", range.to);
  }
  const requestQuery = requestParams.toString();
  requestParams.delete("page");
  requestParams.delete("limit");
  const exportQuery = requestParams.toString();
  const bounds = {
    from: requestParams.get("from") ?? "",
    to: requestParams.get("to") ?? "",
  };
  const tags = useAsync(() => api<string[]>("/tags"), [version]);
  const data = useAsync(async () => {
    const fetchPage = (query: string) =>
      api<{
        items: Transaction[];
        total: number;
        page: number;
        limit: number;
        contributionTotal?: number;
      }>("/transactions?" + query);
    let result = await fetchPage(requestQuery);
    const last = Math.max(1, Math.ceil(result.total / result.limit));
    // A filter may lose its final match during a correction. Remember the
    // requested page in the URL so Undo can restore it when it exists again.
    if (result.page > last) {
      const fallback = new URLSearchParams(requestQuery);
      fallback.set("page", String(last));
      result = await fetchPage(fallback.toString());
    }
    return { ...result, query: requestQuery };
  }, [requestQuery, version]);
  useEffect(() => {
    setFocusAttachments(false);
    setFocusMatch(params.get("focus") === "match");
    setPreselected(undefined);
    setTaxCategory(undefined);
    setEditor(params.has("new") ? "new" : params.get("edit"));
    if (params.get("focus") === "search")
      document.querySelector<HTMLInputElement>("#transaction-search")?.focus();
    setQuery(params.get("q") ?? "");
    setSelected(new Set());
  }, [queryString]);
  useEffect(() => {
    api<typeof saved>("/preferences/saved-filters")
      .then((v) => setSaved(v ?? []))
      .catch(() => {});
  }, []);
  useEffect(() => setSelected(new Set()), [data.data?.page]);
  useEffect(() => {
    if (query === (params.get("q") ?? "")) return;
    const timer = window.setTimeout(() => change("q", query), 260);
    return () => window.clearTimeout(timer);
  }, [query, queryString]);
  function change(key: string, value: string) {
    changeFilters({ [key]: value });
  }
  function changeFilters(values: Record<string, string>) {
    const p = new URLSearchParams(route.search);
    p.delete("new");
    p.delete("edit");
    p.delete("focus");
    if ("type" in values || "pending" in values) {
      p.delete("flow");
      p.delete("business");
      p.delete("tax");
    }
    for (const [key, value] of Object.entries(values)) {
      if (value) p.set(key, value);
      else p.delete(key);
    }
    if (!("page" in values)) p.delete("page");
    // Keep the source report one history step away as filters or pages change.
    navigate(route.pathname + "?" + p.toString(), {
      replace:
        "q" in values || (!!history.state?.returnToReport && p.has("flow")),
    });
  }
  function closeEditor() {
    setEditor(null);
    setTaxCategory(undefined);
    setPreselected(undefined);
    setFocusAttachments(false);
    setFocusMatch(false);
    if (params.has("new") || params.has("edit")) {
      const next = new URL(location.href);
      next.searchParams.delete("new");
      next.searchParams.delete("edit");
      next.searchParams.delete("focus");
      history.replaceState(history.state, "", next);
    }
  }
  function openEditor(id: string, attachments = false, category?: string) {
    if (id === editor && !attachments) return;
    if (id !== editor && !canLeaveTransaction()) return;
    setTaxCategory(category);
    setFocusAttachments(attachments);
    setFocusMatch(false);
    setEditor(id);
  }
  function openMatch(id: string) {
    setTaxCategory(undefined);
    setFocusAttachments(false);
    setFocusMatch(true);
    setEditor(id);
    if (params.has("new") || params.has("edit")) {
      const next = new URL(location.href);
      next.searchParams.delete("new");
      next.searchParams.set("edit", id);
      next.searchParams.set("focus", "match");
      history.replaceState(history.state, "", next);
    }
  }
  function findMatch(id: string) {
    if (canLeaveTransaction()) openMatch(id);
  }
  function fieldSaved(
    original: Transaction,
    edit: TransactionFieldEdit,
    revision: number,
  ) {
    const category =
      edit.field === "category_id"
        ? categories.find((c) => c.id === edit.value)
        : null;
    const changes =
      edit.field === "category_id"
        ? {
            category_id: edit.value,
            category_name: category?.name ?? null,
            type: category?.type ?? original.type,
          }
        : edit.field === "reviewed"
          ? { reviewed: Number(edit.value) }
          : { [edit.field]: edit.value };
    if (edit.field === "category_id") {
      setCorrection({
        original,
        categoryId: edit.value,
        revision,
        page: data.data?.page ?? 1,
        filter: exportQuery,
      });
    }
    data.setData(
      (page) =>
        page && {
          ...page,
          items: page.items.map((row) =>
            row.id === original.id && row.revision === original.revision
              ? { ...row, ...changes, revision }
              : row,
          ),
        },
    );
    refresh();
  }
  const items = data.data?.items ?? [];
  const selectedItems = items.filter((item) => selected.has(item.id));
  const positive = selectedItems.filter((t) => t.amount > 0);
  const negative = selectedItems.filter((t) => t.amount < 0);
  const groupSource =
    positive.length === 1 && negative.length
      ? positive[0]
      : negative.length === 1 && positive.length
        ? negative[0]
        : undefined;
  const exactPair =
    selectedItems.length === 2 &&
    selectedItems[0].amount !== 0 &&
    selectedItems[0].amount === -selectedItems[1].amount &&
    selectedItems[0].currency === selectedItems[1].currency;
  const bulkDisabled =
    linking || selectedItems.some((item) => !!item.transfer_id);
  const sort = params.get("sort") ?? "posted";
  const descending = params.get("direction") !== "asc";
  const changeSort = (key: string) =>
    changeFilters({
      sort: key,
      direction:
        key === sort
          ? descending
            ? "asc"
            : "desc"
          : key === "posted"
            ? "desc"
            : "asc",
    });
  const flow = params.get("flow") as Flow | null;
  const activeFilters = criteria(
    [
      "search",
      query && "“" + query + "”",
      () => {
        setQuery("");
        change("q", "");
      },
    ],
    [
      "account",
      recordFilterLabel(
        params.get("account"),
        accounts.find((a) => a.id === params.get("account"))?.name,
        "account",
      ),
      () => change("account", ""),
    ],
    [
      "category",
      params.get("category") === "uncategorized"
        ? "Uncategorized"
        : recordFilterLabel(
            params.get("category"),
            categories.find((c) => c.id === params.get("category"))?.name,
            "category",
          ),
      () => change("category", ""),
    ],
    [
      "tag",
      params.get("tag") && "#" + params.get("tag"),
      () => change("tag", ""),
    ],
    [
      "type",
      { income: "Income", expense: "Expense", transfer: "Transfer" }[
        params.get("type") ?? ""
      ],
      () => change("type", ""),
    ],
    [
      "date",
      range?.label || dayRange(bounds.from, bounds.to),
      () => changeFilters({ period: "", from: "", to: "" }),
    ],
    [
      "minimum",
      params.get("min") && "Min " + amountFilterText(params.get("min")),
      () => change("min", ""),
    ],
    [
      "maximum",
      params.get("max") && "Max " + amountFilterText(params.get("max")),
      () => change("max", ""),
    ],
    ["currency", params.get("currency"), () => change("currency", "")],
    [
      "review",
      { "0": "Needs review", "1": "Reviewed" }[params.get("reviewed") ?? ""],
      () => change("reviewed", ""),
    ],
    [
      "posting",
      { "0": "Posted", "1": "Pending" }[params.get("pending") ?? ""],
      () => change("pending", ""),
    ],
    [
      "source",
      { manual: "Manual", csv: "CSV import", simplefin: "SimpleFIN" }[
        params.get("source") ?? ""
      ],
      () => change("source", ""),
    ],
    [
      "sort",
      sort !== "posted" || !descending
        ? (registerColumns.find(([k]) => k === sort)?.[1] ?? sort) +
          (descending ? " ↓" : " ↑")
        : "",
      () => changeFilters({ sort: "", direction: "" }),
    ],
  );
  const report = history.state?.returnToReport;
  return (
    <div className="finance-layout">
      <div className="ledger-workspace">
        {flow && (
          <div className="ledger-context">
            {report && (
              <button className="text-link" onClick={() => history.back()}>
                <ChevronLeft size={16} />
                Back to {report}
              </button>
            )}
            <span>
              {params.get("tax") && "Tax planner · "}
              {params.get("business") && "Business · "}
              {flowNames[flow]} · {params.get("currency")} · Posted
              {bounds.from &&
                bounds.to &&
                " · " + dateRangeLabel(bounds.from, bounds.to)}
            </span>
            <button
              className="text-link"
              onClick={() =>
                changeFilters({
                  flow: "",
                  business: "",
                  tax: "",
                  pending: "",
                  currency: "",
                  from: "",
                  to: "",
                  period: "",
                  category: "",
                })
              }
            >
              Clear breakdown filter
            </button>
          </div>
        )}
        <PageHeading
          title={tagsOnly ? "Tags" : "Transactions"}
          actions={
            <>
              {!tagsOnly && !requestSignIn && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const next = new URLSearchParams(route.search);
                    next.delete("edit");
                    next.delete("new");
                    next.delete("focus");
                    next.set("transfers", "all");
                    navigate("/transactions?" + next, { replace: !!report });
                  }}
                >
                  <Link2 size={15} /> Transfer matches
                </Button>
              )}
              <Button
                onClick={() => openEditor("new")}
                disabled={!accounts.length}
              >
                <Plus size={16} />
                Add transaction
              </Button>
            </>
          }
        />
        {tagsOnly ? (
          <div
            className="tag-shelf"
            role="group"
            aria-label="Filter tag assignments"
          >
            <button
              aria-pressed={!params.get("tag")}
              onClick={() => change("tag", "")}
            >
              All transactions
            </button>
            {tags.data?.map((tag) => (
              <button
                key={tag}
                aria-pressed={params.get("tag") === tag}
                onClick={() => change("tag", tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        ) : null}
        <div className="toolbar">
          <form
            className="search-box"
            onSubmit={(e) => {
              e.preventDefault();
              change("q", query);
            }}
          >
            <Search size={16} />
            <input
              id="transaction-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              type="search"
              placeholder="Search transactions"
              aria-label="Search transactions"
            />
          </form>
          <Button
            variant="secondary"
            title="Filters"
            aria-label="Filters"
            aria-expanded={filtersOpen}
            aria-controls="transaction-filters"
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <SlidersHorizontal size={15} />
            <span className="action-label">Filters</span>
            {!!activeFilters.length && (
              <span className="filter-count">{activeFilters.length}</span>
            )}
          </Button>
          {!tagsOnly && <ViewSwitch {...view} normal="List" />}
          <Button
            variant="secondary"
            onClick={openImport}
            aria-label="Import"
            title="Import"
          >
            <Upload size={15} />
            <span className="action-label">Import</span>
          </Button>
          <a
            className="button secondary"
            aria-label="Export"
            title="Export all matching transactions"
            {...privateLink("/api/export?" + exportQuery)}
          >
            <Download size={15} />
            <span className="action-label">Export</span>
          </a>
        </div>
        <TransactionFilters
          open={filtersOpen}
          setOpen={setFiltersOpen}
          active={activeFilters}
          reset={() => {
            setQuery("");
            navigate(route.pathname);
          }}
          dates={showDates}
          save={
            <Button
              variant="secondary"
              onClick={async () => {
                if (requestSignIn) return requestSignIn();
                const name = prompt("Name this saved view");
                if (!name) return;
                const list = [...saved, { name, query: queryString }].slice(
                  -20,
                );
                await post("/preferences/saved-filters", list, "PUT");
                setSaved(list);
                notify("View saved");
              }}
            >
              <Bookmark size={15} />
              Save view
            </Button>
          }
          groups={[
            <>
              <Field label="Account">
                <AccountPicker
                  label="Filter by account"
                  empty="All accounts"
                  value={params.get("account") ?? ""}
                  onChange={(v) => change("account", v)}
                />
              </Field>
              <Field label="Category">
                <CategoryPicker
                  filter
                  label="Filter by category"
                  empty="All categories"
                  value={params.get("category") ?? ""}
                  onChange={(v) => change("category", v)}
                />
              </Field>
              <Field label="Tag">
                <select
                  value={params.get("tag") ?? ""}
                  onChange={(e) => change("tag", e.target.value)}
                >
                  <option value="">All tags</option>
                  {[
                    ...new Set([
                      ...(tags.data ?? ["Business"]),
                      ...(params.get("tag") ? [params.get("tag")!] : []),
                    ]),
                  ].map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Type">
                <select
                  value={
                    params.get("type") ?? (flow && flow !== "net" ? flow : "")
                  }
                  onChange={(e) => change("type", e.target.value)}
                >
                  <option value="">All types</option>
                  <option value="income">Income</option>
                  <option value="expense">Expense</option>
                  <option value="transfer">Transfer</option>
                </select>
              </Field>
            </>,
            <>
              <Field label="Date range">
                <DateRangeSelect
                  allowAll
                  ranges={ranges}
                  value={range ? period : customDates ? "custom" : "all"}
                  onChange={(value) => {
                    changeFilters({
                      period: value === "all" ? "" : value,
                      ...(value === "custom" ? bounds : { from: "", to: "" }),
                    });
                  }}
                />
              </Field>
              {[
                ["from", "From", "date"],
                ["to", "To", "date"],
              ].map(([key, label, type]) => (
                <Field key={key} label={label}>
                  <input
                    type={type}
                    value={requestParams.get(key) ?? ""}
                    onChange={(e) =>
                      changeFilters({
                        period: "custom",
                        ...bounds,
                        [key]: e.target.value,
                      })
                    }
                  />
                </Field>
              ))}

              <AmountFilter
                label="Minimum amount"
                value={params.get("min")}
                navigationKey={queryString}
                onCommit={(value) => change("min", value)}
              />
              <AmountFilter
                label="Maximum amount"
                value={params.get("max")}
                navigationKey={queryString}
                onCommit={(value) => change("max", value)}
              />

              <Field label="Currency">
                <select
                  value={params.get("currency") ?? ""}
                  onChange={(e) => change("currency", e.target.value)}
                >
                  <option value="">All currencies</option>
                  {[...new Set(accounts.map((a) => a.currency))].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
            </>,
            <>
              <Field label="Review status">
                <select
                  value={params.get("reviewed") ?? ""}
                  onChange={(e) => change("reviewed", e.target.value)}
                >
                  <option value="">All transactions</option>
                  <option value="0">Needs review</option>
                  <option value="1">Reviewed</option>
                </select>
              </Field>
              <Field label="Posting status">
                <select
                  value={params.get("pending") ?? ""}
                  onChange={(e) => change("pending", e.target.value)}
                >
                  <option value="">All</option>
                  <option value="0">Posted</option>
                  <option value="1">Pending</option>
                </select>
              </Field>
              <Field label="Source">
                <select
                  value={params.get("source") ?? ""}
                  onChange={(e) => change("source", e.target.value)}
                >
                  <option value="">All sources</option>
                  <option value="manual">Manual</option>
                  <option value="csv">CSV import</option>
                  <option value="simplefin">SimpleFIN</option>
                </select>
              </Field>
              <Field label="Sort by">
                <select
                  value={sort}
                  onChange={(e) => changeSort(e.target.value)}
                >
                  {registerColumns.map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Direction">
                <select
                  value={descending ? "desc" : "asc"}
                  onChange={(e) => change("direction", e.target.value)}
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </Field>
            </>,
          ]}
        />
        {saved.length > 0 && (
          <div className="saved-views">
            {saved.map((v, i) => (
              <button
                key={i}
                className="badge neutral"
                onClick={() => navigate("/transactions?" + v.query)}
              >
                {v.name}
              </button>
            ))}
          </div>
        )}
        {selectedItems.length > 0 && (
          <div className="review-banner">
            <span>{selectedItems.length} selected</span>
            <CategoryPicker
              disabled={bulkDisabled}
              label="Bulk category"
              value={bulk}
              onChange={setBulk}
              empty="Choose a category"
            />
            <Button
              variant="secondary"
              disabled={!bulk || bulkDisabled}
              onClick={async () => {
                try {
                  if (requestSignIn) return requestSignIn();
                  await post("/bulk-category", {
                    items: selectedItems.map((t) => ({
                      id: t.id,
                      revision: t.revision,
                    })),
                    category_id: bulk,
                  });
                  setSelected(new Set());
                  refresh();
                  notify("Transactions categorized");
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              Apply
            </Button>
            {!requestSignIn &&
              selectedItems.length === 1 &&
              !selectedItems[0].transfer_id &&
              !selectedItems[0].pending &&
              !selectedItems[0].split_count &&
              selectedItems[0].amount !== 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    findMatch(selectedItems[0].id);
                  }}
                >
                  <Search size={15} /> Find a match
                </Button>
              )}
            {!requestSignIn && groupSource && !exactPair && (
              <Button
                variant="secondary"
                disabled={
                  selectedItems.length > maxTransferParts + 1 ||
                  selectedItems.some(
                    (t) =>
                      t.currency !== groupSource.currency ||
                      !t.amount ||
                      !!(t.transfer_id || t.pending || t.split_count),
                  )
                }
                onClick={() => {
                  setPreselected(
                    selectedItems.filter((t) => t.id !== groupSource.id),
                  );
                  openEditor(groupSource.id);
                  setSelected(new Set());
                }}
              >
                <Link2 size={15} />
                Split and link
              </Button>
            )}
            {!requestSignIn && exactPair && (
              <Button
                variant="secondary"
                busy={linking}
                disabled={selectedItems.some(
                  (t) => !!(t.transfer_id || t.pending || t.split_count),
                )}
                onClick={async () => {
                  try {
                    setError(null);
                    setLinking(true);
                    await changeTransfer(
                      "link",
                      selectedItems[0],
                      selectedItems[1],
                    );
                    setSelected(new Set());
                    notify("Transfer linked");
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setLinking(false);
                    refresh();
                  }
                }}
              >
                <Link2 size={15} />
                Link transfer
              </Button>
            )}
          </div>
        )}
        <ErrorNotice error={error ?? data.error} />
        <UploadFeedback upload={receiptUpload} />
        {correction && (
          <CorrectionNotice
            key={correction.original.id + "-" + correction.revision}
            correction={correction}
            close={(undone) => {
              if (
                undone &&
                correction.filter === exportQuery &&
                Number(params.get("page") ?? 1) !== correction.page
              )
                change("page", String(correction.page));
              setCorrection(null);
            }}
          />
        )}
        {data.data?.contributionTotal != null &&
          flow &&
          params.get("currency") && (
            <p className="ledger-context">
              {flowNames[flow]} for all matches ·{" "}
              {formatMoney(
                (flow === "expense" ? -1 : 1) * data.data.contributionTotal,
                params.get("currency")!,
              )}
            </p>
          )}
        <div className="register-results">
          {data.loading && !data.data ? (
            <Loading />
          ) : items.length || ((view.grid || tagsOnly) && accounts.length) ? (
            <>
              {tagsOnly || view.grid ? (
                <TransactionGrid
                  key={data.data?.query}
                  rows={items}
                  open={openEditor}
                  findMatch={requestSignIn ? undefined : findMatch}
                  upload={receiptUpload}
                  tagsOnly={tagsOnly}
                  onSaved={fieldSaved}
                />
              ) : (
                <Register
                  items={items}
                  selected={selected}
                  check={setSelected}
                  open={openEditor}
                  findMatch={requestSignIn ? undefined : findMatch}
                  editor={editor}
                  saved={fieldSaved}
                  upload={receiptUpload}
                  sort={sort}
                  descending={descending}
                  changeSort={changeSort}
                  expense={flow === "expense"}
                />
              )}
              {!!items.length && data.data && (
                <Pagination
                  {...data.data}
                  turn={(n) => change("page", String(n))}
                />
              )}
            </>
          ) : (
            <Empty
              title={accounts.length ? "No transactions" : "No accounts"}
              detail={
                queryString
                  ? "Try a different search or clear your filters."
                  : "Import a CSV or add a transaction."
              }
              action={
                <Button
                  variant="secondary"
                  onClick={() =>
                    accounts.length ? openImport() : navigate("/accounts")
                  }
                >
                  {accounts.length ? "Import transactions" : "Add an account"}
                </Button>
              }
            />
          )}
        </div>
      </div>
      {editor && (
        <TransactionEditor
          key={JSON.stringify([editor, focusMatch])}
          preselected={preselected}
          taxCategory={taxCategory}
          startFinding={focusMatch}
          onMatchSaved={openMatch}
          transactionId={editor === "new" ? undefined : editor}
          onClose={closeEditor}
          focusAttachments={focusAttachments}
        />
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}
