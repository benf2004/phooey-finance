import { lazy, useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarClock,
  ChevronRight,
  CirclePlus,
  Eye,
  History,
  ListChecks,
  PiggyBank,
  SlidersHorizontal,
  Wallet,
  CornerDownRight,
  ReceiptText,
  CalendarDays,
  TrendingUp,
} from "lucide-react";
import { addDays } from "../engine";
import { descendants } from "../planning";
import {
  dashboardKey,
  dashboardLayout,
  widgetNames,
  type Layout,
} from "./dashboard";
import { starterCategories } from "../initial";
import {
  active,
  calendarDate,
  money,
  registerRows,
  transactionLabel,
} from "./format";
import { Dialog } from "./shared";
import { TransactionForm } from "./transaction-editor";
import { useBudget } from "./workspace";
import { CategoryIcon, IconBadge } from "./CategoryIcon";
import { PayeeIcon, TransactionIcon } from "./LedgerIcons";
import { openPlan } from "./plan-navigation";
import {
  budgetOwnerIds,
  hasPlan,
  limitLookup,
  planQuery,
  spendingPlan,
} from "../named";
import { envelopeSummary } from "../envelopes";
import { SidePanel } from "./SidePanel";
import "./planning.css";
import "./dashboard-actions.css";
import "./home.css";

const DashboardSettings = lazy(async () => ({
  default: (await import("./DashboardSettings")).DashboardSettings,
}));
const icons = {
  upcoming: CalendarClock,
  recent: History,
  watch: Eye,
  goals: PiggyBank,
};
function StartingPoint() {
  const { data, edit, open, owner, close, save, go } = useBudget();
  if (!edit || (active(data.accounts).length && data.categories.length))
    return null;
  return (
    <section className="setup home-setup">
      <div>
        <h2>Set up your budget</h2>
        <p>
          {!active(data.accounts).length
            ? "Add a cash account or import your bank transactions. "
            : ""}
          Choose the categories you want to budget for.
        </p>
      </div>
      <div className="row">
        {!active(data.accounts).length && (
          <button className="secondary" onClick={() => go("accounts")}>
            Open Accounts
          </button>
        )}
        {owner && (
          <button className="quiet" onClick={() => go("settings")}>
            Household settings
          </button>
        )}
        {!data.categories.length && (
          <button
            className="secondary"
            onClick={() =>
              open(
                <Dialog
                  title="Start with eight categories"
                  action="Use starter categories"
                  close={close}
                  onSave={() =>
                    save(
                      starterCategories().map((value) => ({
                        kind: "category" as const,
                        value,
                      })),
                    )
                  }
                >
                  <p>
                    Add housing, food, transport, utilities, health, personal,
                    entertainment and travel. Food includes groceries and dining
                    out.
                  </p>
                </Dialog>,
              )
            }
          >
            Use starter categories
          </button>
        )}
      </div>
    </section>
  );
}

function Watches({ ids }: { ids: string[] }) {
  const { data, result, go, today } = useBudget();
  const { currency, period } = result;
  const owners = budgetOwnerIds(
    data,
    period.start <= today && today < period.end ? today : period.start,
  );
  const planRows = spendingPlan(data, result);
  const limitsFor = limitLookup(
    data.categories,
    period.start,
    planRows.budgets.flatMap((row) => row.limits ?? []),
  );
  const purchases = new Map(
    result.report.categories.map((c) => [c.id, c.amount]),
  );
  const list = ids.flatMap(
    (id) => data.categories.find((c) => c.id === id && !c.archived) ?? [],
  );
  if (!list.length)
    return (
      <p className="home-empty">
        Choose categories in Customize dashboard to keep an eye on them.
      </p>
    );
  return list.map((category) => {
    const key = category.id;
    const id = owners.get(key);
    const plan =
      limitsFor(key)[0] ?? planRows.budgets.find((b) => b.budgetId === id);
    const envelope = data.envelopes?.find((e) => e.id === id);
    const children = descendants(data.categories, key, period.start);
    const amount = children.reduce(
      (sum, child) => sum + (purchases.get(child) ?? 0),
      0,
    );
    const caption = plan
      ? (plan.name === category.name ? "" : plan.name + " · ") +
        money(Math.abs(plan.remaining), currency) +
        (plan.remaining < 0 ? " over" : " left")
      : (envelope?.name ?? "Outside budget");
    return (
      <button
        type="button"
        className="home-item"
        key={key}
        onClick={() => openPlan(go, key)}
      >
        <CategoryIcon
          category={category}
          categories={data.categories}
          day={period.start}
        />
        <span className="home-copy">
          {category.name}
          <small className={plan && plan.remaining < 0 ? "negative" : ""}>
            {caption}
          </small>
        </span>
        <span>{money(amount, currency)}</span>
        <ChevronRight aria-hidden />
      </button>
    );
  });
}

