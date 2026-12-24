import { brandQuery, brandKey as clean } from "./brands";

const validDomain = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length <= 253 &&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(s);
async function read(response: Response, limit: number) {
  if (response.status !== 200 || !response.body) return;
  const reader = response.body.getReader(),
    bytes = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.slice(0, size);
    if (size + value.length > limit) {
      await reader.cancel();
      return;
    }
    bytes.set(value, size);
    size += value.length;
  }
}
async function logoRequest(path: string, key: string) {
  const result = await fetch("https://api.logo.dev/v2/" + path, {
    // Workers only support manual or follow. read() rejects every non-200.
    redirect: "manual",
    signal: AbortSignal.timeout(4500),
    headers: { Authorization: "Bearer " + key },
  });
  const bytes = await read(result, 65536);
  if (bytes) return JSON.parse(new TextDecoder().decode(bytes)).data;
}
export async function resolveBrand(input: unknown, key: string) {
  const { name, domain } = input as { name?: unknown; domain?: unknown };
  if (domain !== undefined)
    return validDomain(domain) ? domain.toLowerCase() : undefined;
  if (typeof name !== "string") return;
  const checked = brandQuery(name);
  if (checked?.domain) return checked.domain;
  if (checked?.name !== name) return;
  const matches = await logoRequest(
    "search?" + new URLSearchParams({ q: name, method: "match", limit: "10" }),
    key,
  );
  if (!Array.isArray(matches)) return;
  const exact = new Set<string>();
  for (const hit of matches)
    if (
      typeof hit?.name === "string" &&
      clean(hit.name) === clean(name) &&
      validDomain(hit.domain)
    )
      exact.add(hit.domain.toLowerCase());
  if (exact.size === 1) return [...exact][0];
}
async function download(domain: string, key: string) {
  const record = await logoRequest(
    "brands/logo?domain=" + encodeURIComponent(domain),
    key,
  );
  if (typeof record?.url !== "string") return;
  const url = new URL(record.url);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".logo.dev") ||
    url.port ||
    url.username ||
    url.password
  )
    return;
  url.searchParams.set("size", "96");
  url.searchParams.set("format", "webp");
  const image = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(4500),
  });
  const mime = image.headers.get("content-type")?.split(";")[0];
  if (!mime || !["image/webp", "image/png", "image/jpeg"].includes(mime))
    return;
  const bytes = await read(image, 65536);
  if (!bytes?.length) return;
  let encoded = "";
  for (let i = 0; i < bytes.length; i += 4096)
    encoded += String.fromCharCode(...bytes.slice(i, i + 4096));
  return "data:" + mime + ";base64," + btoa(encoded);
}
// Matches stay local to each workspace. Only a public image for a known
// domain can be reused, without forwarding a user's request headers.
const pictures = new Map<string, { expires: number; logo: string }>();
export async function brandResponse(input: unknown, key?: string) {
  const noLogo = () => Response.json({ logo: null });
  if (!key?.trim()) return noLogo();
  try {
    const domain = await resolveBrand(input, key.trim());
    if (!domain) return noLogo();
    const cached = pictures.get(domain);
    if (cached && cached.expires > Date.now())
      return Response.json({ logo: cached.logo });
    const logo = await download(domain, key.trim());
    if (!logo) return noLogo();
    if (pictures.size >= 200) pictures.delete(pictures.keys().next().value!);
    pictures.set(domain, { expires: Date.now() + 86400000, logo });
    return Response.json({ logo });
  } catch {
    return noLogo();
  }
}
