import { useEffect, useState } from "react";
import {
  Banknote,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  LayoutGrid,
  Table2,
} from "lucide-react";
import { FinancePanel, canLeaveTransaction } from "../FinancePanel";
import { ErrorNotice, Loading, useAsync } from "../ui";
import { CategorySymbol } from "../CategorySymbol";
import { TransactionEditor } from "./Transactions";
import { useWorkspace } from "../context";
import { api } from "../api";
import { formatMoney } from "../../shared/money";
import { shortDate, dateRangeLabel } from "../report-selection";
import { quarterRows } from "../tax-schedule";
import type { TaxEstimate, TaxProfile } from "../../shared/tax";
import type { Payment, Transaction } from "../../shared/models";
import "./tax-schedule.css";

type Plan = { profile: TaxProfile; estimate: TaxEstimate; payments: Payment[] };
type Quarter = ReturnType<typeof quarterRows>[number];
export type TaxDetail = 1 | 2 | 3 | 4 | "year";
const usd = (cents: number) =>
  formatMoney(cents, "USD", cents % 100 === 0 ? 0 : 2);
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
  table,
  switchView,
  selected,
  select,
}: Plan & {
  table: boolean;
  switchView: (v: boolean) => void;
  selected?: TaxDetail;
  select: (q: TaxDetail) => void;
}) {
  const rows = quarterRows(p, e, payments);
  const state = p.stateMode !== "none";
  return (
    <>
      <button
        type="button"
        className="tax-highlight"
        onClick={() => select("year")}
        aria-haspopup="dialog"
        aria-label={[
          "Open " + p.year + " breakdown",
          "Total unpaid " + usd(e.remainingFederal + e.remainingState),
          "Federal unpaid " + usd(e.remainingFederal),
          "State unpaid " + usd(e.remainingState),
        ].join(", ")}
      >
        <span>
          <span className="tax-flex">
            <Banknote size={18} />
            Total unpaid <ChevronRight size={16} />
          </span>
          <strong>{usd(e.remainingFederal + e.remainingState)}</strong>
          <span className="tax-unpaid">
            <span>
              Federal unpaid <b>{usd(e.remainingFederal)}</b>
            </span>
            <span>
              State unpaid <b>{usd(e.remainingState)}</b>
            </span>
          </span>
          <span className="tax-dates">
            <CalendarDays size={15} /> Next federal ·{" "}
            {due(p.federalDueDates, p)}
          </span>
          {state && (
            <span className="tax-dates">
              <CalendarDays size={15} /> Next state · {due(p.stateDueDates, p)}
            </span>
          )}
        </span>
        <span className="tax-sums">
          <span>
            {p.transactionTag} profit <b>{usd(e.profit)}</b>
          </span>
          <span>
            Estimated tax <b>{usd(e.total)}</b>
          </span>
          {!!(p.withholding + p.stateWithholding) && (
            <span>
              Withheld <b>{usd(p.withholding + p.stateWithholding)}</b>
            </span>
          )}
          <span>
            Paid <b>{usd(e.paidFederal + e.paidState)}</b>
          </span>
        </span>
      </button>
      <div className="tax-section">
        <h2>
          Federal{state && " + " + (p.stateName || "State")} · {p.year}
        </h2>
        <div role="group" className="tax-switch" aria-label="Quarter view">
          <button
            type="button"
            aria-pressed={!table}
            onClick={() => switchView(false)}
          >
            <LayoutGrid size={15} />
            Cards
          </button>
          <button
            type="button"
            aria-pressed={table}
            onClick={() => switchView(true)}
          >
            <Table2 size={15} />
            Table
          </button>
        </div>
      </div>
      <p className="tax-note">
        Each estimate covers one quarter. Amounts owed include prior balances,
        less withholding and payments through each due date. Total unpaid counts
        all payments recorded for {p.year}.
        {!state && " State income tax is turned off."}
      </p>
      <div className={table ? "quarter-list" : "quarter-cards"}>
        {table && (
          <div className="quarter-head" aria-hidden="true">
            <span>Quarter</span>
            <span>Payment date</span>
            <span>Status</span>
            <span>Quarterly estimate</span>
            <span>Paid</span>
            <span>Federal owed</span>
            <span>State owed</span>
            <span>Total owed</span>
            <span />
          </div>
        )}
        {rows.map(
          (
            { federal, state: local, status, target, active, paid, unpaid },
            i,
          ) => {
            const q = federal.quarter;
            const Icon = ["Paid", "Covered", "No payment"].includes(status)
              ? CheckCircle2
              : Clock3;
            const amount = (value: number) => (active ? usd(value) : "—");
            const reduction = target < 0;
            const selectedRow =
              selected === q || (!selected && status === "Current");
            return (
              <button
                type="button"
                key={q}
                aria-haspopup="dialog"
                onClick={() => select(q as TaxDetail)}
                className="quarter-row"
                data-selected={selectedRow || undefined}
                aria-label={[
                  "Q" + q,
                  months[i],
                  status,
                  reduction ? "Reduction" : "Quarterly estimate",
                  active ? usd(Math.abs(target)) : "Future",
                  active &&
                    state &&
                    "Federal tax change " + usd(federal.target),
                  active && state && "State tax change " + usd(local.target),
                  "Paid " + usd(paid),
                  active && "Federal owed " + usd(federal.shortfall),
                  active && "State owed " + usd(local.shortfall),
                  active && "Total owed " + usd(unpaid),
                  "Federal " + date(federal.due, p.year),
                  state ? "State " + date(local.due, p.year) : "",
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                <span className="quarter-period">
                  <strong>Q{q}</strong> <span>{months[i]}</span>
                </span>
                <span className="quarter-date">
                  <span>
                    <CalendarDays size={14} />
                    {state ? "Federal · " : ""}
                    {date(federal.due, p.year)}
                  </span>
                  {state && <span>State · {date(local.due, p.year)}</span>}
                </span>
                <span className="quarter-status" data-status={status}>
                  <Icon size={15} />
                  {status}
                </span>
                <span className="quarter-value">
                  <small className={reduction ? "reduction" : ""}>
                    {reduction ? "Reduction" : "Quarterly estimate"}
                  </small>
                  <strong>{amount(Math.abs(target))}</strong>
                  {state && (
                    <span className="quarter-change">
                      <span>
                        Federal <b>{amount(federal.target)}</b>
                      </span>
                      <span>
                        State <b>{amount(local.target)}</b>
                      </span>
                    </span>
                  )}
                </span>
                {table && (
                  <span className="quarter-paid">
                    <small>Paid</small>
                    {active || paid ? usd(paid) : "—"}
                  </span>
                )}
                <span className="quarter-owed federal">
                  <small>Federal owed</small>
                  <b>{amount(federal.shortfall)}</b>
                </span>
                <span className="quarter-owed state">
                  <small>State owed</small>
                  <b>{amount(local.shortfall)}</b>
                </span>
                <span className="quarter-owed total">
                  <small>Total owed</small>
                  <b>{amount(unpaid)}</b>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            );
          },
        )}
      </div>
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
          <Line label="Paid" amount={row.paid} />
          <Line label="Federal owed" amount={row.federal.shortfall} />
          <Line label="State owed" amount={row.state.shortfall} />
          <Line label="Total owed" amount={row.unpaid} />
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
      {(
        [
          ["Federal", row.federal],
          ["State", row.state],
        ] as const
      ).map(([name, item]) =>
        name === "State" && !state ? null : (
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
                  amount={Math.abs(item.target)}
                />
                <Line label="Cumulative tax" amount={item.cumulativeTarget} />
                <Line
                  label="Withheld to date"
                  amount={Math.round(
                    ((name === "State"
                      ? profile.stateWithholding
                      : profile.withholding) *
                      item.quarter) /
                      started,
                  )}
                />
                <Line label="Paid by this date" amount={item.paidByDue} />
                <Line label="Unpaid estimate" amount={item.shortfall} />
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
          ? row.target < 0
            ? "Reduction"
            : "Quarterly estimate"
          : "Total unpaid"}
        <strong>
          {row
            ? !row.active
              ? "Future"
              : usd(Math.abs(row.target))
            : usd(e.remainingFederal + e.remainingState)}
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
              <Line label={p.stateName || "State tax"} amount={e.stateTotal} />
            </>
          )}
          <Line label="Est. tax" amount={e.total} />
          <Line
            label="Effective rate"
            amount={(100 * e.effectiveRate).toFixed(1) + "%"}
          />
          <Line label="Withheld" amount={p.withholding + p.stateWithholding} />
          <Line label="Paid" amount={e.paidFederal + e.paidState} />
          <Line label="Federal unpaid" amount={e.remainingFederal} />
          <Line label="State unpaid" amount={e.remainingState} />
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
            Payments are grouped by their federal or state due dates. The annual
            summary includes all recorded payments.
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
