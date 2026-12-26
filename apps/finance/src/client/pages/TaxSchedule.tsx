import { useEffect, useState } from "react";
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { FinancePanel, canLeaveTransaction } from "../FinancePanel";
import { ErrorNotice, Loading, useAsync } from "../ui";
import { CategorySymbol } from "../CategorySymbol";
import { TransactionEditor } from "./Transactions";
import { useWorkspace } from "../context";
import { api } from "../api";
import { formatMoney } from "../../shared/money";
import { shortDate, dateRangeLabel } from "../report-selection";
import { quarterRows, roundedTax } from "../tax-schedule";
import {
  annualStatePayments,
  type TaxEstimate,
  type TaxProfile,
} from "../../shared/tax";
import type { Payment, Transaction } from "../../shared/models";
import "./tax-schedule.css";

type Plan = { profile: TaxProfile; estimate: TaxEstimate; payments: Payment[] };
type Quarter = ReturnType<typeof quarterRows>[number];
export type TaxDetail = 1 | 2 | 3 | 4 | "year";
const usd = (cents: number) =>
  formatMoney(cents, "USD", cents % 100 === 0 ? 0 : 2);
const owed = (federal: number, state = 0) => usd(roundedTax(federal, state));
const months = ["Jan–Mar", "Apr–May", "Jun–Aug", "Sep–Dec"];
const date = (day: string, year: number) =>
  shortDate(day) + (day.startsWith(String(year)) ? "" : ", " + day.slice(0, 4));
