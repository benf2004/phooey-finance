import {
  transactionCategories,
  transactionPayment,
  transactionTaxSchema,
} from "../shared/transaction-tax";
import { readPayees } from "./payees";
import { defaults, matchKey, merchantName } from "../shared/payees";
import { contributionQuery } from "./report-entries";
import { summarizeReport, type ReportEntry } from "../shared/report";
import {
  accountSchema,
  categorySchema,
  transactionSchema,
  ruleSchema,
  filterSchema,
  tagsSchema,
  type Payment,
  type Account,
  type Category,
  type Rule,
  type Transaction,
  type TransactionInput,
  type TransactionFieldEdit,
  type Filters,
} from "../shared/models";
import { assert, id, hash, AppError } from "./util";
import type { TransferAllocation, TransferPart } from "../shared/transfers";
import {
  linkTransfer,
  prepareAllocation,
  prepareTransfer,
  unlinkTransfer,
} from "./transfer-links";
type StoredTransaction = Omit<Transaction, "tags"> & { tags: string };
const withTags = (tx: StoredTransaction): Transaction => ({
  ...tx,
  tags: tagsSchema.parse(JSON.parse(tx.tags)),
});
export function ruleMatches(
  rule: Rule,
  tx: {
    description: string;
    merchant: string;
    account_id: string;
    amount: number;
  },
) {
  return (
    !!rule.enabled &&
    (!rule.account_id || rule.account_id === tx.account_id) &&
    (rule.direction === "any" ||
      (rule.direction === "in" ? tx.amount > 0 : tx.amount < 0)) &&
    (rule.min_amount === null || tx.amount >= rule.min_amount) &&
    (rule.max_amount === null || tx.amount <= rule.max_amount) &&
    tx[rule.match_field]
      .toLocaleLowerCase()
      .includes(rule.pattern.toLocaleLowerCase())
  );
}
export class Ledger {
  constructor(
    public db: D1Database,
    public actor = "admin",
  ) {}
  async accounts(includeHidden = false) {
    return (
      await this.db
        .prepare(
          `SELECT * FROM accounts ${includeHidden ? "" : "WHERE archived=0"} ORDER BY archived,name`,
        )
        .all<Account>()
    ).results;
  }
  async categories() {
    return (
      await this.db
        .prepare(
          "SELECT c.*,coalesce(s.value,'') icon FROM categories c LEFT JOIN settings s ON s.key='category-icon/'||c.id ORDER BY c.type,c.name",
        )
        .all<Category>()
    ).results;
  }
  async tags() {
    const rows = await this.db
      .prepare(
        "SELECT 'Business' tag UNION SELECT j.value tag FROM transactions t JOIN accounts a ON a.id=t.account_id,json_each(t.tags) j WHERE t.deleted=0 AND a.archived=0 ORDER BY tag COLLATE NOCASE",
      )
      .all<{ tag: string }>();
    return rows.results.map((row) => row.tag);
  }
  async rules() {
    return (
      await this.db
        .prepare("SELECT * FROM rules ORDER BY priority,created_at,id")
        .all<Rule>()
    ).results;
  }
  auditStatement(
    action: string,
    entity: string,
    before: unknown,
    after: unknown,
  ) {
    return this.db
      .prepare(
        "INSERT INTO audit(id,actor,action,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        id(),
        this.actor,
        action,
        entity,
        before == null
          ? null
          : JSON.stringify(before, (key, value) =>
              key === "history" ? undefined : value,
            ),
        after == null
          ? null
          : JSON.stringify(after, (key, value) =>
              key === "history" ? undefined : value,
            ),
      );
  }
  async prepareRequest<T>(operation: string, input: unknown, key?: string) {
    if (!key)
      return {
        prior: undefined as T | undefined,
        statements: (_response: T): D1PreparedStatement[] => [],
      };
    assert(
      key.length >= 8 && key.length <= 200,
      400,
      "Use a request key between 8 and 200 characters",
    );
    const scoped = `${this.actor}:${operation}:${key}`;
    const fingerprint = await hash(JSON.stringify(input));
    const existing = await this.db
      .prepare("SELECT fingerprint,response FROM idempotency WHERE key=?")
      .bind(scoped)
      .first<{ fingerprint: string; response: string }>();
    if (existing)
      assert(
        existing.fingerprint === fingerprint,
        409,
        "Request key already used for different data",
      );
    return {
      prior: existing ? (JSON.parse(existing.response) as T) : undefined,
      statements: (response: T) => [
        this.db
          .prepare(
            "INSERT INTO idempotency(key,fingerprint,response) VALUES(?,?,?)",
          )
          .bind(scoped, fingerprint, JSON.stringify(response)),
      ],
    };
  }
  async editCatalogCell(
    table: "accounts" | "categories" | "rules",
    key: string,
    field: string,
    previous: string | number,
    input: unknown,
    requestKey?: string,
  ) {
    // Only these explicitly editable columns can appear in SQL identifiers.
    const allowed = {
      accounts: {
        name: accountSchema.shape.name,
        institution: accountSchema.shape.institution,
        kind: accountSchema.shape.kind,
        balance: accountSchema.shape.balance,
      },
      categories: {
        name: categorySchema.shape.name,
        type: categorySchema.shape.type,
        tax_treatment: categorySchema.shape.tax_treatment,
        color: categorySchema.shape.color,
      },
      rules: {
        name: ruleSchema.shape.name,
        pattern: ruleSchema.shape.pattern,
        priority: ruleSchema.shape.priority,
        enabled: ruleSchema.shape.enabled,
        category_id: ruleSchema.shape.category_id,
      },
    } as const;
    const columns = allowed[table];
    assert(Object.hasOwn(columns, field), 400, "This column is read-only.");
    const schema = Object.getOwnPropertyDescriptor(columns, field)!.value;
    const parsed = schema.parse(input) as string | number | boolean;
    const value = typeof parsed === "boolean" ? Number(parsed) : parsed;
    const request = await this.prepareRequest<{ saved: boolean }>(
      "catalog.cell",
      { table, key, field, previous, value },
      requestKey,
    );
    if (request.prior) return request.prior;
    const manual = table === "accounts" && field === "balance";
    const conditions =
      (table === "accounts" ? " AND archived=0" : "") +
      (manual ? " AND source='manual'" : "");
    const guard = id();
    const result = { saved: true };
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO write_guards VALUES(?, EXISTS(SELECT 1 FROM ${table} WHERE id=? AND ${field} IS ?${conditions}))`,
        )
        .bind(guard, key, previous),
      this.db
        .prepare(
          `UPDATE ${table} SET ${field}=?${manual ? ",balance_at=CURRENT_TIMESTAMP" : ""} WHERE id=?`,
        )
        .bind(value, key),
      this.auditStatement(
        table + ".cell",
        key,
        { [field]: previous },
        { [field]: value },
      ),
      ...request.statements(result),
      this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
    ]);
    return result;
  }
  async saveAccount(input: unknown, accountId?: string, requestKey?: string) {
    const data = accountSchema.parse(input);
    const request = await this.prepareRequest<{ id: string } & typeof data>(
      "account.save",
      { data, id: accountId ?? null },
      requestKey,
    );
    if (request.prior) return request.prior;
    const account = accountId
      ? await this.db
          .prepare("SELECT * FROM accounts WHERE id=?")
          .bind(accountId)
          .first<Account>()
      : null;
    assert(!accountId || account, 404, "Account not found");
    if (account) {
      data.currency = account.currency;
      if (account.source !== "manual") data.balance = account.balance;
    }
    const key = accountId ?? id();
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO accounts(id,name,institution,kind,currency,balance,balance_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,institution=excluded.institution,kind=excluded.kind,balance=CASE WHEN accounts.source='manual' THEN excluded.balance ELSE accounts.balance END,balance_at=CASE WHEN accounts.source='manual' THEN excluded.balance_at ELSE accounts.balance_at END",
        )
        .bind(
          key,
          data.name,
          data.institution,
          data.kind,
          data.currency,
          data.balance,
          account?.source === "simplefin"
            ? account.balance_at
            : new Date().toISOString(),
        ),
      this.auditStatement("account.save", key, account, data),
      ...request.statements({ id: key, ...data }),
    ]);
    return { id: key, ...data };
  }
  async saveCategory(input: unknown, categoryId?: string, requestKey?: string) {
    const data = categorySchema.parse(input);
    const request = await this.prepareRequest<{ id: string } & typeof data>(
      "category.save",
      { data, id: categoryId ?? null },
      requestKey,
    );
    if (request.prior) return request.prior;
    const key = categoryId ?? id();
    if (categoryId !== undefined)
      assert(
        await this.db
          .prepare("SELECT id FROM categories WHERE id=?")
          .bind(key)
          .first(),
        404,
        "Category not found",
      );
    // A concurrent delete must not turn an edit into a new category.
    const guard = id();
    await this.db.batch([
      ...(categoryId === undefined
        ? []
        : [
            this.db
              .prepare(
                "INSERT INTO write_guards VALUES(?,EXISTS(SELECT 1 FROM categories WHERE id=?))",
              )
              .bind(guard, key),
            this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
          ]),
      this.db
        .prepare(
          "INSERT INTO categories(id,name,type,tax_treatment,color) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,type=excluded.type,tax_treatment=excluded.tax_treatment,color=excluded.color",
        )
        .bind(key, data.name, data.type, data.tax_treatment, data.color),
      ...(data.icon === undefined
        ? []
        : [
            this.db
              .prepare(
                "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=settings.revision+1",
              )
              .bind("category-icon/" + key, data.icon),
          ]),
      this.auditStatement("category.save", key, null, data),
      ...request.statements({ id: key, ...data }),
    ]);
    return { id: key, ...data };
  }
  async deleteCategory(key: string, requestKey: string) {
    const request = await this.prepareRequest<{ deleted: true }>(
      "category.delete",
      { id: key },
      requestKey,
    );
    if (request.prior) return request.prior;
    const category = await this.db
      .prepare(
        "SELECT c.*,coalesce(s.value,'') icon FROM categories c LEFT JOIN settings s ON s.key='category-icon/'||c.id WHERE c.id=?",
      )
      .bind(key)
      .first<Category>();
    assert(category, 404, "Category not found");
    // Check the audited snapshot and all references in the delete batch.
    // Payee defaults and the original category of a transfer have no FK.
    const guard = id();
    try {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO write_guards VALUES(?, EXISTS(
              SELECT 1 FROM categories c
              LEFT JOIN settings s ON s.key='category-icon/'||c.id
              WHERE c.id=? AND c.name=? AND c.type=? AND c.tax_treatment=?
                AND c.color=? AND coalesce(s.value,'')=?
                AND NOT EXISTS(SELECT 1 FROM transactions WHERE category_id=c.id)
                AND NOT EXISTS(SELECT 1 FROM splits WHERE category_id=c.id)
                AND NOT EXISTS(SELECT 1 FROM rules WHERE category_id=c.id)
                AND NOT EXISTS(SELECT 1 FROM transfer_links WHERE original_category_id=c.id)
                AND NOT EXISTS(SELECT 1 FROM settings p, json_each(p.value) j
                  WHERE p.key='finance-payees' AND json_extract(j.value,'$.category_id')=c.id)
            ))`,
          )
          .bind(
            guard,
            key,
            category.name,
            category.type,
            category.tax_treatment,
            category.color,
            category.icon,
          ),
        this.db.prepare("DELETE FROM categories WHERE id=?").bind(key),
        this.db
          .prepare("DELETE FROM settings WHERE key=?")
          .bind("category-icon/" + key),
        this.auditStatement("category.delete", key, category, null),
        ...request.statements({ deleted: true }),
        this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
      ]);
    } catch (error) {
      if (String(error).includes("CHECK constraint"))
        throw new AppError(
          409,
          "Category changed or is in use. Refresh categories and check transactions, splits, rules, transfers and payee defaults.",
        );
      throw error;
    }
    return { deleted: true };
  }
  async where(input: unknown, alias = "t") {
    const f = filterSchema.parse(input);
    const clauses = [
      `${alias}.deleted=0`,
      `${alias}.account_id IN (SELECT id FROM accounts WHERE archived=0)`,
    ];
    const args: (string | number)[] = [];
    const add = (sql: string, value: string | number) => {
      clauses.push(sql);
      args.push(value);
    };
    // The canonical label is a view. Never rewrite historical merchants or
    // descriptions when an alias is saved. Only payee sorting and matching
    // searches need to consult the directory.
    const rawPayee = `COALESCE(NULLIF(trim(${alias}.merchant),''),${alias}.description)`;
    const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (label: string) =>
      words.every((word) => label.toLowerCase().includes(word));
    const replacements = new Map<string, string>();
    if (words.length || f.sort === "payee") {
      const { rows } = await readPayees(this.db);
      if (f.sort === "payee" || rows.some((p) => matches(p.name))) {
        const lookup = new Map<string, string>();
        for (const row of rows)
          for (const key of [row.name, ...row.aliases])
            lookup.set(matchKey(key), row.name);
        const names = await this.db
          .prepare(
            `SELECT DISTINCT ${rawPayee} name FROM transactions ${alias} WHERE ${clauses.join(" AND ")}`,
          )
          .all<{ name: string }>();
        for (const { name } of names.results) {
          const cleaned = merchantName(name);
          const label =
            lookup.get(matchKey(name)) ??
            lookup.get(matchKey(cleaned)) ??
            cleaned;
          if (label !== name && (f.sort === "payee" || matches(label)))
            replacements.set(name, label);
        }
      }
    }
    if (words.length) {
      const query = words
        .map((w) => '"' + w.replace(/"/g, '""') + '"*')
        .join(" AND ");
      const source = `${alias}.rowid IN (SELECT rowid FROM transaction_search WHERE transaction_search MATCH ?)`;
      if (replacements.size) {
        clauses.push(
          `(${source} OR ${rawPayee} IN (SELECT value FROM json_each(?)))`,
        );
        args.push(
          query,
          JSON.stringify(
            [...replacements]
              .filter(([, label]) => matches(label))
              .map(([name]) => name),
          ),
        );
      } else add(source, query);
    }
    if (f.currency)
      add(
        `${alias}.account_id IN (SELECT id FROM accounts WHERE currency=?)`,
        f.currency,
      );
    if (f.paymentCandidate)
      clauses.push(
        `${alias}.amount < 0 AND ${alias}.pending=0 AND ${alias}.type <> 'transfer' AND ${alias}.transfer_id IS NULL`,
        `${alias}.account_id IN (SELECT id FROM accounts WHERE currency='USD')`,
        `NOT EXISTS (SELECT 1 FROM tax_payments p WHERE p.transaction_id=${alias}.id)`,
      );
    if (f.from) add(`${alias}.posted>=?`, f.from);
    if (f.to) add(`${alias}.posted<=?`, f.to);
    if (f.account) add(`${alias}.account_id=?`, f.account);
    if (f.tag)
      add(
        `EXISTS(SELECT 1 FROM json_each(${alias}.tags) WHERE value=? COLLATE NOCASE)`,
        f.tag,
      );
    const contribution = f.flow ? contributionQuery(f) : undefined;
    if (contribution) {
      clauses.push(contribution.sql + " IS NOT NULL");
      args.push(...contribution.args);
    } else if (f.category === "uncategorized")
      clauses.push(
        `((${alias}.transfer_id IS NULL AND ${alias}.category_id IS NULL AND NOT EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id)) OR EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id AND category_id IS NULL AND (${alias}.transfer_id IS NULL OR type<>'transfer')))`,
      );
    else if (f.category) {
      clauses.push(
        `((${alias}.category_id=? AND NOT EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id)) OR EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id AND category_id=?))`,
      );
      args.push(f.category, f.category);
    }
    if (!contribution && f.type) {
      clauses.push(
        `((${alias}.type=? AND NOT EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id)) OR EXISTS(SELECT 1 FROM splits WHERE transaction_id=${alias}.id AND type=?))`,
      );
      args.push(f.type, f.type);
    }
    if (f.reviewed) add(`${alias}.reviewed=?`, Number(f.reviewed));
    if (f.pending) add(`${alias}.pending=?`, Number(f.pending));
    if (f.source) add(`${alias}.source=?`, f.source);
    if (f.min !== undefined) add(`${alias}.amount>=?`, f.min);
    if (f.max !== undefined) add(`${alias}.amount<=?`, f.max);
    return {
      f,
      sql: clauses.join(" AND "),
      args,
      contribution,
      rawPayee,
      replacements,
    };
  }
  async transactions(input: unknown = {}) {
    const { f, sql, args, contribution, rawPayee, replacements } =
      await this.where(input);
    const projection = contribution
      ? ", " + contribution.sql + " contribution"
      : "";
    const total = contribution
      ? ", SUM(" + contribution.sql + ") contributionTotal"
      : "";
    const params = [...(contribution?.args ?? []), ...args];
    const count = await this.db
      .prepare(`SELECT COUNT(*) total${total} FROM transactions t WHERE ${sql}`)
      .bind(...params)
      .first<{ total: number; contributionTotal?: number }>();
    let payee = rawPayee;
    if (f.sort === "payee" && replacements.size) {
      payee = `COALESCE((SELECT value FROM json_each(?) WHERE key=${rawPayee}),${rawPayee})`;
      params.push(JSON.stringify(Object.fromEntries(replacements)));
    }
    const sort = {
      posted: "t.posted",
      category: "c.name COLLATE NOCASE",
      amount: "t.amount",
      account: "a.name COLLATE NOCASE",
      payee: payee + " COLLATE NOCASE",
      notes: "COALESCE(NULLIF(t.notes,''),t.description) COLLATE NOCASE",
      tags: "t.tags COLLATE NOCASE",
    }[f.sort ?? "posted"];
    const order = f.direction === "asc" ? "ASC" : "DESC";
    const items = await this.db
      .prepare(
        `SELECT t.*,a.name account_name,a.currency,c.name category_name,r.name rule_name,(SELECT COUNT(*) FROM splits s WHERE s.transaction_id=t.id) split_count,(SELECT COUNT(*) FROM transaction_attachments f WHERE f.transaction_id=t.id AND f.state='ready') attachment_count${projection} FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN rules r ON r.id=t.rule_id WHERE ${sql} ORDER BY ${sort} ${order},t.posted DESC,t.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(...params, f.limit, (f.page - 1) * f.limit)
      .all<StoredTransaction>();
    return {
      items: items.results.map(withTags),
      total: count?.total ?? 0,
      ...(contribution
        ? { contributionTotal: count?.contributionTotal ?? 0 }
        : {}),
      page: f.page,
      limit: f.limit,
    };
  }
  async transaction(key: string) {
    const tx = await this.db
      .prepare(
        "SELECT t.*,a.name account_name,a.currency,c.name category_name,(SELECT COUNT(*) FROM transaction_attachments f WHERE f.transaction_id=t.id AND f.state='ready') attachment_count FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN categories c ON c.id=t.category_id WHERE t.id=? AND t.deleted=0 AND a.archived=0",
      )
      .bind(key)
      .first<StoredTransaction>();
    assert(tx, 404, "Transaction not found");
    const splits = (
      await this.db
        .prepare(
          "SELECT amount,category_id,type,notes FROM splits WHERE transaction_id=?",
        )
        .bind(key)
        .all()
    ).results;
    const history = (
      await this.db
        .prepare(
          "SELECT actor,action,created_at,before_json,after_json FROM audit WHERE entity_id=? ORDER BY created_at DESC LIMIT 30",
        )
        .bind(key)
        .all()
    ).results;
    return { ...withTags(tx), splits, history };
  }
  linkedPayment(transactionId: string) {
    return this.db
      .prepare("SELECT * FROM tax_payments WHERE transaction_id=?")
      .bind(transactionId)
      .first<Payment>();
  }
  async saveTransaction(
    input: unknown,
    options: {
      id?: string;
      revision?: number;
      requestKey?: string;
      source?: string;
      importId?: string;
      auto?: boolean;
      match?: { id: string; revision: number } | TransferAllocation;
      taxPayment?: ReturnType<typeof transactionTaxSchema.parse>;
    } = {},
  ) {
    const data = transactionSchema.parse(input);
    const account = await this.db
      .prepare("SELECT currency FROM accounts WHERE id=? AND archived=0")
      .bind(data.account_id)
      .first<{ currency: string }>();
    assert(account, 400, "Choose an active account");
    const savedCategories = await this.categories();
    const categories = options.taxPayment
      ? transactionCategories(savedCategories)
      : savedCategories;
    for (const c of [
      data.category_id,
      ...data.splits.map((s) => s.category_id),
    ])
      assert(
        c === null || categories.some((x) => x.id === c),
        400,
        "Category does not exist",
      );
    const requestKey = options.requestKey
      ? `${this.actor}:${options.requestKey}`
      : null;
    const fingerprint = await hash(
      JSON.stringify({
        data,
        id: options.id ?? null,
        revision: options.revision ?? null,
        match: options.match,
        taxPayment: options.taxPayment,
      }),
    );
    if (requestKey) {
      const prior = await this.db
        .prepare("SELECT fingerprint,response FROM idempotency WHERE key=?")
        .bind(requestKey)
        .first<{ fingerprint: string; response: string }>();
      if (prior) {
        assert(
          prior.fingerprint === fingerprint,
          409,
          "Request key already used for different data",
        );
        return JSON.parse(prior.response) as { id: string; revision: number };
      }
    }
    const existing = options.id ? await this.transaction(options.id) : null;

    assert(
      !existing || existing.revision === options.revision,
      409,
      "This transaction changed. Refresh before saving.",
    );
    if (
      existing &&
      !options.taxPayment &&
      (data.amount !== existing.amount ||
        data.pending ||
        data.type === "transfer" ||
        options.match ||
        account.currency !== "USD")
    ) {
      assert(
        !(await this.linkedPayment(existing.id)),
        409,
        "Unlink this transaction in Payment history before changing its amount, currency or posting status, or linking a transfer.",
      );
    }
    if (existing?.source === "simplefin")
      assert(
        existing.account_id === data.account_id,
        400,
        "Bank transactions must stay in their provider account",
      );
    if (options.match) {
      assert(!existing?.transfer_id, 409, "This transfer is already linked.");
      assert(
        (data.type === "transfer" || "parts" in options.match) &&
          !data.pending &&
          !data.splits.length &&
          data.amount !== 0,
        400,
        "Choose a posted, unsplit transfer with a nonzero amount.",
      );
      assert(
        !existing ||
          existing.type === "transfer" ||
          Math.sign(existing.amount) === Math.sign(data.amount),
        400,
        "Save the change in payment direction before linking a transfer.",
      );
      // Selecting Transfer is the link operation. Keep the saved classification
      // in its snapshot so unlinking an edited transaction can restore it.
      if ("parts" in options.match)
        assert(!existing?.splits.length, 400, "Choose an unsplit transaction.");
      if (existing && !existing.splits.length && data.type === "transfer") {
        data.type = existing.type;
        data.category_id = existing.category_id;
      }
    }
    if (existing?.transfer_id)
      assert(
        data.amount === existing.amount &&
          data.account_id === existing.account_id &&
          data.type === "transfer" &&
          data.category_id === existing.category_id &&
          data.pending === !!existing.pending &&
          data.splits.length === existing.splits.length &&
          data.splits.every((part, i) => {
            const saved = existing.splits[i];
            return (
              part.type === saved.type &&
              part.amount === saved.amount &&
              part.category_id === saved.category_id &&
              part.notes === saved.notes
            );
          }),
        409,
        "Unlink the transfer before changing its amount, account, type, category, posting status, or splits.",
      );
    let rule: Rule | undefined;
    if (
      !existing &&
      !data.category_id &&
      !data.splits.length &&
      data.type !== "transfer"
    )
      rule = (await this.rules()).find((r) => ruleMatches(r, data));
    if (rule) {
      data.category_id = rule.category_id;
      data.type = categories.find((c) => c.id === rule.category_id)!.type;
    }
    if (!existing && !data.splits.length && data.type !== "transfer") {
      Object.assign(
        data,
        defaults((await readPayees(this.db)).rows, data, categories),
      );
    }
    data.tags ??= existing?.tags ?? ["Business"];
    const key = options.id ?? id(),
      revision = (existing?.revision ?? 0) + 1;
    const statements: D1PreparedStatement[] = [];
    const paymentWrites: D1PreparedStatement[] = [];
    if (options.taxPayment) {
      assert(!options.match, 400, "A tax payment cannot also be a transfer.");
      const category = categories.find((c) => c.id === data.category_id);
      const before = await this.linkedPayment(key);
      const result = transactionPayment(
        options.taxPayment,
        { ...data, id: key },
        category,
        account.currency,
        before,
      );
      assert(
        result.payment && category,
        before ? 409 : 400,
        result.error ?? "Choose a tax payment category.",
      );
      const payment = result.payment;
      if (!savedCategories.includes(category)) {
        statements.push(
          this.db
            .prepare(
              "INSERT INTO categories(id,name,type,tax_treatment,color) VALUES(?,?,?,?,?)",
            )
            .bind(
              category.id,
              category.name,
              category.type,
              category.tax_treatment,
              category.color,
            ),
          this.auditStatement("category.save", category.id, null, category),
        );
      }
      const paymentId = before?.id ?? id();
      if (before) {
        const token = id();
        paymentWrites.push(
          this.db
            .prepare(
              "INSERT INTO write_guards VALUES(?,EXISTS(SELECT 1 FROM tax_payments WHERE id=? AND transaction_id=? AND jurisdiction=? AND year=? AND amount=? AND paid_on=? AND notes=?))",
            )
            .bind(
              token,
              before.id,
              key,
              before.jurisdiction,
              before.year,
              before.amount,
              before.paid_on,
              before.notes,
            ),
          this.db
            .prepare("UPDATE tax_payments SET year=?,jurisdiction=? WHERE id=?")
            .bind(payment.year, payment.jurisdiction, paymentId),
          this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(token),
        );
      } else {
        const duplicate = await this.db
          .prepare(
            "SELECT 1 FROM tax_payments WHERE transaction_id IS NULL AND year=? AND jurisdiction=? AND amount=? AND paid_on=?",
          )
          .bind(
            payment.year,
            payment.jurisdiction,
            payment.amount,
            payment.paid_on,
          )
          .first();
        assert(
          !duplicate,
          409,
          "A matching payment exists. Use Link transaction in Payment history to avoid counting it twice.",
        );
        paymentWrites.push(
          this.db
            .prepare(
              "INSERT INTO tax_payments(id,year,jurisdiction,paid_on,amount,transaction_id) VALUES(?,?,?,?,?,?)",
            )
            .bind(
              paymentId,
              payment.year,
              payment.jurisdiction,
              payment.paid_on,
              payment.amount,
              key,
            ),
        );
      }
      paymentWrites.push(
        this.auditStatement(
          before ? "tax.payment.update" : "tax.payment",
          paymentId,
          before,
          payment,
        ),
      );
    }
    const guard = id();
    if (existing)
      statements.push(
        this.db
          .prepare(
            "INSERT INTO write_guards(id,valid) VALUES(?,COALESCE((SELECT revision=? AND deleted=0 FROM transactions WHERE id=?),0))",
          )
          .bind(guard, options.revision, key),
      );
    statements.push(
      this.db
        .prepare(
          "INSERT INTO transactions(id,account_id,posted,amount,description,merchant,category_id,type,notes,pending,reviewed,source,user_edited,rule_id,import_id,revision,tags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,posted=excluded.posted,amount=excluded.amount,description=excluded.description,merchant=excluded.merchant,category_id=excluded.category_id,type=excluded.type,notes=excluded.notes,pending=excluded.pending,reviewed=excluded.reviewed,user_edited=1,rule_id=NULL,revision=excluded.revision,tags=excluded.tags",
        )
        .bind(
          key,
          data.account_id,
          data.posted,
          data.amount,
          data.description,
          data.merchant,
          data.category_id,
          data.type,
          data.notes,
          +data.pending,
          +data.reviewed,
          options.source ?? "manual",
          options.auto ? 0 : 1,
          rule?.id ?? null,
          options.importId ?? null,
          revision,
          JSON.stringify(data.tags),
        ),
    );
    if (!existing?.transfer_id) {
      statements.push(
        this.db.prepare("DELETE FROM splits WHERE transaction_id=?").bind(key),
      );
      for (const s of data.splits)
        statements.push(
          this.db
            .prepare(
              "INSERT INTO splits(id,transaction_id,amount,category_id,type,notes) VALUES(?,?,?,?,?,?)",
            )
            .bind(id(), key, s.amount, s.category_id, s.type, s.notes),
        );
    }
    statements.push(
      this.auditStatement(
        existing ? "transaction.update" : "transaction.create",
        key,
        existing,
        data,
      ),
    );
    if (existing)
      statements.push(
        this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
      );
    if (options.match) {
      const source = {
        id: key,
        revision,
        account_id: data.account_id,
        currency: account.currency,
        amount: data.amount,
        category_id: data.category_id,
        type: data.type,
        pending: +data.pending,
        has_splits: data.splits.length,
        transfer_id: null,
      };
      const link =
        "parts" in options.match
          ? await prepareAllocation(this, source, options.match)
          : await prepareTransfer(
              this,
              key,
              options.match.id,
              [revision, options.match.revision],
              false,
              source,
            );
      statements.push(...link.statements);
    }
    statements.push(...paymentWrites);
    const result = { id: key, revision: revision + (options.match ? 1 : 0) };
    if (requestKey)
      statements.push(
        this.db
          .prepare(
            "INSERT INTO idempotency(key,fingerprint,response) VALUES(?,?,?)",
          )
          .bind(requestKey, fingerprint, JSON.stringify(result)),
      );
    try {
      await this.db.batch(statements);
    } catch (e) {
      if (requestKey) {
        const prior = await this.db
          .prepare("SELECT fingerprint,response FROM idempotency WHERE key=?")
          .bind(requestKey)
          .first<{ fingerprint: string; response: string }>();
        if (prior) {
          assert(
            prior.fingerprint === fingerprint,
            409,
            "Request key already used",
          );
          return JSON.parse(prior.response) as typeof result;
        }
      }
      if (
        String(e).includes("CHECK constraint") ||
        (options.taxPayment && String(e).includes("UNIQUE constraint"))
      )
        throw new AppError(
          409,
          "This transaction changed. Refresh before saving.",
        );
      throw e;
    }
    return result;
  }
  async editTransactionField(
    key: string,
    edit: TransactionFieldEdit,
    revision: number,
    requestKey?: string,
  ) {
    const tx = await this.db
      .prepare(
        `SELECT t.description,t.merchant,t.category_id,t.type,t.revision,t.transfer_id,t.tags,t.notes,t.reviewed,t.user_edited,t.rule_id,
        EXISTS(SELECT 1 FROM splits WHERE transaction_id=t.id) AS has_splits
       FROM transactions t JOIN accounts a ON a.id=t.account_id
       WHERE t.id=? AND t.deleted=0 AND a.archived=0`,
      )
      .bind(key)
      .first<
        Pick<
          Transaction,
          | "description"
          | "merchant"
          | "category_id"
          | "type"
          | "revision"
          | "transfer_id"
          | "tags"
          | "notes"
          | "reviewed"
        > & { has_splits: number; user_edited: number; rule_id: string | null }
      >();
    const readRequest = () =>
      this.prepareRequest<{ revision: number }>(
        "transaction.edit-field",
        { key, edit, revision },
        requestKey,
      );
    const request = await readRequest();
    if (request.prior) return request.prior;
    assert(tx, 404, "Transaction not found");
    assert(
      tx.revision === revision,
      409,
      "This transaction changed. Cancel and reopen the field to see its latest value.",
    );
    let update: D1PreparedStatement;
    if (edit.field === "category_id") {
      assert(
        !tx.has_splits && !tx.transfer_id,
        409,
        "Manage split or linked transactions in the transaction editor.",
      );
      const category = edit.value
        ? await this.db
            .prepare("SELECT type FROM categories WHERE id=?")
            .bind(edit.value)
            .first<Pick<Category, "type">>()
        : null;
      assert(!edit.value || category, 400, "Category no longer exists.");
      update = this.db
        .prepare(
          "UPDATE transactions SET category_id=?,type=?,user_edited=1,rule_id=NULL,revision=revision+1 WHERE id=?",
        )
        .bind(edit.value, category?.type ?? tx.type, key);
    } else {
      const value =
        edit.field === "tags"
          ? JSON.stringify(edit.value)
          : edit.field === "reviewed"
            ? Number(edit.value)
            : edit.value;
      update = this.db
        .prepare(
          `UPDATE transactions SET ${edit.field}=?,user_edited=1,revision=revision+1 WHERE id=?`,
        )
        .bind(value, key);
    }
    const guard = id();
    const result = { revision: revision + 1 };
    try {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO write_guards VALUES(?,EXISTS(SELECT 1 FROM transactions t JOIN accounts a ON a.id=t.account_id
          WHERE t.id=? AND t.revision=? AND t.deleted=0 AND a.archived=0))`,
          )
          .bind(guard, key, revision),
        update,
        this.auditStatement(
          "transaction.update",
          key,
          edit.field === "category_id"
            ? {
                category_id: tx.category_id,
                type: tx.type,
                user_edited: tx.user_edited,
                rule_id: tx.rule_id,
              }
            : { [edit.field]: tx[edit.field] },
          edit.field === "category_id"
            ? {
                field: edit.field,
                category_id: edit.value,
                revision: revision + 1,
              }
            : { [edit.field]: edit.value },
        ),
        ...request.statements(result),
        this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
      ]);
    } catch (error) {
      if (requestKey) {
        const replay = await readRequest();
        if (replay.prior) return replay.prior;
      }
      throw error;
    }
    return result;
  }
  async deleteTransaction(key: string, revision: number) {
    const before = await this.transaction(key);
    assert(!before.transfer_id, 409, "Unlink the transfer before deleting it");
    const guard = id();
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO write_guards VALUES(?,COALESCE((SELECT revision=? AND deleted=0 FROM transactions WHERE id=?),0))",
        )
        .bind(guard, revision, key),
      this.db
        .prepare(
          "UPDATE transactions SET deleted=1,revision=revision+1 WHERE id=?",
        )
        .bind(key),
      this.auditStatement("transaction.delete", key, before, null),
      this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
    ]);
    return { deleted: true };
  }
  linkTransfer(
    a: string,
    b: string,
    expected?: [number, number],
    automatic = false,
  ) {
    return linkTransfer(this, a, b, expected, automatic);
  }
  unlinkTransfer(
    key: string,
    revision?: number,
    otherRevision?: number,
    members?: Pick<TransferPart, "id" | "revision">[],
  ) {
    return unlinkTransfer(this, key, revision, otherRevision, members);
  }
  async saveRule(input: unknown, key?: string, requestKey?: string) {
    const data = ruleSchema.parse(input);
    const request = await this.prepareRequest<{ id: string } & typeof data>(
      "rule.save",
      { data, id: key ?? null },
      requestKey,
    );
    if (request.prior) return request.prior;
    assert(
      await this.db
        .prepare("SELECT id FROM categories WHERE id=?")
        .bind(data.category_id)
        .first(),
      400,
      "Category not found",
    );
    const ruleId = key ?? id();
    if (key)
      assert(
        await this.db
          .prepare("SELECT id FROM rules WHERE id=?")
          .bind(key)
          .first(),
        404,
        "Rule not found",
      );
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO rules(id,name,priority,enabled,pattern,match_field,account_id,min_amount,max_amount,direction,category_id) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,priority=excluded.priority,enabled=excluded.enabled,pattern=excluded.pattern,match_field=excluded.match_field,account_id=excluded.account_id,min_amount=excluded.min_amount,max_amount=excluded.max_amount,direction=excluded.direction,category_id=excluded.category_id",
        )
        .bind(
          ruleId,
          data.name,
          data.priority,
          +data.enabled,
          data.pattern,
          data.match_field,
          data.account_id,
          data.min_amount,
          data.max_amount,
          data.direction,
          data.category_id,
        ),
      this.auditStatement("rule.save", ruleId, null, data),
      ...request.statements({ id: ruleId, ...data }),
    ]);
    return { id: ruleId, ...data };
  }
  async deleteRule(key: string, requestKey?: string) {
    const request = await this.prepareRequest<{ deleted: true }>(
      "rule.delete",
      { id: key },
      requestKey,
    );
    if (request.prior) return request.prior;
    const rule = await this.db
      .prepare("SELECT * FROM rules WHERE id=?")
      .bind(key)
      .first<Rule>();
    assert(rule, 404, "Rule not found");
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE transactions SET rule_id=NULL,revision=revision+1 WHERE rule_id=?",
        )
        .bind(key),
      this.db.prepare("DELETE FROM rules WHERE id=?").bind(key),
      this.auditStatement("rule.delete", key, rule, null),
      ...request.statements({ deleted: true }),
    ]);
    return { deleted: true };
  }
  async previewRule(input: unknown) {
    const data = ruleSchema.parse(input);
    const rows = (
      await this.db
        .prepare(
          "SELECT t.id,t.description,t.merchant,t.account_id,t.amount,t.revision,a.currency FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.deleted=0 AND t.user_edited=0 AND t.transfer_id IS NULL AND NOT EXISTS(SELECT 1 FROM splits s WHERE s.transaction_id=t.id) ORDER BY t.posted DESC LIMIT 5000",
        )
        .all<{
          id: string;
          description: string;
          merchant: string;
          account_id: string;
          amount: number;
          revision: number;
          currency: string;
        }>()
    ).results;
    const matches = rows.filter((t) =>
      ruleMatches({ ...data, id: "preview", enabled: +data.enabled }, t),
    );
    return {
      matches,
      total: matches.length,
      scanned: rows.length,
      limited: rows.length === 5000,
    };
  }
  async applyRule(key: string, items: { id: string; revision: number }[]) {
    const rule = (await this.rules()).find((r) => r.id === key);
    assert(rule, 404, "Rule not found");
    assert(items.length <= 500, 400, "Apply up to 500 transactions at once");
    const category = (await this.categories()).find(
      (c) => c.id === rule.category_id,
    )!;
    const rows = (
      await this.db
        .prepare(
          "SELECT t.* FROM transactions t JOIN json_each(?) j ON t.id=json_extract(j.value,'$.id') AND t.revision=json_extract(j.value,'$.revision') WHERE t.deleted=0 AND t.user_edited=0 AND t.transfer_id IS NULL AND NOT EXISTS(SELECT 1 FROM splits s WHERE s.transaction_id=t.id)",
        )
        .bind(JSON.stringify(items))
        .all<Transaction>()
    ).results;
    const matched = rows.filter((tx) => ruleMatches(rule, tx));
    if (!matched.length) return { updated: 0 };
    const guard = id();
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          "INSERT INTO write_guards VALUES(?,(SELECT COUNT(*) FROM transactions t JOIN json_each(?) j ON t.id=json_extract(j.value,'$.id') AND t.revision=json_extract(j.value,'$.revision') WHERE t.deleted=0 AND t.user_edited=0 AND t.transfer_id IS NULL)=?)",
        )
        .bind(
          guard,
          JSON.stringify(
            matched.map((t) => ({ id: t.id, revision: t.revision })),
          ),
          matched.length,
        ),
    ];
    for (const tx of matched) {
      statements.push(
        this.db
          .prepare(
            "UPDATE transactions SET category_id=?,type=?,rule_id=?,revision=revision+1 WHERE id=?",
          )
          .bind(rule.category_id, category.type, rule.id, tx.id),
        this.auditStatement("rule.apply", tx.id, tx, {
          rule_id: key,
          category_id: rule.category_id,
        }),
      );
    }
    statements.push(
      this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
    );
    await this.db.batch(statements);
    return { updated: matched.length };
  }

  async report(from: string, to: string) {
    const rows = (
      await this.db
        .prepare(
          `SELECT SUM(e.amount) amount,e.type,e.currency,substr(e.posted,1,7) posted,e.category_id,c.name category_name,c.tax_treatment FROM ledger_entries e LEFT JOIN categories c ON c.id=e.category_id WHERE e.deleted=0 AND e.pending=0 AND e.account_id IN (SELECT id FROM accounts WHERE archived=0) AND e.posted>=? AND e.posted<=? GROUP BY e.currency,substr(e.posted,1,7),e.type,e.category_id ORDER BY posted`,
        )
        .bind(from, to)
        .all<ReportEntry>()
    ).results;
    const { currencies, groups } = summarizeReport(rows);
    const review = await this.db
      .prepare(
        "SELECT COUNT(*) count FROM transactions WHERE deleted=0 AND reviewed=0",
      )
      .first<{ count: number }>();
    return { from, to, currencies, groups, reviewCount: review?.count ?? 0 };
  }
  async bulkCategory(
    items: { id: string; revision: number }[],
    categoryId: string | null,
  ) {
    assert(
      items.length > 0 && items.length <= 100,
      400,
      "Select 1–100 transactions",
    );
    const category = categoryId
      ? (await this.categories()).find((c) => c.id === categoryId)
      : null;
    assert(!categoryId || category, 400, "Category not found");
    const statements: D1PreparedStatement[] = [];
    for (const item of items) {
      const tx = await this.transaction(item.id);
      assert(
        !tx.splits.length && !tx.transfer_id,
        400,
        "Edit split or linked transactions individually",
      );
      const guard = id();
      statements.push(
        this.db
          .prepare(
            "INSERT INTO write_guards VALUES(?,COALESCE((SELECT revision=? AND deleted=0 FROM transactions WHERE id=?),0))",
          )
          .bind(guard, item.revision, item.id),
        this.db
          .prepare(
            "UPDATE transactions SET category_id=?,type=?,reviewed=1,user_edited=1,rule_id=NULL,revision=revision+1 WHERE id=?",
          )
          .bind(categoryId, category?.type ?? tx.type, item.id),
        this.auditStatement("transaction.categorize", item.id, tx, {
          category_id: categoryId,
        }),
        this.db.prepare("DELETE FROM write_guards WHERE id=?").bind(guard),
      );
    }
    await this.db.batch(statements);
    return { updated: items.length };
  }
}
