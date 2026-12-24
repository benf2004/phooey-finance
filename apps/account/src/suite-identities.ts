import type { HostedEnv } from "./control";

export type BudgetLogin = {
  sponsor: string;
  personal: string;
  budget_audience: string;
  portal_audience: string;
  state: "active" | "suspended";
};

export function dedicatedBudgetEnabled(env: HostedEnv) {
  if (env.SEPARATE_SIGNINS !== "true" || !env.BUDGET_ORIGIN || !env.MELODY)
    return false;
  try {
    const budget = new URL(env.BUDGET_ORIGIN);
    const work = new URL(env.APP_ORIGIN || env.PORTAL_ORIGIN);
    return (
      budget.protocol === "https:" &&
      budget.origin === env.BUDGET_ORIGIN &&
      budget.origin !== work.origin &&
      budget.origin !== env.ACCOUNT_ORIGIN &&
      budget.origin !== env.INVOICER_ORIGIN &&
      budget.origin !== new URL(env.PORTAL_ORIGIN).origin
    );
  } catch {
    return false;
  }
}

export function budgetLoginFor(
  env: HostedEnv,
  person: string,
  role: "sponsor" | "personal",
) {
  // Never interpolate an input field name. In particular, a feature flag must
  // not turn off existing scope boundaries if a link has already been created.
  return env.CONTROL.prepare(
    role === "sponsor"
      ? "SELECT * FROM suite_budget_logins WHERE sponsor=?"
      : "SELECT * FROM suite_budget_logins WHERE personal=?",
  )
    .bind(person)
    .first<BudgetLogin>();
}

export function canSplitNewSuite(env: HostedEnv, sponsor: string) {
  // Rechecked in the pair-insert trigger. No existing budget/plan is reassigned.
  return env.CONTROL.prepare(
    `SELECT 1 FROM customers c WHERE c.id=?
    AND c.pending_free=0 AND c.stripe_customer IS NULL AND c.subscription IS NULL
    AND c.paid_until=0 AND c.gift_until=0 AND c.trial_ends_at=0
    AND c.checkout_id IS NULL AND c.checkout_attempt IS NULL
    AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=c.id)
    AND NOT EXISTS(SELECT 1 FROM budget_households WHERE owner=c.id)
    AND NOT EXISTS(SELECT 1 FROM budget_members WHERE person=c.id)
    AND NOT EXISTS(SELECT 1 FROM budget_grants WHERE person=c.id)
    AND NOT EXISTS(SELECT 1 FROM free_accounts WHERE customer=c.id)
    AND NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=c.id)
    AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=c.id)
    AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=c.id OR personal=c.id)`,
  )
    .bind(sponsor)
    .first();
}
