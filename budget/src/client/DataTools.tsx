import { useEffect, useMemo, useState } from "react";
import { Download, History, Upload } from "lucide-react";
import { ZodError } from "zod";
import { request } from "../api";
import {
  backupEnvelope,
  previewRestore,
  type Resolution,
  type RestoreMode,
} from "../backup";
import { useBudget } from "./workspace";
import { AccountPicker } from "./Pickers";
import { Imports } from "./Imports";
import { downloadFile, downloadTemplate, exportTransactions } from "./portable";
import { describeError } from "./format";

type Recovery = {
  id: string;
  reason: string;
  created: number;
  size: number;
  revision: number;
};
type Batch = { id: string; updated: number; count: number };
type Preview = {
  removed: number;
  restored: number;
  edited: string[];
  revision: number;
};
function stamp(seconds: number) {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
function issue(e: unknown) {
  if (e instanceof ZodError)
    return (
      "Invalid backup at " +
      (e.issues[0]?.path.join(" / ") || "file root") +
      ". Use a Budget JSON backup."
    );
  if (e instanceof SyntaxError)
    return "Invalid JSON. Choose a complete Budget backup.";
  return describeError(e);
}

function ImportsHistory() {
  const { data, household, refresh, notice } = useBudget();
  const [items, set] = useState<Batch[]>([]);
  const [review, show] = useState<Preview & { job: string }>();
  const [error, fail] = useState("");
  const [pending, busy] = useState(false);
  useEffect(() => {
    let live = true;
    request<Batch[]>(household.id, "/imports/history")
      .then((v) => {
        if (live) set(v);
      })
      .catch((e) => {
        if (live) fail(issue(e));
      });
    return () => {
      live = false;
    };
  }, [household.id, data.revision]);
  async function undo(job: string, revision?: number) {
    busy(true);
    fail("");
    try {
      const r = await request<Preview>(household.id, "/imports/undo", {
        job,
        revision,
      });
      if (revision === undefined) show({ ...r, job });
      else {
        show(undefined);
        await refresh();
        notice("Import undone. Later edits were kept.");
      }
    } catch (e) {
      fail(issue(e));
    } finally {
      busy(false);
    }
  }
  return items.length || error ? (
    <section className="stack">
      <h2>Import history</h2>
      <div>
        {items.map((b) => (
          <div key={b.id} className="job-row job-heading">
            <span>
              {stamp(b.updated)} · {b.count} records
            </span>
            <button
              className="quiet"
              disabled={pending}
              onClick={() => void undo(b.id)}
            >
              Review undo
            </button>
            {b.id === review?.job && (
              <div className="stack">
                <p>
                  Remove {review.removed} rows and restore {review.restored}.
                  Keep {review.edited.length} later edits.
                </p>
                {review.edited.length > 0 && (
                  <details>
                    <summary>Edited transactions</summary>
                    <p>{review.edited.join(", ")}</p>
                  </details>
                )}
                <div className="row">
                  <button
                    className="secondary"
                    disabled={pending || !(review.removed + review.restored)}
                    onClick={() => void undo(b.id, review.revision)}
                  >
                    Undo import
                  </button>
                  <button className="quiet" onClick={() => show(undefined)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  ) : null;
}

function Restore() {
  const {
    data,
    household,
    demo,
    session,
    replaceDemo,
    refresh,
    notice,
    today,
  } = useBudget();
  const [points, setPoints] = useState<Recovery[]>([]);
  const [file, setFile] = useState<{
    name: string;
    backup: unknown;
    revision: number;
  }>();
  const [safety, setSafety] = useState<unknown>();
  const [mode, setMode] = useState<RestoreMode>("merge");
  const [choices, resolve] = useState<Resolution>({});
  const [confirmation, confirm] = useState("");
  const [error, fail] = useState("");
  const [pending, busy] = useState(false);
  const [page, turn] = useState(0);
  const [reload, requestReload] = useState(0);
  useEffect(() => {
    if (demo) return;
    let live = true;
    request<Recovery[]>(household.id, "/backups")
      .then((v) => {
        if (live) setPoints(v);
      })
      .catch((e) => {
        if (live) fail(issue(e));
      });
    return () => {
      live = false;
    };
  }, [household.id, demo, reload]);
  function review(name: string, backup: unknown) {
    setFile({ name, backup, revision: data.revision });
    fail("");
    confirm("");
    resolve({});
    turn(0);
    setMode("merge");
  }
  async function read(source: File | Recovery) {
    busy(true);
    fail("");
    setFile(undefined);
    try {
      if ("id" in source)
        review(
          stamp(source.created),
          await request(household.id, "/backups/" + source.id),
        );
      else {
        if (source.size > 15_000_000)
          throw Error("Choose a backup up to 15 MB.");
        review(source.name, JSON.parse(await source.text()));
      }
    } catch (e) {
      fail(issue(e));
    } finally {
      busy(false);
    }
  }
  const preview = useMemo(() => {
    if (!file) return;
    try {
      const plan = previewRestore(data, file.backup, mode, choices);
      return {
        plan,
        error: plan.next
          ? undefined
          : issue(plan.error) + " Review the choices below.",
      };
    } catch (e) {
      return { error: issue(e) };
    }
  }, [file, data, mode, choices]);
  const plan = preview?.plan;
  async function apply() {
    if (!file || !plan?.next || pending || confirmation !== "RESTORE") return;
    busy(true);
    fail("");
    try {
      if (demo) {
        if (!replaceDemo) throw Error("Restore unavailable in this preview.");
        setSafety(backupEnvelope(data));
        replaceDemo(plan.next);
      } else {
        await request(household.id, "/backups/restore", {
          mode,
          choices,
          confirmation,
          revision: file.revision,
          backup: file.backup,
        });
        await refresh();
        requestReload((n) => n + 1);
      }
      setFile(undefined);
      confirm("");
      notice(
        demo
          ? "Backup restored."
          : "Backup restored. Bank updates are paused until you choose accounts again.",
      );
    } catch (e) {
      fail(issue(e));
    } finally {
      busy(false);
    }
  }
  return (
    <section className="stack">
      <div className="row job-heading">
        <h2>JSON backup</h2>
        <button
          className="secondary"
          onClick={() => {
            try {
              downloadFile(
                "phooey-budget-" + today + ".json",
                JSON.stringify(backupEnvelope(data)),
                "application/json",
              );
            } catch (e) {
              fail(issue(e));
            }
          }}
        >
          <Download aria-hidden="true" />
          Download backup
        </button>
      </div>
      <p className="muted">
        Includes financial records, plans and preferences. Membership, sign-in
        keys, {!demo && "bank credentials, "}trash and change history stay out
        of the file. Store it privately.
      </p>
      <label>
        Restore from a file
        <input
          disabled={pending}
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void read(f);
          }}
        />
      </label>
      {demo && !!safety && (
        <button
          className="quiet"
          onClick={() => review("Before restore", safety)}
        >
          Review previous sample
        </button>
      )}
      {!demo && (session.hosted || points.length > 0) && (
        <details className="job-history">
          <summary>Recovery points ({points.length})</summary>
          <p>
            {session.hosted
              ? "Daily and pre-restore snapshots are kept for 30 days."
              : "A safety copy is created before each restore."}
          </p>
          {points.map((p) => (
            <div key={p.id} className="job-row job-heading">
              <span>
                {stamp(p.created)} ·{" "}
                {p.reason === "daily" ? "Daily" : "Before restore"} ·{" "}
                {Math.ceil(p.size / 1024)} KB
              </span>
              <button
                className="quiet"
                disabled={pending}
                onClick={() => void read(p)}
              >
                Review
              </button>
            </div>
          ))}
        </details>
      )}
      {file && (
        <fieldset className="stack" disabled={pending}>
          <strong>{file.name}</strong>
          <div className="row" role="group" aria-label="Restore mode">
            {(["merge", "replace"] as const).map((m) => (
              <button
                aria-pressed={m === mode}
                key={m}
                className={m === mode ? "primary" : "secondary"}
                onClick={() => {
                  setMode(m);
                  confirm("");
                  resolve({});
                  turn(0);
                }}
              >
                {m === "merge" ? "Merge" : "Replace"}
              </button>
            ))}
          </div>
          <p>
            {mode === "merge"
              ? "Add new records. Keep current budget settings and choose which version of conflicting records to keep."
              : "Replace this household’s financial records and settings with the file contents."}
          </p>
          {preview?.error && (
            <p role="alert" className="error">
              {preview.error}
            </p>
          )}
          {plan && (
            <>
              <strong aria-live="polite">
                {plan.added} new · {plan.updated} changed · {plan.removed}{" "}
                removed · {plan.unchanged} unchanged
              </strong>
              {plan.conflicts.length > 0 && (
                <>
                  <div className="row">
                    <span>{plan.conflicts.length} conflicts</span>
                    <button
                      className="quiet"
                      onClick={() => {
                        resolve({});
                        confirm("");
                      }}
                    >
                      Keep all current
                    </button>
                    <button
                      className="quiet"
                      onClick={() => {
                        resolve(
                          Object.fromEntries(
                            plan.conflicts.map((c) => [c.key, "backup"]),
                          ),
                        );
                        confirm("");
                      }}
                    >
                      Use all incoming
                    </button>
                  </div>
                  {plan.conflicts.slice(page * 10, page * 10 + 10).map((c) => (
                    <label key={c.key}>
                      {c.name}
                      <select
                        value={choices[c.key] ?? "current"}
                        onChange={(e) => {
                          resolve({
                            ...choices,
                            [c.key]: e.target.value as "current" | "backup",
                          });
                          confirm("");
                        }}
                      >
                        <option value="current">Current · {c.current}</option>
                        <option value="backup">Backup · {c.backup}</option>
                      </select>
                    </label>
                  ))}
                  {plan.conflicts.length > 10 && (
                    <div className="row">
                      <button
                        className="quiet"
                        disabled={!page}
                        onClick={() => turn(page - 1)}
                      >
                        Previous
                      </button>
                      <button
                        className="quiet"
                        disabled={(page + 1) * 10 >= plan.conflicts.length}
                        onClick={() => turn(page + 1)}
                      >
                        Next
                      </button>
                    </div>
                  )}
                </>
              )}
              <p>
                {demo
                  ? "Only this tab’s sample data changes."
                  : "Budget creates a safety copy, pauses bank updates and cancels queued jobs. Import undo, edit history and trash will clear."}
              </p>
              {file.revision !== data.revision ? (
                <button
                  className="secondary"
                  onClick={() => review(file.name, file.backup)}
                >
                  Budget changed · review again
                </button>
              ) : (
                plan.next && (
                  <label>
                    Type RESTORE to confirm
                    <input
                      value={confirmation}
                      autoComplete="off"
                      onChange={(e) => confirm(e.target.value)}
                    />
                  </label>
                )
              )}
            </>
          )}
          <div className="row">
            <button
              className={mode === "merge" ? "primary" : "danger"}
              disabled={
                !plan?.next ||
                confirmation !== "RESTORE" ||
                file.revision !== data.revision
              }
              onClick={() => void apply()}
            >
              {pending ? "Restoring…" : "Restore backup"}
            </button>
            <button className="quiet" onClick={() => setFile(undefined)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
export function DataTools() {
  const { demo, owner, edit, data } = useBudget();
  const [show, toggle] = useState(false);
  const [start, from] = useState(""),
    [end, to] = useState(""),
    [account, set] = useState("");
  const rows = data.transactions.filter(
    (t) =>
      (!account || account === t.accountId) &&
      (!start || t.date >= start) &&
      (!end || t.date <= end),
  );
  return (
    <div className="preferences budget-import">
      <section className="stack">
        <div className="row job-heading">
          <h2>Transactions</h2>
          {edit && !show && (
            <button className="primary" onClick={() => toggle(true)}>
              <Upload aria-hidden="true" /> Import file
            </button>
          )}
        </div>
        <div className="template-downloads">
          <div>
            <strong>Blank transaction template</strong>
            <p>
              Use negative amounts for expenses and positive amounts for income.
              Leave Account blank to use the selected account.
            </p>
            <small>2026-12-09 · Juniper Books · −24.50</small>
          </div>
          <div className="row">
            {(["csv", "xlsx"] as const).map((format) => (
              <button
                className="secondary"
                key={format}
                onClick={() => downloadTemplate(format)}
              >
                <Download aria-hidden />
                {format === "csv" ? "CSV template" : "Excel template"}
              </button>
            ))}
          </div>
        </div>
        {show && <Imports close={() => toggle(false)} />}
        <div className="csv-columns">
          <label>
            Account
            <AccountPicker
              label="Account"
              accounts={data.accounts}
              value={account}
              empty="All accounts"
              onChange={set}
            />
          </label>
          <label>
            From
            <input
              type="date"
              value={start}
              max={end || undefined}
              onChange={(e) => from(e.target.value)}
            />
          </label>
          <label>
            Through
            <input
              type="date"
              value={end}
              min={start || undefined}
              onChange={(e) => to(e.target.value)}
            />
          </label>
        </div>
        <div className="row">
          <strong>{rows.length} transactions</strong>
          {(["csv", "xlsx"] as const).map((format) => (
            <button
              key={format}
              className="secondary"
              disabled={!rows.length}
              onClick={() => exportTransactions(data, rows, format)}
            >
              <Download aria-hidden="true" />
              {format === "csv" ? "CSV" : "Excel"}
            </button>
          ))}
        </div>
      </section>
      {edit && !demo && <ImportsHistory />}
      {owner ? (
        <Restore />
      ) : (
        <p>The household owner can download and restore full JSON backups.</p>
      )}
    </div>
  );
}
