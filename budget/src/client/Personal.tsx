import { useState, useEffect } from "react";
import {
  Bell,
  BellOff,
  Mail,
  Monitor,
  Trash2,
  Palette,
  Globe,
  ReceiptText,
} from "lucide-react";
import { useBudget } from "./workspace";
import { AccountPicker } from "./Pickers";
import { configureFormat, describeError } from "./format";
import { Dialog } from "./shared";
import { request } from "../api";
import { clearFinances } from "../reset";

export function applyPreferences(key: string) {
  const get = (name: string) =>
    localStorage.getItem("budget-" + name + ":" + key) ?? "";
  const root = document.documentElement;
  root.dataset.theme = get("theme");
  root.dataset.density = get("density");
  configureFormat(get("language"), get("currency"));
}
export function Personal() {
  const { household, session, data, darkMode, changeDarkMode } = useBudget(),
    key = household.id + ":" + session.userId;
  const [, redraw] = useState(0);
  const defaultKey = "budget-default:" + key;
  const accountId = localStorage.getItem(defaultKey);
  function update(id: string, value: string) {
    localStorage.setItem(id, value);
    applyPreferences(key);
    redraw((i) => i + 1);
  }
  function select(name: string, title: string, options: string[][]) {
    const id = "budget-" + name + ":" + key;
    return (
      <label className="pref-line" key={name}>
        {title}
        <select
          value={localStorage.getItem(id) ?? options[0][0]}
          onChange={(e) => update(id, e.target.value)}
        >
          {options.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <section className="preferences device-settings">
      <h2>
        <Palette aria-hidden />
        Appearance
      </h2>
      <label className="pref-line">
        Theme
        <select
          value={darkMode ? "dark" : ""}
          onChange={(e) => changeDarkMode(e.target.value === "dark")}
        >
          <option value="">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
      {select("density", "Navigation and row spacing", [
        ["", "Standard"],
        ["compact", "Compact"],
      ])}
      <h2>
        <Globe aria-hidden />
        Regional formats
      </h2>
      {select("language", "Date and number format", [
        ["", "English (US)"],
        ["en-GB", "English (UK)"],
        ["de-DE", "Deutsch"],
        ["fr-FR", "Français"],
        ["es-ES", "Español"],
        ["ja-JP", "日本語"],
      ])}
      {select("currency", "Currency display", [
        ["", "Symbol"],
        ["code", "Currency code"],
      ])}
      <h2>
        <ReceiptText aria-hidden />
        Transaction defaults
      </h2>
      <label className="pref-line">
        Default account
        <AccountPicker
          label="Default account"
          empty="First available"
          value={
            data.accounts.find((a) => !a.archived && a.id === accountId)?.id ??
            ""
          }
          onChange={(id) => update(defaultKey, id)}
        />
      </label>
      {select("payment", "Payment method", [
        ["", "Ask each time"],
        ["Cash", "Cash"],
        ["Card", "Card"],
        ["Direct debit", "Direct debit"],
      ])}
      {select("fields", "Extra transaction fields", [
        ["hidden", "Hide"],
        ["", "Show"],
      ])}
      {select("archive", "Archived accounts", [
        ["", "Show"],
        ["hide", "Hide"],
      ])}
    </section>
  );
}
import { reminders, topics, type Topic, type Reminder } from "../reminders";
type Delivery = { available: boolean; topics: Topic[]; events: Reminder[] };
export function NotificationCenter({ panel = false }: { panel?: boolean }) {
  const { household, session, data, today, demo } = useBudget();
  const key = "budget-notifications:" + household.id + ":" + session.userId;
  const [enabled, set] = useState(localStorage.getItem(key) === "on"),
    [message, setMessage] = useState("");
  const [prefs, update] = useState<Delivery>({
    available: false,
    topics: [],
    events: [],
  });
  const [hidden, hide] = useState<Topic[]>(() =>
    JSON.parse(localStorage.getItem(key + "-hide") ?? "[]"),
  );
  const [busy, setBusy] = useState(false);
  const [version, reload] = useState(0);
  useEffect(() => {
    const refresh = () => {
      set(localStorage.getItem(key) === "on");
      hide(JSON.parse(localStorage.getItem(key + "-hide") ?? "[]"));
      reload((v) => v + 1);
    };
    window.addEventListener("budget-alerts", refresh);
    return () => window.removeEventListener("budget-alerts", refresh);
  }, []);
  useEffect(() => {
    if (demo || (!panel && !enabled)) return;
    let live = true;
    request<Delivery>(household.id, "/notifications")
      .then((v) => {
        if (live) update(v);
      })
      .catch((e) => {
        if (live) setMessage(describeError(e));
      });
    return () => {
      live = false;
    };
  }, [demo, enabled, household.id, panel, version, data.revision]);
  const list =
    panel || enabled
      ? [...reminders(data, today), ...prefs.events].filter(
          (e) => !hidden.includes(e.topic),
        )
      : [];
  useEffect(() => {
    if (
      panel ||
      !enabled ||
      !list.length ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    const previous = new Set<string>(
      JSON.parse(localStorage.getItem(key + "-sent") ?? "[]"),
    );
    const pending = list.filter((e) => !previous.has(e.id));
    if (!pending.length) return;
    try {
      new Notification("phooey! budget", {
        body: pending.length + " new household reminders",
        tag: key,
      });
      localStorage.setItem(
        key + "-sent",
        JSON.stringify([...previous, ...pending.map((p) => p.id)].slice(-1000)),
      );
    } catch {}
  }, [enabled, panel, key, list]);
  async function email(topic: Topic, checked: boolean) {
    setBusy(true);
    try {
      const values = checked
        ? [...prefs.topics, topic]
        : prefs.topics.filter((t) => t !== topic);
      update(
        await request<Delivery>(household.id, "/notifications", {
          topics: values,
        }),
      );
    } catch (e) {
      setMessage(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  if (!panel) return null;
  return (
    <section className="preferences">
      <h2>Reminders</h2>
      <table className="reminder-table">
        <thead>
          <tr>
            <th>Topic</th>
            <th>
              <Monitor aria-hidden="true" />
              In app
            </th>
            <th>
              <Mail aria-hidden="true" />
              Email
            </th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(topics) as Topic[]).map((t) => (
            <tr key={t}>
              <td>{topics[t]}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={topics[t] + " in app"}
                  checked={!hidden.includes(t)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? hidden.filter((h) => h !== t)
                      : [...hidden, t];
                    hide(next);
                    localStorage.setItem(key + "-hide", JSON.stringify(next));
                    window.dispatchEvent(new Event("budget-alerts"));
                  }}
                />
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={topics[t] + " by email"}
                  disabled={!prefs.available || busy}
                  checked={prefs.topics.includes(t)}
                  onChange={(e) => void email(t, e.target.checked)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!prefs.available && (
        <p className="muted">
          Email requires a hosted account with delivery enabled.
        </p>
      )}
      <p className="muted">
        Browser alerts mirror in-app reminders while Budget is open.
      </p>
      <button
        className="secondary"
        onClick={async () => {
          if (
            !enabled &&
            (typeof Notification === "undefined" ||
              (await Notification.requestPermission()) !== "granted")
          ) {
            setMessage("Allow notifications in your browser settings.");
            return;
          }
          localStorage.setItem(key, enabled ? "off" : "on");
          set(!enabled);
          window.dispatchEvent(new Event("budget-alerts"));
        }}
      >
        {enabled ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
        {enabled ? "Turn off notifications" : "Enable browser notifications"}
      </button>
      <p role="status">{message}</p>
      {list.length ? (
        list.map((item) => (
          <div className="pref-line" key={item.id}>
            {item.text}
          </div>
        ))
      ) : (
        <p>No reminders today.</p>
      )}
    </section>
  );
}
export function ClearData() {
  const { data, household, owner, refresh, replaceDemo, notice } = useBudget();
  const [dialog, set] = useState(false),
    [name, setName] = useState("");
  if (!owner) return null;
  return (
    <section>
      <div className="pref-line">
        <div>
          <h2>Clear financial data</h2>
          <p>
            Keep your household, members, preferences, categories, payees and
            reusable rules.
          </p>
        </div>
        <button
          className="secondary danger-action"
          onClick={() => {
            setName("");
            set(true);
          }}
        >
          <Trash2 aria-hidden="true" />
          Clear financial data
        </button>
      </div>
      {dialog && (
        <Dialog
          danger
          title="Start over?"
          close={() => set(false)}
          action="Clear financial data"
          onSave={async () => {
            if (name !== data.settings.name)
              throw Error("Enter the household name exactly.");
            if (replaceDemo) {
              const copy = structuredClone(data);
              clearFinances(copy);
              replaceDemo(copy);
            } else {
              const r = await request<{ cleanupPending: boolean }>(
                household.id,
                "/clear",
                { revision: data.revision, name },
              );
              await refresh();
              if (r.cleanupPending) {
                notice(
                  "Financial data cleared. Private file removal is pending and will retry automatically.",
                );
                return;
              }
            }
            notice(
              replaceDemo
                ? "Financial data cleared."
                : "Financial data cleared. Bank sync is disconnected.",
            );
          }}
        >
          <p>
            {data.accounts.length} accounts · {data.transactions.length}{" "}
            transactions · {data.bills.length} schedules ·{" "}
            {data.assets?.length ?? 0} assets
          </p>
          <p>
            This also removes budget targets, goals, saved views, templates,
            {!replaceDemo && "bank links, "} imports, backups and undo history.
            Download a backup first.
          </p>
          <label>
            Type “{data.settings.name}” to confirm
            <input
              required
              data-focus
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </Dialog>
      )}
    </section>
  );
}
