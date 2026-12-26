import { workspacePagePath } from "../shared/workspace-return";

// Lock the data source for the lifetime of the page, including history navigation.
// A signed-in workspace seeded with demo data still uses its own API.
const previewPath = "/dashboard-preview";
export const isPreview =
  typeof location !== "undefined" &&
  location.pathname.replace(/\/$/, "") === previewPath;

export function workspaceLocation() {
  const url = new URL(location.href);
  if (isPreview) {
    const view = url.searchParams.get("view");
    url.pathname = view && /^[a-z]+$/.test(view) ? "/" + view : "/";
    url.searchParams.delete("view");
  }
  url.pathname = workspacePagePath(url.pathname, url.searchParams.get("tab"));
  return url;
}

export function workspaceHref(path: string) {
  if (!isPreview) return path;
  const url = new URL(path, location.origin);
  if (url.pathname !== "/") url.searchParams.set("view", url.pathname.slice(1));
  return previewPath + url.search;
}

export const signInUrl = "/dashboard";
export const signInEvent = "preview-sign-in";
export const requestSignIn = isPreview
  ? () => {
      window.dispatchEvent(new Event(signInEvent));
    }
  : undefined;

// Keep a real sign-in destination for links opened in another tab.
export function privateLink(href: string) {
  return requestSignIn
    ? {
        href: signInUrl,
        onClick(event: React.MouseEvent) {
          event.preventDefault();
          requestSignIn?.();
        },
      }
    : { href };
}
