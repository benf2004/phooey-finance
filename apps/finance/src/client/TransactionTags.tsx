import { TagInput } from "../../../../packages/shared/TagInput";
import { useWorkspace } from "./context";
import { api } from "./api";
import { useAsync } from "./ui";

export function useTagSuggestions() {
  const { version, payees = [] } = useWorkspace();
  const available = useAsync(() => api<string[]>("/tags"), [version]);
  return [
    ...(available.data ?? ["Business"]),
    ...payees.flatMap((p) => p.tags),
  ];
}

export default function TransactionTags({
  value,
  onChange,
  hint,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  hint?: string;
}) {
  const suggestions = useTagSuggestions();
  return (
    <TagInput
      label="Tags"
      inputLabel="Add a tag"
      groupLabel="Transaction tags"
      hint={hint}
      value={value}
      onChange={onChange}
      suggestions={suggestions}
    />
  );
}
