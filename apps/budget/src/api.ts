import type { Action, Data, Member, Role, Session } from "./model";
import { applyActions } from "./actions";
export { demo } from "./demo";
const base = import.meta.env.BASE_URL + "api";
async function send<T>(
  path: string,
  body?: unknown,
  method?: string,
): Promise<T> {
  const response = await fetch(base + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    cache: "no-store",
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = (await response.json().catch(() => null)) as
    (T & { error?: string | { message: string } }) | null;
  if (!response.ok || !result)
    throw Object.assign(
      new Error(
        (typeof result?.error === "string"
          ? result.error
          : result?.error?.message) || "Unable to load Budget. Try again.",
      ),
      { status: response.status },
    );
  return result;
}
export function request<T>(
  id: string,
  path: string,
  body?: unknown,
  method?: string,
) {
  return send<T>("/households/" + encodeURIComponent(id) + path, body, method);
}
export const bootstrap = () =>
  send<{
    hosted: boolean;
    loginUrl: string;
    portal?: string;
    promoUrl?: string;
  }>("/bootstrap");
export async function session() {
  try {
    return await send<Session>("/session");
  } catch (e) {
    if ((e as { status?: number }).status === 401) return null;
    throw e;
  }
}
export const login = (key: string) => send<Session>("/login", { key });
export const logout = () => send("/logout", {});
export const decline = (token: string) => send("/decline", { token });
export const accept = (token: string, name: string) =>
  send<{ key?: string; householdId: string }>("/accept", { token, name });
export const load = (id: string, revision?: number) =>
  request<Data | { unchanged: true }>(
    id,
    revision === undefined ? "/data" : "/data?knownRevision=" + revision,
  );
export async function save(
  id: string,
  revision: number,
  action: Action | Action[],
) {
  const payload = { revision, action, requestKey: crypto.randomUUID() };
  try {
    return await request<Data>(id, "/actions", payload);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    // A dropped response may have followed a successful commit.
    return request<Data>(id, "/actions", payload);
  }
}
export const members = (id: string) => request<Member[]>(id, "/members");
export type Invitation = {
  id: string;
  role: Exclude<Role, "owner">;
  recipient: string;
  expires: number;
};
export const invitations = (id: string) =>
  request<Invitation[]>(id, "/invitations");
export const cancelInvite = (id: string, invitationId: string) =>
  request<void>(
    id,
    "/invitations/" + encodeURIComponent(invitationId),
    {},
    "DELETE",
  );
export const invite = (id: string, email: string, role: Role, send = false) =>
  request<{ url: string; delivery?: string }>(id, "/invitations", {
    email,
    role,
    send,
  });
export const changeRole = (id: string, userId: string, role: Role | null) =>
  request<void>(
    id,
    "/members/" + encodeURIComponent(userId),
    { role },
    role ? "PATCH" : "DELETE",
  );
export const deleteHousehold = (id: string) =>
  request<void>(id, "", {}, "DELETE");
export async function download(id: string) {
  const data = await request<Data>(id, "/export");
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download =
    "phooey-budget-" + new Date().toISOString().slice(0, 10) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function applyDemo(data: Data, action: Action | Action[]) {
  const next = applyActions(structuredClone(data), action);
  next.revision++;
  return next;
}
