export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  status: number,
  message: string,
): asserts value {
  if (!value) throw new HttpError(status, message);
}
export function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
export async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
export const now = () => Math.floor(Date.now() / 1000);
export async function body(req: Request, limit = 256000) {
  check(
    req.body &&
      req.headers.get("content-type")?.split(";")[0] === "application/json",
    400,
    "Expected JSON",
  );
  const reader = req.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    check(size <= limit, 413, "Request too large");
    raw += decoder.decode(value, { stream: true });
  }
  try {
    const input = JSON.parse(raw + decoder.decode());
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw Error();
    return input as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}
