import {
  invoicePath,
  currentPath,
  bundled,
  loginUrl,
  budgetUrl as configuredBudgetUrl,
  financeUrl,
} from "./paths";
import {
  StrictMode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  FileText,
  Users,
  Palette,
  Settings,
  Code2,
  LogOut,
  ArrowRight,
  PanelLeftOpen,
  PanelLeftClose,
  Building2,
  CircleUserRound,
  Wallet,
  Landmark,
  Monitor,
  Moon,
  Sun,
  Ellipsis,
  Check,
  X,
  ChevronDown,
  Plus,
} from "lucide-react";
import { api, body, setCsrf, setBusiness } from "./api";
import { Editor } from "./editor";
import { Invoices, blankList } from "./invoices";
import { Modal } from "./components";
import { Customers, Presets, SettingsPage } from "./pages";
import { ApiPage } from "./api-page";
import "../suite/shell.css";
import "./fonts.css";
import "./styles.css";
import "./workspace.css";
import "./invoice-editor.css";
import "./pickers.css";

const nav = [
  { path: "/", label: "Invoices", icon: FileText },
  { path: "/customers", label: "Customers", icon: Users },
  { path: "/presets", label: "Branding presets", icon: Palette },
  { path: "/settings", label: "Business settings", icon: Settings },
  { path: "/api", label: "API & MCP", icon: Code2 },
];
const themeChoices = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [budgetUrl, setBudgetUrl] = useState("");
  const [accountUrl, setAccountUrl] = useState("");
  const [businesses, setBusinesses] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [businessId, setBusinessId] = useState(
    localStorage.getItem("invoicer-business") || "default",
  );
  const [businessName, setBusinessName] = useState("");
  const [collapsed, setCollapsed] = useState(
    localStorage.getItem("invoicer-sidebar") === "collapsed",
  );
  const [theme, setTheme] = useState(
    themeChoices.find(
      (t) => t.value === localStorage.getItem("invoicer-theme"),
    ) ?? themeChoices[0],
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme.value;
    localStorage.setItem("invoicer-theme", theme.value);
  }, [theme]);
  const [expired, setExpired] = useState(false);
  const listView = useRef(blankList);
  const [addingBusiness, setAddingBusiness] = useState(false);
  const [businessBusy, setBusinessBusy] = useState(false);
  useEffect(() => {
    if (!authenticated) return;
    let active = true;
    const refresh = () =>
      api<{ items: { id: string; name: string }[] }>("/businesses")
        .then((r) => {
          if (!active) return;
          setBusinesses(r.items);
          if (!r.items.some((b) => b.id === businessId)) {
            listView.current = blankList;
            setBusinessId("default");
            setBusiness("default");
          }
        })
        .catch((e) => notify(e.message, true));
    void refresh();
    window.addEventListener("business-updated", refresh);
    return () => {
      active = false;
      window.removeEventListener("business-updated", refresh);
    };
  }, [authenticated, businessId]);
  const [checking, setChecking] = useState(true);
  const [path, setPath] = useState(currentPath());
  const draftDirty = useRef(false);
  const [newInvoiceKey, setNewInvoiceKey] = useState(0);
  const acceptedPath = useRef(currentPath());
  const entry = useRef<number>(history.state?.invoiceEntry ?? 0);
  function canLeaveDraft() {
    return (
      !draftDirty.current ||
      window.confirm("Leave this invoice? Unsaved changes will be lost.")
    );
  }
  const [mobileMenu, setMobileMenu] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    error: boolean;
    target: Element;
  }>();
  const notify = (message: string, error = false) =>
    setToast({
      message,
      error,
      target:
        (error && document.querySelector("dialog.modal:modal")) ||
        document.body,
    });
  useEffect(() => {
    const timer = toast
      ? setTimeout(() => setToast(undefined), toast.error ? 12000 : 5000)
      : undefined;
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    history.replaceState({ ...history.state, invoiceEntry: entry.current }, "");
    api<{ csrfToken: string; accountUrl?: string; budgetAccess?: boolean }>("/auth/session")
      .then((r) => {
        setCsrf(r.csrfToken);
        setAccountUrl(r.accountUrl ?? "");
        setBudgetUrl(!r.accountUrl || r.budgetAccess ? configuredBudgetUrl : "");
        setAuthenticated(true);
      })
      .catch(() => {})
      .finally(() => setChecking(false));
    const pop = (event: PopStateEvent) => {
      const next = currentPath();
      const nextEntry = event.state?.invoiceEntry;
      if (next === acceptedPath.current) {
        if (typeof nextEntry === "number") entry.current = nextEntry;
        return;
      }
      if (!canLeaveDraft()) {
        if (typeof nextEntry === "number" && nextEntry !== entry.current) {
          history.go(entry.current - nextEntry);
        } else {
          history.pushState(
            { invoiceEntry: entry.current },
            "",
            invoicePath(acceptedPath.current),
          );
        }
        return;
      }
      entry.current = nextEntry ?? entry.current;
      acceptedPath.current = next;
      setPath(next);
      setMobileMenu(false);
    };
    const expire = () => {
      if (draftDirty.current) {
        setExpired(true);
        return;
      }
      listView.current = blankList;
      if (bundled) {
        location.assign("/");
        return;
      }
      setAuthenticated(false);
      setCsrf("");
      notify("Your session expired. Sign in again.", true);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("session-expired", expire);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("session-expired", expire);
    };
  }, []);
  function navigate(next: string) {
    if (next === "/new") setNewInvoiceKey((value) => value + 1);
    acceptedPath.current = next;
    entry.current += 1;
    history.pushState({ invoiceEntry: entry.current }, "", invoicePath(next));
    setPath(next);
    setMobileMenu(false);
  }
  function goHome() {
    if (canLeaveDraft()) navigate("/");
  }
  const editor = path === "/new" || path.startsWith("/invoices/");
  const current = editor ? "/" : path;
  useLayoutEffect(() => {
    if (current !== "/" || editor) window.scrollTo(0, 0);
  }, [path, newInvoiceKey]);
  const selectedBusiness =
    businesses.find((b) => b.id === businessId)?.name || "My business";
  const destinations = nav.map((n) => (
    <a
      key={n.path}
      href={invoicePath(n.path)}
      aria-label={n.label}
      title={collapsed ? n.label : undefined}
      aria-current={current === n.path ? "page" : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (canLeaveDraft()) navigate(n.path);
      }}
    >
      <n.icon size={19} />
      <span>{n.label}</span>
    </a>
  ));
  const switches = (budgetUrl || financeUrl || accountUrl) && (
    <nav className="app-links" aria-label="Other apps">
      {budgetUrl && (
        <a href={budgetUrl} title="Budget" aria-label="Budget">
          <Wallet size={18} />
          <span>Budget</span>
          <ArrowRight size={15} />
        </a>
      )}
      {accountUrl && (
        <a href={accountUrl} aria-label="Phooey account" title="Phooey account">
          <CircleUserRound size={18} /><span>Account</span><ArrowRight size={15} />
        </a>
      )}
      {financeUrl && (
        <a href={financeUrl} title="Finance" aria-label="Finance">
          <Landmark size={18} />
          <span>Finance</span>
          <ArrowRight size={15} />
        </a>
      )}
    </nav>
  );
  const signOut = (
    <button
      className="logout"
      aria-label="Sign out"
      title="Sign out"
      onClick={async () => {
        if (!canLeaveDraft()) return;
        try {
          await api("/auth/logout", { method: "POST" });
          listView.current = blankList;
          setMobileMenu(false);
          if (bundled) location.assign("/");
          else {
            setAuthenticated(false);
            setCsrf("");
          }
        } catch (error) {
          notify((error as Error).message, true);
        }
      }}
    >
      <LogOut size={17} />
      <span>Sign out</span>
    </button>
  );
  const themePicker = (
    <label className="theme-picker" title="Appearance">
      <theme.icon size={18} />
      <span>{theme.label}</span>
      <select
        aria-label="Appearance"
        value={theme.value}
        onChange={(e) =>
          setTheme(themeChoices.find((t) => t.value === e.target.value)!)
        }
      >
        {themeChoices.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
    </label>
  );
  function switchBusiness(id: string, target: string) {
    listView.current = blankList;
    setBusiness(id);
    setBusinessId(id);
    navigate(target);
    window.scrollTo(0, 0);
  }
  return (
    <>
      {checking ? (
        <div className="app-loading">
          <span className="brand-mark">
            <FileText size={22} />
          </span>
          Getting things ready…
        </div>
      ) : !authenticated ? (
        <Login
          onLogin={(csrf) => {
            setCsrf(csrf);
            setAuthenticated(true);
          }}
        />
      ) : (
        <div
          className={`invoice-app${editor ? " invoice-app-editor" : ""}${collapsed ? " is-collapsed" : ""}`}
        >
          <aside className="suite-nav">
            <div className="nav-heading">
              <Wordmark onHome={goHome} />
              <button
                className="icon-button"
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!collapsed}
                aria-controls="invoice-nav"
                onClick={() => {
                  localStorage.setItem(
                    "invoicer-sidebar",
                    collapsed ? "expanded" : "collapsed",
                  );
                  setCollapsed(!collapsed);
                }}
              >
                {collapsed ? (
                  <PanelLeftOpen size={19} />
                ) : (
                  <PanelLeftClose size={19} />
                )}
              </button>
            </div>
            <nav id="invoice-nav" aria-label="Workspace">
              {destinations}
            </nav>
            {switches}
            <div className="nav-bottom">
              {themePicker}
              {signOut}
            </div>
          </aside>
          <div className="invoice-main">
            <header className="workspace-context">
              <Wordmark onHome={goHome} />
              <label className="business-switcher" title={selectedBusiness}>
                <Building2 size={17} />
                <strong>{selectedBusiness}</strong>
                <ChevronDown size={16} />
                <select
                  aria-label="Business"
                  id="business-switch"
                  value={businessId}
                  onChange={(e) => {
                    if (canLeaveDraft())
                      switchBusiness(
                        e.target.value,
                        path === "/api" ? "/api" : "/",
                      );
                  }}
                >
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="text-button"
                aria-label="Add business"
                title="Add business"
                onClick={() => setAddingBusiness(true)}
              >
                <Plus size={16} />
                <span>Add business</span>
              </button>
            </header>
            <main key={businessId + path + newInvoiceKey}>
              {path === "/new" || path.startsWith("/invoices/") ? (
                <Editor
                  key={path}
                  id={
                    path.startsWith("/invoices/")
                      ? path.split("/")[2]
                      : undefined
                  }
                  navigate={navigate}
                  onDirtyChange={(dirty) => {
                    draftDirty.current = dirty;
                  }}
                  onDraftCreated={(next) => {
                    acceptedPath.current = next;
                    history.replaceState(history.state, "", invoicePath(next));
                  }}
                  notify={notify}
                />
              ) : path === "/customers" ? (
                <Customers navigate={navigate} notify={notify} />
              ) : path === "/presets" ? (
                <Presets navigate={navigate} notify={notify} />
              ) : path === "/settings" ? (
                <SettingsPage navigate={navigate} notify={notify} />
              ) : path === "/api" ? (
                <ApiPage notify={notify} business={selectedBusiness} />
              ) : (
                <Invoices navigate={navigate} notify={notify} view={listView} />
              )}
            </main>
            <footer className="suite-footer">
              <a
                href={invoicePath("/LICENSE.txt")}
                target="_blank"
                rel="noreferrer"
              >
                AGPL-3.0 license
              </a>
              <span aria-hidden="true"> · </span>
              <a href="https://legal.phooey.foo/contact/" target="_blank" rel="noreferrer">Contact</a>
            </footer>
          </div>
          <nav className="mobile-tabs" aria-label="Main">
            {destinations.slice(0, 2)}
            <button
              onClick={() => {
                if (canLeaveDraft()) navigate("/new");
              }}
              aria-label="Start a new invoice"
            >
              <Plus size={20} />
              <span>New</span>
            </button>
            <button
              onClick={() => setMobileMenu(true)}
              aria-label="More"
              aria-haspopup="dialog"
              aria-expanded={mobileMenu}
              aria-current={
                current !== "/" && current !== "/customers" ? "page" : undefined
              }
            >
              <Ellipsis size={20} />
              <span>More</span>
            </button>
          </nav>
          {mobileMenu && (
            <Modal title="More" onClose={() => setMobileMenu(false)}>
              <div className="more-nav">
                <nav aria-label="More destinations">
                  {destinations.slice(2)}
                </nav>
                {switches}
                <div className="nav-bottom">
                  {themePicker}
                  {signOut}
                </div>
              </div>
            </Modal>
          )}
          {addingBusiness && (
            <Modal
              title="Add business"
              onClose={() => {
                if (!businessBusy) setAddingBusiness(false);
              }}
            >
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!canLeaveDraft()) return;
                  setBusinessBusy(true);
                  try {
                    const b = await api<{ id: string; name: string }>(
                      "/businesses",
                      { method: "POST", body: body({ name: businessName }) },
                    );
                    setBusinesses((old) => [...old, b]);
                    setBusinessName("");
                    setAddingBusiness(false);
                    switchBusiness(b.id, "/settings");
                  } catch (error) {
                    notify((error as Error).message, true);
                  } finally {
                    setBusinessBusy(false);
                  }
                }}
              >
                <label className="field">
                  <span>Business name</span>
                  <input
                    autoFocus
                    maxLength={200}
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                  />
                </label>
                <p>
                  Each business has its own customers, invoice numbers, and
                  branding.
                </p>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => setAddingBusiness(false)}
                    disabled={businessBusy}
                  >
                    Cancel
                  </button>
                  <button
                    className="button primary"
                    disabled={businessBusy || !businessName.trim()}
                  >
                    Create business
                  </button>
                </div>
              </form>
            </Modal>
          )}
          {expired && (
            <Modal
              title="Your session expired"
              onClose={() => setExpired(false)}
            >
              <p>
                Your edits are still here. Sign in again in a separate tab, then
                return to reconnect and save.
              </p>
              <div className="modal-actions">
                <a
                  className="button"
                  target="_blank"
                  rel="noreferrer"
                  href={loginUrl}
                >
                  Sign in <ArrowRight size={16} />
                </a>
                <button
                  className="button primary"
                  onClick={async () => {
                    try {
                      const session = await api<{ csrfToken: string }>(
                        "/auth/session",
                      );
                      setCsrf(session.csrfToken);
                      setExpired(false);
                      notify("Reconnected.");
                    } catch {
                      notify("Sign in again before reconnecting.", true);
                    }
                  }}
                >
                  Reconnect
                </button>
              </div>
            </Modal>
          )}
        </div>
      )}
      {toast &&
        createPortal(
          <div
            className={`toast ${toast.error ? "error" : ""}`}
            role={toast.error ? "alert" : "status"}
          >
            {toast.error ? <X size={18} /> : <Check size={18} />}
            <span>{toast.message}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setToast(undefined)}
            >
              <X size={16} />
            </button>
          </div>,
          toast.target,
        )}
    </>
  );
}
function Wordmark({ onHome }: { onHome?: () => void }) {
  return (
    <div className={onHome ? "suite-brand" : "login-wordmark"}>
      <a href="https://phooey.foo/" aria-label="Phooey home">
        <img src={invoicePath("/phooey-wordmark.svg")} alt="phooey!" />
      </a>
      <a
        href={invoicePath("/")}
        onClick={(event) => {
          if (!onHome) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          onHome();
        }}
      >
        invoicer
      </a>
    </div>
  );
}

