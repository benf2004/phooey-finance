import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Copy,
  KeyRound,
  Network,
  Plus,
  Terminal,
  Unplug,
} from "lucide-react";
import {
  apiExample,
  exampleInstructions,
  exampleLabels,
  exampleLanguages,
  type ExampleAction,
  type ExampleLanguage,
} from "../shared/api-examples";
import { api, body } from "./api";
import { Field, Modal } from "./components";
import { invoicePath } from "./paths";
import "./api-page.css";

const tabs = [
  { id: "keys", title: "API keys", icon: KeyRound },
  { id: "setup", title: "MCP setup", icon: Network },
  { id: "examples", title: "Code examples", icon: Terminal },
] as const;

type Tab = (typeof tabs)[number]["id"];
type Key = {
  id: string;
  name: string;
  prefix: string;
  scope: "read" | "write";
};

export function ApiPage({
  notify,
  business,
}: {
  notify: (message: string, error?: boolean) => void;
  business: string;
}) {
  const [tab, setTab] = useState<Tab>("keys");
  const [keys, setKeys] = useState<Key[]>();
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<ExampleAction>("render");
  const [language, setLanguage] = useState<ExampleLanguage>("javascript");
  const createButton = useRef<HTMLButtonElement>(null);
  const url = location.origin + invoicePath("");
  const endpoint = url + "/mcp";
  const example = apiExample(language, action);

  function refresh() {
    setLoadError("");
    api<{ items: Key[] }>("/keys")
      .then(({ items }) => setKeys(items))
      .catch((error) => setLoadError(error.message));
  }
  useEffect(refresh, []);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await api<{ key: string }>("/keys", {
        method: "POST",
        body: body({ name: values.get("name"), scope: values.get("scope") }),
      });
      setTab("keys");
      setCreating(false);
      setRevealed(result.key);
      refresh();
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(key: Key) {
    if (
      !confirm(
        `Revoke “${key.name}”? Connected apps will lose access immediately.`,
      )
    )
      return;
    setBusy(true);
    try {
      await api("/keys/" + key.id, { method: "DELETE" });
      setKeys((items) => items?.filter((item) => item.id !== key.id));
      setRevealed("");
      notify("Key revoked.");
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(label + " copied.");
    } catch {
      notify(
        "Clipboard unavailable. Select the text and copy it manually.",
        true,
      );
    }
  }
  function select(next: Tab) {
    if (tab !== next) setRevealed("");
    setTab(next);
  }

  return (
    <>
      <div className="page-heading api-heading">
        <h1>API &amp; MCP</h1>
        <a
          href={invoicePath("/api/v1/docs")}
          className="text-button"
          target="_blank"
          rel="noreferrer"
        >
          <BookOpen size={16} /> API reference <ArrowUpRight size={15} />
        </a>
        <button
          className="button primary"
          ref={createButton}
          disabled={busy || !!revealed}
          onClick={() => setCreating(true)}
        >
          <Plus size={16} /> Create key
        </button>
      </div>
      <div className="tabs api-tabs" role="tablist" aria-label="API & MCP">
        {tabs.map(({ id, title, icon: Icon }, index) => (
          <button
            role="tab"
            id={"tab-" + id}
            key={id}
            aria-selected={tab === id}
            aria-controls={"panel-" + id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => select(id)}
            onKeyDown={(event) => {
              const next = {
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                ArrowRight: (index + 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              select(tabs[next].id);
              document.getElementById("tab-" + tabs[next].id)?.focus();
            }}
          >
            <Icon size={16} />
            {title}
          </button>
        ))}
      </div>
      <section
        className="panel api-panel api-keys"
        id="panel-keys"
        role="tabpanel"
        aria-labelledby="tab-keys"
        hidden={tab !== "keys"}
      >
        <h2>Access to {business}</h2>
        <p>
          Each key works only with this business. Use one per connection so you
          can revoke access separately.
        </p>
        {revealed && (
          <div className="key-reveal" role="status">
            <strong>Copy your new key now. You’ll only see it once.</strong>
            <code>{revealed}</code>
            <button
              className="button"
              onClick={() => void copy(revealed, "Key")}
            >
              <Copy size={16} /> Copy key
            </button>
            <button
              className="text-button"
              onClick={() => {
                setRevealed("");
                requestAnimationFrame(() => createButton.current?.focus());
              }}
            >
              Dismiss
            </button>
          </div>
        )}
        {loadError ? (
          <div role="alert" className="inline-error">
            {loadError}{" "}
            <button className="text-button" onClick={refresh}>
              Retry
            </button>
          </div>
        ) : !keys ? (
          <p role="status">Loading keys…</p>
        ) : !keys.length ? (
          <p className="empty-keys">No active keys for this business.</p>
        ) : (
          <ul className="key-list">
            {keys.map((key) => (
              <li key={key.id}>
                <div>
                  <strong>{key.name}</strong>
                  <code>{key.prefix}…</code>
                </div>
                <span>
                  {key.scope === "read" ? "Read only" : "Read and write"}
                </span>
                <button
                  className="text-button danger"
                  disabled={busy}
                  aria-label={"Revoke " + key.name}
                  onClick={() => void revoke(key)}
                >
                  <Unplug size={14} /> Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section
        className="panel api-panel"
        id="panel-setup"
        role="tabpanel"
        aria-labelledby="tab-setup"
        hidden={tab !== "setup"}
      >
        <h2>Connect an AI assistant</h2>
        <p>
          In your assistant’s MCP settings, add a remote server with this
          address.
        </p>
        <div className="mcp-endpoint">
          <code>{endpoint}</code>
          <button
            className="button"
            onClick={() => void copy(endpoint, "Server address")}
          >
            <Copy size={15} /> Copy address
          </button>
        </div>
        <p>
          Choose Bearer authentication and paste a key for {business} in the
          token field. If your assistant asks for a header, use{" "}
          <code>Authorization: Bearer YOUR_API_KEY</code>.
        </p>
        <p>
          Read-only access lets the assistant look up invoices and customers.
          Choose read and write only if it should also prepare drafts, update
          customers or record payments.
        </p>
      </section>
      <section
        className="panel api-panel api-example"
        id="panel-examples"
        role="tabpanel"
        aria-labelledby="tab-examples"
        hidden={tab !== "examples"}
      >
        <div className="example-controls">
          <div className="tabs" role="group" aria-label="Example action">
            {(
              [
                ["render", "Render PDF"],
                ["save", "Save draft"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={action === value}
                onClick={() => setAction(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="tabs" role="group" aria-label="Example language">
            {exampleLanguages.map((value) => (
              <button
                key={value}
                aria-pressed={language === value}
                onClick={() => setLanguage(value)}
              >
                {exampleLabels[value]}
              </button>
            ))}
          </div>
        </div>
        <p>
          Set <code>INVOICER_URL</code> to <code>{url}</code> and{" "}
          <code>INVOICER_API_KEY</code> to a read-and-write key in your local or
          server environment. Keep the key out of browser code.
        </p>
        <p>
          {action === "render" ? (
            "Downloads invoice.pdf without creating a record."
          ) : (
            <>
              Set <code>INVOICER_IDEMPOTENCY_KEY</code> to a unique value for
              this draft. To retry safely, send the same value and the same
              invoice data. Use a new value for the next invoice.
            </>
          )}
        </p>
        <p>{exampleInstructions[language]}</p>
        <div className="example-controls">
          <code>
            POST /api/v1/{action === "render" ? "render" : "invoices"}
          </code>
          <button
            className="button"
            onClick={() => void copy(example, "Example")}
          >
            <Copy size={15} /> Copy example
          </button>
        </div>
        <pre tabIndex={0}>
          <code>{example}</code>
        </pre>
      </section>
      {creating && (
        <Modal
          title="Create API key"
          onClose={() => {
            if (!busy) setCreating(false);
          }}
        >
          <p>Only {business} will be accessible with this key.</p>
          <form onSubmit={create}>
            <Field label="Key name">
              <input
                name="name"
                autoFocus
                required
                maxLength={100}
                placeholder="My assistant"
                disabled={busy}
              />
            </Field>
            <Field label="Access">
              <select name="scope" defaultValue="read" disabled={busy}>
                <option value="read">Read only</option>
                <option value="write">Read and write</option>
              </select>
            </Field>
            <div className="modal-actions">
              <button
                type="button"
                disabled={busy}
                className="button"
                onClick={() => setCreating(false)}
              >
                Cancel
              </button>
              <button className="button primary" disabled={busy}>
                {busy ? "Creating…" : "Create key"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
