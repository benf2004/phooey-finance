import { useState, type ReactNode } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { calculate, dateInZone } from "../engine";
import * as api from "../api";
import type { PublicSettings } from "./identity";
import type { Session } from "../model";
import { describeError, money, range } from "./format";
import { Brand } from "./shared";

export const contact = "https://legal.phooey.foo/contact/";
export const source =
  import.meta.env.VITE_BUDGET_SOURCE_URL ||
  "https://github.com/benf2004/phooey-finance";

export function Gate({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <main className="gate">
      <Brand />
      <div className="stack">
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}
export function Landing({
  config,
  error,
  retry,
}: {
  config: PublicSettings | null;
  error: string;
  retry: () => void;
}) {
  const [example] = useState(() => {
    const data = api.demo();
    return calculate(data, dateInZone(data.settings.timeZone));
  });
  const local = config && !config.hosted;
  const login = config?.hosted ? config.loginUrl : "#sign-in";
  return (
    <main className="welcome">
      <header>
        <Brand />
        <a className="secondary" href={login}>
          Sign in
        </a>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}{" "}
          <button className="quiet" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      <article>
        <div>
          <h1>What’s left to spend?</h1>
          <p>
            Set limits for groceries, rent and everything in between. Plan
            around payday and see what’s left after bills, on your own or with
            your household.
          </p>
          <div className="row">
            <a className="primary" href="#demo/budget">
              Try a sample budget <ArrowRight />
            </a>
            {config?.portal && config.hosted && (
              <a className="secondary" href="/auth/login?signup=1">
                Try Budget · $10/year
              </a>
            )}
          </div>
          <p className="muted">
            The sample uses fictional accounts. Changes reset when you leave.
          </p>
        </div>
        <section aria-label="Sample budget">
          <div className="heading">
            <h2>{range(example.period)}</h2>
            <span className="muted">Sample</span>
          </div>
          <table className="categories">
            <thead>
              <tr>
                <th>Category</th>
                <th>Spent</th>
                <th>Left</th>
              </tr>
            </thead>
            <tbody>
              {example.rows.slice(0, 5).map((r) => (
                <tr key={r.categoryId}>
                  <td>
                    {r.name}
                    <div className="track">
                      <div
                        style={{
                          width:
                            Math.min(100, (100 * r.spent) / r.available) + "%",
                        }}
                      />
                    </div>
                  </td>
                  <td>{money(r.spent, "USD")}</td>
                  <td>{money(r.remaining, "USD")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </article>
      <footer className="stack">
        <h2>
          {local
            ? "Your self-hosted budget"
            : "Budget for $10/year"}
        </h2>
        <p>
          {local
            ? "This installation stores your budget separately from Finance and Invoicer. Use your access key to sign in."
            : "Enter transactions by hand, import CSV files or use your own SimpleFIN subscription."}{" "}
          SimpleFIN is optional and billed separately.
        </p>
        <div className="row">
          <a href={login}>Sign in</a>
          <a href={source}>Self-host on GitHub</a>
          <a href={contact} target="_blank" rel="noreferrer">Contact</a>
        </div>
      </footer>
    </main>
  );
}

type AccessProps = {
  config: PublicSettings;
  invite: string;
  next?: string;
  session: Session | null;
  signOut: () => Promise<void>;
  signedIn: (user: Session) => void;
  joined: (id: string) => void;
};
export function Access({
  config,
  invite,
  next,
  session,
  signOut,
  signedIn,
  joined,
}: AccessProps) {
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [credential, setCredential] = useState<{ key: string; id: string }>();
  async function submit() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (invite) {
        const response = await api.accept(invite, name.trim());
        if (response.key)
          setCredential({ key: response.key, id: response.householdId });
        else joined(response.householdId);
      } else signedIn(await api.login(key.trim()));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setPending(false);
    }
  }
  if (credential)
    return (
      <Gate title="Save your access key">
        <p>
          Store this key in a password manager. You’ll need it to sign in again,
          and it only appears here once.
        </p>
        <label>
          Personal access key
          <textarea
            value={credential.key}
            readOnly
            onFocus={(e) => e.target.select()}
            rows={3}
          />
        </label>
        <button className="primary" onClick={() => joined(credential.id)}>
          I’ve saved my key
        </button>
      </Gate>
    );
  const needHosted = config.hosted && (!invite || !session);
  return (
    <Gate title={invite ? "Join a household" : "Sign in to Budget"}>
      {invite && (
        <p>
          Members can see all household accounts and transactions. Your business
          records stay separate.
        </p>
      )}
      {needHosted ? (
        <form
          className="stack"
          action={config.loginUrl}
          method={invite ? "post" : "get"}
        >
          {!invite && next && <input type="hidden" name="next" value={next} />}
          {invite && (
            <>
              <input type="hidden" name="invite" value={invite} />
              <p>Sign in with the email address the owner invited.</p>
            </>
          )}
          <button className="primary">Continue with phooey!</button>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {invite ? (
            config.hosted ? (
              <p>Signed in as {session?.name}.</p>
            ) : (
              <>
                <label>
                  Your name
                  <input
                    autoComplete="name"
                    required
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {session && (
                  <p className="muted">
                    Joining switches this browser to the new member’s account.
                  </p>
                )}
              </>
            )
          ) : (
            <>
              <div className="stack tight">
                <label htmlFor="key">Access key</label>
                <div className="key-entry">
                  <input
                    id="key"
                    name="key"
                    type={show ? "text" : "password"}
                    required
                    maxLength={512}
                    autoComplete="current-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value);
                      setError("");
                    }}
                    aria-describedby="key-help"
                    aria-invalid={!!error}
                  />
                  <button
                    type="button"
                    onClick={() => setShow(!show)}
                    aria-label={show ? "Hide key" : "Show key"}
                  >
                    {show ? <EyeOff /> : <Eye />}
                  </button>
                </div>
                <small id="key-help">
                  Use the key you saved when you joined. Owners use the admin
                  key for this installation.
                </small>
              </div>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button disabled={pending} className="primary">
            {invite
              ? pending
                ? "Joining…"
                : "Join household"
              : pending
                ? "Signing in…"
                : "Sign in"}
          </button>
          {!invite && (
            <details>
              <summary>Lost your key?</summary>
              <p>
                Ask the household owner to remove your old membership and invite
                you again. Owners can replace ADMIN_KEY in the Worker’s secrets.
              </p>
            </details>
          )}
          {config.hosted && session && (
            <button
              type="button"
              className="quiet"
              onClick={() => void signOut()}
            >
              Sign out to switch accounts
            </button>
          )}
        </form>
      )}
      {invite && !needHosted && !credential && (
        <button
          className="quiet"
          type="button"
          disabled={pending}
          onClick={async () => {
            try {
              await api.decline(invite);
              location.hash = "";
            } catch (e) {
              setError(describeError(e));
            }
          }}
        >
          Decline invitation
        </button>
      )}
      <a href="#">{invite ? "Go back" : "Back to home"}</a>
    </Gate>
  );
}
