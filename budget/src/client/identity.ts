import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../model";
import * as api from "../api";
import { describeError } from "./format";
import type { Page } from "./workspace";

const pages = [
  "budget",
  "plan",
  "accounts",
  "organize",
  "tags",
  "rules",
  "payees",
  "wealth",
  "transactions",
  "scheduled",
  "reports",
  "settings",
  "household",
] as const;
export function locationState(hash: string) {
  const demo = hash === "#demo" || hash.startsWith("#demo/");
  const raw = hash
    .slice(demo ? 6 : 1)
    .replace(/^organize\/(?=categories$|payees$|tags$|rules$)/, "");
  const name = raw === "categories" ? "organize" : raw;
  const page = ["connections", "notifications", "data", "periods"].includes(
    name,
  )
    ? "settings"
    : (pages.find((p) => p === name) ?? "budget");
  const invite = new URLSearchParams(hash.slice(1)).get("invite") || "";
  return {
    page,
    demo,
    invite,
    signIn:
      ["connections", "notifications", "data", "periods"].includes(name) ||
      hash === "#sign-in" ||
      pages.includes(name as Page),
  };
}
export function useLocation() {
  const [route, setRoute] = useState(() => locationState(window.location.hash));
  useEffect(() => {
    const onHash = () => {
      setRoute(locationState(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const change = useCallback((hash: string, replace = false) => {
    if (replace)
      window.history.replaceState(
        null,
        "",
        location.pathname + location.search + hash,
      );
    else window.location.hash = hash;
    setRoute(locationState(hash));
    window.scrollTo(0, 0);
  }, []);
  return { route, change };
}

export type PublicSettings = Awaited<ReturnType<typeof api.bootstrap>>;
export function useIdentity(demo: boolean) {
  const [session, setSession] = useState<Session | null>(null);
  const [config, setConfig] = useState<PublicSettings | null>(null);
  const [loading, setLoading] = useState(!demo);
  const [error, setError] = useState("");
  const gen = useRef(0);
  const reset = useCallback(() => {
    gen.current++;
    setSession(null);
    setConfig(null);
    setError("");
    setLoading(true);
  }, []);
  const verify = useCallback(
    async (silent = false) => {
      if (demo) return;
      const current = ++gen.current;
      if (!silent) setLoading(true);
      try {
        const [info, user] = await Promise.all([
          api.bootstrap(),
          api.session(),
        ]);
        if (current !== gen.current) return;
        setConfig(info);
        setSession(user);
        setError("");
      } catch (e) {
        if (current !== gen.current) return;
        setSession(null);
        setError(describeError(e));
      } finally {
        if (current === gen.current) setLoading(false);
      }
    },
    [demo],
  );
  useEffect(() => {
    if (demo) {
      reset();
      setLoading(false);
      return;
    }
    void verify();
    return () => {
      gen.current++;
    };
  }, [demo, reset, verify]);
  useEffect(() => {
    if (!session || demo) return;
    const check = () => {
      if (!document.hidden) void verify(true);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        reset();
        void verify();
      }
    };
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", check);
    const timer = setInterval(check, 60000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [session, demo, verify, reset]);
  const signedIn = (user: Session) => {
    gen.current++;
    setError("");
    setLoading(false);
    setSession(user);
  };
  return { session, config, loading, error, verify, signedIn, reset };
}
