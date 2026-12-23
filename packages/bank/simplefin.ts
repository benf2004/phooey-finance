// Shared transport only. Each product owns its connection, credentials and ledger.
const bridgeHosts = new Set([
  "bridge.simplefin.org",
  "beta-bridge.simplefin.org",
]);

export function bridgeURL(value: string): URL | null {
  // Avoid including an invalid setup token or access URL in an exception.
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      bridgeHosts.has(url.hostname) &&
      !url.port &&
      !url.hash
      ? url
      : null;
  } catch {
    return null;
  }
}

export async function readLimited(response: Response, limit = 8_000_000) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

export async function requestAccounts(value: string, params: URLSearchParams) {
  const url = bridgeURL(value);
  if (!url?.username || !url.password)
    throw new Error("Invalid SimpleFIN access URL");
  const auth = btoa(
    decodeURIComponent(url.username) + ":" + decodeURIComponent(url.password),
  );
  url.username = "";
  url.password = "";
  url.pathname = url.pathname.replace(/\/$/, "") + "/accounts";
  url.search = params.toString();
  return fetch(url, {
    headers: { Authorization: "Basic " + auth },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
}
