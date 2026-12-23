import { test } from "node:test";
import assert from "node:assert/strict";
import { authorize, split, suspendBudget, type Principal, type Product, type Session, type SplitIntent, type Suite } from "./access-model.ts";
const now = 1800000000;
const owner: Principal = { id: "business-person", subject: "issuer|work",
  verifiedEmail: "work@example.test", verified: true, securityVersion: 3, unassigned: false };
const budget: Principal = { id: "personal-person", subject: "issuer|personal",
  verifiedEmail: "personal@example.test", verified: true, securityVersion: 1, unassigned: true };
const shared: Suite = { id: "suite", ownerId: owner.id, mode: "shared", revision: 4,
  paidUntil: now + 86400, complimentary: false, closed: false };
const intent: SplitIntent = { id: "one-use-ticket", suiteId: shared.id, revision: shared.revision,
  expiresAt: now + 600, owner: { principalId: owner.id, principalVersion: 3,
    challengeId: "one-use-ticket", verifiedAt: now - 10, verified: true },
  budget: { principalId: budget.id, principalVersion: 1, challengeId: "one-use-ticket",
    verifiedAt: now - 5, verified: true } };
const session = (suite: Suite, person: Principal, product: Product): Session => ({
  suiteId: suite.id, principalId: person.id, product, expiresAt: now + 600,
  principalVersion: person.securityVersion, suiteRevision: suite.revision,
});
const separate = () => { const result = split(shared, owner, budget, intent, now); assert.ok(result); return result; };
test("default suite gives one verified owner all three product audiences", () => {
  for (const product of ["finance", "invoicer", "budget", "billing"] as Product[])
    assert.equal(authorize(shared, owner, session(shared, owner, product), product, now), true);
});
test("separate suite retains one entitlement and grants exactly the two product groups", () => {
  const suite = separate();
  assert.equal(suite.paidUntil, shared.paidUntil);
  assert.equal(suite.ownerId, shared.ownerId);
  assert.equal(authorize(suite, owner, session(suite, owner, "finance"), "finance", now), true);
  assert.equal(authorize(suite, owner, session(suite, owner, "invoicer"), "invoicer", now), true);
  assert.equal(authorize(suite, budget, session(suite, budget, "budget"), "budget", now), true);
  assert.equal(authorize(suite, owner, session(suite, owner, "budget"), "budget", now), false);
  for (const product of ["finance", "invoicer", "billing", "admin"] as Product[])
    assert.equal(authorize(suite, budget, session(suite, budget, product), product, now), false);
});
test("a product session cannot be replayed against another audience", () => {
  const suite = separate();
  assert.equal(authorize(suite, owner, session(suite, owner, "finance"), "invoicer", now), false);
  assert.equal(authorize(suite, budget, session(suite, budget, "budget"), "finance", now), false);
});
test("verified e-mail alone is not a credential, and matching e-mail is not an auto-link", () => {
  const suite = separate(), impersonator = { ...budget, id: "intruder", subject: "issuer|intruder" };
  assert.equal(authorize(suite, impersonator, session(suite, impersonator, "budget"), "budget", now), false);
  assert.equal(split(shared, owner, { ...budget, verifiedEmail: owner.verifiedEmail.toUpperCase() }, intent, now), null);
  assert.equal(split(shared, owner, { ...budget, subject: owner.subject }, intent, now), null);
});
test("deny unverified or stale proof, wrong challenge/suite, or already assigned login", () => {
  assert.equal(split(shared, owner, { ...budget, verified: false }, intent, now), null);
  assert.equal(split(shared, owner, { ...budget, unassigned: false }, intent, now), null);
  assert.equal(split(shared, owner, budget, { ...intent, suiteId: "another" }, now), null);
  assert.equal(split(shared, owner, budget, { ...intent, expiresAt: now }, now), null);
  assert.equal(split(shared, owner, budget, { ...intent, budget: { ...intent.budget, verifiedAt: now - 600 } }, now), null);
  assert.equal(split(shared, owner, budget, { ...intent, budget: { ...intent.budget, challengeId: "other" } }, now), null);
  assert.equal(split(shared, owner, { ...budget, securityVersion: 2 }, intent, now), null);
  assert.equal(split(shared, owner, budget, { ...intent, owner: { ...intent.owner, verified: false } }, now), null);
});
test("atomic revision recheck rejects a replay and all sessions from the old layout", () => {
  const suite = separate();
  assert.equal(split(suite, owner, budget, intent, now), null);
  assert.equal(authorize(suite, owner, session(shared, owner, "finance"), "finance", now), false);
  assert.equal(authorize(suite, owner, session(shared, owner, "budget"), "budget", now), false);
});
test("expiration denies both products but payer can renew; complimentary never grants admin", () => {
  const expired = { ...separate(), paidUntil: now };
  assert.equal(authorize(expired, owner, session(expired, owner, "finance"), "finance", now), false);
  assert.equal(authorize(expired, budget, session(expired, budget, "budget"), "budget", now), false);
  assert.equal(authorize(expired, owner, session(expired, owner, "billing"), "billing", now), true);
  const gift = { ...expired, complimentary: true };
  assert.equal(authorize(gift, budget, session(gift, budget, "budget"), "budget", now), true);
  assert.equal(authorize(gift, owner, session(gift, owner, "admin"), "admin", now), false);
});
test("closure, stale identity security version, wrong suite, and expiry fail closed", () => {
  const suite = separate(), original = session(suite, budget, "budget");
  assert.equal(authorize({ ...suite, closed: true }, budget, original, "budget", now), false);
  assert.equal(authorize(suite, { ...budget, securityVersion: 2 }, original, "budget", now), false);
  assert.equal(authorize(suite, budget, { ...original, suiteId: "other" }, "budget", now), false);
  assert.equal(authorize(suite, budget, { ...original, expiresAt: now }, "budget", now), false);
});
test("unlink/recovery suspends Budget and never silently gives the payer access", () => {
  const suite = separate(), suspended = suspendBudget(suite)!;
  assert.ok(suspended);
  assert.equal(authorize(suspended, budget, session(suite, budget, "budget"), "budget", now), false);
  assert.equal(authorize(suspended, owner, session(suspended, owner, "budget"), "budget", now), false);
  assert.equal(authorize(suspended, owner, session(suspended, owner, "finance"), "finance", now), true);
});
