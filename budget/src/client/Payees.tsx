import { TagPills } from "../../../packages/shared/TagInput";
import { useMemo, useState } from "react";
import {
  ArrowDown,
  Bell,
  Shapes,
  Search,
  Plus,
  Store,
  Tag as TagIcon,
  ArrowRight,
  Eye,
  ArrowUp,
  History,
  ListFilter,
  Merge,
  Tags,
  WandSparkles,
} from "lucide-react";
import type { Payee, Tag, Rule, Transaction } from "../model";
import {
  orderedRules,
  parseTags,
  cleanList,
  previewRun,
  findPayee,
} from "../server/categorization";
import {
  money,
  calendarDate,
  describeError,
  inputFor,
  amountFor,
  transactionLabel,
} from "./format";
import { Dialog } from "./shared";
import {
  AccountPicker,
  CategoryPicker,
  PayeePicker,
  PayeeSelect,
} from "./Pickers";
import { useBudget } from "./workspace";
import { PayeeIcon } from "./LedgerIcons";
import { CategoryTree } from "./CategoryTree";
import { CategoryForm } from "./Targets";
import "./organize.css";
import { CategoryIcon, IconBadge, avatarColor } from "./CategoryIcon";
import { tagNames, TagField, tone, HistoryControls } from "./LedgerFields";
import "./payee-dialog.css";

