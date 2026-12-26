import {
  iconCatalog,
  iconLabel,
} from "../../../../../packages/shared/icons/catalog";
import { IconGrid } from "../../../../../packages/shared/icons/IconGrid";
import { AccountPicker, CategoryPicker } from "../FinancePicker";
import { categoryIcons, CategorySymbol } from "../CategorySymbol";
import { requestSignIn } from "../preview";
import { ViewSwitch, useGridView } from "../LedgerGrid";
import { CatalogGrid } from "../CatalogGrid";
import { useRef, useState } from "react";
import {
  ChevronDown,
  Plus,
  Pencil,
  Trash2,
  Workflow,
  Shapes,
} from "lucide-react";
import { useWorkspace } from "../context";
import { api, post, useSubmit } from "../api";
import {
  PageHeading,
  Panel,
  Button,
  Field,
  Modal,
  ErrorNotice,
  Loading,
  MoneyInput,
  useAsync,
} from "../ui";
import type { Category, Rule } from "../../shared/models";
import { TransactionAmount } from "../TransactionAmount";
import { formatEnumLabel } from "../labels";
function useRuleDeletion(onDeleted?: () => void) {
  const { refresh, notify } = useWorkspace();
  const submit = useSubmit();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: string, name: string) => {
    if (pending.current) return;
    if (
      !confirm(
        `Delete rule “${name}”? Existing transactions and their categories will stay. This rule will no longer categorize future transactions.`,
      )
    )
      return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await submit("/rules/" + encodeURIComponent(id), {}, "DELETE");
      refresh();
      notify("Rule deleted");
      onDeleted?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { busy, error, remove };
}
export default function Categories() {
  const view = useGridView("categories");
  const { categories, version, refresh, notify } = useWorkspace();
  const [tab, setTab] = useState("categories"),
    [edit, setEdit] = useState<Category | null | undefined>(),
    [rule, setRule] = useState<Rule | null | undefined>(),
    [error, setError] = useState<string | null>(null);
  const rules = useAsync(() => api<Rule[]>("/rules"), [version]);
  const deletion = useRuleDeletion();
  return (
    <>
      <PageHeading
        title="Categories & rules"
        actions={
          <Button
            onClick={() =>
              tab === "categories" ? setEdit(null) : setRule(null)
            }
          >
            <Plus size={16} />
            New {tab === "categories" ? "category" : "rule"}
          </Button>
        }
      />
      <div className="tabs">
        <button
          className={tab === "categories" ? "active" : ""}
          aria-pressed={tab === "categories"}
          onClick={() => setTab("categories")}
        >
          <Shapes size={16} /> Categories{" "}
          <span className="badge-count">{categories.length}</span>
        </button>
        <button
          className={tab === "rules" ? "active" : ""}
          aria-pressed={tab === "rules"}
          onClick={() => setTab("rules")}
        >
          <Workflow size={16} /> Categorization rules{" "}
          <span className="badge-count">{rules.data?.length ?? 0}</span>
        </button>
      </div>
      <ViewSwitch {...view} normal="List" />
      <ErrorNotice error={deletion.error ?? error ?? rules.error} />
      {view.grid ? (
        <CatalogGrid
          table={tab === "categories" ? "categories" : "rules"}
          rules={rules.data ?? []}
        />
      ) : tab === "categories" ? (
        <div className="panel table-scroll">
          <table className="category-list">
            <thead>
              <tr>
                <th>Category</th>
                <th>Type</th>
                <th>Tax treatment</th>
              </tr>
            </thead>
            <tbody>
              {!categories.length && (
                <tr>
                  <td colSpan={3} className="muted">
                    No categories. Add one to get started.
                  </td>
                </tr>
              )}
              {categories.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button
                      className="category-edit"
                      aria-label={"Edit " + c.name}
                      onClick={() => setEdit(c)}
                    >
                      <CategorySymbol {...c} />
                      <span>{c.name}</span>
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                  </td>
                  <td>
                    <span className="badge neutral">
                      {formatEnumLabel(c.type)}
                    </span>
                  </td>
                  <td>{formatEnumLabel(c.tax_treatment)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Panel
          title="Rules"
          caption="First matching rule wins. Manual edits always take priority."
        >
          {rules.data?.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Priority</th>
                    <th>Rule</th>
                    <th>Matches</th>
                    <th>Category</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rules.data.map((r) => (
                    <tr key={r.id}>
                      <td>{r.priority}</td>
                      <td>
                        {r.name}
                        <small>{r.enabled ? "Enabled" : "Disabled"}</small>
                      </td>
                      <td>
                        {r.match_field} contains “{r.pattern}”
                      </td>
                      <td>
                        {categories
                          .filter((c) => c.id === r.category_id)
                          .map((c) => (
                            <span className="category-inline" key={c.id}>
                              <CategorySymbol {...c} />
                              {c.name}
                            </span>
                          ))}
                      </td>
                      <td>
                        <div className="actions">
                          <button
                            type="button"
                            className="icon-button"
                            disabled={deletion.busy}
                            aria-label={`Preview and edit rule: ${r.name}`}
                            title={`Preview and edit rule: ${r.name}`}
                            onClick={() => setRule(r)}
                          >
                            <Pencil size={15} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            disabled={deletion.busy}
                            aria-label={`Delete rule: ${r.name}`}
                            title={`Delete rule: ${r.name}`}
                            onClick={() => void deletion.remove(r.id, r.name)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : rules.loading ? (
            <Loading />
          ) : !rules.error && (
            <p className="panel-body muted">No categorization rules yet.</p>
          )}
        </Panel>
      )}
      {edit !== undefined && (
        <CategoryEditor
          category={edit}
          onClose={() => setEdit(undefined)}
          onSaved={() => {
            refresh();
            notify("Category saved");
            setEdit(undefined);
          }}
        />
      )}
      {rule !== undefined && (
        <RuleEditor rule={rule} onClose={() => setRule(undefined)} />
      )}
    </>
  );
}
const icons = [
  { id: "", label: "Automatic", keywords: "automatic reset default" },
  ...iconCatalog("finance", Object.keys(categoryIcons)),
];

function CategoryEditor({
  category,
  onClose,
  onSaved,
}: {
  category: Category | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const submit = useSubmit();
  const [pickingIcon, setPickingIcon] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeIcons() {
    setPickingIcon(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const [data, setData] = useState({
      name: category?.name ?? "",
      type: category?.type ?? "expense",
      tax_treatment: category?.tax_treatment ?? "personal",
      color: category?.color ?? "#28634a",
      icon: category?.icon ?? "",
    }),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  return (
    <Modal
      title={category ? "Edit category" : "Add category"}
      onClose={onClose}
    >
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await submit(
              category ? "/categories/" + category.id : "/categories",
              data,
              category ? "PUT" : "POST",
            );
            onSaved();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Name">
          <input
            required
            value={data.name}
            onChange={(e) => setData({ ...data, name: e.target.value })}
          />
        </Field>
        <div className="field-row">
          <Field label="Type">
            <select
              value={data.type}
              onChange={(e) =>
                setData({ ...data, type: e.target.value as typeof data.type })
              }
            >
              {["expense", "income", "transfer"].map((v) => (
                <option key={v} value={v}>
                  {formatEnumLabel(v)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tax treatment">
            <select
              value={data.tax_treatment}
              onChange={(e) =>
                setData({
                  ...data,
                  tax_treatment: e.target.value as typeof data.tax_treatment,
                })
              }
            >
              {[
                "personal",
                "business_income",
                "business_expense",
                "tax_payment",
                "excluded",
              ].map((v) => (
                <option value={v} key={v}>
                  {formatEnumLabel(v)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="field-row">
          <Field label="Icon">
            <div className="finance-picker">
              <button
                type="button"
                ref={trigger}
                className="choice-trigger"
                aria-label="Category icon"
                aria-expanded={pickingIcon}
                onClick={() => setPickingIcon(!pickingIcon)}
              >
                <CategorySymbol {...data} />
                <span>{iconLabel(data.icon)}</span>
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            </div>
          </Field>
          <Field label="Color">
            <input
              type="color"
              value={data.color}
              onChange={(e) => setData({ ...data, color: e.target.value })}
            />
          </Field>
        </div>
        {pickingIcon && (
          <IconGrid
            icons={icons}
            value={data.icon}
            onChange={(icon) => {
              setData({ ...data, icon });
              closeIcons();
            }}
            onClose={closeIcons}
            renderIcon={(icon) => <CategorySymbol {...data} icon={icon} />}
          />
        )}
        <ErrorNotice error={error} />
        <div className="form-footer">
          <Button variant="secondary" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy}>Save category</Button>
        </div>
      </form>
    </Modal>
  );
}
function RuleEditor({
  rule,
  onClose,
}: {
  rule: Rule | null;
  onClose: () => void;
}) {
  const submit = useSubmit();
  const deletion = useRuleDeletion(onClose);
  const { categories, refresh, notify } = useWorkspace();
  const [data, setData] = useState({
      name: rule?.name ?? "",
      pattern: rule?.pattern ?? "",
      priority: rule?.priority ?? 100,
      enabled: !!(rule?.enabled ?? true),
      match_field: rule?.match_field ?? "description",
      account_id: rule?.account_id ?? null,
      min_amount: rule?.min_amount ?? null,
      max_amount: rule?.max_amount ?? null,
      direction: rule?.direction ?? "any",
      category_id: rule?.category_id ?? categories[0]?.id ?? "",
    }),
    [error, setError] = useState<string | null>(null),
    [saving, setBusy] = useState(false),
    [preview, setPreview] = useState<{
      matches: {
        id: string;
        description: string;
        amount: number;
        revision: number;
        currency: string;
      }[];
      total: number;
      limited: boolean;
    } | null>(null),
    [ruleId, setRuleId] = useState(rule?.id);
  const busy = saving || deletion.busy;
  const change = (patch: Partial<typeof data>) => {
    setData({ ...data, ...patch });
    setPreview(null);
  };
  return (
    <Modal
      title={ruleId ? "Edit rule" : "Add rule"}
      onClose={() => {
        if (!busy) onClose();
      }}
      wide
    >
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (requestSignIn) return requestSignIn();
          if (busy) return;
          setBusy(true);
          try {
            const saved = await submit<{ id: string }>(
              ruleId ? "/rules/" + ruleId : "/rules",
              data,
              ruleId ? "PUT" : "POST",
            );
            setRuleId(saved.id);
            refresh();
            notify("Rule saved");
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field-row">
          <Field label="Rule name">
            <input
              required
              value={data.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </Field>
          <Field label="Priority (lower runs first)">
            <input
              required
              type="number"
              min="0"
              max="10000"
              value={data.priority}
              onChange={(e) => change({ priority: Number(e.target.value) })}
            />
          </Field>
        </div>
        <div className="field-row">
          <Field label="Match field">
            <select
              value={data.match_field}
              onChange={(e) =>
                change({
                  match_field: e.target.value as typeof data.match_field,
                })
              }
            >
              <option value="description">Description</option>
              <option value="merchant">Merchant</option>
            </select>
          </Field>
          <Field label="Contains (case insensitive)">
            <input
              required
              value={data.pattern}
              onChange={(e) => change({ pattern: e.target.value })}
              placeholder="e.g. Adobe"
            />
          </Field>
        </div>
        <div className="field-row">
          <Field label="Account">
            <AccountPicker
              label="Account"
              empty="Any account"
              value={data.account_id ?? ""}
              onChange={(account_id) =>
                change({ account_id: account_id || null })
              }
            />
          </Field>
          <Field label="Direction">
            <select
              value={data.direction}
              onChange={(e) =>
                change({ direction: e.target.value as typeof data.direction })
              }
            >
              <option value="any">Any direction</option>
              <option value="in">Money in</option>
              <option value="out">Money out</option>
            </select>
          </Field>
        </div>
        <div className="field-row">
          <Field label="Minimum amount (optional)">
            <input
              type="number"
              step="0.01"
              value={data.min_amount === null ? "" : data.min_amount / 100}
              onChange={(e) =>
                change({
                  min_amount: e.target.value
                    ? Math.round(Number(e.target.value) * 100)
                    : null,
                })
              }
            />
          </Field>
          <Field label="Maximum amount (optional)">
            <input
              type="number"
              step="0.01"
              value={data.max_amount === null ? "" : data.max_amount / 100}
              onChange={(e) =>
                change({
                  max_amount: e.target.value
                    ? Math.round(Number(e.target.value) * 100)
                    : null,
                })
              }
            />
          </Field>
        </div>
        <Field label="Assign category">
          <CategoryPicker
            label="Assign category"
            value={data.category_id}
            empty=""
            onChange={(category_id) => change({ category_id })}
          />
        </Field>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={data.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />
          Rule enabled
        </label>
        <ErrorNotice error={deletion.error ?? error} />
        <div className="actions">
          {ruleId && (
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              busy={deletion.busy}
              onClick={() => void deletion.remove(ruleId, data.name)}
            >
              <Trash2 size={15} aria-hidden="true" />
              Delete rule
            </Button>
          )}
          <Button
            variant="secondary"
            type="button"
            busy={busy}
            onClick={async () => {
              if (requestSignIn) return requestSignIn();
              setBusy(true);
              try {
                setPreview(await post("/rules/preview", data));
                setError(null);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Preview matches
          </Button>
          <Button busy={busy} type="submit">
            Save rule
          </Button>
        </div>
        {preview && (
          <div>
            <h3>
              {preview.total} matching transactions{" "}
              {preview.limited ? "(first 5,000 scanned)" : ""}
            </h3>
            <p className="inline-note">
              Manually edited and split transactions are excluded. Preview does
              not change your ledger.
            </p>
            <div className="import-preview">
              <table>
                <tbody>
                  {preview.matches.slice(0, 500).map((t) => (
                    <tr key={t.id}>
                      <td>{t.description}</td>
                      <td className="money">
                        <TransactionAmount
                          amount={t.amount}
                          currency={t.currency}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={!ruleId || !preview.total}
              busy={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const saved = await submit<{ id: string }>(
                    ruleId ? "/rules/" + ruleId : "/rules",
                    data,
                    ruleId ? "PUT" : "POST",
                  );
                  const result = await post<{ updated: number }>(
                    "/rules/" + saved.id + "/apply",
                    {
                      items: preview.matches
                        .slice(0, 500)
                        .map((t) => ({ id: t.id, revision: t.revision })),
                    },
                  );
                  notify(`${result.updated} transactions categorized`);
                  refresh();
                  onClose();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save and apply to {Math.min(500, preview.total)} matches
            </Button>
          </div>
        )}
      </form>
    </Modal>
  );
}
