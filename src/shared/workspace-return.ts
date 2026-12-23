export const workspacePages = new Set([
  "/accounts", "/transactions", "/tags", "/categories", "/taxes", "/settings",
  "/connections", "/payees", "/settings?tab=appearance",
  "/transactions?transfers=find",
  "/transactions?transfers=all",
  "/transactions?transfers=suggestions",
  "/transactions?transfers=linked",
]);

// Resume the view after sign-in without passing ledger filters or IDs to login.
export function workspaceReturnPath({ pathname, search }: Pick<URL, "pathname" | "search">) {
  if (pathname === "/transactions") {
    const views = new URLSearchParams(search).getAll("transfers");
    search = views.length === 1 ? "?transfers=" + views[0] : "";
  }
  if (workspacePages.has(pathname + search)) return pathname + search;
  return workspacePages.has(pathname) ? pathname : "/cloud/open";
}
