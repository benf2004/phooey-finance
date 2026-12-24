import { useState } from "react";
import { Modal, Button } from "./ui";
import { TransactionTaxFields } from "./TransactionTaxFields";
import {
  transactionCategories,
  isTaxCategory,
} from "../shared/transaction-tax";
import { ReceiptShortcut } from "./FinanceRegister";
import type { useAttachmentUpload } from "./AttachmentUpload";
import { useSubmit, api, post } from "./api";
import { useWorkspace } from "./context";
import { CreatableLedgerGrid } from "./CreatableLedgerGrid";
import { transactionFromGrid } from "./grid-row-creation";
import { GridColumn, LedgerGrid } from "./LedgerGrid";
import type {
  Transaction,
  TransactionFieldEdit,
  TransactionInput,
} from "../shared/models";
import { amountInput, formatMoney, parseMoney, today } from "../shared/money";

export function TransactionGrid({
  rows,
  tagsOnly,
  open,
  findMatch,
  upload,
  onSaved,
}: {
  rows: Transaction[];
  tagsOnly: boolean;
  open: (id: string, attachments?: boolean, taxCategory?: string) => void;
  findMatch?: (id: string) => void;
  upload: ReturnType<typeof useAttachmentUpload>;
  onSaved: (
    row: Transaction,
    edit: TransactionFieldEdit,
    revision: number,
  ) => void;
}) {
  const { accounts, categories, refresh } = useWorkspace();
  const submit = useSubmit();
  const choices = transactionCategories(categories);
  type Selection = { jurisdiction: string; year: number; original: null };
  const [prompt, setPrompt] = useState<{
    description: string;
    year: string;
    jurisdiction: string;
    finish: (value: Selection | null) => void;
  }>();
  function finishTax(value: Selection | null) {
    prompt?.finish(value);
    setPrompt(undefined);
  }
  async function patch(row: Transaction, edit: TransactionFieldEdit) {
    try {
      const result = await submit<{ revision: number }>(
        "/transactions/" + row.id,
        { edit, revision: row.revision },
        "PATCH",
      );
      onSaved(row, edit, result.revision);
    } catch (e) {
      refresh();
      throw e;
    }
  }
  async function editDetails(
    row: Transaction,
    changes: Partial<TransactionInput>,
  ) {
    const url = "/transactions/" + row.id;
    try {
      const full = await api<
        Transaction & { splits: TransactionInput["splits"] }
      >(url);
      if (full.revision !== row.revision)
        throw Error(
          "This transaction changed. Press Esc and reopen the cell to see the latest value.",
        );
      await submit(
        url,
        {
          transaction: {
            ...full,
            reviewed: !!full.reviewed,
            pending: !!full.pending,
            ...changes,
          },
          revision: row.revision,
        },
        "PUT",
      );
    } finally {
      refresh();
    }
  }
  const cols: GridColumn<Transaction>[] = [
    {
      key: "posted",
      title: "Date",
      type: "date",
      value: (r) => r.posted,
      save: (r, v) => editDetails(r, { posted: v }),
      locked: (r) => !!r.transfer_id,
    },
    {
      key: "description",
      title: "Description",
      value: (r) => r.description,
      save: (r, v) => patch(r, { field: "description", value: v }),
    },
    {
      key: "tags",
      title: "Tags",
      value: (r) => JSON.stringify(r.tags),
      display: (r) =>
        r.tags.length ? (
          <span className="grid-chips">
            {r.tags.map((t) => (
              <span key={t}>{t}</span>
            ))}
          </span>
        ) : (
          "Add tags"
        ),
      type: "tags",
      save: (r, v) => patch(r, { field: "tags", value: JSON.parse(v) }),
    },
    { key: "account", title: "Account", value: (r) => r.account_name },
    {
      key: "amount",
      title: "Amount",
      type: "number",
      value: (r) => amountInput(r.amount),
      display: (r) => formatMoney(r.amount, r.currency) + " " + r.currency,
      locked: (r) => !!r.transfer_id || !!r.split_count,
      save: (r, v) => editDetails(r, { amount: parseMoney(v) }),
    },
    {
      key: "category",
      title: "Category",
      value: (r) => r.category_id ?? "",
      display: (r) => {
        if (r.split_count) return r.transfer_id ? "Split transfer" : "Split";
        if (!r.transfer_id && r.type !== "transfer")
          return r.category_name ?? "Uncategorized";
        const label = r.transfer_id ? "Linked transfer" : "Transfer";
        if (!findMatch) return label;
        const match = !r.transfer_id && !r.pending && r.amount !== 0;
        const action = match ? "Link matching transaction" : label;
        return (
          <button
            type="button"
            className="text-link"
            aria-label={action + " for " + r.description}
            onClick={(event) => {
              event.stopPropagation();
              if (match) findMatch(r.id);
              else open(r.id);
            }}
          >
            {match ? "Link transfer" : label}
          </button>
        );
      },
      options: [
        { value: "", label: "Uncategorized" },
        ...choices.map((c) => ({ value: c.id, label: c.name })),
      ],
      locked: (r) =>
        !!r.split_count || !!r.transfer_id || r.type === "transfer",
      save: async (r, v) => {
        if (isTaxCategory(choices.find((c) => c.id === v)))
          return open(r.id, false, v);
        return patch(r, { field: "category_id", value: v || null });
      },
    },
    {
      key: "merchant",
      title: "Merchant",
      value: (r) => r.merchant,
      save: (r, v) => patch(r, { field: "merchant", value: v }),
    },
    {
      key: "notes",
      title: "Notes",
      value: (r) => r.notes,
      save: (r, v) => patch(r, { field: "notes", value: v }),
    },
    {
      key: "receipts",
      title: "Receipts",
      width: 85,
      value: (r) => String(r.attachment_count),
      display: (r) => (
        <div
          className="sheet-receipt"
          onClick={(event) => event.stopPropagation()}
        >
          <ReceiptShortcut tx={r} open={open} upload={upload} />
        </div>
      ),
    },
    {
      key: "reviewed",
      title: "Review",
      value: (r) => String(r.reviewed),
      options: [
        { value: "1", label: "Reviewed" },
        { value: "0", label: "Needs review" },
      ],
      save: (r, v) => patch(r, { field: "reviewed", value: v === "1" }),
    },
  ];
  if (tagsOnly)
    return (
      <LedgerGrid
        rows={rows}
        columns={cols.filter((c) =>
          ["description", "tags", "account", "posted"].includes(c.key),
        )}
        label="Tag assignments spreadsheet"
      />
    );
  const grid = (
    <CreatableLedgerGrid
      rows={rows}
      columns={cols}
      label="Transactions spreadsheet"
      creation={{
        defaults: () => ({
          posted: today(),
          description: "",
          tags: '["Business"]',
          account: accounts.length === 1 ? accounts[0].id : "",
          amount: "",
          category: "",
          merchant: "",
          notes: "",
          reviewed: "1",
        }),
        required: ["description", "account", "posted", "amount"],
        fields: {
          account: {
            editable: true,
            options: [
              { value: "", label: "Choose account" },
              ...accounts
                .filter((a) => !a.archived)
                .map((a) => ({
                  value: a.id,
                  label: a.name + " · " + a.currency,
                })),
            ],
          },
        },
        reload: (id) => api<Transaction>("/transactions/" + id),
        create: async (values, requestKey) => {
          const transaction = transactionFromGrid(values, choices);
          let taxPayment;
          if (isTaxCategory(choices.find((c) => c.id === values.category))) {
            taxPayment = await new Promise<Selection | null>((finish) =>
              setPrompt({
                year: transaction.posted.slice(0, 4),
                jurisdiction: "",
                description: transaction.description,
                finish,
              }),
            );
            if (!taxPayment)
              throw Error(
                "Payment canceled. Change the category or retry to save this row.",
              );
          }
          if (values.tags === '["Business"]') delete transaction.tags;
          const result = await post<{ id: string }>(
            "/transactions",
            { ...transaction, taxPayment },
            "POST",
            requestKey,
          );
          const record = await api<Transaction>("/transactions/" + result.id);
          refresh();
          return record;
        },
      }}
    />
  );
  return (
    <>
      {grid}
      {prompt && (
        <Modal title="Record tax payment" onClose={() => finishTax(null)}>
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              finishTax({
                year: Number(prompt.year),
                jurisdiction: prompt.jurisdiction,
                original: null,
              });
            }}
          >
            <strong>{prompt.description}</strong>
            <TransactionTaxFields
              jurisdiction={prompt.jurisdiction}
              year={prompt.year}
              setJurisdiction={(jurisdiction) =>
                setPrompt({ ...prompt, jurisdiction })
              }
              setTaxYear={(year) => setPrompt({ ...prompt, year })}
            />
            <div className="form-footer">
              <Button
                variant="secondary"
                type="button"
                onClick={() => finishTax(null)}
              >
                Cancel
              </Button>
              <Button type="submit">Save tax payment</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
