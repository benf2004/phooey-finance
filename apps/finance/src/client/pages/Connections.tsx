import { useState } from "react";
import { Copy, Trash2, Plus, Server } from "lucide-react";
import { requestSignIn } from "../preview";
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
import { BankSyncQueue } from "./BankSyncQueue";
import { BankConnection } from "./BankConnection";
import { useSyncActivity } from "./useSyncActivity";
import { defaultMcpTokenDays, scopes, type Scope } from "../../shared/models";

type Token = {
  id: string;
  name: string;
  scopes: string;
  expires_at: number;
  last_used_at: string | null;
};

export default function Connections() {
  const { mcpUrl, version, refresh, notify } = useWorkspace();
  const serverUrl = mcpUrl || location.origin + "/mcp";
  const { sync, busy, error, run } = useSyncActivity();
  const [tokenDialog, setTokenDialog] = useState(false),
    [secret, setSecret] = useState<string | null>(null);
  const tokens = useAsync(() => api<Token[]>("/tokens"), [version]);
  return (
    <>
      <PageHeading title="Connections" />
      <ErrorNotice error={error ?? sync.error ?? tokens.error} />
      <div className="settings-grid">
        {sync.data ? (
          <>
            <BankConnection
              connection={sync.data.connection}
              syncing={sync.data.jobs.some(
                (job) =>
                  job.kind === "sync" &&
                  ["queued", "running"].includes(job.status),
              )}
            />
            <BankSyncQueue
              jobs={sync.data.jobs.filter((job) => job.kind === "sync")}
              busy={busy}
              onRetry={(jobId) =>
                void run(
                  () => post("/jobs/" + jobId + "/retry", {}),
                  "Sync queued",
                )
              }
            />
          </>
        ) : (
          sync.loading && (
            <Panel title="Bank connection">
              <Loading />
            </Panel>
          )
        )}
        <Panel
          title="AI & MCP access"
          className="full"
          action={<Server size={19} className="muted" />}
        >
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
      </div>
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
            Copy it now. You can revoke this token in Connections, but it will
            not be shown again.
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
