import { isPreview, privateLink, requestSignIn, workspaceLocation } from "../preview";
import { DataReset } from "./DataReset";
import { AttachmentSettings } from "./AttachmentSettings";
import { PasswordSettings } from "./PasswordSettings";
import { ProfileSettings } from "./ProfileSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import ImportDialog from "./ImportDialog";
import { ThemeSettings } from "./ThemeSettings";
import { useSyncActivity } from "./useSyncActivity";
import { useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Database, UserRound, Palette, Download, Upload } from "lucide-react";
import { useWorkspace } from "../context";
import { post } from "../api";
import { PageHeading, Panel, Button, Field, ErrorNotice, Loading } from "../ui";
const settingsTabs = [
  { id: "data", icon: Database, label: "Data" },
  { id: "profile", icon: UserRound, label: "Profile & password" },
  { id: "appearance", icon: Palette, label: "Appearance" },
] as const;
type SettingsTab = (typeof settingsTabs)[number]["id"];
export default function Settings() {
  const { hosted, accountUrl, keyAuth, navigate } = useWorkspace();
  const requestedTab = new URLSearchParams(location.search).get("tab");
  const activeTab = settingsTabs.find((tab) => tab.id === requestedTab)?.id ?? settingsTabs[0].id;
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const selectTab = (tab: SettingsTab) => {
    const url = workspaceLocation();
    if (tab === settingsTabs[0].id) url.searchParams.delete("tab");
    else url.searchParams.set("tab", tab);
    navigate(url.pathname + url.search);
  };
  const [importDialog, setImportDialog] = useState(false);
  const { sync, busy, error, run } = useSyncActivity();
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
      <ErrorNotice error={error ?? (activeTab === "data" ? sync.error : null)} />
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
      <SettingsTabPanel active={activeTab} id="data">
        <div className="settings-data-columns full">
          <div className="settings-data-column">
            <Panel title="Import transactions">
              <div className="panel-body">
                <p>Choose an account, match your CSV columns, and preview the rows before importing.</p>
                <Button variant="secondary" style={{ marginTop: 20 }} onClick={requestSignIn ?? (() => setImportDialog(true))}>
                  <Upload size={15} /> Import CSV
                </Button>
              </div>
            </Panel>
            <AttachmentSettings />
          </div>
          <div className="settings-data-column">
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
            <DataReset />
          </div>
        </div>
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
      {importDialog && <ImportDialog onClose={() => setImportDialog(false)} />}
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