function Envelopes({ size }: { size: number }) {
  const { data, result, go, today } = useBudget();
  const snapshot = envelopeSummary(data, today);
  const funded = snapshot.rows.filter((e) => !e.archived).slice(0, size);
  if (funded.length)
    return funded.map((e) => (
      <button
        key={e.id}
        className="home-item"
        onClick={() => openPlan(go, e.categories?.[0], "envelopes")}
      >
        <IconBadge color="#158063">
          <PiggyBank />
        </IconBadge>
        <span className="home-copy">
          {e.name}
          <small>Target {money(e.target, result.currency)}</small>
        </span>
        <span>{money(e.balance, result.currency)}</span>
        <ChevronRight aria-hidden />
      </button>
    ));
  const goals = snapshot.trackers.filter((g) => !g.skipped).slice(0, size);
  if (!goals.length)
    return (
      <div className="home-empty">
        <PiggyBank aria-hidden />
        <p>Set money aside for a trip, a repair, or a long-term goal.</p>
      </div>
    );
  return goals.map((g) => (
    <button
      key={g.id}
      className="home-item"
      onClick={() => openPlan(go, undefined, "envelopes")}
    >
      <IconBadge color="#158063">
        <PiggyBank />
      </IconBadge>
      <span className="home-copy">
        {g.name}
        <small>Review before funding</small>
      </span>
      <ChevronRight aria-hidden />
    </button>
  ));
}

