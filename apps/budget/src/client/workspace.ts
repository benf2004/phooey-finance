import {
  type ReactNode,
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  useCallback,
} from "react";
import type { Data, Result, Action, Household, Session } from "../model";
import type { RegisterQuery } from "./format";
import { calculate, dateInZone } from "../engine";
import * as api from "../api";
import { describeError, money } from "./format";

export type Page =
  | "budget"
  | "plan"
  | "transactions"
  | "organize"
  | "rules"
  | "tags"
  | "payees"
  | "wealth"
  | "accounts"
  | "scheduled"
  | "reports"
  | "household"
  | "connections"
  | "settings";
export type Workspace = {
  data: Data;
  replaceDemo?: (next: Data) => void;
  today: string;
  day: string;
  result: Result;
  household: Household;
  session: Session;
  darkMode: boolean;
  changeDarkMode: (enabled: boolean) => void;
  demo: boolean;
  owner: boolean;
  edit: boolean;
  open: (editor: ReactNode) => void;
  close: () => void;
  changeDay: (day: string) => void;
  go: (page: Page, filter?: RegisterQuery) => void;
  save: (changes: Action | Action[]) => Promise<void>;
  refresh: () => Promise<void>;
  notice: (message: string) => void;
};
export const Context = createContext<Workspace | null>(null);
export function useBudget() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("Open a household before using its budget.");
  return ctx;
}
function rolloverChanges(before: Data, after: Data) {
  if (before.settings.currency !== after.settings.currency) return "";
  const today = dateInZone(after.settings.timeZone);
  const prior = calculate(before, today, { horizon: 1 });
  const current = calculate(after, today, { horizon: 1 });
  const changes: string[] = [];
  for (const row of current.rows) {
    const prev = prior.rows.find((r) => r.categoryId === row.categoryId);
    if (prev && row.carry !== prev.carry) {
      const fmt = (c: number) => money(c, after.settings.currency);
      changes.push(
        row.name +
          " rollover changed from " +
          fmt(prev.carry) +
          " to " +
          fmt(row.carry) +
          ". Remaining " +
          fmt(row.remaining) +
          ".",
      );
    }
  }
  return changes.join(" ");
}

// The caller keys this hook by signed-in identity and household. No ledger
// records survive an identity change or go to browser storage.
export function useRecords(id: string, demo: boolean, onExpired: () => void) {
  const [data, setData] = useState<Data | null>(() =>
    demo ? api.demo() : null,
  );
  const [message, notice] = useState("");
  const [problem, setProblem] = useState("");
  const latest = useRef(data);
  const live = useRef(true);
  const writing = useRef(false);
  const update = useCallback((next: Data) => {
    if (!live.current) return;
    const old = latest.current;
    if (old && next.revision <= old.revision) return;
    if (old) {
      const change = rolloverChanges(old, next);
      if (change) notice(change);
    }
    latest.current = next;
    setData(next);
  }, []);
  const expire = useCallback(
    (e: unknown) => {
      if (!live.current) return false;
      if ([401, 403, 404].includes((e as { status: number })?.status)) {
        latest.current = null;
        setData(null);
        onExpired();
        return true;
      }
      return false;
    },
    [onExpired],
  );
  const refresh = useCallback(async () => {
    if (demo) return;
    try {
      const record = await api.load(id, latest.current?.revision);
      if (live.current) {
        setProblem("");
        if (!("unchanged" in record)) update(record);
      }
    } catch (e) {
      if (!expire(e) && live.current) setProblem(describeError(e));
    }
  }, [id, update, demo, expire]);
  useEffect(() => {
    live.current = true;
    if (!demo) void refresh();
    return () => {
      live.current = false;
    };
  }, [demo, refresh]);
  const save = useCallback(
    async (changes: Action | Action[]) => {
      if (writing.current || !data)
        throw new Error(
          "Another update is in progress. Try again in a moment.",
        );
      writing.current = true;
      try {
        const next = demo
          ? api.applyDemo(data, changes)
          : await api.save(id, data.revision, changes);
        update(next);
      } catch (e) {
        if ((e as { status?: number })?.status === 409) {
          await refresh();
          throw new Error(
            "This budget changed while you were editing. Review the latest values before saving again.",
          );
        }
        expire(e);
        throw e;
      } finally {
        writing.current = false;
      }
    },
    [demo, id, data, update, expire, refresh],
  );
  return {
    replaceDemo: demo
      ? (next: Data) =>
          update({ ...next, revision: latest.current!.revision + 1 })
      : undefined,
    data,
    message,
    notice,
    problem,
    save,
    refresh,
  };
}
