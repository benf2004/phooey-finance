import { ArrowRight, ArrowRightLeft } from "lucide-react";
import type { CategoryBalance } from "../model";
import { money } from "./format";
import { MoneyMove, moveRows, freeToMove } from "./Targets";
import { useBudget } from "./workspace";

// Sum the engine's rows, never the displayed subtotals. Shared purchases
// have already been allocated to the target that covers them.
export function planTotals(rows: CategoryBalance[]) {
  const sum = (
    key:
      | "target"
      | "carry"
      | "available"
      | "spent"
      | "remaining"
      | "moved"
      | "reserved"
      | "committed",
  ) => rows.reduce((n, row) => n + (row[key] ?? 0), 0);
  return {
    target: sum("target"),
    carry: sum("carry"),
    available: sum("available"),
    moved: sum("moved"),
    spent: sum("spent"),
    remaining: sum("remaining"),
    reserved: sum("reserved"),
    committed: sum("committed"),
  };
}

export function BalanceDetails({
  name,
  totals,
  categoryId,
  onView,
}: {
  name: string;
  totals: ReturnType<typeof planTotals>;
  categoryId?: string;
  onView: () => void;
}) {
  const { data, result, edit, open } = useBudget();
  const { target, carry, moved, remaining, spent, reserved, committed } =
    totals;
  const fmt = (n: number) => money(n, result.currency);
  const choices =
    edit && categoryId ? moveRows(result.rows, data.categories) : [];
  const row = choices.find((r) => r.categoryId === categoryId);
  const movable = row && choices.length > 1 ? freeToMove(row) : 0;
  const canCover = row && remaining < 0 && choices.some(freeToMove);
  return (
    <section className="balance-details" aria-label={name + " balance details"}>
      <dl>
        <div>
          <dt>Target</dt>
          <dd>{fmt(target)}</dd>
        </div>
        <div>
          <dt>Rollover</dt>
          <dd>{fmt(carry)}</dd>
        </div>
        {!!moved && (
          <div>
            <dt>Moved {moved > 0 ? "in" : "out"}</dt>
            <dd>{fmt(moved)}</dd>
          </div>
        )}
        <div>
          <dt>{spent < 0 ? "Net refunds" : "Spent"}</dt>
          <dd>{fmt(-spent)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd className={remaining < 0 ? "negative" : "positive-value"}>
            {fmt(remaining)}
          </dd>
        </div>
      </dl>
      {(!!reserved || !!committed) && (
        <div className="balance-notes">
          {!!reserved && <small>{fmt(reserved)} reserved for bills</small>}
          {!!committed && <small>{fmt(committed)} due this period</small>}
        </div>
      )}
      <div className="balance-controls">
        <button type="button" className="quiet" onClick={onView}>
          View transactions <ArrowRight />
        </button>
        {canCover || movable > 0 ? (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              open(
                canCover ? (
                  <MoneyMove to={categoryId} />
                ) : (
                  <MoneyMove from={categoryId} />
                ),
              )
            }
          >
            <ArrowRightLeft />
            {canCover ? "Cover overspending" : "Move up to " + fmt(movable)}
          </button>
        ) : null}
      </div>
    </section>
  );
}
