export const workspacePages = new Set([
  "/accounts", "/transactions", "/tags", "/categories", "/taxes", "/settings",
  "/connections", "/payees", "/settings?tab=appearance",
  "/transactions?transfers=find",
  "/transactions?transfers=all",
  "/transactions?transfers=suggestions",
  "/transactions?transfers=linked",
]);

// Older links could open any Settings tab under either path.
export function workspacePagePath(pathname: string, tab: string | null) {
  if (pathname === "/settings" && tab === "connections") return "/connections";
  if (pathname === "/connections" && tab && ["data", "profile", "appearance"].includes(tab))
    return "/settings";
  return pathname;
}

// Resume the view after sign-in without passing ledger filters or IDs to login.
export function workspaceReturnPath({ pathname, search }: Pick<URL, "pathname" | "search">) {
  pathname = workspacePagePath(pathname, new URLSearchParams(search).get("tab"));
  if (pathname === "/transactions") {
    const views = new URLSearchParams(search).getAll("transfers");
    search = views.length === 1 ? "?transfers=" + views[0] : "";
  }
  if (workspacePages.has(pathname + search)) return pathname + search;
  return workspacePages.has(pathname) ? pathname : "/cloud/open";
}
