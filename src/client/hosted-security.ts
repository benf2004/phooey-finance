import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { renderSVG } from "uqr";

async function post<T = { next: string }>(path: string, body: unknown = {}) {
  const res = await fetch("/cloud/security/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await res.json().catch(() => {
    throw Error("Could not reach sign-in services. Please try again.");
  })) as T & { error?: string };
  if (!res.ok) throw Error(result.error || "Request failed. Try again.");
  return result;
}
const input = (name: string) =>
  document
    .querySelector<HTMLInputElement>(`input[name="${name}"]`)
    ?.value.trim();
// Completing enrollment and skipping it should resume the same signup.
const next = document.getElementById("setup-next")?.getAttribute("href") ?? "/cloud/security";

type Enrollment = { secret: string; uri: string };
function showSetup(enrollment?: Enrollment) {
  const setup = document.querySelector<HTMLElement>("#setup");
  if (!setup) return;
  const toggle = document.querySelector<HTMLButtonElement>(
    '[data-action="setup-code"]',
  )!;
  // Only the QR encoder's SVG paths are inserted. The secret stays on this page.
  setup.querySelector("#setup-qr")!.innerHTML = enrollment
    ? renderSVG(enrollment.uri, { border: 4, ecc: "M" })
    : "";
  setup.querySelector("#setup-secret")!.textContent = enrollment?.secret ?? "";
  setup.querySelector("#setup-status")!.textContent = "";
  setup.querySelector("details")!.open = false;
  setup.querySelector("form")!.reset();
  setup.hidden = !enrollment;
  toggle.setAttribute("aria-expanded", String(!!enrollment));
  toggle.textContent = enrollment ? "Cancel" : "Show QR code";
  if (enrollment) setup.querySelector<HTMLElement>("#scan-help")!.focus();
}

let busy = false;
async function performAction(target: HTMLButtonElement, action: string) {
  const status = document.getElementById(
    action === "confirm-code" ? "setup-status" : "auth-status",
  );
  if (busy || target.disabled || !status) return;
  if (
    action === "setup-code" &&
    target.getAttribute("aria-expanded") === "true"
  ) {
    showSetup();
    status.textContent = "";
    return;
  }
  busy = true;
  target.disabled = true;
  status.textContent = "Working…";
  try {
    let result;
    if (action === "register") {
      // Registration replaces the enrollment cookie, invalidating any visible QR code.
      showSetup();
      const label = input("key-label") || "My passkey";
      const optionsJSON = await post<
        Parameters<typeof startRegistration>[0]["optionsJSON"]
      >("register/options", { role: target.dataset.value, label });
      const credential = await startRegistration({ optionsJSON });
      result = await post("register/finish", { ...credential, next });
    } else if (action === "login" || action === "second") {
      const optionsJSON = await post<
        Parameters<typeof startAuthentication>[0]["optionsJSON"]
      >(action + "/options");
      const destination = target.dataset.value;
      result = await post(
        action +
          "/finish" +
          (destination ? "?next=" + encodeURIComponent(destination) : ""),
        await startAuthentication({ optionsJSON }),
      );
    } else if (action === "setup-code") {
      showSetup(await post<Enrollment>(action));
    } else {
      if (
        action.startsWith("remove-") &&
        !confirm("Remove this method? Your other sessions will be signed out.")
      ) {
        status.textContent = "";
        return;
      }
      result = await post(action, {
        code: input("code"),
        id: target.dataset.value,
        next,
      });
    }
    if (result?.next) {
      status.textContent = "Success. Continuing…";
      location.assign(result.next);
    } else status.textContent = "";
  } catch (error) {
    status.textContent =
      error instanceof Error && error.name === "NotAllowedError"
        ? "Passkey request cancelled or unavailable. Try again or choose another method."
        : error instanceof Error
          ? error.message
          : "Authentication did not finish.";
  } finally {
    busy = false;
    target.disabled = false;
  }
}
document.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
    "button[data-action]",
  );
  if (!target) return;
  event.preventDefault();
  void performAction(target, target.dataset.action!);
});
document.addEventListener("submit", (event) => {
  const form = event.target as HTMLFormElement;
  if (!form.dataset.securityAction) return;
  event.preventDefault();
  const target = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (target && form.reportValidity())
    void performAction(target, form.dataset.securityAction);
});
