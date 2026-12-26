import { useEffect, useState } from "react";
import { Bot, Check, ChevronRight, Copy, Plus, RefreshCw } from "lucide-react";
import { request } from "../api";
import {
  DEFAULT_CONNECTION_DAYS,
  MAX_CONNECTION_DAYS,
} from "../connection-limits";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";
import { describeError } from "./format";
import { Bank } from "./Imports";
import "./connections.css";

type Status = {
  grants: {
    id: string;
    label: string;
    scopes: string;
    expires: number;
    last_used: number | null;
  }[];
  consent: {
    label: string;
    client: string;
    redirect: string;
    requested: string[];
  } | null;
  audit: { label: string; operation: string; occurred: number }[];
};

const permissions = [
  ["transactions:write", "transactions"],
  ["categories:write", "categories"],
  ["targets:write", "budget targets"],
  ["rules:write", "rules"],
  ["schedules:write", "scheduled payments"],
] as const;

function describeAccess(scopes: string) {
  const allowed = scopes.split(" ");
  const edits = permissions
    .filter(([scope]) => allowed.includes(scope))
    .map(([, label]) => label);
  return edits.length
    ? "Can read all records and make bulk edits to " +
        new Intl.ListFormat("en").format(edits) +
        "."
    : "Read-only access to all household records.";
}

const stamp = (secs: number) =>
  new Date(secs * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(""), 3000);
    return () => window.clearTimeout(timer);
  }, [result]);
  return (
    <button
      type="button"
      className="copy-connection"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setResult("Copied");
        } catch {
          setResult("Select and copy manually");
        }
      }}
    >
      {result === "Copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      {result || label}
    </button>
  );
}

function GrantDialog({
  pending,
  close,
  onCreate,
}: {
  pending: Status["consent"];
  close: () => void;
  onCreate: (token: string) => void;
}) {
  const { edit, household, data } = useBudget();
  const [label, setLabel] = useState("");
  const [granted, setGranted] = useState<string[]>([]);
  const [days, setDays] = useState(String(DEFAULT_CONNECTION_DAYS));
  const available = permissions.filter(
    ([scope]) => edit && (!pending || pending.requested.includes(scope)),
  );
  return (
    <Dialog
      title={pending ? "Authorize " + pending.label + "?" : "Create MCP token"}
      close={close}
      onSave={async () => {
        const result = await request<{ redirect?: string; token?: string }>(
          household.id,
          "/connections",
          {
            action: pending ? "consent" : "create",
            client: pending?.client,
            label,
            scopes: granted,
            days: Number(days),
          },
        );
        if (result.redirect) {
          location.assign(result.redirect);
          return false;
        }
        if (result.token) onCreate(result.token);
      }}
      action={pending ? "Allow access" : "Create token"}
    >
      {pending ? (
        <p>Return to {pending.redirect}</p>
      ) : (
        <label>
          Connection name
          <input
            data-focus
            value={label}
            required
            maxLength={80}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
      )}
      <label>
        Expires in days
        <input
          type="number"
          required
          min={1}
          max={MAX_CONNECTION_DAYS}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
        <small>Choose 1 to {MAX_CONNECTION_DAYS} days.</small>
      </label>
      <p>
        This assistant can read all financial records in{" "}
        <strong>{data.settings.name}</strong>. Only grant access to assistants
        you trust.
      </p>
      {available.length > 0 && (
        <fieldset className="connection-permissions">
          <legend>Optional permissions</legend>
          <div className="pair">
            {available.map(([scope, item]) => (
              <label className="check" key={scope}>
                <input
                  type="checkbox"
                  checked={granted.includes(scope)}
                  onChange={(e) =>
                    setGranted(
                      e.target.checked
                        ? [...granted, scope]
                        : granted.filter((s) => s !== scope),
                    )
                  }
                />
                Edit {item}
              </label>
            ))}
          </div>
          <p className="muted">
            Selected permissions allow bulk edits without further confirmation.
            {available.some(([scope]) => scope === "transactions:write") &&
              " Editing transactions includes moving them to the trash."}
            {available.some(([scope]) => scope === "categories:write") &&
              " Editing categories includes archiving and replacing them."}
          </p>
        </fieldset>
      )}
    </Dialog>
  );
}

