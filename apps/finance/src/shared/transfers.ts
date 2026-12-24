export type TransferEntry = {
  id: string;
  account_id: string;
  account_name: string;
  category_name?: string | null;
  currency: string;
  description: string;
  merchant: string;
  posted: string;
  source: string;
  amount: number;
  revision: number;
  transfer_id: string | null;
};

export type TransferPair = {
  outgoing: TransferEntry;
  incoming: TransferEntry;
  members?: AllocatedEntry[];
  kind: "automatic" | "manual" | "suggestion";
  tax_payment: boolean;
  dismissed?: boolean;
};

export type TransferMatches = { items: TransferPair[]; more: boolean };
export type TransferCandidate = TransferEntry & {
  dismissed: boolean;
  tax_payment: boolean;
};
export type TransferCandidates = { items: TransferCandidate[]; more: boolean };
export type TransferProgress = {
  remaining: number;
  waiting: boolean;
  version: number;
};

export const maxTransferParts = 30;
export type TransferPart = Pick<TransferEntry, "id" | "revision" | "amount">;
export type TransferAllocation = {
  amount: number;
  parts: TransferPart[];
};
export type AllocatedEntry = TransferEntry & {
  allocated: number;
  hidden?: boolean;
  remainder_category?: string | null;
};
