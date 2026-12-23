import { AppError } from "../shared/model";
import { invoicePath } from "./paths";
let csrfToken = "";
let businessId = localStorage.getItem("invoicer-business") || "default";
export function setBusiness(value: string) {
  businessId = value;
  localStorage.setItem("invoicer-business", value);
}
export function assetPath(id: string) {
  return invoicePath(
    `/api/v1/assets/${id}?business=${encodeURIComponent(businessId)}`,
  );
}
export function businessHeaders() {
  return { "X-Business-Id": businessId };
}
export function setCsrf(value: string) {
  csrfToken = value;
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("X-Business-Id", businessId);
  if (options.body && typeof options.body === "string")
    headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD"].includes(options.method || "GET"))
    headers.set("X-CSRF-Token", csrfToken);
  const response = await fetch(
    invoicePath(path.startsWith("/auth") ? path : `/api/v1${path}`),
    { ...options, credentials: "same-origin", headers },
  );
  if (!response.ok) {
    const data = (await response
      .json()
      .catch(() => ({ error: { message: "Request failed" } }))) as {
      error?: {
        code?: string;
        message?: string;
        details?: Array<{ path: string; message: string }>;
      };
    };
    const details = Array.isArray(data.error?.details)
      ? data.error.details.map((d) => `${d.path}: ${d.message}`).join("; ")
      : undefined;
    if (response.status === 401 && !path.startsWith("/auth"))
      window.dispatchEvent(new Event("session-expired"));
    throw new AppError(
      response.status,
      data.error?.code || "request_failed",
      details || data.error?.message || `Request failed (${response.status})`,
    );
  }
  return response.json();
}
export const body = (value: unknown) => JSON.stringify(value);
export async function allPages<T>(path: string): Promise<T[]> {
  const owner = businessId;
  let result: T[] = [];
  let page = 1;
  while (true) {
    const data = await api<{ items: T[]; total: number }>(
      `${path}?limit=100&page=${page}`,
    );
    if (businessId !== owner) return [];
    result = [...result, ...data.items];
    if (result.length >= data.total) return result;
    page++;
  }
}
