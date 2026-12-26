import { useEffect, useState } from "react";
import { useWorkspace } from "../context";
import { api } from "../api";
import { useAsync } from "../ui";
import type { SyncJob } from "./BankSyncQueue";
import type { BankConnectionState } from "./BankConnection";

type Sync = {
  connection: BankConnectionState | null;
  jobs: SyncJob[];
};

export function useSyncActivity() {
  const { version, refresh, notify } = useWorkspace();
  const [tick, setTick] = useState(0),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const sync = useAsync(() => api<Sync>("/sync"), [version, tick]);
  useEffect(() => {
    const active = sync.data?.jobs.some((j) =>
      ["queued", "running"].includes(j.status),
    );
    if (active) {
      const timer = setTimeout(() => {
        setTick((t) => t + 1);
        refresh();
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [sync.data, tick, sync.error]);
  const run = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      refresh();
      notify(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { sync, busy, error, run };
}
