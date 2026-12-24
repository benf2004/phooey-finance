import { useCallback, useMemo, useState } from "react";
import {
  Plus,
  Search,
  ChevronRight,
  Store,
  Users,
  Trash2,
  Tag,
  Globe,
  Link2,
  Check,
} from "lucide-react";
import {
  type Payee,
  displayPayee,
  merchantName,
  extractedMerchant,
  payeeFor,
  matchKey,
} from "../shared/payees";
import type { Transaction } from "../shared/models";
import { api, post, useSubmit } from "./api";
import { useWorkspace } from "./context";
import { Button, ErrorNotice, Field, PageHeading, useAsync } from "./ui";
import { FinancePanel } from "./FinancePanel";
import { FinancePicker } from "./FinancePicker";
import { CategorySymbol } from "./CategorySymbol";
import { brandUrl, sampleBrand } from "../../../../packages/shared/brands";
import { TagInput, TagPills } from "../../../../packages/shared/TagInput";
import { useTagSuggestions } from "./TransactionTags";
import "./payees.css";

const fresh = (name = ""): Payee => ({
  id: crypto.randomUUID(),
  name,
  revision: 0,
  category_id: null,
  tags: [],
  aliases: [],
  domain: "",
});
type Source = Pick<Transaction, "description" | "merchant">;
export function usePayeeName() {
  const { payees = [] } = useWorkspace();
  return useCallback((tx: Source) => displayPayee(payees, tx), [payees]);
}
export function PayeeIcon({
  name,
  search = false,
}: {
  name: string;
  search?: boolean;
}) {
  const { payees = [], demo, logoDevKey } = useWorkspace();
  const payee = payeeFor(payees, { merchant: name, description: "" });
  const value = payee?.name || name;
  const logo = demo
    ? sampleBrand(value)
    : brandUrl(logoDevKey, value, payee?.domain, !!payee || search);
  const [failed, setFailed] = useState("");
  const initials = value
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="pf-avatar"
      data-tone={value.charCodeAt(0) % 5}
    >
      {logo && failed !== logo ? (
        <img
          src={logo}
          loading="lazy"
          referrerPolicy="no-referrer"
          alt=""
          onError={() => setFailed(logo)}
        />
      ) : (
        initials || <Store size={15} />
      )}
    </span>
  );
}
export function PayeePicker({
  value,
  onChange,
  label = "Payee",
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  disabled?: boolean;
}) {
  const { payees = [] } = useWorkspace();
  const choices = payees.map((r) => ({
    value: r.name,
    label: r.name,
    keywords: r.aliases.join(" "),
    icon: <PayeeIcon name={r.name} />,
  }));
  return (
    <FinancePicker
      {...{ label, value, onChange, disabled, choices }}
      placeholder="Find or add a payee"
      allowCustom
    />
  );
}
export async function undoCategory(
  tx: Transaction,
  savedRevision: number,
  payeeId?: string,
): Promise<void> {
  await post("/undo-category", { id: tx.id, revision: savedRevision, payeeId });
}
export async function rememberPayee(
  tx: Transaction,
  categoryId: string,
  payees: Payee[] = [],
  savedRevision = tx.revision + 1,
) {
  const prior = payeeFor(payees, tx) ?? fresh(displayPayee(payees, tx));
  await post("/payees", {
    id: prior.id,
    revision: prior.revision,
    value: { ...prior, category_id: categoryId },
    correction: { id: tx.id, revision: savedRevision },
  });
  return () => undoCategory(tx, savedRevision, prior.id);
}
function EditPayee({ item, close }: { item: Payee; close: () => void }) {
  const { categories, refresh, notify } = useWorkspace();
  const [name, setName] = useState(item.name),
    [aliases, setAliases] = useState(item.aliases.join("\n")),
    [domain, setDomain] = useState(item.domain),
    [category, setCategory] = useState(item.category_id || ""),
    [tags, setTags] = useState(item.tags);
  const suggestions = useTagSuggestions();
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const submit = useSubmit();
  async function save(remove = false) {
    setBusy(true);
    setError("");
    const names = aliases
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (matchKey(name) !== matchKey(item.name) && item.name)
      names.push(item.name);
    try {
      await submit("/payees", {
        id: item.id,
        revision: item.revision,
        value: remove
          ? null
          : {
              name: name.trim(),
              aliases: [...new Set(names)].filter(
                (s) => matchKey(s) !== matchKey(name),
              ),
              category_id: category || null,
              tags,
              domain: domain.trim().toLowerCase(),
            },
      });
      refresh();
      notify(
        remove
          ? "Payee removed. Existing transactions are unchanged."
          : "Payee saved for future transactions.",
      );
      close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <FinancePanel
      title={
        item.revision ? "Edit payee" : item.name ? "Set up payee" : "New payee"
      }
      onClose={() => !busy && close()}
    >
      <form
        className="pf-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Payee name">
          <input
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Other names"
          hint="Add one bank description or alias per line."
        >
          <textarea
            rows={3}
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            placeholder="Juniper Books Downtown"
          />
        </Field>
        <Field label="Logo domain" hint="Leave blank for automatic matching.">
          <input
            autoCapitalize="none"
            spellCheck="false"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="example.com"
          />
        </Field>
        <div className="pf-caption">
          <Tag size={16} />
          Future transactions
        </div>
        <div className="field">
          <span>Default category</span>
          <FinancePicker
            label="Default category"
            value={category}
            onChange={setCategory}
            choices={[
              { value: "", label: "No default" },
              ...categories
                .filter((c) => c.type !== "transfer")
                .map((c) => ({
                  value: c.id,
                  label: c.name,
                  icon: (
                    <CategorySymbol
                      name={c.name}
                      color={c.color}
                      icon={c.icon}
                    />
                  ),
                  detail: c.type,
                })),
            ]}
          />
        </div>
        <TagInput
          label="Default tags"
          inputLabel="Default tags"
          value={tags}
          onChange={setTags}
          suggestions={suggestions}
          hint="Your existing rules take priority."
        />
        {error && <div role="alert">{error}</div>}
        {confirm ? (
          <div className="pf-confirm">
            Remove this payee’s aliases and defaults? Existing transactions will
            stay as recorded.
            <div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                busy={busy}
                onClick={() => void save(true)}
              >
                Remove payee
              </Button>
            </div>
          </div>
        ) : (
          <div className="pf-actions">
            {item.revision > 0 && (
              <Button
                variant="ghost"
                type="button"
                onClick={() => setConfirm(true)}
              >
                <Trash2 size={16} />
                Remove
              </Button>
            )}
            <Button busy={busy}>
              <Check size={16} />
              Save payee
            </Button>
          </div>
        )}
      </form>
    </FinancePanel>
  );
}
type Candidate = {
  name: string;
  merchant?: number;
  uses: number;
  last: string;
};
export default function Payees() {
  const { categories, payees = [], version, logoDevKey } = useWorkspace();
  const { data, error, loading } = useAsync(
    () => api<Candidate[]>("/payee-names"),
    [version],
  );
  const [editing, setEditing] = useState<Payee>(),
    [query, setQuery] = useState(""),
    [saved, setSaved] = useState(false),
    [limit, setLimit] = useState(50);
  const entries = useMemo(() => {
    const groups = new Map<
      string,
      { row: Payee; uses: number; last: string; search?: boolean }
    >();
    for (const row of payees)
      groups.set(matchKey(row.name), { row, uses: 0, last: "" });
    for (const c of data ?? []) {
      const existing = payeeFor(payees, { merchant: c.name, description: "" });
      const name = existing?.name ?? merchantName(c.name);
      if (!name || name.length > 200) continue;
      const k = matchKey(name);
      const group = groups.get(k) ?? {
        row: existing ?? fresh(name),
        uses: 0,
        last: "",
      };
      group.search ||= !!c.merchant || extractedMerchant(c.name);
      group.uses += c.uses;
      if (group.last < c.last) group.last = c.last;
      groups.set(k, group);
    }
    return [...groups.values()].sort(
      (a, b) =>
        b.last.localeCompare(a.last) || a.row.name.localeCompare(b.row.name),
    );
  }, [data, payees]);
  const filtered = entries.filter(
    ({ row }) =>
      (!saved || row.revision > 0) &&
      [row.name, ...row.aliases, ...row.tags].some((s) =>
        s.toLowerCase().includes(query.toLowerCase().trim()),
      ),
  );
  return (
    <div className="pf-directory">
      <PageHeading
        title="Payees"
        actions={
          <Button onClick={() => setEditing(fresh())}>
            <Plus size={16} />
            New payee
          </Button>
        }
      />
      <div className="pf-tools">
        <label>
          <Search size={17} />
          <input
            type="search"
            aria-label="Search payees"
            placeholder="Search payees"
            value={query}
            onChange={(e) => {
              setLimit(50);
              setQuery(e.target.value);
            }}
          />
        </label>
        <Button
          variant="secondary"
          aria-pressed={saved}
          onClick={() => {
            setSaved(!saved);
            setLimit(50);
          }}
        >
          <Link2 size={16} />
          Saved only
        </Button>
      </div>
      <ErrorNotice error={error} />
      <div className="pf-table" aria-busy={loading}>
        <div className="pf-line pf-header">
          <span>
            <Users size={15} />
            Payee
          </span>
          <span>Default category</span>
          <span>Tags</span>
          <span>Transactions</span>
          <span />
        </div>
        {filtered.slice(0, limit).map(({ row, uses, search }) => {
          const c = categories.find((c) => c.id === row.category_id);
          return (
            <button
              key={row.id}
              className="pf-line"
              type="button"
              onClick={() => setEditing(row)}
            >
              <span className="pf-name">
                <PayeeIcon name={row.name} search={search} />
                <span>
                  <strong>{row.name}</strong>
                  {row.aliases.length > 0 && (
                    <small>{row.aliases.join(" · ")}</small>
                  )}
                </span>
              </span>
              <span className="pf-cat">
                {c ? (
                  <>
                    <CategorySymbol
                      name={c.name}
                      color={c.color}
                      icon={c.icon}
                    />
                    {c.name}
                  </>
                ) : row.revision ? (
                  "No default"
                ) : (
                  "Set defaults"
                )}
              </span>
              <span className="pf-tags">
                {row.tags.length ? <TagPills value={row.tags} /> : "—"}
              </span>
              <span className="pf-uses">{uses}</span>
              <ChevronRight size={15} />
            </button>
          );
        })}
        {!filtered.length && !error && (
          <p className="pf-empty" role="status">
            {loading
              ? "Loading payees…"
              : query.trim()
                ? "No matching payees."
                : saved
                  ? "No saved payees."
                  : "Add a payee to recognize repeat purchases."}
          </p>
        )}
      </div>
      {filtered.length > limit && (
        <Button variant="secondary" onClick={() => setLimit(limit + 50)}>
          Show more payees
        </Button>
      )}
      {logoDevKey && (
        <p className="pf-note">
          <Globe size={15} aria-hidden="true" />
          Logos load from Logo.dev using a domain or payee name.
        </p>
      )}
      {editing && (
        <EditPayee item={editing} close={() => setEditing(undefined)} />
      )}
    </div>
  );
}