export default function Connections() {
  return (
    <div className="connection-settings">
      <Bank />
      <AssistantConnections />
    </div>
  );
}

function AssistantConnections() {
  const { demo, household } = useBudget();
  const [status, setStatus] = useState<Status>();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = status?.consent ?? null;
  const address = location.origin + import.meta.env.BASE_URL + "mcp";

  async function reload(action?: "deny" | "revoke", id?: string) {
    if (demo) return;
    setBusy(true);
    setError("");
    try {
      if (action) {
        const result = await request<{ redirect?: string }>(
          household.id,
          "/connections",
          {
            action,
            id,
            client: pending?.client,
          },
        );
        if (result.redirect) {
          location.assign(result.redirect);
          return;
        }
      }
      setStatus(await request<Status>(household.id, "/connections"));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void reload();
  }, [household.id]);

  return (
    <section
      aria-label="Assistant connections"
      className="preferences connection-section"
    >
      <div className="connection-heading">
        <h2>
          <Bot aria-hidden />
          Assistant connections
        </h2>
        {!demo && (
          <div className="row">
            <button
              aria-label="Refresh assistant connections"
              title="Refresh assistant connections"
              disabled={busy}
              onClick={() => void reload()}
            >
              <RefreshCw aria-hidden />
            </button>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => setCreating(true)}
            >
              <Plus aria-hidden />
              New token
            </button>
          </div>
        )}
      </div>
      <div className="connection-server">
        <span>MCP server</span>
        <code>{address}</code>
        <CopyButton text={address} label="Copy URL" />
      </div>
      {demo ? (
        <p className="muted">Sign in to your own household to grant access.</p>
      ) : (
        !status?.grants.length &&
        !error && (
          <p className="muted" role="status">
            {status
              ? "Connect an assistant with OAuth or create a private token."
              : "Checking assistant connections…"}
          </p>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status?.grants.map((g) => (
        <div key={g.id} className="connection-grant">
          <strong>{g.label}</strong>
          <button
            className="quiet danger-action"
            aria-label={"Revoke access for " + g.label}
            disabled={busy}
            onClick={() => void reload("revoke", g.id)}
          >
            Revoke
          </button>
          <p>{describeAccess(g.scopes)}</p>
          <div className="connection-dates">
            <span>
              {g.last_used ? "Last used " + stamp(g.last_used) : "Never used"}
            </span>
            <span>Expires {stamp(g.expires)}</span>
          </div>
        </div>
      ))}
      {(pending || creating) && (
        <GrantDialog
          pending={pending}
          close={() => (pending ? void reload("deny") : setCreating(false))}
          onCreate={(token) => {
            setSecret(token);
            void reload();
          }}
        />
      )}
      {secret && (
        <Dialog title="Save your token" close={() => setSecret("")}>
          <p>Copy it now. Budget won’t display it again.</p>
          <textarea
            aria-label="Private token"
            readOnly
            value={secret}
            onFocus={(e) => e.target.select()}
          />
          <div className="row">
            <CopyButton text={secret} label="Copy token" />
            <button
              type="button"
              className="primary"
              onClick={() => setSecret("")}
            >
              Done
            </button>
          </div>
        </Dialog>
      )}
      {!!status?.audit.length && (
        <details className="connection-history">
          <summary>
            <ChevronRight aria-hidden />
            Recent activity
          </summary>
          {status.audit.map((a, i) => (
            <div className="connection-event" key={i}>
              <span>
                {a.label} · {a.operation}
              </span>
              <time>{stamp(a.occurred)}</time>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
