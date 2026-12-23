import { CalendarDialog, PeriodAccounts } from "./PeriodAccounts";
import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  CalendarDays,
  ChevronRight,
  Check,
  CircleUserRound,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Pencil,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  UserMinus,
  UserPlus,
  UsersRound,
  Wallet,
} from "lucide-react";
import * as api from "../api";
import type { Member, Role, Settings as Preferences } from "../model";
import { periodAt } from "../engine-calendar";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";
import { calendarDate, describeError, frequency, range } from "./format";

import "./settings.css";

const labels = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
const permissions = {
  owner: "Manages members, bank sync and backups.",
  editor: "Edits shared records and imports statements.",
  viewer: "Views all records and reports.",
};
function RoleIcon({ role }: { role: Role }) {
  const Icon = { owner: ShieldCheck, editor: Pencil, viewer: Eye }[role];
  return <Icon aria-hidden="true" className={"access-icon " + role} />;
}
const shortDate = (s: string) => calendarDate(s, true);
type Confirm = {
  title: string;
  body: string;
  action: string;
  run: () => Promise<void>;
};

function AccessList() {
  const {
    session,
    household: { id },
    data,
    notice,
  } = useBudget();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [links, setLinks] = useState<api.Invitation[]>([]);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<Confirm>();
  const [inviting, setInviting] = useState(false);
  const [role, setRole] = useState<Role>("viewer");
  const [send, mail] = useState(false),
    [delivery, sent] = useState("");
  const [email, setEmail] = useState("");
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [revision, reload] = useState(0);
  const refresh = useCallback(() => {
    setError("");
    reload((n) => n + 1);
  }, []);
  useEffect(() => {
    let live = true;
    Promise.all([api.members(id), api.invitations(id)])
      .then(([people, pending]) => {
        if (live) {
          setMembers(people);
          setLinks(pending);
        }
      })
      .catch((e) => {
        if (live) setError(describeError(e));
      });
    return () => {
      live = false;
    };
  }, [id, revision]);
  const editMember = (person: Member, next: Role | null) => {
    setConfirm({
      title: next
        ? "Change access for " + person.name + "?"
        : "Remove " + person.name + "?",
      body: next
        ? labels[next] + " access applies immediately. " + permissions[next]
        : "They will lose access to all household accounts, transactions and reports. Their past entries will remain.",
      action: next ? "Change role" : "Remove member",
      run: async () => {
        await api.changeRole(id, person.id, next);
        refresh();
        notice(next ? "Role updated." : "Member removed.");
      },
    });
  };
  return (
    <>
      <div className="pref-bar">
        <h2>Members</h2>
        <button
          type="button"
          className="primary"
          onClick={() => {
            setEmail("");
            setRole("viewer");
            setInviting(true);
          }}
        >
          <UserPlus />
          Invite member
        </button>
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}{" "}
          <button className="quiet" onClick={refresh}>
            Retry
          </button>
        </p>
      ) : !members ? (
        <p role="status">Loading members…</p>
      ) : (
        members.map((person) => (
          <div className="pref-line member" key={person.id}>
            <RoleIcon role={person.role} />
            <div>
              <strong>
                {person.id === session.userId
                  ? session.name + " (you)"
                  : person.name}
              </strong>
              <p className="muted">{permissions[person.role]}</p>
            </div>

            {person.role === "owner" ? (
              <strong>Owner</strong>
            ) : (
              <div className="row">
                <select
                  aria-label={"Role for " + person.name}
                  onChange={(e) => editMember(person, e.target.value as Role)}
                  value={person.role}
                >
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                </select>
                <button
                  className="danger-action"
                  title={"Remove " + person.name}
                  aria-label="Remove"
                  onClick={() => editMember(person, null)}
                >
                  <UserMinus aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        ))
      )}
      {links.length > 0 && (
        <>
          <h3>Pending invitations</h3>
          {links.map((link) => (
            <div key={link.id} className="pref-line">
              <div>
                <strong>
                  {link.recipient || "Private link"} · {labels[link.role]}
                </strong>
                <p className="muted">
                  Expires {new Date(link.expires * 1000).toLocaleString()}
                </p>
              </div>
              <button
                className="quiet"
                onClick={() =>
                  setConfirm({
                    title: "Revoke this invitation?",
                    body: "The link will stop working immediately.",
                    action: "Revoke link",
                    run: async () => {
                      await api.cancelInvite(id, link.id);
                      refresh();
                    },
                  })
                }
              >
                Revoke
              </button>
            </div>
          ))}
        </>
      )}
      {inviting && (
        <Dialog
          title="Invite someone"
          action="Create invitation"
          close={() => setInviting(false)}
          onSave={async () => {
            const result = await api.invite(id, email.trim(), role, send);
            sent(result.delivery ?? "");
            setCopied(false);
            setUrl(result.url);
            refresh();
          }}
        >
          <p>
            They’ll see your whole budget, including all past activity and
            balances
            {data.accounts.length
              ? " for " + data.accounts.map((a) => a.name).join(", ")
              : ""}
            .
          </p>
          {session.hosted ? (
            <label>
              Email address
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                maxLength={254}
              />
            </label>
          ) : (
            <p className="muted">
              Anyone with the link can join once. Share it privately with the
              intended person.
            </p>
          )}
          {session.hosted && (
            <label className="check">
              <input
                type="checkbox"
                checked={send}
                onChange={(e) => mail(e.target.checked)}
              />
              Email the invitation
            </label>
          )}
          <label>
            Role
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
          </label>
          <p className="muted">
            {permissions[role]}{" "}
            {session.hosted
              ? "Only this email can use the link. A new link replaces the previous one for that address."
              : ""}
          </p>
        </Dialog>
      )}
      {url && (
        <Dialog title="Your invitation is ready" close={() => setUrl("")}>
          <p>
            {delivery === "sent"
              ? "Invitation emailed to " + email + "."
              : (delivery === "failed" ? "Delivery failed. " : "") +
                "Share this link privately" +
                (session.hosted ? " with " + email : "") +
                "."}{" "}
            It expires in 24 hours. You won’t be able to see the link again
            after closing this window.
          </p>
          <label>
            Invitation link
            <input
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <button
            className="primary"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setCopied(true);
              } catch {
                notice(
                  "Select the link and copy it using your device’s copy command.",
                );
              }
            }}
          >
            {copied ? (
              <>
                <Check />
                Copied
              </>
            ) : (
              <>
                <Copy />
                Copy link
              </>
            )}
          </button>
        </Dialog>
      )}
      {confirm && (
        <Dialog
          title={confirm.title}
          close={() => setConfirm(undefined)}
          onSave={confirm.run}
          action={confirm.action}
        >
          <p>{confirm.body}</p>
        </Dialog>
      )}
    </>
  );
}

