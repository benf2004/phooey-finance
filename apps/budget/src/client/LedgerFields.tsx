import { TagInput } from "../../../../packages/shared/TagInput";
import { useMemo } from "react";
import { Undo2, Redo2 } from "lucide-react";
import type { Data, Transaction } from "../model";
import { cleanList, parseTags } from "../server/categorization";
import { describeError } from "./format";
import { useBudget } from "./workspace";
import "./ledger.css";

export function HistoryControls() {
  const { data, edit, save, notice } = useBudget();
  const undo = data.edits
      ?.slice()
      .reverse()
      .find((e) => !e.undone),
    redo = data.edits?.find((e) => e.undone);
  if (!edit || (!undo && !redo)) return null;
  return (
    <div className="row">
      <button
        title={undo?.name}
        disabled={!undo}
        className="quiet"
        onClick={() =>
          undo &&
          save({ kind: "undoRows", id: undo.id }).catch((e) =>
            notice(describeError(e)),
          )
        }
      >
        <Undo2 />
        Undo
      </button>
      <button
        title={redo?.name}
        disabled={!redo}
        className="quiet"
        onClick={() =>
          redo &&
          save({ kind: "redoRows", id: redo.id }).catch((e) =>
            notice(describeError(e)),
          )
        }
      >
        <Redo2 />
        Redo
      </button>
    </div>
  );
}
export function tagNames(data: Data) {
  return cleanList([
    ...(data.tags ?? []).map((t) => t.name),
    ...data.categories.flatMap((c) => c.defaultTags ?? []),
    ...(data.payees ?? []).flatMap((p) => p.tags ?? []),
    ...data.rules.flatMap((r) => r.tags ?? []),
    ...data.transactions.flatMap((t) => [
      ...(t.tags ?? []),
      ...(t.splits?.flatMap((s) => s.tags ?? []) ?? []),
    ]),
  ]).sort((a, b) => a.localeCompare(b));
}
export function TagField({
  value,
  onChange,
  label = "Tags",
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  const { data } = useBudget();
  const names = useMemo(() => tagNames(data), [data]);
  return (
    <TagInput
      label={label}
      value={parseTags(value)}
      onChange={(tags) => onChange(tags.join(", "))}
      suggestions={names}
      maxTags={100}
      maxLength={70}
    />
  );
}
export function tone(t: Transaction) {
  return t.type === "transfer" ? "" : t.amount < 0 ? "negative" : "positive";
}