function PayeeForm({
  item,
  observed,
  history,
}: {
  item?: Payee;
  observed?: string;
  history: Transaction[];
}) {
  const { data, save, close, edit, go } = useBudget();
  const [p, set] = useState<Payee>(
    item ?? { name: observed ?? "", aliases: [], id: crypto.randomUUID() },
  );
  const [aliases, alias] = useState(p.aliases.join(", "));
  const [tags, tag] = useState(p.tags?.join(", ") ?? "");
  const [merge, target] = useState("");
  const [confirm, show] = useState(false);
  if (confirm)
    return (
      <Dialog
        title="Merge payees"
        action="Merge payees"
        danger
        close={close}
        onSave={() => save({ kind: "mergePayees", from: p.id, to: merge })}
      >
        Combine {p.name} and its aliases into{" "}
        {data.payees?.find((a) => a.id === merge)?.name}? This updates existing
        transactions and cannot be undone.
      </Dialog>
    );
  return (
    <Dialog
      panel
      title={!edit ? p.name : item ? "Edit payee" : observed || "Add payee"}
      action={edit ? "Save payee" : undefined}
      close={close}
      onSave={
        edit
          ? () =>
              save({
                kind: "payee",
                value: {
                  ...p,
                  tags: parseTags(tags),
                  aliases: cleanList([
                    ...parseTags(aliases),
                    ...(observed && observed !== p.name ? [observed] : []),
                  ]),
                },
              })
          : undefined
      }
    >
      {edit ? (
        <fieldset className="stack">
          <div className="pair">
            <label>
              Name
              <input
                data-focus
                required
                maxLength={100}
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
            </label>
            <label>
              Default category
              <CategoryPicker
                label="Default category"
                empty="None"
                include={p.categoryId}
                value={p.categoryId ?? ""}
                disabled={!edit}
                onChange={(categoryId) =>
                  set({ ...p, categoryId: categoryId || undefined })
                }
              />
            </label>
          </div>
          <details className="dialog-fold">
            <summary>
              <Tags aria-hidden="true" color="#8851dd" />
              Aliases, tags, location &amp; logo
            </summary>
            <div className="stack">
              <div className="pair">
                <label>
                  Bank aliases
                  <input
                    placeholder="Comma separated"
                    value={aliases}
                    onChange={(e) => alias(e.target.value)}
                  />
                </label>
                <TagField value={tags} onChange={tag} label="Default tags" />
                <label>
                  Location
                  <input
                    value={p.location ?? ""}
                    onChange={(e) =>
                      set({ ...p, location: e.target.value || undefined })
                    }
                  />
                </label>
                <label>
                  Logo URL
                  <input
                    type="url"
                    placeholder="https://"
                    value={p.logo ?? ""}
                    onChange={(e) =>
                      set({ ...p, logo: e.target.value || undefined })
                    }
                  />
                </label>
              </div>
              {p.logo && /^https?:\/\//i.test(p.logo) && (
                <a href={p.logo} rel="noopener noreferrer" target="_blank">
                  View logo
                </a>
              )}
            </div>
          </details>
        </fieldset>
      ) : (
        <div className="stack">
          <div className="line">
            <span>Default category</span>
            {data.categories.find((c) => c.id === p.categoryId)?.name ?? "None"}
          </div>
          <div className="line">
            <span>Tags</span>
            {tags ? <TagPills value={parseTags(tags)} /> : "None"}
          </div>
          <div className="line">
            <span>Aliases</span>
            {aliases || "None"}
          </div>
          {p.location && (
            <div className="line">
              <span>Location</span>
              {p.location}
            </div>
          )}
        </div>
      )}
      {!!history.length && (
        <details className="dialog-fold">
          <summary>
            <History aria-hidden="true" color="#008b79" />
            Recent activity ({history.length})
          </summary>
          <div className="stack">
            {history.slice(0, 4).map((t) => (
              <div className="line" key={t.id}>
                <span>{calendarDate(t.date, true)}</span>
                <span>{transactionLabel(t, data.categories)}</span>
                <span className={tone(t)}>
                  {money(
                    t.amount,
                    data.accounts.find((a) => a.id === t.accountId)!.currency,
                  )}
                </span>
              </div>
            ))}
            <button
              type="button"
              className="link"
              onClick={() => {
                close();
                go("transactions", { sourceIds: history.map((t) => t.id) });
              }}
            >
              See all {history.length} transactions
            </button>
          </div>
        </details>
      )}
      {edit && item && (data.payees?.length ?? 0) > 1 && (
        <details className="dialog-fold">
          <summary>
            <Merge aria-hidden="true" />
            Merge into another payee
          </summary>
          <div className="pair">
            <PayeeSelect
              label="Merge destination"
              empty="Choose payee"
              payees={(data.payees ?? []).filter((a) => a.id !== p.id)}
              value={merge}
              onChange={target}
            />
            <button
              type="button"
              className="secondary"
              disabled={!merge}
              onClick={() => show(true)}
            >
              Review merge
            </button>
          </div>
        </details>
      )}
    </Dialog>
  );
}
function TagForm({ item, observed }: { item?: Tag; observed?: string }) {
  const { save, close } = useBudget();
  const [name, set] = useState(item?.name ?? observed ?? "");
  const [reminder, remind] = useState(item?.reminder ?? "");
  return (
    <Dialog
      panel
      title={item ? "Edit tag" : "Add tag"}
      action="Save tag"
      close={close}
      onSave={() =>
        save({
          kind: "tag",
          value: {
            id: item?.id ?? crypto.randomUUID(),
            name,
            reminder: reminder || undefined,
          },
        })
      }
    >
      <div className="pair">
        <label>
          Name
          <input
            data-focus
            required
            pattern="[^,]+"
            disabled={!!observed && !item}
            maxLength={70}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          Reminder date
          <input
            type="date"
            value={reminder}
            onChange={(e) => remind(e.target.value)}
          />
        </label>
      </div>
    </Dialog>
  );
}
function RuleForm({ rule }: { rule?: Rule }) {
  const { data, save, close, demo } = useBudget();
  const [r, set] = useState<Rule>(
    rule ?? { id: crypto.randomUUID(), match: "", categoryId: "" },
  );
  const currency =
    data.accounts.find((a) => a.id === r.accountId)?.currency ??
    data.settings.currency;
  const [min, lower] = useState(
    r.minAmount === undefined ? "" : inputFor(r.minAmount, currency),
  );
  const [max, upper] = useState(
    r.maxAmount === undefined ? "" : inputFor(r.maxAmount, currency),
  );
  const [tags, tag] = useState(r.tags?.join(", ") ?? "");
  const [remove, del] = useState(false);
  const conditions = [
    r.merchant,
    r.noteMatch,
    r.accountId,
    r.groupId,
    r.source,
    r.day,
    min,
    max,
  ].filter(Boolean).length;
  const actions = [tags, r.setNote, r.exclude !== undefined].filter(
    Boolean,
  ).length;
  if (remove)
    return (
      <Dialog
        title="Delete rule"
        danger
        close={close}
        action="Delete rule"
        onSave={() => save({ kind: "delete", entity: "rule", id: r.id })}
      >
        Keep existing transactions and stop applying this rule?
      </Dialog>
    );
  return (
    <Dialog
      panel
      title={rule ? "Edit rule" : "Add rule"}
      action={rule ? "Save rule" : "Add rule"}
      close={close}
      onSave={() =>
        save({
          kind: "rule",
          value: {
            ...r,
            minAmount: min ? amountFor(min, currency, true) : undefined,
            maxAmount: max ? amountFor(max, currency, true) : undefined,
            tags: parseTags(tags),
          },
        })
      }
    >
      <fieldset className="stack">
        <legend>Match all conditions</legend>
        <div className="pair compact-fields">
          <label>
            Payee contains
            <input
              data-focus
              maxLength={200}
              value={r.match}
              onChange={(e) => set({ ...r, match: e.target.value })}
            />
          </label>
          <label>
            Type
            <select
              value={r.type ?? ""}
              onChange={(e) =>
                set({
                  ...r,
                  type: (e.target.value as Rule["type"]) || undefined,
                })
              }
            >
              <option value="">Any</option>
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </label>
        </div>
        <details className="dialog-fold">
          <summary>
            <ListFilter aria-hidden="true" /> More conditions
            {conditions > 0 && " (" + conditions + ")"}
          </summary>
          <div className="stack">
            <div className="pair compact-fields">
              <label>
                Bank name contains
                <input
                  value={r.merchant ?? ""}
                  onChange={(e) =>
                    set({ ...r, merchant: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Note contains
                <input
                  value={r.noteMatch ?? ""}
                  onChange={(e) =>
                    set({ ...r, noteMatch: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Account
                <AccountPicker
                  label="Account"
                  empty="Any"
                  include={r.accountId}
                  value={r.accountId ?? ""}
                  onChange={(accountId) =>
                    set({ ...r, accountId: accountId || undefined })
                  }
                />
              </label>
              <label>
                Account group
                <select
                  value={r.groupId ?? ""}
                  onChange={(e) =>
                    set({ ...r, groupId: e.target.value || undefined })
                  }
                >
                  <option value="">Any</option>
                  {[
                    ...new Set(
                      data.accounts.map((a) => a.groupId).filter(Boolean),
                    ),
                  ].map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </label>
              <label>
                Source
                <select
                  value={r.source ?? ""}
                  onChange={(e) =>
                    set({
                      ...r,
                      source: (e.target.value as Rule["source"]) || undefined,
                    })
                  }
                >
                  <option value="">Any</option>
                  <option value="manual">Manual</option>
                  <option value="csv">File</option>
                  {!demo && (
                    <>
                      <option value="simplefin">SimpleFIN</option>
                      <option value="lunchflow">Lunch Flow</option>
                    </>
                  )}
                </select>
              </label>
              <label>
                Day of month
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={r.day ?? ""}
                  onChange={(e) =>
                    set({ ...r, day: Number(e.target.value) || undefined })
                  }
                />
              </label>
              <label>
                Minimum ({currency})
                <input
                  inputMode="decimal"
                  value={min}
                  onChange={(e) => lower(e.target.value)}
                />
              </label>
              <label>
                Maximum ({currency})
                <input
                  inputMode="decimal"
                  value={max}
                  onChange={(e) => upper(e.target.value)}
                />
              </label>
            </div>
          </div>
        </details>
      </fieldset>
      <fieldset className="stack">
        <legend>Then apply</legend>
        <div className="pair">
          <label>
            Category
            <CategoryPicker
              label="Category"
              empty="Unchanged"
              include={r.categoryId}
              value={r.categoryId}
              onChange={(categoryId) => set({ ...r, categoryId })}
            />
          </label>
          <label>
            Set payee
            <PayeePicker
              label="Set payee"
              maxLength={100}
              empty="Unchanged"
              value={r.setPayee ?? ""}
              onChange={(setPayee) =>
                set({ ...r, setPayee: setPayee || undefined })
              }
            />
          </label>
        </div>
        <details className="dialog-fold">
          <summary>
            <WandSparkles aria-hidden="true" color="#8851dd" /> More actions
            {actions > 0 && " (" + actions + ")"}
          </summary>
          <div className="stack">
            <div className="pair">
              <TagField value={tags} onChange={tag} label="Add tags" />
              <label>
                Set note
                <input
                  value={r.setNote ?? ""}
                  onChange={(e) =>
                    set({ ...r, setNote: e.target.value || undefined })
                  }
                />
              </label>
              <label>
                Budget
                <select
                  value={r.exclude === undefined ? "" : String(r.exclude)}
                  onChange={(e) =>
                    set({
                      ...r,
                      exclude: e.target.value
                        ? e.target.value === "true"
                        : undefined,
                    })
                  }
                >
                  <option value="">Unchanged</option>
                  <option value="true">Exclude</option>
                  <option value="false">Include</option>
                </select>
              </label>
            </div>
          </div>
        </details>
      </fieldset>
      {rule && (
        <button
          className="quiet negative"
          type="button"
          onClick={() => del(true)}
        >
          Delete rule
        </button>
      )}
    </Dialog>
  );
}
function Preview({ rule }: { rule: Rule }) {
  const { data, save, close, demo } = useBudget();
  const rows = useMemo(() => previewRun(data, rule), [data, rule]);
  const [checked, check] = useState(rows.map((e) => e.before.id));
  const summary = (t: Transaction) =>
    [
      t.payee,
      transactionLabel(t, data.categories),
      t.tags?.join(", "),
      t.excluded ? "Excluded" : "",
      t.note,
      t.location,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Dialog
      panel
      title="Review matches"
      close={close}
      action={checked.length ? "Apply to " + checked.length : undefined}
      onSave={
        checked.length
          ? () => save({ kind: "applyRule", ruleId: rule.id, ids: checked })
          : undefined
      }
    >
      {!rows.length ? (
        <p>No existing transactions would change.</p>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={checked.length === rows.length}
            onChange={(e) =>
              check(e.target.checked ? rows.map((r) => r.before.id) : [])
            }
          />
          Select all
        </label>
      )}
      {rows.map(({ before, after }) => (
        <label key={before.id} className="check">
          <input
            type="checkbox"
            checked={checked.includes(before.id)}
            onChange={(e) =>
              check(
                e.target.checked
                  ? [...checked, before.id]
                  : checked.filter((id) => id !== before.id),
              )
            }
          />
          <span>
            {calendarDate(before.date, true)} ·{" "}
            {money(
              before.amount,
              data.accounts.find((a) => a.id === before.accountId)!.currency,
            )}
            <small>{summary(before)}</small>
            <strong>{summary(after)}</strong>
          </span>
        </label>
      ))}
    </Dialog>
  );
}
const tabs = [
  ["organize", "Categories", "category", Shapes],
  ["payees", "Payees", "payee", Store],
  ["rules", "Rules", "rule", WandSparkles],
  ["tags", "Tags", "tag", Tags],
] as const;
type Tab = (typeof tabs)[number][0];
function includes(query: string, ...values: (string | undefined)[]) {
  const haystack = values.join(" ").toLocaleLowerCase();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((term) => haystack.includes(term));
}
export function Payees({
  tab = "organize",
  branch,
}: {
  tab?: Tab;
  branch?: string;
}) {
  const { data, open, edit, go } = useBudget();
  const [search, setSearch] = useState<Partial<Record<Tab, string>>>({});
  const query = search[tab] ?? "";
  const [archived, archive] = useState(false);
  const [status, filter] = useState("");
  const [, title, singular] = tabs.find(([id]) => id === tab)!;
  const hint = "Search " + title.toLowerCase();
  return (
    <section className="org-root">
      <div className="org-tabs" role="group" aria-label="Organize sections">
        {tabs.map(([id, label, , Icon]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => go(id)}>
            <Icon aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <div className="org-toolbar">
        <div className="org-search">
          <Search aria-hidden />
          <input
            type="search"
            aria-label={hint}
            placeholder={tab === "payees" ? "Search payees and aliases" : hint}
            value={query}
            onChange={(e) => setSearch({ ...search, [tab]: e.target.value })}
          />
        </div>
        {tab === "organize" && data.categories.some((c) => c.archived) && (
          <select
            aria-label="Category status"
            value={archived ? "archived" : "active"}
            onChange={(e) => archive(e.target.value === "archived")}
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        )}
        {tab === "rules" && (
          <select
            value={status}
            onChange={(e) => filter(e.target.value)}
            aria-label="Rule status"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>
        )}
        {edit && (
          <button
            className="primary"
            onClick={() =>
              open(
                tab === "organize" ? (
                  <CategoryForm />
                ) : tab === "payees" ? (
                  <PayeeForm history={[]} />
                ) : tab === "rules" ? (
                  <RuleForm />
                ) : (
                  <TagForm />
                ),
              )
            }
          >
            <Plus aria-hidden /> Add {singular}
          </button>
        )}
      </div>
      {tab === "organize" ? (
        <CategoryTree
          key={archived ? "archived" : "active"}
          archived={archived}
          branch={branch}
          query={query}
        />
      ) : tab === "payees" ? (
        <PayeeList query={query} />
      ) : tab === "rules" ? (
        <RuleList query={query} status={status} />
      ) : (
        <TagList query={query} />
      )}
    </section>
  );
}
function PayeeList({ query }: { query: string }) {
  const { data, today, open } = useBudget();
  const history = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    for (const p of data.payees ?? []) map.set(p.name, []);
    for (const t of [...data.transactions].sort((a, b) =>
      b.date.localeCompare(a.date),
    )) {
      if (t.type === "transfer") continue;
      const name =
        (t.payeeId && data.payees?.find((p) => p.id === t.payeeId)?.name) ||
        findPayee(data.payees, t.payee)?.name ||
        t.payee;
      if (!map.has(name)) map.set(name, []);
      map.get(name)!.push(t);
    }
    return [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rows]) => ({
        name,
        rows,
        item: data.payees?.find((p) => p.name === name),
      }));
  }, [data]);
  const visible = history.filter(({ name, item }) =>
    includes(query, name, ...(item?.aliases ?? [])),
  );
  return (
    <div className="org-list">
      <div className="org-payee org-labels">
        <span>Payee</span>
        <span>Transactions</span>
        <span>Last used</span>
        <span>Default category</span>
        <span>Tags</span>
      </div>
      {visible.map(({ name, rows, item }) => {
        const category = data.categories.find((c) => c.id === item?.categoryId);
        return (
          <button
            className="org-payee"
            key={name}
            onClick={() =>
              open(<PayeeForm item={item} observed={name} history={rows} />)
            }
          >
            <span>
              <PayeeIcon data={data} name={name} payeeId={item?.id} />
              {name}
            </span>
            <span>
              {rows.length}
              <span className="org-mobile">
                {" "}
                {rows.length === 1 ? "transaction" : "transactions"}
              </span>
            </span>
            <span>{rows.length ? calendarDate(rows[0].date, true) : "—"}</span>
            <span>
              {category ? (
                <>
                  <CategoryIcon
                    category={category}
                    categories={data.categories}
                    day={today}
                  />
                  {category.name}
                </>
              ) : (
                "—"
              )}
            </span>
            <span>
              {item?.tags?.length ? <TagPills value={item.tags} /> : "—"}
            </span>
          </button>
        );
      })}
      {!visible.length && (
        <p className="empty">
          {query
            ? "No matching payees."
            : "When you add a transaction, its payee appears here."}
        </p>
      )}
    </div>
  );
}
function RuleList({ query, status }: { query: string; status: string }) {
  const { data, edit, open, notice, save } = useBudget();
  const rules = orderedRules(data);
  const [drag, setDrag] = useState<number>();
  const reorder = edit && !query.trim() && !status;
  const fail = (e: unknown) => notice(describeError(e));
  const shown = rules
    .map((r, i) => {
      const account = data.accounts.find((a) => a.id === r.accountId);
      const fmt = (v: number) =>
        money(v, account?.currency ?? data.settings.currency);
      const condition = [
        r.match && "Payee contains “" + r.match + "”",
        r.merchant && "Merchant contains “" + r.merchant + "”",
        r.noteMatch && "Note contains “" + r.noteMatch + "”",
        r.type,
        r.source,
        r.day && "Day " + r.day,
        account?.name,
        r.groupId,
        r.minAmount !== undefined && "Min " + fmt(r.minAmount),
        r.maxAmount !== undefined && "Max " + fmt(r.maxAmount),
      ]
        .filter(Boolean)
        .join(" · ");
      const category = data.categories.find((c) => c.id === r.categoryId);
      const result = [
        category?.name,
        r.setPayee,
        r.setNote,
        r.tags?.join(", "),
        r.exclude === undefined ? "" : r.exclude ? "Exclude" : "Include",
      ]
        .filter(Boolean)
        .join(" · ");
      return { r, i, condition, category, result };
    })
    .filter(
      ({ r, condition, result }) =>
        (!status || !!r.paused === (status === "paused")) &&
        includes(query, condition, result),
    );
  return (
    <>
      <div className="org-helper">
        <small>
          New transactions use the first active match.{" "}
          {edit &&
            (reorder
              ? "Drag or use the arrows to change priority."
              : "Clear filters to reorder.")}
        </small>
        <HistoryControls />
      </div>
      <div className="org-list">
        {shown.map(({ r, i, condition, result, category }) => {
          const content = (
            <>
              <strong>{condition}</strong>
              <span>
                <ArrowRight aria-hidden />
                {category && (
                  <CategoryIcon
                    category={category}
                    categories={data.categories}
                  />
                )}
                {result}
              </span>
            </>
          );
          return (
            <div
              key={r.id}
              className="org-rule"
              draggable={reorder}
              onDragStart={() => setDrag(i)}
              onDragEnd={() => setDrag(undefined)}
              onDragOver={(e) => {
                if (drag !== undefined) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!reorder || drag === undefined || drag === i) return;
                save(
                  Array.from({ length: Math.abs(drag - i) }, () => ({
                    kind: "moveRule" as const,
                    id: rules[drag].id,
                    direction: drag > i ? (-1 as const) : (1 as const),
                  })),
                ).catch(fail);
                setDrag(undefined);
              }}
            >
              <span className="org-count">{i + 1}</span>
              {edit ? (
                <button
                  className="org-condition"
                  onClick={() => open(<RuleForm rule={r} />)}
                >
                  {content}
                </button>
              ) : (
                <span className="org-condition">{content}</span>
              )}
              {edit ? (
                <div className="org-controls">
                  {reorder &&
                    ([-1, 1] as const).map((direction) => (
                      <button
                        key={direction}
                        aria-label={
                          (direction < 0 ? "Move up " : "Move down ") +
                          condition
                        }
                        disabled={!rules[i + direction]}
                        onClick={() =>
                          save({ kind: "moveRule", id: r.id, direction }).catch(
                            fail,
                          )
                        }
                      >
                        {direction < 0 ? <ArrowUp /> : <ArrowDown />}
                      </button>
                    ))}
                  <button
                    className="quiet"
                    aria-label={"Preview " + condition}
                    title="Preview"
                    onClick={() => open(<Preview rule={r} />)}
                  >
                    <Eye />
                    <span>Preview</span>
                  </button>
                  <button
                    role="switch"
                    aria-checked={!r.paused}
                    aria-label={"Active · " + condition}
                    title={r.paused ? "Resume" : "Pause"}
                    onClick={() =>
                      save({
                        kind: "rule",
                        value: { ...r, paused: !r.paused },
                      }).catch(fail)
                    }
                  >
                    <i />
                  </button>
                </div>
              ) : (
                <small>{r.paused ? "Paused" : "Active"}</small>
              )}
            </div>
          );
        })}
        {!shown.length && (
          <p className="empty">
            {rules.length
              ? "No matching rules."
              : "Add a rule to categorize recurring transactions."}
          </p>
        )}
      </div>
    </>
  );
}
function TagList({ query }: { query: string }) {
  const { data, today, edit, open, go } = useBudget();
  const counts = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of data.transactions) {
      const tags = new Set(
        [
          ...(t.tags ?? []),
          ...(t.splits ?? []).flatMap((s) => s.tags ?? []),
        ].map((s) => s.toLowerCase()),
      );
      for (const tag of tags) {
        if (!map.has(tag)) map.set(tag, []);
        map.get(tag)!.push(t.id);
      }
    }
    return map;
  }, [data.transactions]);
  const shown = tagNames(data).filter((name) => includes(query, name));
  return (
    <div className="org-list">
      {shown.map((name) => {
        const tag = data.tags?.find((t) => t.name === name);
        const ids = counts.get(name.toLowerCase()) ?? [];
        const content = (
          <>
            <IconBadge color={avatarColor(name)}>
              <TagIcon />
            </IconBadge>
            {name}
            {tag?.reminder && (
              <span className={tag.reminder <= today ? "negative" : ""}>
                <Bell aria-label="Reminder" />
                {calendarDate(tag.reminder, true)}
              </span>
            )}
          </>
        );
        return (
          <div key={name} className="org-tag">
            {edit ? (
              <button
                onClick={() => open(<TagForm item={tag} observed={name} />)}
              >
                {content}
              </button>
            ) : (
              <span>{content}</span>
            )}
            <button
              className="quiet"
              disabled={!ids.length}
              onClick={() => go("transactions", { sourceIds: ids })}
            >
              {ids.length} {ids.length === 1 ? "transaction" : "transactions"}
            </button>
          </div>
        );
      })}
      {!shown.length && (
        <p className="empty">
          {query
            ? "No matching tags."
            : "Add a tag here or enter one on a transaction."}
        </p>
      )}
    </div>
  );
}
