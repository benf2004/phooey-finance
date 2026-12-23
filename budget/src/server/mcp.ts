import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { applyActions } from "../actions";
import { calculate, dateInZone } from "../engine";
import { currencyDigits } from "../currency";
import { activeTargets } from "../planning";
import { budgetOwnerIds } from "../named";
import { envelopeSummary } from "../envelopes";
import { valuation } from "../wealth";
import type { Action, Data } from "../model";
import { accessList, registry, getDatabase, type Env } from "./access";
import { check, hash, HttpError, now } from "./helpers";
import { storage } from "./storage";
import { previewRun } from "./ledger";
import type { Grant } from "./grants";
const writeScopes: Partial<Record<Action["kind"], string>> = {
  transaction: "transactions:write",
  categorize: "transactions:write",
  transfer: "transactions:write",
  linkTransfer: "transactions:write",
  trashRows: "transactions:write",
  rule: "rules:write",
  applyRule: "rules:write",
  target: "targets:write",
  override: "targets:write",
  bill: "schedules:write",
};
const page = z.object({
  search: z.string().max(120).optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  accountId: z.string().optional(),
  categoryId: z.string().optional(),
  currency: z.string().optional(),
  date: z.iso.date().optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(50),
});
// Older clients send category IDs. Never replace a grouped rule by
// accident, or route a spending-limit permission to an envelope.
function checkTargetWrite(d: Data, a: Action) {
  if (a.kind !== "target" && a.kind !== "override") return;
  const id = a.value.categoryId,
    day = a.kind === "target" ? a.value.from : a.value.period;
  const target = activeTargets(d, day).get(id);
  const owner = budgetOwnerIds(d, day).get(id);
  check(
    d.categories.some((c) => c.id === id) &&
      (!owner || owner === id) &&
      !target?.branches &&
      !target?.include?.length &&
      !target?.limits?.length &&
      !(
        a.kind === "target" &&
        (a.value.branches || a.value.include?.length || a.value.limits?.length)
      ),
    409,
    "This category belongs to a named budget or envelope. Edit the plan in Budget.",
  );
}

