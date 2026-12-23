import { isPreview, privateLink, requestSignIn, workspaceLocation } from "../preview";
import { DataReset } from "./DataReset";
import { AttachmentSettings } from "./AttachmentSettings";
import { PasswordSettings } from "./PasswordSettings";
import { ProfileSettings } from "./ProfileSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import ImportDialog from "./ImportDialog";
import { ThemeSettings } from "./ThemeSettings";
import { BankSyncQueue, type SyncJob } from "./BankSyncQueue";
import { BankConnection, type BankConnectionState } from "./BankConnection";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Plug, Database, UserRound, Palette,
  Download,
  Upload,
  Copy,
  Trash2,
  ExternalLink,
  ShieldCheck,
  Plus,
  Server,
} from "lucide-react";
import { useWorkspace } from "../context";
import { api, post } from "../api";
import {
  PageHeading,
  Panel,
  Button,
  Field,
  Modal,
  ErrorNotice,
  Loading,
  useAsync,
} from "../ui";
import { defaultMcpTokenDays, scopes, type Scope } from "../../shared/models";
type Sync = {
  connection: BankConnectionState | null;
  jobs: SyncJob[];
};
type Token = {
  id: string;
  name: string;
  scopes: string;
  expires_at: number;
  last_used_at: string | null;
};
const settingsTabs = [
  { id: "connections", icon: Plug, label: "Connections" },
  { id: "data", icon: Database, label: "Data" },
  { id: "profile", icon: UserRound, label: "Profile & password" },
  { id: "appearance", icon: Palette, label: "Appearance" },
] as const;
type SettingsTab = (typeof settingsTabs)[number]["id"];
export default function Settings() {
  const { hosted, accountUrl, keyAuth, mcpUrl, version, refresh, notify, sourceUrl, navigate } = useWorkspace();
  const serverUrl = mcpUrl || location.origin + "/mcp";
  const requestedTab = new URLSearchParams(location.search).get("tab");
  const activeTab = settingsTabs.find((tab) => tab.id === requestedTab)?.id ?? "connections";
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const selectTab = (tab: SettingsTab) => {
    const url = workspaceLocation();
    if (tab === "connections") url.searchParams.delete("tab");
    else url.searchParams.set("tab", tab);
    navigate(url.pathname + url.search);
  };
  const [tick, setTick] = useState(0),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [importDialog, setImportDialog] = useState(false),
    [tokenDialog, setTokenDialog] = useState(false),
    [secret, setSecret] = useState<string | null>(null);
  const sync = useAsync(() => api<Sync>("/sync"), [version, tick]);
  const tokens = useAsync(() => api<Token[]>("/tokens"), [version]);
  const sectionError = activeTab === "connections"
    ? sync.error ?? tokens.error
    : activeTab === "data" ? sync.error : null;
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
  return (
    <>
      <PageHeading
        title="Settings"
        actions={hosted && (
          <a className="button secondary" {...privateLink(accountUrl || "/cloud/account")}>
            Manage account <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        )}
      />
      <ErrorNotice error={error ?? sectionError} />
      <div className="tabs settings-tabs" role="tablist" aria-label="Settings sections">
        {settingsTabs.map((tab, index) => (
          <button key={tab.id} type="button" role="tab"
            id={`settings-tab-${tab.id}`} aria-controls={`settings-panel-${tab.id}`}
            aria-selected={activeTab === tab.id} tabIndex={activeTab === tab.id ? 0 : -1}
            className={activeTab === tab.id ? "active" : ""}
            ref={(element) => { tabButtons.current[index] = element; }}
            onClick={() => selectTab(tab.id)}
            onKeyDown={(event) => {
              const next = event.key === "ArrowRight" ? (index + 1) % settingsTabs.length
                : event.key === "ArrowLeft" ? (index + settingsTabs.length - 1) % settingsTabs.length
                : event.key === "Home" ? 0 : event.key === "End" ? settingsTabs.length - 1 : null;
              if (next === null) return;
              event.preventDefault();
              selectTab(settingsTabs[next].id);
              tabButtons.current[next]?.focus();
            }}>
            <tab.icon size={16}/>
            {hosted && tab.id === "profile" ? "Profile" : tab.label}
          </button>
        ))}
      </div>
      <SettingsTabPanel active={activeTab} id="connections">
        {sync.data ? (
          <>
            <BankConnection
              connection={sync.data.connection}
              syncing={sync.data.jobs.some((job) => job.kind === "sync" && ["queued", "running"].includes(job.status))}
            />
            <BankSyncQueue
              jobs={sync.data.jobs.filter((job) => job.kind === "sync")}
              busy={busy}
              onRetry={(jobId) => void run(() => post("/jobs/" + jobId + "/retry", {}), "Sync queued")}
            />
          </>
        ) : sync.loading && (
          <Panel title="Bank connection">
            <Loading />
          </Panel>
        )}
        <Panel title="AI & MCP access" className="full" action={<Server size={19} className="muted" />}>
          <div className="panel-body">
            <p>
              Use this URL in your MCP client, then sign in to review its
              requested permissions.
            </p>
            <div className="code-block">{serverUrl}</div>
            <Button
              variant="secondary"
              onClick={async () => {
                if (requestSignIn) return requestSignIn();
                await navigator.clipboard.writeText(serverUrl);
                notify("MCP URL copied");
              }}
            >
              <Copy size={14} />
              Copy server URL
            </Button>
            <div className="form-section">
              <h3>Personal access tokens</h3>
              <p>
                For clients that support Bearer tokens. Grant only the access
                the client needs.
              </p>
              <Button
                variant="secondary"
                style={{ marginTop: 15 }}
                onClick={requestSignIn ?? (() => setTokenDialog(true))}
              >
                <Plus size={15} />
                Create access token
              </Button>
            </div>
            {tokens.data?.map((t) => (
              <div className="token-row" key={t.id}>
                <div>
                  <strong>{t.name}</strong>
                  <small>{JSON.parse(t.scopes).join(", ")}</small>
                  <small>
                    Expires {new Date(t.expires_at * 1000).toLocaleDateString()}
                    {t.last_used_at
                      ? " · Last used " +
                        new Date(t.last_used_at).toLocaleDateString()
                      : ""}
                  </small>
                </div>
                <button
                  className="icon-button"
                  aria-label={"Revoke " + t.name}
                  onClick={() =>
                    void run(
                      () => post("/tokens/" + t.id, {}, "DELETE"),
                      "Access revoked",
                    )
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        </Panel>
      </SettingsTabPanel>
      <SettingsTabPanel active={activeTab} id="data">
        <Panel title="Import transactions">
          <div className="panel-body">
            <p>Choose an account, match your CSV columns, and preview the rows before importing.</p>
            <Button variant="secondary" style={{ marginTop: 20 }} onClick={requestSignIn ?? (() => setImportDialog(true))}>
              <Upload size={15} /> Import CSV
            </Button>
          </div>
        </Panel>
        <Panel title="Export & backup">
          <div className="panel-body">
            <p>
              Export transactions as CSV or back up your ledger, categories,
              rules, and tax plans as JSON. Download receipts and invoices
              separately. Backups exclude credentials and attachment files.
            </p>
            <div className="actions" style={{ marginTop: 20 }}>
              <a className="button secondary" {...privateLink("/api/export")}>
                <Download size={15} />
                All transactions
              </a>
              <a className="button secondary" {...privateLink("/api/backup")}>
                <Download size={15} />
                Full backup
              </a>
            </div>
            <details className="details" style={{ marginTop: 20 }}>
              <summary>Restore a backup</summary>
              <div>
                <p>
                  Restore into an empty ledger. The backup replaces existing
                  categories. Reconnect your bank and MCP clients afterward.
                </p>
                <Field label="Choose a Phooey JSON backup">
                  <input
                    type="file"
                    accept=".json"
                    disabled={isPreview}
                    title={isPreview ? "Sign in to restore a backup" : undefined}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (
                        !confirm("Restore this backup into this empty ledger?")
                      )
                        return;
                      await run(async () => {
                        if (file.size > 10_000_000)
                          throw new Error(
                            "Use SQL restore for files larger than 10 MB",
                          );
                        await post("/restore", JSON.parse(await file.text()));
                      }, "Backup restored");
                    }}
                  />
                </Field>
              </div>
            </details>
          </div>
        </Panel>
        <AttachmentSettings />
        <DataReset />
        <Panel title="Activity" caption="Import, export and bank sync jobs" className="full">
          {sync.loading && !sync.data ? (
            <Loading />
          ) : sync.error && !sync.data ? (
            <div className="panel-body">
              <p>Couldn’t load activity.</p>
            </div>
          ) : sync.data?.jobs.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Started</th>
                    <th>Status</th>
                    <th>Progress</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sync.data.jobs.map((j) => (
                    <tr key={j.id}>
                      <td>{j.kind}</td>
                      <td>{new Date(j.created_at + "Z").toLocaleString()}</td>
                      <td>
                        <span
                          className={`badge ${j.status === "failed" ? "amber" : "neutral"}`}
                        >
                          {j.status}
                        </span>
                      </td>
                      <td>{j.error ?? j.progress ?? "Waiting to start"}</td>
                      <td>
                        {j.status === "failed" && (
                          <Button
                            variant="secondary"
                            onClick={() =>
                              void run(
                                () => post("/jobs/" + j.id + "/retry", {}),
                                "Job queued",
                              )
                            }
                          >
                            Retry
                          </Button>
                        )}
                        {j.kind === "export" && j.status === "complete" && (
                          <a className="text-link" href={"/api/files/" + j.id}>
                            Download
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="panel-body">
              <p>No activity yet.</p>
            </div>
          )}
        </Panel>
      </SettingsTabPanel>
      <SettingsTabPanel active={activeTab} id="profile">
        <ProfileSettings />
        {!hosted && (keyAuth ? <p>Rotate your admin key in your Worker secrets.</p> : <PasswordSettings />)}
      </SettingsTabPanel>
      <SettingsTabPanel active={activeTab} id="appearance">
        <ThemeSettings />
        <AppearanceSettings />
      </SettingsTabPanel>
      <details className="details settings-about">
        <summary>About phooey! finance</summary>
        <Panel title="About" action={<ShieldCheck size={19} className="muted" />}>
          <div className="panel-body">
            {!hosted && (
              <p>
                phooey! finance runs in your Cloudflare account. Administrator
                credentials start with server secrets. You can change your
                password here. No analytics or telemetry are added by the application.
              </p>
            )}
            <div className="notice" style={{ marginTop: 20 }}>
              AGPL-3.0 · Free software, without warranty. You may use, modify,
              and share it under the license terms.
            </div>
            <div className="actions" style={{ marginTop: 20 }}>
              <a className="text-link" href={sourceUrl} target="_blank" rel="noreferrer">
                View source & deployment guide <ExternalLink size={13} />
              </a>
              <a className="text-link" href="/source.tar.gz">Download source</a>
              <a className="text-link" href="/LICENSE.txt" target="_blank" rel="noreferrer">
                License <ExternalLink size={13} />
              </a>
            </div>
          </div>
        </Panel>
      </details>
      {importDialog && <ImportDialog onClose={() => setImportDialog(false)} />}
      {tokenDialog && (
        <TokenDialog
          onClose={() => setTokenDialog(false)}
          onCreated={(token) => {
            setSecret(token);
            setTokenDialog(false);
            refresh();
          }}
        />
      )}
      {secret && (
        <Modal title="Your access token" onClose={() => setSecret(null)}>
          <p>
            Copy it now. You can revoke this token in Settings, but it will not
            be shown again.
          </p>
          <div className="code-block">{secret}</div>
          <Button
            onClick={async () => {
              await navigator.clipboard.writeText(secret);
              notify("Token copied");
            }}
          >
            <Copy size={15} />
            Copy token
          </Button>
          <p className="inline-note">
            Client header: Authorization: Bearer YOUR_TOKEN
          </p>
        </Modal>
      )}
    </>
  );
}
function SettingsTabPanel({ active, id, children }: {
  active: SettingsTab;
  id: SettingsTab;
  children: ReactNode;
}) {
  return (
    <section className="settings-tab-panel" role="tabpanel"
      id={`settings-panel-${id}`} aria-labelledby={`settings-tab-${id}`}
      hidden={active !== id} tabIndex={0}>
      <div className="settings-grid">{children}</div>
    </section>
  );
}
function TokenDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (s: string) => void;
}) {
  const [name, setName] = useState("Personal assistant"),
    [permissions, setPermissions] = useState<Scope[]>(["finance:read"]),
    [days, setDays] = useState(defaultMcpTokenDays),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Create access token" onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const result = await post<{ token: string }>("/tokens", {
              name,
              scopes: permissions,
              days,
            });
            onCreated(result.token);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Connection name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <Field label="Expires in days">
          <input
            type="number"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            min="1"
            max="365"
            required
          />
        </Field>
        {scopes.map((s) => (
          <label className="checkbox-label" key={s}>
            <input
              type="checkbox"
              checked={permissions.includes(s)}
              onChange={(e) =>
                setPermissions(
                  e.target.checked
                    ? [...permissions, s]
                    : permissions.filter((p) => p !== s),
                )
              }
            />
            {s}
          </label>
        ))}
        <ErrorNotice error={error} />
        <div className="form-footer">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={!permissions.length}>
            Create token
          </Button>
        </div>
      </form>
    </Modal>
  );
}
