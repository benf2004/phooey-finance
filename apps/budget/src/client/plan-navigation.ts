import type { Workspace } from "./workspace";
export type Destination = {
  categoryId?: string;
  section?: "budgets" | "envelopes";
};
// A route handoff only, never persist a household's ledger or search to storage.
export let destination: Destination | undefined;
export function openPlan(
  go: Workspace["go"],
  categoryId?: string,
  section?: Destination["section"],
) {
  destination = { categoryId, section };
  go("plan");
}
export function clearDestination() {
  destination = undefined;
}
