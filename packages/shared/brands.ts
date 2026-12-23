import known from "./known-brands.json";
export const brandKey = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[.\s'’\-]+/g, "");
const domains = new Map(
  Object.entries(known).map(([name, domain]) => [brandKey(name), domain]),
);

// Send only an extracted merchant label or an explicit domain to our own API.
// In particular never include account data, references, links or a raw
// statement descriptor in a logo provider request.
export function brandQuery(raw: string, domain?: string, search = true) {
  if (domain) return { domain };
  const name = raw
    .normalize("NFKC")
    .trim()
    .replace(
      /^(?:POS (?:DEBIT|PURCHASE)|DEBIT CARD PURCHASE|CARD PURCHASE|CHECKCARD)\s+/i,
      "",
    )
    .replace(/^(?:SQ|TST|PAYPAL|SP|PP|SQUARE)\s*\*+\s*/i, "")
    .replace(/\s+(?:#\s*)?\d{3,}$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const knownDomain = domains.get(brandKey(name));
  if (knownDomain) return { domain: knownDomain };
  if (!search) return null;
  if (
    !name ||
    name.length > 62 ||
    name.split(" ").length > 6 ||
    !/^\p{L}[\p{L}\p{M}\d &'.+’\-]*$/u.test(name) ||
    /\d{3}|\b(?:ACH|POS|REF|CARD|PAYMENT|TRANSFER|WITHDRAWAL|DEPOSIT|DEBIT|CREDIT|CHECK|ACCOUNT|WIRE|PAYROLL|ZELLE)\b|\.\w{2,}$/i.test(
      name,
    )
  )
    return null;
  return { name };
}
const cache = new Map<
  string,
  { until: number; result: Promise<string | undefined> }
>();
let running = 0;
const waiting: (() => void)[] = [];
async function load(endpoint: string, body: string) {
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const data = res.ok ? ((await res.json()) as { logo?: string }) : null;
    return data?.logo?.startsWith("data:image/") ? data.logo : undefined;
  } catch {
    return undefined;
  } finally {
    running--;
    waiting.shift()?.();
  }
}
export function loadBrand(
  endpoint: string,
  raw: string,
  domain?: string,
  search = true,
  scope = "",
) {
  const q = brandQuery(raw, domain, search);
  if (!q) return Promise.resolve(undefined);
  const body = JSON.stringify(q),
    key = JSON.stringify([scope, endpoint, body.toLowerCase()]);
  const old = cache.get(key);
  if (old && old.until > Date.now()) return old.result;
  if (cache.size >= 500) cache.delete(cache.keys().next().value!);
  const result = load(endpoint, body);
  // Allow a retry soon if indexing is still in progress or the provider is busy.
  void result.then((logo) => {
    const entry = cache.get(key);
    if (!logo && entry?.result === result) entry.until = Date.now() + 60000;
  });
  cache.set(key, { until: Date.now() + 3600000, result });
  return result;
}
// These fictional demo marks are drawn locally. No search or image service is
// contacted by a demo, even when the user types an actual business name.
const marks: Record<string, [string, string]> = {
  "market house": [
    "#007c59",
    "M5 10 8 5h14l3 5v3H5zM8 15v10h14V15M12 25v-6h6v6",
  ],
  "city rail": [
    "#6250bd",
    "M7 20V8q0-4 4-4h8q4 0 4 4v12H7Zm0-6h16M11 20l-4 6m12-6 4 6",
  ],
  "corner kitchen": [
    "#be5728",
    "M6 12h15v5a7 7 0 0 1-7 7h-1a7 7 0 0 1-7-7ZM21 13q9 3 0 6M10 5v3m6-3v3",
  ],
  "north books": ["#3155ae", "M15 9 5 6v16l10 3 10-3V6L15 9v16"],
  "tern design": ["#2453be", "m4 7 22 2-9 5-6 11-1-12z"],
  "cedar & co.": ["#007861", "m15 4 9 12h-4l5 6H5l5-6H6zM15 22v5"],
  "paper & ink": ["#bd4e30", "M7 5h12l4 4v16H7zM17 5v6h6M11 15h8m-8 5h5"],
  "studio market": ["#1a68af", "M5 6h3l3 12h12l2-8H10M13 23h1m6 0h1"],
  "studio north": ["#693f76", "m15 3 3 9 9 3-9 3-3 9-3-9-9-3 9-3z"],
  "cedar print": ["#b4552c", "M9 9V4h12v5M8 21H5V10h20v11h-3M9 17h12v9H9z"],
  "design software": [
    "#804199",
    "M15 4 4 11l11 6 11-6zM4 16l11 6 11-6M4 21l11 6 11-6",
  ],
};
export function sampleBrand(name: string) {
  const key = name.toLowerCase().split(" · ")[0];
  if (!Object.hasOwn(marks, key)) return;
  const [color, path] = marks[key];
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30"><rect width="30" height="30" rx="7" fill="${color}"/><path d="${path}" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    )
  );
}
