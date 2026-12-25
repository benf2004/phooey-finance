import { assert, hash, id, now, randomToken, readText } from "../../finance/src/server/util";
import { rateLimit } from "../../finance/src/server/auth";
import {
  portal,
  redirect,
  reserve,
  type Customer,
  type HostedEnv,
} from "./control";
import { annualPrices } from "./pricing";
import { escape, form, page } from "./html";
import { stripe } from "./stripe-call";

type Gift = {
  id: string;
  buyer: string | null;
  checkout: string | null;
  payment: string | null;
  state: "pending" | "expired" | "paid" | "claimed";
  digest: string | null;
  created: number;
};

// Only a payment confirmed against the live Checkout object can generate a
// redeemable code. A browser redirect and a webhook are both merely hints.
export async function reconcileGift(env: HostedEnv, checkout: string) {
  const session = await stripe(
    env,
    "checkout/sessions/" + encodeURIComponent(checkout),
  );
  const giftId = session.metadata?.suite_gift;
  if (session.mode !== "payment" || !giftId || session.id !== checkout) return;
  const match = await env.CONTROL.prepare(
    "SELECT id FROM suite_gifts WHERE id=? AND checkout=? AND state='pending'",
  )
    .bind(giftId, checkout)
    .first();
  if (!match) return;
  if (session.status === "expired") {
    await env.CONTROL.prepare(
      "UPDATE suite_gifts SET state='expired' WHERE id=? AND state='pending'",
    )
      .bind(giftId)
      .run();
    return;
  }
  if (session.status !== "complete" || session.payment_status !== "paid")
    return;
  assert(
    session.currency === "usd" &&
      session.amount_subtotal === annualPrices.bundle * 100 &&
      typeof session.payment_intent === "string" &&
      session.payment_intent,
    502,
    "Gift payment could not be verified.",
  );
  await env.CONTROL.prepare(
    "UPDATE suite_gifts SET state='paid',payment=? WHERE id=? AND checkout=? AND state='pending'",
  )
    .bind(session.payment_intent, giftId, checkout)
    .run();
}

async function buy(env: HostedEnv, c: Customer): Promise<Response> {
  const gift = await env.CONTROL.prepare(
    "INSERT INTO suite_gifts(id,buyer) VALUES(?,?) ON CONFLICT(buyer) WHERE state='pending' DO UPDATE SET buyer=excluded.buyer RETURNING *",
  )
    .bind(id(), c.id)
    .first<Gift>();
  assert(gift, 409, "Try the purchase again.");
  if (gift.checkout) {
    const prior = await stripe(
      env,
      "checkout/sessions/" + encodeURIComponent(gift.checkout),
    );
    if (prior.status === "open" && prior.metadata?.suite_gift === gift.id)
      return redirect(prior.url);
    await reconcileGift(env, gift.checkout);
    return redirect("/cloud/gifts");
  }
  const session = await stripe(
    env,
    "checkout/sessions",
    {
      mode: "payment",
      "payment_method_types[0]": "card",
      "automatic_tax[enabled]":
        env.STRIPE_AUTOMATIC_TAX === "true" ? "true" : "false",
      "metadata[suite_gift]": gift.id,
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(annualPrices.bundle * 100),
      "line_items[0][price_data][product_data][name]":
        "phooey! suite · One year gift",
      "line_items[0][quantity]": "1",
      success_url: portal(env) + "/cloud/gifts?paid=1",
      cancel_url: portal(env) + "/cloud/gifts",
    },
    "suite-gift-" + gift.id,
  );
  assert(
    typeof session.id === "string" && typeof session.url === "string",
    502,
    "Could not open gift checkout.",
  );
  const saved = await env.CONTROL.prepare(
    "UPDATE suite_gifts SET checkout=? WHERE id=? AND buyer=? AND state='pending' RETURNING id",
  )
    .bind(session.id, gift.id, c.id)
    .first();
  assert(saved, 409, "Refresh your gifts before checking out.");
  return redirect(session.url);
}
export async function claimGift(env: HostedEnv, c: Customer, code: string) {
  const digest = await hash(code.trim());
  const invalid = "Enter an unused gift code.";
  assert(
    await env.CONTROL.prepare(
      "SELECT 1 FROM suite_gifts WHERE state='paid' AND digest=?",
    )
      .bind(digest)
      .first(),
    409,
    invalid,
  );
  assert(
    !c.complimentary && !c.is_admin,
    409,
    "This account already has complimentary access.",
  );
  if (c.subscription) {
    const sub = await stripe(
      env,
      "subscriptions/" + encodeURIComponent(c.subscription),
    );
    assert(
      sub.customer === c.stripe_customer,
      409,
      "Review your billing account.",
    );
    assert(
      ["canceled", "incomplete_expired"].includes(sub.status) ||
        sub.cancel_at_period_end,
      409,
      "Turn off automatic renewal in Billing before redeeming. Your gift starts after the current term.",
    );
  }
  if (c.checkout_id) {
    const link = await stripe(
      env,
      "checkout/sessions/" + encodeURIComponent(c.checkout_id),
    );
    assert(
      link.status !== "open",
      409,
      "Finish or wait for your open checkout to expire before redeeming a gift.",
    );
  }
  const slot = await reserve(env, c.id);
  if (env.BUDGET_ORIGIN) {
    const mapped = await env.CONTROL.prepare(
      "SELECT 1 FROM budget_households WHERE id=? AND binding=? AND ((state='ready' AND owner IS NULL) OR (state='active' AND owner=(SELECT storage_owner FROM budget_entitlements e WHERE e.household=budget_households.id AND e.sponsor=?)))",
    )
      .bind(slot.id, "BUDGET_DB_" + slot.id.replaceAll("-", "_"), c.id)
      .first();
    const readiness =
      mapped &&
      (await env.BUDGET?.fetch(
        new Request(
          "https://budget-internal.invalid/ready/" +
            encodeURIComponent(slot.id),
        ),
      ));
    assert(
      readiness?.status === 204,
      503,
      "Budget is not ready. Your code is still available.",
    );
  }
  // Guard both the gift and recipient revision. The trigger grants the year
  // inside the same statement, even if the success response is lost.
  const claimed = await env.CONTROL.prepare(
    "UPDATE suite_gifts SET recipient=?,claimed=?,state='claimed',digest=NULL WHERE state='paid' AND digest=? AND EXISTS(SELECT 1 FROM customers WHERE id=? AND billing_revision=? AND checkout_id IS ? AND checkout_attempt IS ?) AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=?) RETURNING id",
  )
    .bind(
      c.id,
      now(),
      digest,
      c.id,
      c.billing_revision,
      c.checkout_id,
      c.checkout_attempt,
      c.id,
    )
    .first();
  assert(
    claimed,
    409,
    "This gift or subscription changed. Refresh your account.",
  );
}

