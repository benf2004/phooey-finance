import { useState, useEffect } from "react";
import { request } from "../api";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";
import { describeError, money } from "./format";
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
  approvals: {
    id: string;
    grant_id: string;
    payload: string;
    expires: number;
    revision: number;
  }[];
};
const stamp = (secs: number) => new Date(secs * 1000).toLocaleString();
function ChangePreview({ payload }: { payload: string }) {
  const preview = JSON.parse(payload);
  const { before, after } = preview;
  return (
    <>
      <p>
        {preview.changedCount} changed transactions · {before.period.start}
      </p>
      <table className="valuation-table">
        <thead>
          <tr>
            <th>Current period</th>
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {["income", "expenses", "remaining"].map((k) => (
            <tr key={k}>
              <th>{k[0].toUpperCase() + k.slice(1)}</th>
              <td>{money(before[k], before.currency)}</td>
              <td>{money(after[k], after.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>Review requested edits and up to 100 changed entries</summary>
        <pre className="approval">{JSON.stringify(preview, null, 2)}</pre>
      </details>
    </>
  );
}
export function Connections() {
  const { demo, edit, household, data } = useBudget();
  const [status, set] = useState<Status>(),
    [creating, create] = useState(false),
    [label, name] = useState(""),
    [secret, show] = useState(""),
    [error, fail] = useState(""),
    [granted, grant] = useState<string[]>([]),
    [days, setDays] = useState(30);
  const pending = status?.consent;
  async function reload() {
    if (!demo)
      try {
        set(await request<Status>(household.id, "/connections"));
      } catch (e) {
        fail(describeError(e));
      }
  }
  useEffect(() => {
    void reload();
  }, [household.id]);
  async function perform(action: string, id?: string) {
    fail("");
    try {
      const r = await request<{ redirect?: string; token?: string }>(
        household.id,
        "/connections",
        {
          action,
          id,
          label,
          scopes: action === "deny" ? [] : granted,
          days,
          client: pending?.client,
        },
      );
      if (r.redirect) {
        location.assign(r.redirect);
        return;
      }
      if (r.token) show(r.token);
      await reload();
    } catch (e) {
      fail(describeError(e));
    }
  }
  return (
    <section>
      <div className="pref-bar">
        <h2>Assistant connections</h2>
        {!demo && (
          <div className="row">
            <button onClick={reload}>Refresh</button>
            <button
              className="secondary"
              onClick={() => {
                grant([]);
                name("");
                create(true);
              }}
            >
              New token
            </button>
          </div>
        )}
      </div>
      <p>Connect an MCP client with OAuth or a private token.</p>
      <code>{location.origin + import.meta.env.BASE_URL + "mcp"}</code>
      {demo && (
        <p className="muted">Sign in to your own household to grant access.</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status?.grants.map((g) => (
        <div key={g.id} className="pref-line">
          <div>
            <strong>{g.label}</strong>
            <p>{g.scopes.split(" ").join(" · ")}</p>
            <small>
              {g.last_used ? "Used " + stamp(g.last_used) : "Unused"} · Expires{" "}
              {stamp(g.expires)}
            </small>
          </div>
          <button
            className="quiet danger-action"
            onClick={() => perform("revoke", g.id)}
          >
            Revoke
          </button>
        </div>
      ))}
      {(pending || creating) && (
        <Dialog
          title={
            pending ? "Authorize " + pending.label + "?" : "Create MCP token"
          }
          close={() => (pending ? void perform("deny") : create(false))}
          onSave={async () => {
            const r = await request<{ redirect?: string; token?: string }>(
              household.id,
              "/connections",
              {
                action: pending ? "consent" : "create",
                client: pending?.client,
                label,
                scopes: granted,
                days,
              },
            );
            if (r.redirect) {
              set(undefined);
              location.assign(r.redirect);
              return false;
            }
            if (r.token) show(r.token);
            grant([]);
            await reload();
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
                onChange={(e) => name(e.target.value)}
              />
            </label>
          )}
          <p>
            Read all financial records in <strong>{data.settings.name}</strong>.
            Only allow clients you trust.
          </p>
          <div className="pair">
            {edit &&
              ["transactions", "rules", "targets", "schedules"].map((item) => {
                const scope = item + ":write";
                return (
                  (!pending || pending.requested.includes(scope)) && (
                    <label className="check" key={item}>
                      <input
                        type="checkbox"
                        checked={granted.includes(scope)}
                        onChange={(e) =>
                          grant(
                            e.target.checked
                              ? [...granted, scope]
                              : granted.filter((s) => s !== scope),
                          )
                        }
                      />
                      Edit {item}
                    </label>
                  )
                );
              })}
          </div>
          <label>
            Expires in days
            <input
              type="number"
              required
              min={1}
              max={90}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </label>
        </Dialog>
      )}
      {secret && (
        <Dialog title="Save your token" close={() => show("")}>
          <p>Copy it now. Budget won’t display it again.</p>
          <textarea
            readOnly
            value={secret}
            onFocus={(e) => e.target.select()}
          />
          <button type="button" className="primary" onClick={() => show("")}>
            Done
          </button>
        </Dialog>
      )}
      {status?.approvals.map((a) => (
        <section key={a.id}>
          <h3>
            {status.grants.find((g) => g.id === a.grant_id)?.label} requests a
            change
          </h3>
          <small>Expires {stamp(a.expires)}</small>
          <ChangePreview payload={a.payload} />
          <button className="secondary" onClick={() => perform("reject", a.id)}>
            Reject
          </button>
          <button
            className="primary"
            disabled={!edit || a.revision !== data.revision}
            onClick={() => perform("approve", a.id)}
          >
            Approve these changes
          </button>
        </section>
      ))}
      {!!status?.audit.length && (
        <details>
          <summary>Recent activity</summary>
          {status.audit.map((a, i) => (
            <div className="pref-line" key={i}>
              {a.label} · {a.operation} <small>{stamp(a.occurred)}</small>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