function Login({ onLogin }: { onLogin: (csrf: string) => void }) {
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function login(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api<{ csrfToken: string }>("/auth/login", {
        method: "POST",
        body: body({ key }),
      });
      setKey("");
      onLogin(r.csrfToken);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (bundled)
    return (
      <main className="invoice-login">
        <div className="login-form">
          <Wordmark />
          <h1>Sign in to Invoicer</h1>
          <a className="button primary" href={loginUrl}>
            Continue to sign in <ArrowRight size={17} />
          </a>
        </div>
      </main>
    );
  return (
    <main className="invoice-login">
      <form className="login-form" onSubmit={(e) => void login(e)}>
        <Wordmark />
        <h1>Sign in to Invoicer</h1>
        <p>Create invoices, download PDFs, and track payments.</p>
        <label className="field">
          <span>Admin key</span>
          <input
            name="key"
            type={visible ? "text" : "password"}
            required
            autoComplete="current-password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="button"
          onClick={() => setVisible(!visible)}
        >
          {visible ? "Hide admin key" : "Show admin key"}
        </button>
        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}
        <button className="button primary full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
          <ArrowRight size={17} />
        </button>
        <a href={invoicePath("/LICENSE.txt")} target="_blank" rel="noreferrer">
          AGPL-3.0 license
        </a>
      </form>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