function Cards({ layout }: { layout: Layout }) {
  const { result, data, go, open } = useBudget();
  const recent = useMemo(
    () =>
      registerRows(data, {
        start: result.period.start,
        end: addDays(result.period.end, -1),
        currency: result.currency,
      }),
    [data, result],
  );
  const fmt = (n: number) => (n > 0 ? "+" : "") + money(n, result.currency);
  const actions = {
    upcoming: ["View schedule", () => go("scheduled")],
    recent: ["All transactions", () => go("transactions")],
    watch: ["Spending limits", () => openPlan(go)],
    goals: ["Savings envelopes", () => openPlan(go, undefined, "envelopes")],
  } as const;
  return (
    <div className="home-grid">
      {layout.widgets
        .filter((w) => w.visible)
        .map(({ name, size }) => {
          const Icon = icons[name];
          const [action, visit] = actions[name];
          return (
            <section className="home-widget" key={name}>
              <div className="home-section-head">
                <h2>
                  <Icon aria-hidden />
                  {name === "goals" ? "Savings envelopes" : widgetNames[name]}
                </h2>
                <button
                  className="home-more"
                  title={action}
                  aria-label={action}
                  onClick={visit}
                >
                  <ArrowRight aria-hidden />
                </button>
              </div>
              {name === "watch" && (
                <Watches ids={layout.watch.slice(0, size)} />
              )}
              {name === "goals" && <Envelopes size={size} />}
              {name === "upcoming" &&
                (result.forecast.events.length ? (
                  result.forecast.events.slice(0, size).map((e) => {
                    const bill = data.bills.find((b) => b.id === e.billId);
                    return (
                      <button
                        type="button"
                        key={e.occurrence}
                        className="home-item"
                        onClick={visit}
                      >
                        <TransactionIcon
                          data={data}
                          transaction={{
                            type: bill?.toAccountId
                              ? "transfer"
                              : e.amount < 0
                                ? "expense"
                                : "income",
                            categoryId: bill?.categoryId,
                            date: e.date,
                          }}
                        />
                        <span className="home-copy">
                          {e.name}
                          <small>{calendarDate(e.date)}</small>
                        </span>
                        <span className={e.amount > 0 ? "positive-value" : ""}>
                          {fmt(e.amount)}
                        </span>
                        <ChevronRight aria-hidden />
                      </button>
                    );
                  })
                ) : (
                  <div className="home-empty">
                    <CalendarDays aria-hidden />
                    <p>No scheduled cash changes in the next 30 days.</p>
                    <button className="quiet" onClick={visit}>
                      View schedule
                    </button>
                  </div>
                ))}
              {name === "recent" &&
                (recent.length ? (
                  recent.slice(0, size).map((t) => (
                    <button
                      type="button"
                      key={t.id}
                      className="home-item"
                      onClick={() => open(<TransactionForm transaction={t} />)}
                    >
                      <PayeeIcon
                        data={data}
                        name={t.payee}
                        payeeId={t.payeeId}
                      />
                      <span className="home-copy">
                        {t.payee}
                        <small>
                          {transactionLabel(t, data.categories)}
                          {t.pending ? " · Pending" : ""}
                        </small>
                      </span>
                      <span
                        className={
                          t.type !== "transfer" && t.amount > 0
                            ? "positive-value"
                            : ""
                        }
                      >
                        {fmt(t.amount)}
                      </span>
                      <ChevronRight aria-hidden />
                    </button>
                  ))
                ) : (
                  <div className="home-empty">
                    <ReceiptText aria-hidden />
                    <p>No transactions this period.</p>
                    <button className="quiet" onClick={visit}>
                      View transactions
                    </button>
                  </div>
                ))}
            </section>
          );
        })}
    </div>
  );
}
export function Budget() {
  const { result, data, session, household, go, open, demo } = useBudget();
  const key = dashboardKey(household.id, session.userId);
  const [layout, setLayout] = useState(() => {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    const saved = dashboardLayout(raw);
    if (!raw) {
      if (demo) {
        saved.watch = data.categories
          .filter((c) =>
            ["Groceries", "Dining out", "Transport", "Travel"].includes(c.name),
          )
          .map((c) => c.id);
      }
      for (const widget of saved.widgets) {
        if (widget.name === "watch") widget.visible = !!data.categories.length;
        if (widget.name === "goals")
          widget.visible =
            demo || !!(data.envelopes?.length || data.goals?.length);
      }
    }
    return saved;
  });
  const [detail, showDetail] = useState<"limits" | "rollover" | "outside">();
  const toggle = (name: typeof detail) =>
    showDetail(detail === name ? undefined : name);
  const sections = useMemo(
    () => (detail ? spendingPlan(data, result) : undefined),
    [data, result, detail],
  );
  const { currency, period } = result;
  const {
    target,
    carry,
    spent,
    remaining,
    available: total,
  } = result.planned ?? result;
  const outside = result.outsideSpent ?? 0;
  const ratio =
    total > 0 ? Math.max(0, Math.min(100, (100 * spent) / total)) : 0;
  const fmt = (n: number) => money(n, currency);
  const configured = hasPlan(data);
  const viewSpending = () => {
    const plan = spendingPlan(data, result);
    go(
      "transactions",
      planQuery(
        data,
        result,
        [...plan.budgets, ...plan.envelopes, ...plan.outside],
        "Period spending",
      ),
    );
  };
  const customize = () =>
    open(
      <DashboardSettings
        current={layout}
        onChange={(next) => {
          localStorage.setItem(key, JSON.stringify(next));
          setLayout(next);
        }}
      />,
    );
  return (
    <div className="budget-home">
      <StartingPoint />
      <div className={"home-layout" + (detail ? " inspecting" : "")}>
        <div className="home-body">
          <div className="home-overview">
            <div className="home-hero">
              <div className="home-section-head">
                <span>
                  <Wallet aria-hidden />
                  {configured
                    ? remaining < 0
                      ? "Over budget"
                      : "Left in budget"
                    : "Spending limits"}
                </span>
                <button onClick={() => openPlan(go)}>
                  {configured ? "View budget" : "Set up budget"}
                  <ArrowRight aria-hidden />
                </button>
              </div>
              <strong>
                {configured ? fmt(Math.abs(remaining)) : "Choose your limits"}
              </strong>
              {configured ? (
                <>
                  <div className="home-meter">
                    <span style={{ width: ratio + "%" }} />
                  </div>
                  <span className="home-progress">
                    {fmt(spent)} spent of {fmt(total)}{" "}
                    <span>Resets {calendarDate(period.end)}</span>
                  </span>
                </>
              ) : (
                <p>Set limits for the categories you want to track.</p>
              )}
            </div>
            <section aria-label="Period totals" className="home-stats">
              <button
                onClick={() => toggle("limits")}
                aria-expanded={detail === "limits"}
              >
                <ListChecks aria-hidden />
                Spending limits<strong>{fmt(target)}</strong>
                <ChevronRight aria-hidden />
              </button>
              <button
                onClick={() => toggle("rollover")}
                aria-expanded={detail === "rollover"}
              >
                <CornerDownRight aria-hidden />
                Rollover<strong>{fmt(carry)}</strong>
                <ChevronRight aria-hidden />
              </button>
              <button
                onClick={() => toggle("outside")}
                aria-expanded={detail === "outside"}
              >
                <ReceiptText aria-hidden />
                Outside budget<strong>{fmt(outside)}</strong>
                <ChevronRight aria-hidden />
              </button>
              <button
                onClick={viewSpending}
                aria-label={"View period spending, " + fmt(result.spent)}
              >
                <TrendingUp aria-hidden />
                Total spent<strong>{fmt(result.spent)}</strong>
                <ChevronRight aria-hidden />
              </button>
            </section>
          </div>
          <div className="home-tools">
            <button className="quiet" onClick={customize}>
              <SlidersHorizontal aria-hidden />
              Customize dashboard
            </button>
          </div>
          {layout.widgets.some((w) => w.visible) ? (
            <Cards layout={layout} />
          ) : (
            <button className="home-add" onClick={customize}>
              <CirclePlus />
              Choose sections
            </button>
          )}
        </div>
        {detail && sections && (
          <SidePanel
            title={
              detail === "outside"
                ? "Outside budget"
                : detail === "rollover"
                  ? "Rollover"
                  : "Period breakdown"
            }
            onClose={() => showDetail(undefined)}
          >
            <p className="muted">
              {calendarDate(period.start)} –{" "}
              {calendarDate(addDays(period.end, -1), true)}
            </p>
            {detail === "outside" ? (
              <>
                <strong className="home-detail-total">{fmt(outside)}</strong>
                {!sections.outside.length && (
                  <p>No purchases outside your budget this period.</p>
                )}
                {sections.outside.map((row) => (
                  <button
                    className="home-drill"
                    key={row.categoryId}
                    onClick={() =>
                      go("transactions", planQuery(data, result, row))
                    }
                  >
                    <span>{row.name}</span>
                    <strong>{fmt(row.spent)}</strong>
                    <ChevronRight aria-hidden />
                  </button>
                ))}
              </>
            ) : detail === "rollover" ? (
              <>
                <strong className="home-detail-total">{fmt(carry)}</strong>
                <p>These amounts carried over from the previous period.</p>
                {sections.budgets
                  .filter((row) => row.carry !== 0)
                  .map((row) => (
                    <button
                      className="home-drill"
                      key={row.budgetId}
                      onClick={() => openPlan(go, row.categories[0])}
                    >
                      <span>{row.name}</span>
                      <strong>{fmt(row.carry)}</strong>
                      <ChevronRight aria-hidden />
                    </button>
                  ))}
              </>
            ) : (
              <>
                <dl className="home-breakdown">
                  {[
                    ["Spending limits", target],
                    ["Rollover", carry],
                    ["Spent in budget", spent],
                    ["Left in budget", remaining],
                    ["Outside budget", outside],
                    ["From envelopes", result.envelopeSpent ?? 0],
                  ].map(([name, amount]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{fmt(Number(amount))}</dd>
                    </div>
                  ))}
                </dl>
                <p>
                  Limits track spending. Only protected payments and funded
                  envelopes set cash aside.
                </p>
              </>
            )}
            <button className="primary" onClick={() => openPlan(go)}>
              Open budget <ArrowRight />
            </button>
          </SidePanel>
        )}
      </div>
    </div>
  );
}
