import type { Payee } from "../shared/payees";
import React, {
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import {
  LayoutDashboard,
  Plug,
  FileText,
  Shapes,
  Ellipsis,
  ArrowUpRight,
  PanelLeftClose,
  PanelLeftOpen,
  Building2,
  Wallet,
  ArrowLeftRight,
  Landmark,
  Tags,
  Calculator,
  Sun,
  Moon,
  Search,
  LogIn,
  LogOut,
  Menu,
  X,
  User,
  Users,
  ShieldCheck,
  CheckCircle2,
} from "lucide-react";
import "./styles.css";
import "./workspace.css";
import "../../../invoicer/src/suite/shell.css";
import "./finance.css";
import { canLeaveTransaction } from "./FinancePanel";
import { api, post } from "./api";
import {
  isPreview,
  privateLink,
  signInEvent,
  signInUrl,
  workspaceHref,
  workspaceLocation,
} from "./preview";
import { Button, Field, Loading, ErrorNotice, Modal } from "./ui";
import { WorkspaceContext } from "./context";
import { createAppearanceAutosave } from "./appearance-autosave";
import { TransferScanStatus } from "./TransferScanStatus";
import type { TransferProgress } from "../shared/transfers";
import { AppearanceSaveStatus } from "./AppearanceSaveStatus";
import type { Account, Category } from "../shared/models";
import {
  defaultTransactionAppearance,
  type TransactionAppearance,
} from "../shared/transaction-appearance";
const Overview = lazy(() => import("./pages/Overview"));
const Transactions = lazy(() => import("./pages/Transactions"));
const AttachmentDocumentPage = lazy(() => import("./AttachmentDocumentPage"));
const Payees = lazy(() => import("./Payees"));
const Accounts = lazy(() => import("./pages/Accounts"));
const Categories = lazy(() => import("./pages/Categories"));
const Taxes = lazy(() => import("./pages/Taxes"));
const Connections = lazy(() => import("./pages/Connections"));
const Settings = lazy(() => import("./pages/Settings"));
const nav = [
  { path: "/", name: "Overview", icon: LayoutDashboard },
  { path: "/transactions", name: "Transactions", icon: ArrowLeftRight },
  { path: "/accounts", name: "Accounts", icon: Landmark },
  { path: "/payees", name: "Payees", icon: Users },
  { path: "/categories", name: "Categories & rules", icon: Shapes },
  { path: "/tags", name: "Tags", icon: Tags },
  { path: "/taxes", name: "Tax planner", icon: Calculator },
  { path: "/connections", name: "Connections", icon: Plug },
];
function Wordmark({ onHome }: { onHome?: () => void }) {
  return (
    <div className="wordmark">
      <div className="brand-lockup">
        <a href="https://phooey.foo/" aria-label="Phooey home">
          <picture>
            <source
              media="(prefers-color-scheme: dark)"
              srcSet="/business/assets/phooey-dark.svg"
            />
            <img src="/business/assets/phooey.svg" alt="phooey!" />
          </picture>
        </a>
        <a
          href={workspaceHref("/")}
          onClick={(event) => {
            if (!onHome) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
              return;
            event.preventDefault();
            onHome();
          }}
        >
          finance
        </a>
      </div>
    </div>
  );
}
function Login({ onLogin }: { onLogin: () => void }) {
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<"key" | "password" | null>(null);
  useEffect(() => {
    api<{ mode: "key" | "password" }>("/login-method")
      .then((r) => setMode(r.mode))
      .catch(() => setMode("password"));
  }, []);
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  return (
    <main className="login-page">
      <div className="login-form">
        <div className="login-box">
          <Wordmark />
          <h2>Sign in</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy || !mode) return;
              setBusy(true);
              setError(null);
              const form = new FormData(e.currentTarget);
              try {
                await post("/login", {
                  username: form.get("username") ?? "",
                  password: form.get("password"),
                });
                onLogin();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {mode === "password" && (
              <Field label="Username">
                <input
                  name="username"
                  autoComplete="username"
                  required
                  autoFocus
                />
              </Field>
            )}
            {mode && (
              <div className="field">
                <label htmlFor="login-secret">
                  {mode === "key" ? "Admin key" : "Password"}
                </label>
                <input
                  id="login-secret"
                  name="password"
                  type={visible ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus={mode === "key"}
                  required
                />
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? "Hide" : "Show"}{" "}
                  {mode === "key" ? "admin key" : "password"}
                </button>
              </div>
            )}
            <ErrorNotice error={error} />
            <Button busy={busy} disabled={!mode} type="submit">
              {busy ? "Signing in…" : "Sign in"}
            </Button>
            {mode && (
              <details>
                <summary>
                  {mode === "key" ? "Lost your admin key?" : "Forgot password?"}
                </summary>
                <p>
                  Ask the deployment owner to reset the{" "}
                  {mode === "key" ? "admin key" : "administrator password"} in
                  the server configuration.
                </p>
              </details>
            )}
          </form>
        </div>
      </div>
    </main>
  );
}
function OAuthConsent() {
  const [data, setData] = useState<{
      name: string;
      scopes: string[];
      redirect: string;
    } | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<typeof data>("/oauth/request" + location.search)
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);
  async function decide(approved: boolean) {
    setBusy(true);
    try {
      const result = await post<{ redirect: string }>("/oauth/authorize", {
        query: location.search.slice(1),
        approved,
      });
      location.assign(result.redirect);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="consent panel">
      <ShieldCheck size={32} />
      <h1>Connect your assistant</h1>
      {data && (
        <>
          <p>
            <strong>{data.name}</strong> is requesting access to this workspace.
          </p>
          <ul>
            {data.scopes.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <p className="muted">
            You can revoke access in Connections at any time.
          </p>
          <div className="actions">
            <Button
              variant="secondary"
              busy={busy}
              onClick={() => decide(false)}
            >
              Decline
            </Button>
            <Button busy={busy} onClick={() => decide(true)}>
              Authorize connection
            </Button>
          </div>
        </>
      )}
      <ErrorNotice error={error} />
    </div>
  );
}
function PreviewDialog({ info, close }: { info: boolean; close: () => void }) {
  return (
    <Modal
      title={info ? "Dashboard preview" : "Sign in required"}
      onClose={close}
    >
      <div className="form-stack">
        <p>
          {info
            ? "Explore the dashboard with fictional data."
            : "Sign in to use this feature in your own workspace."}{" "}
          Changes to the sample data stay in this tab and reset when you reload.
        </p>
        <div className="actions">
          <a className="button primary" href={signInUrl}>
            Sign in
          </a>
          <a className="button secondary" href="/cloud/signup">
            Start free trial
          </a>
          {info && (
            <a className="button ghost" href={workspaceHref("/")}>
              Reset preview
            </a>
          )}
        </div>
      </div>
    </Modal>
  );
}

function App() {
  const [previewDialog, setPreviewDialog] = useState<"info" | "signin" | null>(
    null,
  );
  useEffect(() => {
    if (!isPreview) return;
    const open = () => setPreviewDialog("signin");
    window.addEventListener(signInEvent, open);
    return () => window.removeEventListener(signInEvent, open);
  }, []);
  const sidebarRef = useRef<HTMLElement>(null);
  const navigationOpener = useRef<HTMLButtonElement>(null);
  const [compactNavigation, setCompactNavigation] = useState(
    () => matchMedia("(max-width: 850px)").matches,
  );
  const [session, setSession] = useState<{
      hosted?: boolean;
      keyAuth?: boolean;
      invoicerUrl?: string;
      budgetUrl?: string;
      accountUrl?: string;
      mcpUrl?: string;
      transferProgress?: TransferProgress;
      username: string;
      displayName: string;
      transactionAppearance: TransactionAppearance;
      demo: boolean;
      logoDevKey?: string;
      sourceUrl: string;
    } | null>(null),
    [ready, setReady] = useState(false),
    [version, setVersion] = useState(0),
    [accounts, setAccounts] = useState<Account[]>([]),
    [payees, setPayees] = useState<Payee[]>([]),
    [categories, setCategories] = useState<Category[]>([]),
    [path, setPath] = useState(workspaceLocation),
    [toast, setToast] = useState(""),
    [mobile, setMobile] = useState(false),
    [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
      try {
        return localStorage.getItem("phooey-sidebar-collapsed") === "true";
      } catch {
        return false;
      }
    }),
    [theme, setTheme] = useState<"light" | "dark">(() => {
      const saved = localStorage.getItem("phooey-theme");
      return saved === "light" || saved === "dark"
        ? saved
        : matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    });
  const refresh = () => setVersion((v) => v + 1);
  useEffect(() => {
    const query = matchMedia("(max-width: 850px)");
    const update = () => {
      setCompactNavigation(query.matches);
      if (!query.matches) setMobile(false);
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!mobile || !compactNavigation) return;
    const sidebar = sidebarRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sidebar?.querySelector<HTMLButtonElement>(".mobile-nav-close")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setMobile(false);
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(
        sidebar?.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled])",
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
      navigationOpener.current?.focus({ preventScroll: true });
    };
  }, [mobile, compactNavigation]);
  const appearanceAutosave = useMemo(
    () =>
      createAppearanceAutosave(
        (appearance) => post("/settings/transaction-appearance", appearance),
        (appearance) =>
          setSession((current) =>
            current
              ? { ...current, transactionAppearance: appearance }
              : current,
          ),
      ),
    [session?.username],
  );
  const appearanceSaveState = useSyncExternalStore(
    appearanceAutosave.subscribe,
    appearanceAutosave.getSnapshot,
  );
  useEffect(() => {
    appearanceAutosave.activate();
    return () => appearanceAutosave.dispose();
  }, [appearanceAutosave]);
  const lastPage = useRef(location.href);
  useLayoutEffect(() => {
    lastPage.current = location.href;
  }, [path]);
  const navigate = (next: string, options?: { replace?: boolean }) => {
    if (!canLeaveTransaction()) return;
    if (options?.replace)
      history.replaceState(history.state, "", workspaceHref(next));
    else history.pushState({}, "", workspaceHref(next));
    setPath(workspaceLocation());
    setMobile(false);
    window.scrollTo({ top: 0 });
  };
  const loadSession = () =>
    api<typeof session>("/session")
      .then(setSession)
      .catch(() => setSession(null))
      .finally(() => setReady(true));
  useEffect(() => {
    void loadSession();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted && !isPreview) location.reload();
    };
    addEventListener("pageshow", restore);
    const fn = () => {
      const destination = workspaceLocation();
      if (!canLeaveTransaction()) {
        history.pushState({}, "", lastPage.current);
        return;
      }
      setPath(destination);
    };
    addEventListener("popstate", fn);
    return () => {
      removeEventListener("pageshow", restore);
      removeEventListener("popstate", fn);
    };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("phooey-theme", theme);
  }, [theme]);
  useEffect(() => {
    try {
      localStorage.setItem(
        "phooey-sidebar-collapsed",
        String(sidebarCollapsed),
      );
    } catch {
      // Keep the toggle usable when browser storage is unavailable.
    }
  }, [sidebarCollapsed]);
  useEffect(() => {
    if (!session) return;
    let alive = true;
    Promise.all([api<Account[]>("/accounts"), api<Category[]>("/categories")])
      .then(([a, c]) => {
        if (alive) {
          setAccounts(a);
          setCategories(c);
        }
      })
      .catch((e) => {
        if (alive) setToast(e.message);
      });
    api<Payee[]>("/payees")
      .then((p) => {
        if (alive && Array.isArray(p)) setPayees(p);
      })
      .catch((e) => {
        if (alive) setToast(e.message);
      });
    return () => {
      alive = false;
    };
  }, [session, version]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(""), 5000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        navigate("/transactions?focus=search");
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  if (!ready) return <Loading />;
  if (!session) return <Login onLogin={() => void loadSession()} />;
  const accountName = session.displayName || session.username;
  const requestedPath = path.pathname;
  const previewAttachment = path.searchParams.get("previewAttachment");
  const previewTransaction = path.searchParams.get("transaction");
  if (!isPreview && requestedPath === "/transactions" && previewAttachment && previewTransaction) {
    return <Suspense fallback={<Loading />}>
      <AttachmentDocumentPage key={previewTransaction + ":" + previewAttachment} transactionId={previewTransaction} attachmentId={previewAttachment} />
    </Suspense>;
  }
  const active =
    nav.some((item) => item.path === requestedPath) ||
    ["/settings", "/oauth/authorize"].includes(requestedPath)
      ? requestedPath
      : "/";
  const menu = nav;
  const appearanceTabActive =
    active === "/settings" &&
    path.searchParams.get("tab") === "appearance";
  const title = menu.find((n) => n.path === active)?.name ?? "Settings";
  const Page =
    active === "/payees"
      ? Payees
      : active === "/transactions" || active === "/tags"
        ? Transactions
        : active === "/accounts"
          ? Accounts
          : active === "/categories"
            ? Categories
            : active === "/taxes"
              ? Taxes
              : active === "/connections"
                ? Connections
                : active === "/settings"
                  ? Settings
                  : Overview;
  const workspaceTools = (
    <div className="topbar-actions">
      {isPreview ? (
        <button
          className="badge amber preview-info"
          onClick={() => setPreviewDialog("info")}
          title="About the demo and reset options"
        >
          Demo data
        </button>
      ) : (
        session.demo && <span className="badge amber">Demo data</span>
      )}
      <button
        className="search-trigger"
        aria-label="Search transactions"
        onClick={() => navigate("/transactions?focus=search")}
      >
        <Search size={16} />
        <span>Search transactions</span>
        <kbd>⌘ K</kbd>
      </button>
      <button
        className="icon-button"
        aria-label={theme === "light" ? "Use dark theme" : "Use light theme"}
        onClick={() => setTheme(theme === "light" ? "dark" : "light")}
      >
        {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
      </button>
    </div>
  );
  return (
    <WorkspaceContext
      value={{
        hosted: session.hosted,
        accountUrl: session.accountUrl,
        keyAuth: session.keyAuth,
        mcpUrl: session.mcpUrl,
        accounts,
        categories,
        payees,
        version,
        refresh,
        navigate,
        notify: setToast,
        demo: session.demo,
        logoDevKey: session.logoDevKey,
        sourceUrl: session.sourceUrl,
        username: session.username,
        displayName: session.displayName ?? "",
        updateProfile: (profile) =>
          setSession((current) =>
            current ? { ...current, ...profile } : current,
          ),
        transactionAppearance:
          session.transactionAppearance ?? defaultTransactionAppearance,
        updateTransactionAppearance: appearanceAutosave.change,
        appearanceSaveState,
        retryTransactionAppearance: appearanceAutosave.retry,
        theme,
        setTheme,
      }}
    >
      {
        <div
          className={`app finance-app ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
        >
          {mobile && compactNavigation && (
            <button
              className="mobile-nav-backdrop"
              aria-label="Close navigation"
              tabIndex={-1}
              onClick={() => setMobile(false)}
            />
          )}
          <aside
            ref={sidebarRef}
            id="app-sidebar"
            role={compactNavigation && mobile ? "dialog" : undefined}
            aria-modal={compactNavigation && mobile ? true : undefined}
            aria-label="Workspace navigation"
            inert={compactNavigation && !mobile}
            className={`sidebar ${mobile ? "open" : ""}`}
          >
            <div className="sidebar-header">
              <Wordmark onHome={() => navigate("/")} />
              <button
                type="button"
                className="icon-button sidebar-toggle"
                aria-label={
                  sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
                }
                title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-controls="app-sidebar"
                aria-expanded={!sidebarCollapsed}
                onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen size={19} />
                ) : (
                  <PanelLeftClose size={19} />
                )}
              </button>
              <button
                type="button"
                className="icon-button mobile-nav-close"
                aria-label="Close navigation"
                onClick={() => setMobile(false)}
              >
                <X size={20} />
              </button>
            </div>
            <nav aria-label="Main navigation">
              {menu.map((n) => (
                <a
                  key={n.path}
                  className={active === n.path ? "active" : ""}
                  href={workspaceHref(n.path)}
                  aria-label={n.name}
                  aria-current={active === n.path ? "page" : undefined}
                  title={n.name}
                  onClick={(e) => {
                    e.preventDefault();
                    if (active === n.path) {
                      setMobile(false);
                      return;
                    }
                    navigate(n.path);
                  }}
                >
                  <n.icon size={18} strokeWidth={1.6} aria-hidden="true" />
                  <span className="nav-label">{n.name}</span>
                </a>
              ))}
            </nav>
            {(session.budgetUrl || session.invoicerUrl) && (
              <nav className="finance-apps" aria-label="Switch apps">
                <span className="nav-label">Other apps</span>
                {session.budgetUrl && (
                  <a
                    {...privateLink(session.budgetUrl)}
                    title="Budget"
                    aria-label="Budget"
                  >
                    <Wallet size={18} />
                    <span className="nav-label">Budget</span>
                    <ArrowUpRight size={15} />
                  </a>
                )}
                {session.invoicerUrl && (
                  <a
                    {...privateLink(session.invoicerUrl)}
                    title="Invoicer"
                    aria-label="Invoicer"
                  >
                    <FileText size={18} />
                    <span className="nav-label">Invoicer</span>
                    <ArrowUpRight size={15} />
                  </a>
                )}
              </nav>
            )}
            <div className="sidebar-bottom">
              <div className="profile">
                <a
                  className="account-settings"
                  href={workspaceHref("/settings")}
                  aria-label={`${accountName} account settings`}
                  title={`${accountName} account settings`}
                  aria-current={active === "/settings" ? "page" : undefined}
                  onClick={(e) => {
                    if (
                      e.button !== 0 ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey
                    )
                      return;
                    e.preventDefault();
                    navigate("/settings");
                  }}
                >
                  <span className="avatar small" aria-hidden="true">
                    <User size={18} strokeWidth={1.6} />
                  </span>
                  <span className="account-name">
                    {accountName}
                    <small>Account settings</small>
                  </span>
                </a>
                <button
                  className="icon-button"
                  aria-label={isPreview ? "Sign in" : "Sign out"}
                  title={isPreview ? "Sign in" : "Sign out"}
                  onClick={async () => {
                    if (!canLeaveTransaction()) return;
                    if (isPreview) return location.assign(signInUrl);
                    await post("/logout", {});
                    window.dispatchEvent(new Event("finance-sign-out"));
                    setPayees([]);
                    setSession(null);
                    if (session.hosted) location.replace("/");
                    else location.reload();
                  }}
                >
                  {isPreview ? <LogIn size={16} /> : <LogOut size={16} />}
                </button>
              </div>
            </div>
          </aside>
          <div className="main" inert={compactNavigation && mobile}>
            <header className="topbar">
              <button
                className="icon-button mobile-toggle"
                aria-label="Toggle navigation"
                aria-controls="app-sidebar"
                aria-expanded={mobile}
                onClick={(event) => {
                  navigationOpener.current = event.currentTarget;
                  setMobile(true);
                }}
              >
                <Menu size={21} />
              </button>
              <div className="breadcrumb">
                <Building2 size={17} aria-hidden="true" />
                <strong title={accountName}>{accountName}</strong>
                <span> / {title}</span>
              </div>
              {workspaceTools}
            </header>
            <main className="content" id="main-content" tabIndex={-1}>
              {session.transferProgress && (
                <TransferScanStatus initial={session.transferProgress} />
              )}
              {!appearanceTabActive &&
                appearanceSaveState.status === "error" && (
                  <AppearanceSaveStatus />
                )}
              <Suspense fallback={<Loading />}>
                {!isPreview && active === "/oauth/authorize" ? (
                  <OAuthConsent />
                ) : (
                  <Page key={active} />
                )}
              </Suspense>
              <footer className="finance-source-footer" aria-label="Phooey resources">
                <a href="/source.tar.gz">Source code</a>
                <span aria-hidden="true">·</span>
                <a href="/LICENSE.txt" target="_blank" rel="noopener noreferrer">License</a>
                <span aria-hidden="true">·</span>
                <a href="https://legal.phooey.foo/contact/" target="_blank" rel="noreferrer">Contact</a>
              </footer>
            </main>
            {compactNavigation && (
              <nav className="finance-tabs" aria-label="Quick navigation">
                {[menu[0], menu[2], menu[1], menu[3]].map((n) => (
                  <a
                    key={n.path}
                    href={workspaceHref(n.path)}
                    aria-current={active === n.path ? "page" : undefined}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      if (active !== n.path) navigate(n.path);
                    }}
                  >
                    <n.icon size={21} />
                    <span>{n.name}</span>
                  </a>
                ))}
                <button
                  type="button"
                  aria-label="More destinations"
                  aria-expanded={mobile}
                  aria-controls="app-sidebar"
                  onClick={(event) => {
                    navigationOpener.current = event.currentTarget;
                    setMobile(true);
                  }}
                >
                  <Ellipsis size={21} />
                  <span>More</span>
                </button>
              </nav>
            )}
          </div>
        </div>
      }
      {previewDialog && (
        <PreviewDialog
          info={previewDialog === "info"}
          close={() => setPreviewDialog(null)}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          {toast}
          <button
            onClick={() => setToast("")}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}
    </WorkspaceContext>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
