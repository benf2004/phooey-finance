export const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export const form = (action: string, label: string) =>
  `<form method="post" action="${escape(action)}"><button>${escape(label)}</button></form>`;
export function page(
  title: string,
  content: string,
  status = 200,
  layout: "account" | "security" | "settings" = "account",
) {
  const stylesheet =
    layout === "settings"
      ? '<link rel="stylesheet" href="/business/assets/account.css">'
      : "";
  const extra =
    layout === "settings"
      ? form("/cloud/logout", "Sign out everywhere")
      : layout === "security"
        ? '<a class="account-back" href="/cloud/account">Back to account <span aria-hidden="true">↗</span></a>'
        : "";
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Phooey Account</title><link rel="stylesheet" href="/business/brand.css">${stylesheet}<body class="account-page${layout === "account" ? "" : " " + layout + "-page"}"><header><div class="finance-wordmark"><a href="https://phooey.foo/" aria-label="Phooey home"><img src="/business/assets/phooey.svg" alt="phooey!"></a><a href="/cloud/account">account</a></div>${extra}</header><main class="account-main"><h1>${escape(title)}</h1>${content}</main><footer><a href="https://legal.phooey.foo/contact/">Contact</a><a href="https://legal.phooey.foo/privacy/">Privacy policy</a><a href="https://legal.phooey.foo/terms/">Terms of service</a></footer></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Cache-Control": "no-store",
        // Native POST forms must retain a same-origin Origin header. A
        // no-referrer document policy can make that header opaque ("null").
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
