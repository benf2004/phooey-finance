import { useEffect, useRef, useState } from "react";
import type { TransferProgress } from "../shared/transfers";
import { api, post } from "./api";
import { useWorkspace } from "./context";

// A historical scan can finish while any ledger view is open. Watch only while
// work is pending and check again after a save or a return to this window.
export function TransferScanStatus({ initial }: { initial: TransferProgress }) {
  const { version, refresh } = useWorkspace();
  const [progress, setProgress] = useState(initial);
  const last = useRef(initial);
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let inFlight = false;
    async function check() {
      if (inFlight || document.hidden) return;
      clearTimeout(timer);
      inFlight = true;
      try {
        // A queue message can be lost while another worker holds the lease.
        // An active workspace can safely resume a stalled scan after expiry.
        const current =
          last.current.remaining && !last.current.waiting
            ? await post<TransferProgress>("/transfers/resume", {})
            : await api<TransferProgress>("/transfers/status");
        if (disposed) return;
        const previous = last.current;
        last.current = current;
        setProgress(current);
        if (
          !current.remaining &&
          !current.waiting &&
          (previous.remaining ||
            previous.waiting ||
            current.version !== previous.version)
        ) {
          refresh();
        }
      } catch {
        // A failed status check must not interrupt editing or overwrite a draft.
      } finally {
        inFlight = false;
        if (!disposed && (last.current.waiting || last.current.remaining)) {
          timer = window.setTimeout(check, last.current.waiting ? 4000 : 1500);
        }
      }
    }
    void check();
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [version]);
  if (!progress.remaining) return null;
  return (
    <p className="notice" role="status">
      {progress.waiting
        ? "Transfer matching will start when the import or sync finishes."
        : `Checking transfers… ${progress.remaining.toLocaleString()} ${progress.remaining === 1 ? "entry" : "entries"} left.`}
    </p>
  );
}
