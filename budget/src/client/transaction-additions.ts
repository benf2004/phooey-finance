import type { Action, Data } from "../model";
import { applyLedger } from "../server/ledger";
import type { Draft } from "./edits";

export type Addition = Extract<Action, { kind: "category" | "payee" }>;

export function withAdditions(data: Data, additions: Addition[]): Data {
  if (!additions.length) return data;
  const categories = [...data.categories];
  const payees = [...(data.payees ?? [])];
  for (const action of additions) {
    if (action.kind === "category") categories.push(action.value);
    else payees.push(action.value);
  }
  return { ...data, categories, payees };
}

export function validateAddition(data: Data, action: Addition) {
  const name = action.value.name.trim();
  if (!name || name.length > 100)
    throw Error("Enter a name between 1 and 100 characters.");
  // Use the ledger's uniqueness, alias and hierarchy checks without
  // linking historical rows or mutating the current workspace.
  applyLedger(
    {
      ...data,
      categories: [...data.categories],
      payees: [...(data.payees ?? [])],
      transactions: [],
    },
    action,
  );
}

// Only commit choices still used at submit time. A parent is always staged
// before its children, so a reverse pass also retains indirect parents.
export function selectedAdditions(
  additions: Addition[],
  draft: Pick<Draft, "type" | "payee" | "categoryId" | "parts">,
): Addition[] {
  if (draft.type === "transfer" || !additions.length) return [];
  const ids = new Set(
    draft.parts.length
      ? draft.parts.map((part) => part.categoryId)
      : [draft.categoryId],
  );
  const payee = draft.payee.trim().toLowerCase();
  const result: Addition[] = [];
  for (let i = additions.length - 1; i >= 0; i--) {
    const action = additions[i];
    if (action.kind === "category") {
      if (!ids.has(action.value.id)) continue;
      if (action.value.parentId) ids.add(action.value.parentId);
    } else if (payee !== action.value.name.toLowerCase()) continue;
    result.push(action);
  }
  return result.reverse();
}
