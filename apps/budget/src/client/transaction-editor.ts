import { lazy } from "react";

// Start loading when the user heads to the entry action, including from the keyboard.
export const loadEntry = () => import("./TransactionForm");
export const TransactionForm = lazy(async () => ({
  default: (await loadEntry()).TransactionForm,
}));
