/**
 * Executable design model, not a production authorization implementation.
 * Deliberately outside src/: test the proposed invariants before binding the
 * real D1, Melody, billing, recovery, and product-session paths.
 */
export type Product = "finance" | "invoicer" | "budget" | "billing" | "admin";
type Mode = "shared" | "separate" | "budget-suspended";
export type Suite = {
  id: string;
  ownerId: string;
  mode: Mode;
  budgetId?: string;
  revision: number;
  paidUntil: number;
  complimentary: boolean;
  closed: boolean;
};
export type Principal = {
  id: string;
  subject: string;
  verifiedEmail: string;
  verified: boolean;
  securityVersion: number;
  // These facts must be read under the transaction that commits a split.
  unassigned: boolean;
};
export type Session = {
  principalId: string;
  product: Product;
  suiteId: string;
  suiteRevision: number;
  principalVersion: number;
  expiresAt: number;
};

export function authorize(suite: Suite, principal: Principal, session: Session,
  product: Product, now: number): boolean {
  if (suite.closed || !principal.verified || session.expiresAt <= now ||
      session.principalId !== principal.id || session.product !== product ||
      session.suiteId !== suite.id || session.suiteRevision !== suite.revision ||
      session.principalVersion !== principal.securityVersion) return false;
  // Administrator access is a separate existing authority; never inherited
  // from owning or sharing a suite, even if complimentary access exists.
  if (product === "admin") return false;
  if (product === "billing") return principal.id === suite.ownerId;
  if (!suite.complimentary && suite.paidUntil <= now) return false;
  const allowed = product === "budget"
    ? suite.mode === "shared" ? suite.ownerId
      : suite.mode === "separate" ? suite.budgetId : undefined
    : suite.ownerId;
  return principal.id === allowed;
}

type Proof = {
  principalId: string;
  principalVersion: number;
  challengeId: string;
  verifiedAt: number;
  verified: boolean;
};
export type SplitIntent = {
  id: string;
  suiteId: string;
  revision: number;
  expiresAt: number;
  owner: Proof;
  budget: Proof;
};

const freshProof = (proof: Proof, person: Principal, intent: SplitIntent, now: number) =>
  person.verified && proof.verified && proof.principalId === person.id &&
  proof.principalVersion === person.securityVersion &&
  proof.challengeId === intent.id && proof.verifiedAt <= now &&
  now - proof.verifiedAt < 600;

/** No lookup by email grants access. Verified addresses are a collision check. */
export function split(suite: Suite, owner: Principal, budget: Principal,
  intent: SplitIntent, now: number): Suite | null {
  if (suite.closed || suite.mode !== "shared" || suite.ownerId !== owner.id ||
      intent.suiteId !== suite.id || intent.revision !== suite.revision ||
      intent.expiresAt <= now || !budget.unassigned ||
      owner.id === budget.id || owner.subject === budget.subject ||
      !owner.verifiedEmail.trim() || !budget.verifiedEmail.trim() ||
      owner.verifiedEmail.trim().toLowerCase() === budget.verifiedEmail.trim().toLowerCase() ||
      !freshProof(intent.owner, owner, intent, now) ||
      !freshProof(intent.budget, budget, intent, now)) return null;
  // In production consume intent and commit this change plus session epoch in
  // one guarded write; never mint a business session for the Budget principal.
  return { ...suite, mode: "separate", budgetId: budget.id, revision: suite.revision + 1 };
}

/** A revoked personal login must not expose its old household to the payer. */
export function suspendBudget(suite: Suite): Suite | null {
  return suite.mode === "separate"
    ? { ...suite, mode: "budget-suspended", budgetId: undefined, revision: suite.revision + 1 }
    : null;
}