const due = (days: string[], p: TaxProfile) => {
  const next = days.filter((d) => d >= p.asOf).sort()[0];
  return next ? date(next, p.year) : "No upcoming date";
};
export function TaxSchedule({
  profile: p,
  estimate: e,
  payments,
  selected,
  select,
}: Plan & {
  selected?: TaxDetail;
  select: (q: TaxDetail) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const rows = quarterRows(p, e, payments);
  const started = rows.filter((r) => r.active).length;
  const periodTotal = (field: "income" | "expenses") =>
    rows.reduce((sum, r) => sum + (r.active ? r.period[field] : 0), 0);
  const line = (
    label: string,
    value: (r: Quarter) => string,
    total: string,
    style = "",
    showFuture: boolean | "payments" = false,
  ) => (
    <tr className={style}>
      <th scope="row">{label}</th>
      {rows.map((r) => (
        <td key={r.federal.quarter}>
          {r.active ||
          showFuture === true ||
          (showFuture === "payments" && r.paid > 0)
            ? value(r)
            : "—"}
        </td>
      ))}
      <td>{total}</td>
    </tr>
  );
  const state = p.stateMode !== "none";
  const annual = annualStatePayments(p);
  const federalDue = due(p.federalDueDates, p);
  const stateDue = annual
    ? p.stateAnnualDueDate
      ? date(p.stateAnnualDueDate, p.year)
      : "Date not set"
    : due(p.stateDueDates, p);
  const separateDates = state && (annual || federalDue !== stateDue);
  const differentDeadlines =
    state && (annual || rows.some((r) => r.federal.due !== r.state?.due));
  const stateLabel =
    state && p.stateName && p.stateName !== "My state"
      ? "State · " + p.stateName
      : "State";
  return (
    <>
      <button
        type="button"
        className="tax-highlight"
        onClick={() => select("year")}
        aria-haspopup="dialog"
      >
        <span className="tax-balance">
          Total unpaid
          <strong>{owed(e.remainingFederal, e.remainingState)}</strong>
        </span>
        {state ? (
          <span className="tax-unpaid">
            <span>
              Federal<b>{owed(e.remainingFederal)}</b>
            </span>
            <span>
              {stateLabel}
              <b>{owed(e.remainingState)}</b>
            </span>
          </span>
        ) : (
          <span className="tax-unpaid">Federal only · State tax off</span>
        )}
        <span className="tax-dates">
          {separateDates ? (
            <>
              <span>Next federal · {federalDue}</span>
              <span>
                {annual ? "Annual state" : "Next state"} · {stateDue}
              </span>
            </>
          ) : federalDue === "No upcoming date" ? (
            federalDue
          ) : (
            "Next due · " + federalDue
          )}
        </span>
        <span className="tax-open">
          {p.year} breakdown <ChevronRight size={15} />
        </span>
      </button>
      <div className="tax-section">
        <h2 id="tax-summary-title">Profit &amp; tax payments</h2>
        <button
          type="button"
          className="tax-expand"
          aria-expanded={expanded}
          aria-controls="tax-summary"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Less detail" : "More detail"} <ChevronDown size={15} />
        </button>
      </div>
      <div
        className="tax-sheet"
        role="region"
        aria-labelledby="tax-summary-title"
        tabIndex={0}
      >
        <table id="tax-summary" aria-labelledby="tax-summary-title">
          <thead>
            <tr>
              <th scope="col">
                {p.year}{" "}
                <ArrowLeftRight
                  aria-label="Scroll for more quarters"
                  size={15}
                />
              </th>
              {rows.map(({ federal, active, status }, i) => (
                <th
                  scope="col"
                  key={federal.quarter}
                  data-selected={selected === federal.quarter || undefined}
                >
                  <button
                    type="button"
                    className="quarter-heading"
                    aria-haspopup="dialog"
                    aria-label={[
                      "Q" + federal.quarter,
                      months[i],
                      active ? status : "Future",
                      "breakdown",
                    ].join(", ")}
                    onClick={() => select(federal.quarter as TaxDetail)}
                  >
                    Q{federal.quarter} <ChevronRight size={13} />
                    <small>{months[i]}</small>
                  </button>
                </th>
              ))}
              <th scope="col">
                <button
                  type="button"
                  className="quarter-heading"
                  aria-haspopup="dialog"
                  onClick={() => select("year")}
                >
                  YTD <ChevronRight size={13} />
                  <small>Through {shortDate(p.asOf)}</small>
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {expanded && (
              <>
                {line(
                  differentDeadlines ? "Federal due date" : "Due date",
                  (r) => date(r.federal.due, p.year),
                  "—",
                  "tax-subrow",
                  true,
                )}
                {differentDeadlines &&
                  line(
                    "State due date",
                    (r) => (r.state ? date(r.state.due, p.year) : "—"),
                    annual ? stateDue : "—",
                    "tax-subrow",
                    true,
                  )}
                {line(
                  "Income",
                  (r) => usd(r.period.income),
                  usd(periodTotal("income")),
                  "tax-subrow",
                )}
                {line(
                  "Expenses",
                  (r) => usd(-r.period.expenses),
                  usd(-periodTotal("expenses")),
                  "tax-subrow",
                )}
              </>
            )}
            {line("Net profit", (r) => usd(r.period.profit), usd(e.profit))}
            {line(
              "Est. tax due",
              (r) => owed(r.federal.target, r.state?.target),
              owed(e.federalTotal, e.stateTotal),
              "tax-emphasis",
            )}
            {line(
              "Federal",
              (r) => owed(r.federal.target),
              owed(e.federalTotal),
              "tax-subrow",
            )}
            {line(
              annual ? "State (annual)" : state ? "State" : "State (off)",
              (r) => (state && r.state ? owed(r.state.target) : "—"),
              state ? owed(e.stateTotal) : "—",
              "tax-subrow",
            )}
            {line(
              "Tax payments",
              (r) => usd(r.paid),
              usd(e.paidFederal + e.paidState),
              "tax-payments-total",
              "payments",
            )}
            {line(
              "Federal paid",
              (r) => usd(r.paidFederal),
              usd(e.paidFederal),
              "tax-subrow",
              "payments",
            )}
            {line(
              "State paid",
              (r) => usd(r.paidState),
              usd(e.paidState),
              "tax-subrow",
              "payments",
            )}
            {expanded && (
              <>
                {!!(p.withholding || p.stateWithholding) &&
                  line(
                    "Withheld to date",
                    (r) =>
                      usd(
                        Math.round(
                          (p.withholding * r.federal.quarter) / started,
                        ) +
                          Math.round(
                            ((annual ? 0 : p.stateWithholding) *
                              r.federal.quarter) /
                              started,
                          ),
                      ),
                    usd(p.withholding + p.stateWithholding),
                    "tax-subrow",
                  )}
                {line(
                  "Unpaid to date",
                  (r) => owed(r.federal.shortfall, r.state?.shortfall),
                  owed(e.remainingFederal, e.remainingState),
                  "tax-emphasis",
                )}
                {state && (
                  <>
                    {line(
                      "Federal unpaid",
                      (r) => owed(r.federal.shortfall),
                      owed(e.remainingFederal),
                      "tax-subrow",
                    )}
                    {line(
                      "State unpaid",
                      (r) => (r.state ? owed(r.state.shortfall) : "—"),
                      owed(e.remainingState),
                      "tax-subrow",
                    )}
                  </>
                )}
              </>
            )}
          </tbody>
        </table>
      </div>
      <p className="tax-note">
        {annual
          ? "Quarterly amounts due are federal only. YTD includes the annual state estimate."
          : "Estimates are shown before payments and withholding. Negative amounts reduce the estimate."}
        {annual &&
          e.paidState > 0 &&
          " State payments appear in the period paid. Payments outside the tax year appear only in YTD."}
        {expanded && " Unpaid balances carry forward through each due date."}
      </p>
    </>
  );
}

function Line({ label, amount }: { label: string; amount: number | string }) {
  return (
    <div className="tax-line">
      <span>{label}</span>
      <b>{typeof amount === "number" ? usd(amount) : amount}</b>
    </div>
  );
}
function Bands({
  name,
  bands,
}: {
  name: string;
  bands: TaxEstimate["federalBands"];
}) {
  const active = bands.filter((b) => b.taxable > 0);
  return (
    <details className="tax-disclosure">
      <summary>{name} calculation</summary>
      {active.length ? (
        active.map((b, i) => (
          <Line
            key={i}
            label={
              usd(b.taxable) + " × " + Number((b.rate * 100).toFixed(4)) + "%"
            }
            amount={b.tax}
          />
        ))
      ) : (
        <p>No taxable income in this period.</p>
      )}
    </details>
  );
}
function IncludedTransactions({
  from,
  to,
  tag,
  open,
}: {
  from: string;
  to: string;
  tag: string;
  open: (id: string) => void;
}) {
  const { version, categories } = useWorkspace();
  const [page, setPage] = useState(1);
  const { data, error, loading } = useAsync(
    () =>
      api<{ items: Transaction[]; total: number; contributionTotal: number }>(
        "/transactions?" +
          new URLSearchParams({
            from,
            to,
            currency: "USD",
            tag,
            flow: "net",
            tax: "1",
            pending: "0",
            page: String(page),
            limit: "10",
          }),
      ),
    [from, to, tag, page, version],
  );
  useEffect(() => {
    if (!loading && page > 1 && data && !data.items.length) setPage(page - 1);
  }, [loading, data, page]);
  return (
    <section>
      <h3>Included transactions</h3>
      <p className="finance-caption">
        {dateRangeLabel(from, to)} · USD · {tag}
      </p>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorNotice error={error} />
      ) : (
        data && (
          <>
            <Line
              label={data.total + " transactions"}
              amount={data.contributionTotal}
            />
            {data.items.map((t) => (
              <button
                key={t.id}
                className="contribution"
                onClick={() => open(t.id)}
              >
                <CategorySymbol
                  name={t.category_name ?? ""}
                  {...categories.find((c) => c.id === t.category_id)}
                />
                <span>
                  {t.description}
                  <small>
                    {shortDate(t.posted)} · {t.split_count ? "Split · " : ""}
                    {t.account_name}
                  </small>
                </span>
                <strong>{usd(t.contribution!)}</strong>
                <ChevronRight size={14} />
              </button>
            ))}
            {data.total > 10 && (
              <div className="detail-paging">
                <button
                  className="icon-button"
                  aria-label="Previous transactions"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                {page} / {Math.ceil(data.total / 10)}
                <button
                  className="icon-button"
                  aria-label="Next transactions"
                  disabled={page * 10 >= data.total}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}

function QuarterCalculation({
  row,
  state,
  profile,
  started,
}: {
  row: Quarter;
  state: boolean;
  profile: TaxProfile;
  started: number;
}) {
  return (
    <>
      {row.active ? (
        <>
          <Line label="Quarter income" amount={row.period.income} />
          <Line label="Quarter expenses" amount={row.period.expenses} />
          <Line label="Quarter profit" amount={row.period.profit} />
          <Line label="Prior unpaid" amount={row.prior} />
          <Line label="Federal paid" amount={row.paidFederal} />
          {(state || row.paidState > 0) && (
            <Line label="State paid" amount={row.paidState} />
          )}
          <Line
            label={row.target < 0 ? "Reduction" : "Quarterly estimate"}
            amount={Math.abs(roundedTax(row.federal.target, row.state?.target))}
          />
          {row.target < 0 && (
            <p className="tax-note">
              This reduction lowers the estimate. It does not indicate a refund.
            </p>
          )}
        </>
      ) : (
        <p className="tax-note">
          This period starts after the calculation date. Future earnings are not
          projected.
        </p>
      )}
      {annualStatePayments(profile) && (
        <p className="tax-note">
          State tax is paid once a year. See the year breakdown for the state
          balance.
        </p>
      )}
      {(
        [
          ["Federal", row.federal],
          ["State", row.state],
        ] as const
      ).map(([name, item]) =>
        !item || (name === "State" && !state) ? null : (
          <section key={name}>
            <h3>{name}</h3>
            <Line
              label="Payment date"
              amount={date(item.due, Number(row.period.start.slice(0, 4)))}
            />
            {row.active && (
              <>
                <Line
                  label={item.target < 0 ? "Reduction" : "Quarterly estimate"}
                  amount={owed(Math.abs(item.target))}
                />
                <Line
                  label="Cumulative tax"
                  amount={owed(item.cumulativeTarget)}
                />
                <Line
                  label="Withheld to date"
                  amount={Math.round(
                    ((name === "State"
                      ? profile.stateWithholding
                      : profile.withholding) *
                      row.period.quarter) /
                      started,
                  )}
                />
                <Line label="Paid by this date" amount={item.paidByDue} />
                <Line label={name + " owed"} amount={owed(item.shortfall)} />
              </>
            )}
          </section>
        ),
      )}
    </>
  );
}

export function TaxBreakdown({
  profile: p,
  estimate: e,
  payments,
  selected,
  close,
  transaction,
  edit,
}: Plan & {
  selected: TaxDetail;
  close: () => void;
  transaction?: string;
  edit: (id?: string) => void;
}) {
  const row =
    selected === "year" ? undefined : quarterRows(p, e, payments)[selected - 1];
  const state = p.stateMode !== "none";
  const history = row ? row.history : payments;
  if (transaction)
    return (
      <TransactionEditor
        transactionId={transaction}
        onClose={() => edit()}
        back="Back to breakdown"
      />
    );
  return (
    <FinancePanel
      title={
        row
          ? "Q" +
            selected +
            " · " +
            months[row.period.quarter - 1] +
            " " +
            p.year
          : p.year + " breakdown"
      }
      className="tax-details"
      onClose={close}
    >
      <div className="tax-key">
        {row
          ? annualStatePayments(p)
            ? "Federal owed"
            : "Total owed"
          : "Total unpaid"}
        <strong>
          {row
            ? row.active
              ? owed(row.federal.shortfall, row.state?.shortfall)
              : "Future"
            : owed(e.remainingFederal, e.remainingState)}
        </strong>
      </div>
      {row ? (
        <QuarterCalculation
          row={row}
          state={state}
          profile={p}
          started={e.periods.filter((q) => q.start <= p.asOf).length}
        />
      ) : (
        <>
          <Line label={p.transactionTag + " profit"} amount={e.profit} />
          <Line label="Taxable federal income" amount={e.taxable} />
          <Line label="Federal income tax" amount={e.federalIncomeTax} />
          <Line
            label="Self-employment tax"
            amount={e.selfEmploymentTax + e.additionalMedicare}
          />
          <Line label="Self-employment deduction" amount={e.seDeduction} />
          <Line label="Federal after credits" amount={e.federalTotal} />
          {state && (
            <>
              <Line label="Taxable state income" amount={e.stateTaxable} />
              <Line
                label={p.stateName || "State tax"}
                amount={owed(e.stateTotal)}
              />
            </>
          )}
          <Line label="Est. tax" amount={owed(e.federalTotal, e.stateTotal)} />
          <Line
            label="Effective rate"
            amount={(100 * e.effectiveRate).toFixed(1) + "%"}
          />
          <Line label="Withheld" amount={p.withholding + p.stateWithholding} />
          <Line label="Federal paid" amount={e.paidFederal} />
          {(state || e.paidState > 0) && (
            <Line label="State paid" amount={e.paidState} />
          )}
          {annualStatePayments(p) && (
            <Line
              label="Annual state due date"
              amount={
                p.stateAnnualDueDate
                  ? date(p.stateAnnualDueDate, p.year)
                  : "Date not set"
              }
            />
          )}
          <Line label="Federal unpaid" amount={owed(e.remainingFederal)} />
          {state && (
            <Line label="State unpaid" amount={owed(e.remainingState)} />
          )}
          <Bands name="Federal" bands={e.federalBands} />
          {state && <Bands name="State" bands={e.stateBands} />}
        </>
      )}
      <section>
        <h3>Payment history</h3>
        {history.length ? (
          history.map((t) => (
            <Line
              key={t.id}
              label={t.paid_on + " · " + t.jurisdiction}
              amount={t.amount}
            />
          ))
        ) : (
          <p className="finance-caption">
            No payments recorded for this period.
          </p>
        )}
        {row && (
          <p className="tax-note">
            {annualStatePayments(p)
              ? "Federal payments follow quarterly due dates. State payments appear in the period paid."
              : "Payments are grouped by their federal or state due dates."}{" "}
            The annual summary includes all recorded payments.
          </p>
        )}
      </section>
      {(!row || row.active) && (
        <IncludedTransactions
          from={row?.period.start ?? p.year + "-01-01"}
          to={row && row.period.end < p.asOf ? row.period.end : p.asOf}
          tag={p.transactionTag}
          open={(id) => {
            if (canLeaveTransaction()) edit(id);
          }}
        />
      )}
    </FinancePanel>
  );
}