function Household({
  onRemoved,
  danger = false,
}: {
  onRemoved: () => void;
  danger?: boolean;
}) {
  const { session, household, data, owner, demo } = useBudget();
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="preferences">
      {!danger && (
        <>
          {" "}
          <section>
            <h2>{data.settings.name}</h2>
            <p className="muted">
              Members see all accounts, balances, transactions and reports.
              Finance and Invoicer stay separate.
            </p>
          </section>
          <section>
            {demo ? (
              <>
                <h2>Household access</h2>
                <p className="muted">
                  Sign in to your household to invite members and back up data.
                </p>
                {(["owner", "editor", "viewer"] as const).map((r) => (
                  <div key={r} className="pref-line access-role">
                    <RoleIcon role={r} />
                    <strong>{labels[r]}</strong>
                    <span className="muted">
                      {r === "owner"
                        ? "Manages members and backups."
                        : permissions[r]}
                    </span>
                  </div>
                ))}
              </>
            ) : owner ? (
              <AccessList />
            ) : (
              <>
                <h2>Your access</h2>
                <p className="row">
                  <RoleIcon role={household.role} />
                  {session.name} · {labels[household.role]}
                </p>
                <p className="muted">
                  {permissions[household.role]} Ask the Owner to change your
                  access or invite someone.
                </p>
              </>
            )}
          </section>
          {!owner && (
            <button
              className="danger-action"
              onClick={async () => {
                if (
                  window.confirm(
                    "Leave this household and lose access to its records?",
                  )
                ) {
                  try {
                    await api.request(household.id, "/leave", {});
                    onRemoved();
                  } catch (e) {
                    setError(describeError(e));
                  }
                }
              }}
            >
              Leave household
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
      {danger && owner && !demo && (
        <>
          <section>
            <div className="pref-line">
              <div>
                <h2>Export household data</h2>
                <p className="muted">
                  Save a JSON copy of your ledger, targets, schedules and rules.
                  Keep this file private. Access keys, invitations and bank
                  credentials are excluded.
                </p>
              </div>
              <button
                className="secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    await api.download(household.id);
                  } catch (e) {
                    setError(describeError(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Download />
                {busy ? "Exporting…" : "Export JSON"}
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </section>
          <section>
            <div className="pref-line">
              <div>
                <h2>Delete household</h2>
                <p className="muted">
                  Remove all Budget records and access for everyone here. This
                  leaves your other apps and subscriptions unchanged.
                </p>
              </div>
              <button
                className="secondary danger-action"
                onClick={() => {
                  setName("");
                  setDeleting(true);
                }}
              >
                Delete household
              </button>
            </div>
          </section>
          {deleting && (
            <Dialog
              danger
              title="Permanently delete household?"
              close={() => setDeleting(false)}
              action="Delete permanently"
              onSave={async () => {
                if (name !== data.settings.name)
                  throw Error("Enter the exact household name to confirm.");
                await api.deleteHousehold(household.id);
                onRemoved();
              }}
            >
              <p>
                This removes everyone’s access, stops sync and deletes all
                active records and staged files. The assignment will be retired.
                You can’t undo this in Budget.
              </p>
              <label>
                Type “{data.settings.name}” to confirm
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </Dialog>
          )}
        </>
      )}
    </div>
  );
}

import { CurrencyPicker, ZonePicker } from "./Pickers";
function PreferencesDialog({ close }: { close: () => void }) {
  const { data, save, notice } = useBudget();
  const [prefs, set] = useState<Preferences>(data.settings);
  const locked = !!(
    data.targets.length ||
    data.overrides.length ||
    data.goals?.length ||
    data.envelopes?.length ||
    data.funding?.length ||
    data.projects?.length ||
    data.bills.length
  );
  return (
    <Dialog
      title="Household settings"
      close={close}
      action="Save settings"
      onSave={async () => {
        await save({ kind: "settings", value: prefs });
        notice("Household settings saved.");
      }}
    >
      <label>
        Household name
        <input
          value={prefs.name}
          onChange={(e) => set({ ...prefs, name: e.target.value })}
          required
          maxLength={70}
        />
      </label>
      <div className="pair">
        <label>
          Time zone
          <ZonePicker
            label="Time zone"
            value={prefs.timeZone}
            required
            onChange={(timeZone) => set({ ...prefs, timeZone })}
          />
        </label>
        <label>
          Planning currency
          <CurrencyPicker
            label="Planning currency"
            disabled={locked}
            required
            value={prefs.currency}
            onChange={(currency) => set({ ...prefs, currency })}
          />
        </label>
      </div>
      <p className="muted">
        {locked ? "Your existing plans use this currency. " : ""}
        Accounts in other currencies stay separate from the budget.
      </p>
    </Dialog>
  );
}

function PeriodSettings() {
  const { data, edit, today, session, demo, open } = useBudget();
  const { settings } = data;
  const [panel, setPanel] = useState<"preferences" | "calendar">();
  const close = () => setPanel(undefined);
  const periods = [periodAt(data, today)];
  for (let i = 1; i < 3; i++) periods.push(periodAt(data, periods[i - 1].end));
  return (
    <div className="preferences">
      <section>
        <div className="pref-bar">
          <h2>Household settings</h2>
          {edit && (
            <button
              className="secondary"
              onClick={() => setPanel("preferences")}
            >
              <Pencil aria-hidden="true" />
              Edit settings
            </button>
          )}
        </div>
        <dl>
          {[
            ["Name", settings.name],
            ["Time zone", settings.timeZone.replaceAll("_", " ")],
            ["Planning currency", settings.currency],
          ].map(([term, value]) => (
            <div key={term} className="pref-line">
              <dt className="muted">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <div className="pref-bar">
          <h2>Budget periods</h2>
          {edit && (
            <button className="secondary" onClick={() => setPanel("calendar")}>
              <CalendarDays aria-hidden="true" />
              Change schedule
            </button>
          )}
        </div>
        <p className="muted">
          {frequency(settings.schedule)}{" "}
          {settings.schedule.anchor > today ? "starting" : "since"}{" "}
          {shortDate(settings.schedule.anchor)}. Each limit can repeat on its
          own schedule.
        </p>
        <ol className="period-list">
          {periods.map((p, i) => (
            <li className="pref-line" key={p.start}>
              <span className="muted">
                {["Current", "Next", "Following"][i]}
              </span>
              <strong>{range(p)}</strong>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <div className="pref-bar">
          <h2>Envelope funding</h2>
          {edit && (
            <button
              className="secondary"
              onClick={() => open(<PeriodAccounts initial="funding" />)}
            >
              <Wallet aria-hidden />
              Funding accounts
            </button>
          )}
        </div>
        <p className="muted">
          {data.funding?.[0]?.accounts.length
            ? data.funding[0].accounts.length +
              " selected · " +
              data.funding[0].days +
              " days of payments protected"
            : "Choose the cash accounts available to savings envelopes."}
        </p>
      </section>
      {panel === "preferences" && <PreferencesDialog close={close} />}
      {panel === "calendar" && <CalendarDialog close={close} />}
    </div>
  );
}
import type { ReactNode } from "react";
import { Personal, NotificationCenter, ClearData } from "./Personal";
import { DataTools } from "./DataTools";
import { Bank } from "./Imports";
import { Connections } from "./Connections";
import { source } from "./Access";
const tabs = [
  ["Account", CircleUserRound, "var(--blue)"],
  ["Preferences", SlidersHorizontal, "#8851dd"],
  ["Budget", Wallet, "#089867"],
  ["Household & sharing", UsersRound, "#c93486", "Sharing"],
  ["Connections", Plug, "#008da7"],
  ["Notifications", Bell, "#cd7400"],
  ["Data", Database, "#6359db"],
  ["Danger zone", TriangleAlert, "var(--red)"],
] as const;
export function Settings({
  homes,
  products,
  sharing,
  onRemoved,
}: {
  homes: ReactNode;
  products: ReactNode;
  sharing: boolean;
  onRemoved: () => void;
}) {
  const { session, demo, owner } = useBudget(),
    [active, set] = useState(
      sharing
        ? 3
        : location.hash.includes("connections")
          ? 4
          : location.hash.includes("notifications")
            ? 5
            : location.hash.endsWith("data")
              ? 6
              : location.hash.endsWith("periods")
                ? 2
                : 0,
    );
  const portal =
    session.accountUrl || (session.portal || "https://finance.phooey.foo") + "/cloud/account";
  return (
    <div className="settings-layout">
      <div className="tools-tabs" role="group" aria-label="Settings sections">
        {tabs.map(([label, Icon, color, short], i) => (
          <button
            key={label}
            aria-label={label}
            type="button"
            aria-pressed={active === i}
            onClick={() => set(i)}
          >
            <Icon aria-hidden="true" style={{ color }} />
            {short ?? label}
          </button>
        ))}
      </div>
      {active === 0 && (
        <div className="preferences account-settings">
          <section className="settings-identity">
            <CircleUserRound aria-hidden="true" />
            <div>
              <h2>{session.name}</h2>
              {demo && (
                <p className="muted">
                  Explore this household with sample data. Your changes reset
                  when you leave.
                </p>
              )}
              {session.hosted || demo ? (
                <p>
                  <a className="settings-link" href={portal}>
                    {session.budgetOnly ? "Budget sign-in settings" : "phooey! account settings"} <ExternalLink aria-hidden="true" />
                  </a>
                </p>
              ) : (
                <p>
                  Self-hosted access uses a private sign-in key.{" "}
                  {owner
                    ? "Rotate ADMIN_KEY in the Worker settings to change the owner key."
                    : "Ask the owner to revoke and reissue your key if it is lost."}
                </p>
              )}
            </div>
          </section>
          <section className="settings-shortcuts">
            {(
              [
                [1, "Appearance, currency and transaction defaults"],
                [3, "Household members and permissions"],
                [6, "Import, export and spreadsheet templates"],
              ] as const
            ).map(([i, detail]) => {
              const [label, Icon, color] = tabs[i];
              return (
                <button key={i} type="button" onClick={() => set(i)}>
                  <Icon style={{ color }} aria-hidden="true" />
                  <span>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </span>
                  <ChevronRight aria-hidden="true" />
                </button>
              );
            })}
          </section>
          {products}
          <section className="row">
            <a className="settings-link" href={source}>
              Source on GitHub <ExternalLink aria-hidden="true" />
            </a>
            <a
              className="settings-link"
              href={import.meta.env.BASE_URL + "LICENSE.txt"}
            >
              <FileText aria-hidden="true" />
              License
            </a>
          </section>
        </div>
      )}
      {active === 1 && <Personal />}
      {active === 2 && <PeriodSettings />}
      {active === 3 && (
        <div className="preferences">
          {session.households.length > 1 && (
            <section>
              <h2>Switch household</h2>
              {homes}
            </section>
          )}
          <Household onRemoved={onRemoved} />
        </div>
      )}
      {active === 4 && (
        <div className="connection-settings">
          <Bank />
          <Connections />
        </div>
      )}
      {active === 5 && <NotificationCenter panel />}
      {active === 6 && <DataTools />}
      {active === 7 && (
        <div className="preferences">
          {owner ? (
            <>
              <ClearData />
              <Household danger onRemoved={onRemoved} />
            </>
          ) : (
            <p>Only the Owner can clear or delete this household.</p>
          )}
          {demo && <p>Permanent deletion is unavailable in the sample.</p>}
          {session.hosted && (
            <section>
              <h2>Close suite account</h2>
              <p>This affects Finance, Invoicer and Budget.</p>
              <a href={portal + "#closure"}>Review account closure</a>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
