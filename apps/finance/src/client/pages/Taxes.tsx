import { TaxPackageDialog } from "./TaxPackageDialog";
import { requestSignIn } from "../preview";
import { PaymentEditor } from "./TaxPaymentEditor";
import type { Payment } from "../../shared/models";
import { TaxSchedule, TaxBreakdown, type TaxDetail } from "./TaxSchedule";
import { canLeaveTransaction } from "../FinancePanel";
import { FinancePicker } from "../FinancePicker";
import { Fragment, useEffect, useState } from "react";
import {
  FileArchive,
  Save,
  Plus,
  Link2,
  Trash2,
  Calculator,
  ChevronDown,
  Percent,
  ReceiptText,
} from "lucide-react";
import { useWorkspace } from "../context";
import { api, post } from "../api";
import {
  Button,
  Field,
  MoneyInput,
  PageHeading,
  ErrorNotice,
  Loading,
  useAsync,
} from "../ui";
import {
  annualStatePayments,
  estimateTax,
  federalPreset,
  type TaxProfile,
} from "../../shared/tax";
import { formatMoney, today } from "../../shared/money";
import type { taxState, taxLedger } from "../../server/taxes";
type State = Awaited<ReturnType<typeof taxState>>;
export default function Taxes() {
  const { version, refresh, notify } = useWorkspace();
  const [year, setYear] = useState(() => {
      const value = Number(new URLSearchParams(location.search).get("year"));
      return Number.isInteger(value) && value >= 2000 && value <= 2100
        ? value
        : Number(today().slice(0, 4));
    }),
    [profile, setProfile] = useState<TaxProfile | null>(null),
    [showPackage, setShowPackage] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [payment, setPayment] = useState<{ original?: Payment; link?: boolean }>(),
    [selected, select] = useState<TaxDetail>(),
    [transaction, edit] = useState<string>(),
    [revision, setRevision] = useState(0);
  const state = useAsync(() => api<State>("/taxes/" + year), [year, version]);
  const tags = useAsync(() => api<string[]>("/tags"), [version]);
  useEffect(() => {
    if (state.data?.profile.year === year && !profile) {
      setProfile({ ...state.data.profile, mode: "quarterly" });
      setRevision(state.data.revision);
    }
  }, [state.data]);
  const profitReport = useAsync(async () => {
    if (!profile || !profile.asOf.startsWith(year + "-")) return null;
    const report = await api<Awaited<ReturnType<typeof taxLedger>>>(
      `/taxes/${year}/ledger?${new URLSearchParams({ asOf: profile.asOf, tag: profile.transactionTag })}`,
    );
    return {
      year,
      asOf: profile.asOf,
      tag: profile.transactionTag,
      version,
      ...report,
    };
  }, [year, profile?.asOf, profile?.transactionTag, version]);
  const freshProfit =
    profitReport.data?.year === year &&
    profitReport.data?.asOf === profile?.asOf &&
    profitReport.data?.tag === profile?.transactionTag &&
    profitReport.data?.version === version &&
    !profitReport.loading &&
    !profitReport.error;
  const ledgerProfit = freshProfit ? profitReport.data!.profit : 0;
  if (!profile || state.data?.profile.year !== year)
    return (
      <>
        <ErrorNotice error={state.error} />
        {!state.error && <Loading />}
      </>
    );
  const p = profile;
  const annual = annualStatePayments(p);
  const dirty =
    JSON.stringify(p) !==
    JSON.stringify({ ...state.data.profile, mode: "quarterly" });
  const status = dirty
    ? "Unsaved changes"
    : revision
      ? "Saved plan"
      : "Preview · default rates";
  function openDetail(q?: TaxDetail) {
    if (!canLeaveTransaction()) return;
    edit(undefined);
    select(q);
  }
  const set = <K extends keyof TaxProfile>(key: K, value: TaxProfile[K]) =>
    setProfile((old) => (old ? { ...old, [key]: value } : old));
  let result: ReturnType<typeof estimateTax> | null = null,
    calculationError: string | null = null;
  try {
    if (!p.asOf.startsWith(year + "-"))
      calculationError = "Choose a calculation date in " + year + ".";
    else if (!freshProfit) {
      calculationError = profitReport.error ?? "Updating ledger totals…";
    } else
      result = estimateTax(
        p,
        state.data.payments,
        ledgerProfit,
        profitReport.data!.periods,
      );
  } catch {
    calculationError =
      "Finish entering valid rates and dates to update the estimate.";
  }
  const money = (key: keyof TaxProfile, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <MoneyInput
        value={Number(p[key] ?? 0)}
        onChange={(v) => set(key, v as never)}
      />
    </Field>
  );
  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    const form = document.getElementById(
      "tax-plan-form",
    ) as HTMLFormElement | null;
    if (calculationError || (form && !form.reportValidity())) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await post<State>(
        "/taxes/" + year,
        { profile: p, revision },
        "PUT",
      );
      setProfile(saved.profile);
      setRevision(saved.revision);
      state.setData(saved);
      notify("Tax plan saved");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="finance-layout">
      <div className="tax-planner">
        <PageHeading
          title="Quarterly taxes"
          actions={
            <>
              <Button
                variant="secondary"
                disabled={!freshProfit || busy || !!transaction}
                onClick={requestSignIn ?? (() => setShowPackage(true))}
              >
                <FileArchive size={16} />
                Tax package
              </Button>
              <Button
                variant="secondary"
                busy={busy}
                disabled={!!calculationError}
                onClick={() => void save()}
              >
                <Save size={16} />
                Save plan
              </Button>
              <Button onClick={() => setPayment({})}>
                <Plus size={16} />
                Record payment
              </Button>
            </>
          }
        />
        <div className="tax-controls">
          <div className="field">
            <span>Tax year</span>
            <FinancePicker
              value={String(year)}
              label="Tax year"
              choices={Array.from({ length: 101 }, (_, i) => ({
                value: String(2100 - i),
                label: String(2100 - i),
              }))}
              disabled={busy}
              onChange={(value) => {
                if (
                  !canLeaveTransaction() ||
                  (dirty &&
                    !confirm(
                      "Discard unsaved changes to the " + year + " plan?",
                    ))
                )
                  return;
                const url = new URL(location.href);
                url.searchParams.set("year", value);
                history.replaceState(history.state, "", url);
                select(undefined);
                edit(undefined);
                setProfile(null);
                setYear(Number(value));
                setError(null);
              }}
            />
          </div>
          <Field label="Calculate through">
            <input
              type="date"
              value={p.asOf}
              min={year + "-01-01"}
              max={year + "-12-31"}
              disabled={busy || !!transaction}
              onChange={(e) => set("asOf", e.target.value)}
            />
          </Field>
          <Field label="Include tag">
            <select
              value={p.transactionTag}
              disabled={busy || !!transaction}
              onChange={(e) => set("transactionTag", e.target.value)}
            >
              {[
                ...new Set([
                  "Business",
                  ...(tags.data ?? []),
                  p.transactionTag,
                ]),
              ].map((tag) => (
                <option key={tag}>{tag}</option>
              ))}
            </select>
          </Field>
          <span className="tax-saved">
            {status}
            {dirty && (
              <button
                type="button"
                disabled={busy || !!transaction}
                onClick={() => {
                  setProfile({ ...state.data!.profile, mode: "quarterly" });
                  setRevision(state.data!.revision);
                  setError(null);
                }}
              >
                Discard changes
              </button>
            )}
          </span>
        </div>
        <ErrorNotice
          error={
            error ??
            state.error ??
            (calculationError === "Updating ledger totals…"
              ? null
              : calculationError)
          }
        />
        {freshProfit && profitReport.data!.excludedCurrencies.length > 0 && (
          <div className="notice">
            Tax estimates use USD only. Excluded currencies ·{" "}
            {profitReport.data!.excludedCurrencies.join(", ")}.
          </div>
        )}
        {year !== 2026 && (
          <p className="tax-note">
            Default rates come from 2026. Verify rates, deductions, limits and
            payment dates for {year}.
          </p>
        )}
        {result ? (
          <TaxSchedule
            profile={p}
            estimate={result}
            payments={state.data.payments}
            selected={selected}
            select={openDetail}
          />
        ) : (
          calculationError === "Updating ledger totals…" && <Loading />
        )}
        <details className="tax-disclosure">
          <summary>
            <ReceiptText size={17} />
            Payment history{" "}
            <span className="badge-count">{state.data.payments.length}</span>
            <ChevronDown size={16} />
          </summary>
          <div className="tax-history">
            {state.data.payments.map((t) => (
              <div className="tax-payment" key={t.id}>
                <span>{t.paid_on}</span>
                <span>{t.jurisdiction === "state" ? "State" : "Federal"}</span>
                <span className="payment-notes">{t.notes}</span>
                <b>{formatMoney(t.amount)}</b>
                <button
                  type="button"
                  onClick={() =>
                    setPayment({ original: t, link: !t.transaction_id })
                  }
                >
                  <Link2 size={15} />{" "}
                  {t.transaction_id ? "Linked transaction" : "Link transaction"}
                </button>
                <button
                  type="button"
                  aria-label="Edit payment"
                  onClick={() => setPayment({ original: t })}
                >
                  Edit
                </button>
              </div>
            ))}
            {!state.data.payments.length && (
              <p>No payments recorded for {year}.</p>
            )}
          </div>
        </details>
        <form
          id="tax-plan-form"
          onSubmit={save}
          onInvalidCapture={(event) => {
            const disclosure = (event.target as HTMLElement).closest("details");
            if (disclosure) disclosure.open = true;
          }}
        >
          <fieldset disabled={busy || !!transaction}>
            <details className="tax-disclosure">
              <summary>
                <Calculator size={17} />
                Income & deductions
                <ChevronDown size={16} />
              </summary>
              <div className="form-stack">
                <div className="field-row">
                  {money(
                    "otherIncome",
                    "Other taxable income to date",
                    "Gross income before withholding, allocated evenly across started periods.",
                  )}
                  {money(
                    "adjustments",
                    "Federal income adjustments",
                    "Enter a negative amount to reduce income.",
                  )}
                </div>
                <div className="field-row">
                  {money("deduction", "Annual federal deduction")}
                  {money("credits", "Federal tax credits")}
                </div>
                <div className="field-row">
                  {money("withholding", "Federal withholding to date")}
                  {money("stateWithholding", "State withholding to date")}
                </div>
                <div className="field-row">
                  {money("stateDeduction", "Annual state deduction")}
                  {money("stateCredits", "State credits")}
                </div>
                {money("stateAdjustments", "State income adjustments")}
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={p.selfEmployment}
                    onChange={(e) => set("selfEmployment", e.target.checked)}
                  />
                  Include self-employment tax
                </label>
                {p.selfEmployment &&
                  money(
                    "ssWages",
                    "Wages already subject to Social Security",
                    "Reduces the remaining wage base.",
                  )}
              </div>
            </details>
            <details className="tax-disclosure">
              <summary>
                <Percent size={17} />
                Rates & payment dates
                <ChevronDown size={16} />
              </summary>
              <div className="form-stack">
                <Field label="Filing status">
                  <select
                    value={p.filingStatus}
                    onChange={(e) =>
                      set(
                        "filingStatus",
                        e.target.value as TaxProfile["filingStatus"],
                      )
                    }
                  >
                    <option value="single">Single</option>
                    <option value="joint">Married filing jointly</option>
                    <option value="separate">Married filing separately</option>
                    <option value="head">Head of household</option>
                  </select>
                </Field>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setProfile({ ...p, ...federalPreset(p.filingStatus) })
                  }
                >
                  Load 2026 federal rates
                </Button>
                <div className="notice">
                  Changing filing status does not overwrite customized brackets.
                  Load the preset to update brackets, the standard deduction,
                  and the additional Medicare threshold together. Verify any
                  year other than 2026.
                </div>
                <h3>Federal graduated rates</h3>
                <BracketEditor
                  value={p.federalBrackets}
                  onChange={(v) => set("federalBrackets", v)}
                />
                <div className="field-row">
                  {money("ssCap", "Social Security wage base")}
                  {money(
                    "additionalMedicareThreshold",
                    "Additional Medicare threshold",
                  )}
                </div>
                <div className="field-row">
                  <Field label="State name">
                    <input
                      value={p.stateName}
                      onChange={(e) => set("stateName", e.target.value)}
                    />
                  </Field>
                  <Field label="State tax structure">
                    <select
                      value={p.stateMode}
                      onChange={(e) =>
                        set(
                          "stateMode",
                          e.target.value as TaxProfile["stateMode"],
                        )
                      }
                    >
                      <option value="none">No income tax</option>
                      <option value="flat">Flat rate</option>
                      <option value="graduated">Graduated rates</option>
                    </select>
                  </Field>
                </div>
                {p.stateMode === "flat" && (
                  <Field label="State flat rate (%)">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.001"
                      value={p.stateRate * 100}
                      onChange={(e) =>
                        set("stateRate", Number(e.target.value) / 100)
                      }
                    />
                  </Field>
                )}
                {p.stateMode === "graduated" && (
                  <BracketEditor
                    value={p.stateBrackets}
                    onChange={(v) => set("stateBrackets", v)}
                  />
                )}
                {p.stateMode !== "none" && (
                  <div className="field-row tax-frequency">
                    <div className="field">
                      <span id="state-frequency">State payments</span>
                      <div role="group" aria-labelledby="state-frequency">
                        {(["quarterly", "annual"] as const).map((frequency) => (
                          <button
                            key={frequency}
                            type="button"
                            aria-pressed={p.statePaymentFrequency === frequency}
                            onClick={() =>
                              set("statePaymentFrequency", frequency)
                            }
                          >
                            {frequency === "quarterly"
                              ? "Quarterly"
                              : "Once a year"}
                          </button>
                        ))}
                      </div>
                    </div>
                    {annual && (
                      <Field label="Annual state due date">
                        <input
                          type="date"
                          value={p.stateAnnualDueDate ?? ""}
                          onChange={(e) =>
                            set("stateAnnualDueDate", e.target.value || null)
                          }
                        />
                      </Field>
                    )}
                  </div>
                )}
                <h3>
                  {annual || p.stateMode === "none"
                    ? "Federal payment dates"
                    : "Quarterly payment dates"}
                </h3>
                <div className="tax-deadlines">
                  {p.federalDueDates.map((_, i) => (
                    <Fragment key={i}>
                      <Field label={`Q${i + 1} federal due`}>
                        <input
                          type="date"
                          required
                          value={p.federalDueDates[i]}
                          onChange={(e) =>
                            set(
                              "federalDueDates",
                              p.federalDueDates.map((x, j) =>
                                j === i ? e.target.value : x,
                              ),
                            )
                          }
                        />
                      </Field>
                      {p.stateMode !== "none" && !annual && (
                        <Field label={`Q${i + 1} state due`}>
                          <input
                            type="date"
                            required
                            value={p.stateDueDates[i]}
                            onChange={(e) =>
                              set(
                                "stateDueDates",
                                p.stateDueDates.map((x, j) =>
                                  j === i ? e.target.value : x,
                                ),
                              )
                            }
                          />
                        </Field>
                      )}
                    </Fragment>
                  ))}
                </div>
                <Field label="Sources and rate references">
                  <textarea
                    value={p.source}
                    onChange={(e) => set("source", e.target.value)}
                  />
                </Field>
                <Field label="Planning notes">
                  <textarea
                    value={p.notes}
                    onChange={(e) => set("notes", e.target.value)}
                  />
                </Field>
              </div>
            </details>
          </fieldset>
        </form>
        {result && (
          <details className="tax-disclosure">
            <summary>
              Assumptions & limitations
              <ChevronDown size={16} />
            </summary>
            {result.assumptions.map((a) => (
              <p key={a}>{a}</p>
            ))}
          </details>
        )}
        <p className="tax-note">
          This USD estimate uses recorded profit only. It does not project
          future income. Verify dates and rates before paying.
        </p>
        {showPackage && (
          <TaxPackageDialog profile={p} onClose={() => setShowPackage(false)} />
        )}
        {payment && (
          <PaymentEditor
            year={year}
            {...payment}
            onClose={() => setPayment(undefined)}
          />
        )}
      </div>
      {result && selected && (
        <TaxBreakdown
          key={selected}
          profile={p}
          estimate={result}
          payments={state.data.payments}
          selected={selected}
          close={() => openDetail()}
          transaction={transaction}
          edit={edit}
        />
      )}
    </div>
  );
}
function BracketEditor({
  value,
  onChange,
}: {
  value: TaxProfile["federalBrackets"];
  onChange: (v: TaxProfile["federalBrackets"]) => void;
}) {
  return (
    <div className="bracket-editor">
      {value.map((b, i) => (
        <div className="bracket-row" key={i}>
          <Field label={i === 0 ? "Income up to (USD)" : ""}>
            {b.upTo === null ? (
              <input value="Unlimited" disabled />
            ) : (
              <MoneyInput
                value={b.upTo}
                onChange={(v) =>
                  onChange(
                    value.map((x, j) => (j === i ? { ...x, upTo: v } : x)),
                  )
                }
              />
            )}
          </Field>
          <Field label={i === 0 ? "Marginal rate (%)" : ""}>
            <input
              type="number"
              min="0"
              max="100"
              step="0.001"
              value={b.rate * 100}
              onChange={(e) =>
                onChange(
                  value.map((x, j) =>
                    j === i ? { ...x, rate: Number(e.target.value) / 100 } : x,
                  ),
                )
              }
            />
          </Field>
          <button
            type="button"
            className="icon-button"
            aria-label="Remove bracket"
            disabled={b.upTo === null}
            onClick={() => onChange(value.filter((_, j) => i !== j))}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        onClick={() =>
          onChange([
            ...value.slice(0, -1),
            {
              upTo: (value.at(-2)?.upTo ?? 0) + 1000000,
              rate: value.at(-1)!.rate,
            },
            value.at(-1)!,
          ])
        }
      >
        <Plus size={14} />
        Add a bracket
      </Button>
    </div>
  );
}