export async function giftPage(req: Request, env: HostedEnv, c: Customer) {
  const url = new URL(req.url);
  const checkoutEnabled = env.SUITE_GIFT_CHECKOUT === "true";
  if (req.method === "POST") {
    if (url.pathname === "/cloud/gifts/buy")
      assert(checkoutEnabled, 503, "Gift purchases are unavailable.");
    await rateLimit(env.CONTROL, "gift:" + c.id, 20, 300);
    const fields = new URLSearchParams(await readText(req, 2048));
    if (url.pathname === "/cloud/gifts/buy") return buy(env, c);
    if (url.pathname === "/cloud/gifts/claim") {
      await claimGift(env, c, fields.get("code") ?? "");
      return redirect("/cloud/gifts?claimed=1");
    }
    if (url.pathname === "/cloud/gifts/issue") {
      const code = randomToken();
      const changed = await env.CONTROL.prepare(
        "UPDATE suite_gifts SET digest=? WHERE id=? AND buyer=? AND state='paid' RETURNING id",
      )
        .bind(await hash(code), fields.get("gift") ?? "", c.id)
        .first();
      assert(
        changed,
        409,
        "This gift is unavailable or has already been redeemed.",
      );
      return page(
        "Your gift code",
        '<p>Copy this code and send it privately to the recipient. It works once. Issuing another code replaces this one.</p><input readonly aria-label="Gift code" value="' +
          escape(code) +
          '"><p>Redeem at <a href="/cloud/gifts">' +
          escape(portal(env)) +
          '/cloud/gifts</a></p><a href="/cloud/account">Back to account</a>',
      );
    }
  }
  assert(
    req.method === "GET" && url.pathname === "/cloud/gifts",
    405,
    "Choose a gift action.",
  );
  const db = env.CONTROL;
  const open = await db
    .prepare(
      "SELECT checkout FROM suite_gifts WHERE state='pending' AND buyer=?",
    )
    .bind(c.id)
    .first<{ checkout: string | null }>();
  if (open?.checkout) await reconcileGift(env, open.checkout);
  const gifts = (
    await db
      .prepare(
        "SELECT * FROM suite_gifts WHERE buyer=? AND state<>'expired' ORDER BY created DESC",
      )
      .bind(c.id)
      .all<Gift>()
  ).results;
  const list = gifts
    .filter((g) => g.state !== "pending")
    .map(
      (g) =>
        '<section class="security-method"><div><h2>' +
        new Date(1000 * g.created).toISOString().slice(0, 10) +
        "</h2><p>" +
        (g.state === "claimed"
          ? "Redeemed"
          : g.digest
            ? "Code issued · replacing it invalidates the previous code"
            : "Ready to share") +
        "</p></div>" +
        (g.state === "paid"
          ? '<form method="post" action="/cloud/gifts/issue"><input type="hidden" name="gift" value="' +
            escape(g.id) +
            '"><button>' +
            (g.digest ? "Replace code" : "Issue code") +
            "</button></form>"
          : "") +
        "</section>",
    )
    .join("");
  const end = Math.max(now(), c.paid_until);
  const purchase = checkoutEnabled
    ? "<p>One year of Finance, Invoicer and Budget for $" +
      annualPrices.bundle +
      ". A gift is a one-time payment.</p>" +
      form(
        "/cloud/gifts/buy",
        gifts.some((g) => g.state === "pending")
          ? "Resume checkout"
          : "Buy a gift",
      )
    : "";
  return page(
    "Suite gifts",
    purchase +
      list +
      "<h2>Redeem a gift</h2><p>Your gift adds 365 days from " +
      new Date(end * 1000).toISOString().slice(0, 10) +
      ". If you pay annually, turn off automatic renewal first.</p>" +
      (c.stripe_customer ? form("/cloud/billing", "Manage billing") : "") +
      '<form method="post" action="/cloud/gifts/claim"><label>Gift code<input name="code" required autocomplete="off" maxlength="128"></label><button>Redeem gift</button></form>' +
      (url.searchParams.has("claimed") && c.paid_until > now()
        ? '<p role="status">Suite access is active through ' +
          new Date(c.paid_until * 1000).toISOString().slice(0, 10) +
          ".</p>"
        : ""),
    200,
    "security",
  );
}
