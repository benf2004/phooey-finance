import {
  Archive,
  Ban,
  CheckCircle2,
  CircleAlert,
  FilePenLine,
  FileCheck2,
} from "lucide-react";
import type { Invoice } from "../shared/model";

const labels = {
  overdue: ["Overdue", CircleAlert],
  paid: ["Paid", CheckCircle2],
  issued: ["Issued", FileCheck2],
  draft: ["Draft", FilePenLine],
  void: ["Void", Ban],
  archived: ["Archived", Archive],
} as const;

export function InvoiceStatus({ invoice }: { invoice?: Invoice }) {
  const status = invoice?.archivedAt
    ? "archived"
    : invoice?.overdue
      ? "overdue"
      : invoice?.status || "draft";
  const [name, Icon] = labels[status];
  return (
    <span className={`invoice-status ${status}`}>
      <Icon size={15} aria-hidden="true" />
      {name}
    </span>
  );
}
