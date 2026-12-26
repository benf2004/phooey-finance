import * as api from "../api";
import {
  inferMapping,
  type Mapping,
  type Decisions,
  type previewCSV,
} from "../server/import-plan";
export type { Mapping, Decisions };
import { parseCSV } from "../../../../packages/shared/csv";
export type Connection = {
  connected: boolean;
  status: string;
  lastSuccess?: string;
  error?: string;
  generation?: string;
  firstDay?: string;
  syncHoursUtc?: number[];
  mappings?: Record<string, string>;
  accounts?: {
    id: string;
    name: string;
    currency: string;
    institution: string;
  }[];
  selected?: string[];
};
export type Job = {
  id: string;
  kind: "sync" | "import";
  status: "queued" | "running" | "complete" | "paused" | "failed" | "cancelled";
  processed: number;
  total: number;
  completedBatches?: number;
  totalBatches?: number;
  retryAt?: number | null;
  updated: number;
  error?: string | null;
};
export type ImportPreview = ReturnType<typeof previewCSV>;
export function householdJobs(id: string) {
  const call = <T>(path: string, body?: unknown, method?: string) =>
    api.request<T>(id, path, body, method);
  return {
    connection: () => call<Connection>("/connection"),
    connect: (token: string) => call<Connection>("/connection", { token }),
    disconnect: () => call<Connection>("/connection", undefined, "DELETE"),
    discover: () => call<Connection>("/connection/discover", {}),
    schedule: (generation: string, syncHoursUtc: number[]) =>
      call<Connection>("/connection/schedule", { generation, syncHoursUtc }),
    refresh: (start?: string, end?: string) =>
      call<{ jobId: string }>("/connection/refresh", { start, end }),
    select: (
      generation: string,
      accountIds: string[],
      mapping: Record<string, string>,
      start?: string,
      end?: string,
    ) =>
      call<Connection | { jobId: string }>("/connection/select", {
        generation,
        accountIds,
        mapping,
        start,
        end,
      }),
    list: (kind: Job["kind"]) =>
      call<{ jobs: Job[] }>("/jobs?kind=" + kind).then((v) => v.jobs),
    resume: (jobId: string) =>
      call("/jobs/" + encodeURIComponent(jobId) + "/resume", {}),
    preview: (text: string, accountId: string, mapping?: Mapping) =>
      call<ImportPreview>("/imports/preview", { text, accountId, mapping }),
    submit: (
      text: string,
      accountId: string,
      mapping: Mapping,
      skipRows: number[],
      decisions: Decisions,
      revision: number,
    ) =>
      call<{ jobId: string }>("/imports", {
        text,
        accountId,
        mapping,
        skipRows,
        decisions,
        revision,
      }),
  };
}

export function readCSV(text: string) {
  const rows = parseCSV(text);
  if (rows.length < 2)
    throw new Error("Include a header and at least one transaction.");
  if (rows.length > 5001)
    throw new Error(
      "Split this file into groups of 5,000 transactions or fewer.",
    );
  const headers = rows[0].slice(0, 101);
  const mapping = inferMapping(headers);
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(rows[1][mapping.date]))
    mapping.dateFormat =
      Number(rows[1][mapping.date].split("/")[0]) > 12 ? "dmy" : "mdy";
  return { text, headers, mapping };
}

export const excludedRows = (
  preview: ImportPreview,
  includeDuplicates = false,
) =>
  new Set(
    preview.rows
      .filter((r) => r.error || r.exact || (!includeDuplicates && r.duplicate))
      .map((r) => r.row),
  );