function totals(d: Data) {
  const r = calculate(d, dateInZone(d.settings.timeZone), { horizon: 1 });
  return {
    currency: r.currency,
    period: r.period,
    remaining: r.planned?.remaining ?? r.remaining,
    outsideSpent: r.outsideSpent,
    envelopeSpent: r.envelopeSpent,
    expenses: r.report.expenses,
    income: r.report.income,
    categories: r.report.categories,
  };
}
export async function mcp(req: Request, env: Env, prefix: string) {
  const url = new URL(req.url);
  if (req.headers.has("origin"))
    check(req.headers.get("origin") === url.origin, 403, "Unexpected origin.");
  const control = registry(env);
  const bearer = req.headers
    .get("authorization")
    ?.match(/^Bearer (pbudget_[0-9a-f]{64})$/i)?.[1];
  const digest = bearer ? await hash(bearer) : "";
  async function getGrant() {
    return control
      .prepare(
        "SELECT * FROM budget_grants WHERE digest=? AND expires>unixepoch()",
      )
      .bind(digest)
      .first<Grant>();
  }
  const g = bearer ? await getGrant() : null;
  if (!g)
    return new Response(null, {
      status: 401,
      headers: {
        "WWW-Authenticate":
          'Bearer resource_metadata="' +
          url.origin +
          "/.well-known/oauth-protected-resource" +
          prefix +
          '/mcp"',
      },
    });
  const grant = g;
  async function authorize(required: string[] = []) {
    const fresh = await getGrant();
    const [h] = await accessList(env, grant.person, grant.household);
    check(
      h &&
        fresh?.id === grant.id &&
        fresh.scopes.includes("budget:read") &&
        (!required.length ||
          (h.role !== "viewer" &&
            required.every((s) => fresh.scopes.split(" ").includes(s)))),
      403,
      "Access unavailable. Review permissions in Budget.",
    );
    return h;
  }
  const h = await authorize(),
    db = getDatabase(env, h),
    store = storage(db, h.id, grant.person, async () => {
      check((await authorize()).role === h.role, 403, "Role changed.");
    });
  const server = new McpServer({ name: "phooey-budget", version: "1.0.0" });
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: z.ZodObject<S>,
    run: (args: z.output<z.ZodObject<S>>, d: Data) => Promise<unknown>,
    write = false,
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: !write,
          destructiveHint: write,
          openWorldHint: false,
        },
      },
      async (args) => {
        try {
          await authorize();
          await control.batch([
            control
              .prepare(
                "UPDATE budget_grants SET last_used=unixepoch() WHERE id=?",
              )
              .bind(grant.id),
            control
              .prepare(
                "INSERT INTO budget_access_log(household,person,label,operation) VALUES(?,?,?,?)",
              )
              .bind(h.id, grant.person, grant.label, name),
          ]);
          if (name === "budget_transactions") {
            const q = page.parse(args);
            const { revision, settings, items, count } =
              await store.searchTransactions(q);
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    revision,
                    asOf: dateInZone(settings.timeZone),
                    units: "integer minor units",
                    result: { items, count },
                  }),
                },
              ],
            };
          }
          const d = await store.load(),
            result = await run(args as z.output<z.ZodObject<S>>, d);
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  revision: d.revision,
                  asOf: dateInZone(d.settings.timeZone),
                  units: "integer minor units",
                  result,
                }),
              },
            ],
          };
        } catch (e) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof HttpError
                    ? e.message
                    : "Unable to complete this request. Check the changes, permissions and revision.",
              },
            ],
          };
        }
      },
    );
  }
  for (const kind of [
    "accounts",
    "transactions",
    "balances",
    "categories",
    "payees",
    "rules",
    "budgets",
    "named_budgets",
    "envelopes",
    "funding_reviews",
    "schedules",
    "goals",
    "reports",
    "holdings",
    "jobs",
    "tags",
  ] as const) {
    tool(
      "budget_" + kind,
      kind === "named_budgets"
        ? "Find named spending limits, member category IDs and period amounts in household currency minor units."
        : kind === "envelopes"
          ? "Read current funded envelope balances and upcoming contributions in household currency minor units."
          : kind === "funding_reviews"
            ? "Read pending funding decisions and suggested amounts in household currency minor units. No cash is assigned."
            : "Search " +
              kind +
              " by date, currency or text. Amounts are in currency minor units. Use offset for more.",
      page,
      async (q, d) => {
        const currentFunding =
          kind === "envelopes" || kind === "funding_reviews";
        const date =
            (!currentFunding && q.date) || dateInZone(d.settings.timeZone),
          currency = q.currency ?? d.settings.currency,
          precision = currencyDigits(currency);
        const report = () =>
          calculate(d, date, {
            currency,
            accountId: q.accountId,
            categoryId: q.categoryId,
            start: q.start,
            end: q.end,
            horizon: 1,
          });
        if (currentFunding || kind === "named_budgets")
          check(
            currency === d.settings.currency,
            400,
            "Use the household planning currency.",
          );
        let items: unknown[] = [];
        let meta: Record<string, unknown> = {};
        switch (kind) {
          case "transactions":
            return store.searchTransactions(q);
          case "schedules":
            items = d.bills;
            break;
          case "budgets": {
            // Legacy clients address real categories by ID. Named-only IDs
            // belong in budget_named_budgets, never in a category picker.
            const categories = new Map(d.categories.map((c) => [c.id, c.name]));
            const labels = new Map(d.budgets?.map((b) => [b.id, b.name]));
            items = report().rows.flatMap((r) => {
              const name = categories.get(r.categoryId);
              if (!name) return [];
              return [
                {
                  ...r,
                  name,
                  budgetName: labels.get(r.budgetId ?? r.coveredBy ?? ""),
                },
              ];
            });
            break;
          }
          case "goals": {
            const converted = new Map(
              d.envelopes?.map((e) => [e.goalId, e.id]),
            );
            const skipped = new Set(d.funding?.[0]?.skipped);
            items =
              d.goals?.map((g) => ({
                ...g,
                convertedEnvelopeId: converted.get(g.id),
                skipped: skipped.has(g.id),
              })) ?? [];
            break;
          }
          case "named_budgets": {
            const result = calculate(d, date, { horizon: 1 });
            const members = new Map<string, string[]>();
            for (const [category, id] of budgetOwnerIds(d, date)) {
              const list = members.get(id) ?? [];
              list.push(category);
              members.set(id, list);
            }
            meta = {
              period: result.period,
              planned: result.planned,
              outsideSpent: result.outsideSpent,
              envelopeSpent: result.envelopeSpent,
            };
            items = result.rows.flatMap((r) => {
              if (!r.budgetId) return [];
              const categoryIds = members.get(r.budgetId) ?? [];
              if (q.categoryId && !categoryIds.includes(q.categoryId))
                return [];
              return [{ ...r, id: r.budgetId, categoryIds }];
            });
            break;
          }
          case "funding_reviews":
          case "envelopes": {
            const {
              rows,
              reviews,
              available,
              issues,
              through,
              shortfall,
              cash,
              held,
              bills,
              cards,
            } = envelopeSummary(d, date);
            meta = {
              cash,
              held,
              bills,
              cards,
              available,
              issues,
              through,
              shortfall,
            };
            items = kind === "envelopes" ? rows : reviews;
            break;
          }
          case "holdings":
            items =
              d.assets
                ?.filter((a) => a.date <= date)
                .map((a) => valuation(d, a, date)) ?? [];
            break;
          case "balances":
            items = report().balances;
            break;
          case "reports": {
            const { transactions, ...summary } = report().report;
            return {
              currency,
              precision,
              ...summary,
              transactionCount: transactions.length,
              transactionIds: transactions
                .slice(q.offset, q.offset + q.limit)
                .map((t) => t.id),
            };
          }
          case "jobs":
            items = (
              await db
                .prepare(
                  "SELECT id,kind,status,processed,total,updated FROM budget_jobs ORDER BY updated DESC LIMIT 500",
                )
                .all()
            ).results;
            break;
          default:
            items = d[kind] ?? [];
        }
        const filtered = items.filter(
          (i) =>
            (!q.currency ||
              !(i as { currency?: string }).currency ||
              (i as { currency: string }).currency === currency) &&
            (!q.search ||
              JSON.stringify(i).toLowerCase().includes(q.search.toLowerCase())),
        );
        return {
          date,
          currency,
          precision,
          ...meta,
          count: filtered.length,
          items: filtered.slice(q.offset, q.offset + q.limit),
        };
      },
    );
  }
  tool(
    "budget_preview_rule",
    "Review matching rows without saving.",
    z.object({
      ruleId: z.string(),
      offset: z.number().int().nonnegative().default(0),
    }),
    async (q, d) => {
      const rule = d.rules.find((r) => r.id === q.ruleId);
      check(rule, 404, "Rule unavailable.");
      const matches = previewRun(d, rule);
      return {
        count: matches.length,
        items: matches.slice(q.offset, q.offset + 100),
      };
    },
  );
  tool(
    "budget_change",
    "Submit Budget actions: transaction, categorize, transfer, linkTransfer, trashRows, rule, applyRule, target, override or bill. Include the latest revision and a unique requestKey. Bulk and destructive changes return an approvalId to review in Budget Settings → Connections. Repeat with the same arguments and approvalId after confirmation.",
    z.object({
      actions: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
      revision: z.number().int().nonnegative(),
      requestKey: z.string().min(8).max(96),
      approvalId: z.string().uuid().optional(),
      preview: z.boolean().optional(),
    }),
    async (q, d) => {
      const actions = q.actions as Action[];
      const required = actions.flatMap((a) => {
        const scope = writeScopes[a.kind];
        check(typeof scope === "string", 403, "Action not allowed.");
        return a.kind === "applyRule" ? [scope, "transactions:write"] : [scope];
      });
      await authorize(required);
      const payload = JSON.stringify(actions);
      check(payload.length < 128000, 413, "Use a smaller change set.");
      const fingerprint = await hash(
          JSON.stringify([q.revision, q.requestKey, actions]),
        ),
        key = "mcp:" + grant.id + ":" + q.requestKey;
      const prior = await db
        .prepare(
          "SELECT fingerprint,revision FROM budget_commits WHERE request_key=?",
        )
        .bind(key)
        .first<{ revision: number; fingerprint: string }>();
      if (prior) {
        check(
          !q.approvalId && prior.fingerprint === fingerprint,
          409,
          "Request already applied.",
        );
        return { applied: true, revision: prior.revision };
      }
      check(d.revision === q.revision, 409, "Ledger changed. Preview again.");
      for (const action of actions) checkTargetWrite(d, action);
      const before = totals(d);
      const bulk =
        actions.length > 1 ||
        actions.some(
          (a) =>
            a.kind === "trashRows" ||
            a.kind === "applyRule" ||
            a.kind === "linkTransfer" ||
            (a.kind === "categorize" && a.ids.length > 1) ||
            (a.kind === "transaction" &&
              d.transactions.some((t) => t.id === a.value.id)) ||
            a.kind === "rule" ||
            a.kind === "target" ||
            a.kind === "bill" ||
            a.kind === "override",
        );
      const original = structuredClone(actions);
      const beforeRows = bulk
        ? new Map(
            d.transactions.map((t) => [
              t.id,
              {
                account: t.accountId,
                date: t.date,
                payee: t.payee,
                amount: t.amount,
                category: t.categoryId,
                type: t.type,
              },
            ]),
          )
        : null;
      applyActions(d, actions);
      const after = totals(d);
      const changed = [];
      if (beforeRows) {
        for (const t of d.transactions) {
          const old = beforeRows.get(t.id);
          const current = {
            account: t.accountId,
            date: t.date,
            payee: t.payee,
            amount: t.amount,
            category: t.categoryId,
            type: t.type,
          };
          if (JSON.stringify(old) !== JSON.stringify(current))
            changed.push({ id: t.id, before: old, after: current });
          beforeRows.delete(t.id);
        }
        for (const [id, old] of beforeRows) changed.push({ id, before: old });
      }
      if (q.preview)
        return {
          before,
          after,
          approvalRequired: bulk,
          changedCount: changed.length,
          sample: changed.slice(0, 100),
        };
      const extra: D1PreparedStatement[] = [];
      if (bulk) {
        if (!q.approvalId) {
          const id = crypto.randomUUID();
          await db
            .prepare(
              "INSERT INTO budget_approvals(id,grant_id,person,revision,fingerprint,payload,expires) VALUES(?,?,?,?,?,?,?)",
            )
            .bind(
              id,
              grant.id,
              grant.person,
              d.revision,
              fingerprint,
              JSON.stringify({
                actions: original,
                before,
                after,
                changedCount: changed.length,
                sample: changed.slice(0, 100),
              }),
              now() + 600,
            )
            .run();
          return {
            approvalId: id,
            before,
            after,
            expiresIn: 600,
            applied: false,
          };
        }
        const approval = await db
          .prepare(
            "SELECT 1 FROM budget_approvals WHERE id=? AND grant_id=? AND revision=? AND fingerprint=? AND approved IS NOT NULL AND expires>unixepoch()",
          )
          .bind(q.approvalId, grant.id, d.revision, fingerprint)
          .first();
        check(approval, 403, "Approval missing, changed or expired.");
        extra.push(
          db
            .prepare(
              "INSERT INTO budget_job_guards(id,valid) VALUES(?,EXISTS(SELECT 1 FROM budget_approvals WHERE id=? AND fingerprint=? AND expires>unixepoch() AND approved IS NOT NULL))",
            )
            .bind(key, q.approvalId, fingerprint),
          db
            .prepare("DELETE FROM budget_approvals WHERE id=?")
            .bind(q.approvalId),
          db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(key),
        );
      } else check(!q.approvalId, 409, "Unexpected approval.");
      await authorize(required);
      await store.save(d, extra, "mcp", key, fingerprint);
      return { applied: true, before, after };
    },
    true,
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}
