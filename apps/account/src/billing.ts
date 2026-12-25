import { assert, id, now, readText } from "../../finance/src/server/util";
import { portal, reserve, type Customer, type HostedEnv } from "./control";
import { trialDays, annualPrices, isAnnualPrice, isPlan, type Plan } from "./pricing";
import { reconcileGift } from "./gifts";

import { stripe } from "./stripe-call";
export const eligibleForTrial = (c: Customer) =>
  !c.subscription && !c.paid_until && !c.trial_ends_at;
// Version both reusable sessions and Stripe retries when trial terms change.
const checkoutOffer = (c: Customer) =>
  eligibleForTrial(c) ? `finance-${trialDays}-days-no-card` : undefined;

export async function refreshCheckout(env: HostedEnv, c: Customer) {
  if (!c.checkout_id || !c.stripe_customer) return;
  const session = await stripe(
    env,
    "checkout/sessions/" + encodeURIComponent(c.checkout_id),
  );
  if (
    session.status === "complete" &&
    session.customer === c.stripe_customer &&
    session.subscription
  )
    await reconcile(env, session.subscription);
}

function prices(env: HostedEnv) {
  return {
    finance: env.STRIPE_FINANCE_PRICE,
    budget: env.STRIPE_BUDGET_PRICE,
    bundle: env.STRIPE_PRICE,
  };
}

// Price IDs are server configuration. Historical IDs only ever bought the suite.
function planForPrice(env: HostedEnv, id: unknown): Plan | undefined {
  if (typeof id !== "string" || !id) return;
  const current = prices(env);
  const matches = (Object.keys(current) as Plan[]).filter(
    (plan) => current[plan] === id,
  );
  if (
    env.STRIPE_PREVIOUS_PRICES?.split(",").includes(id) &&
    !matches.includes("bundle")
  )
    matches.push("bundle");
  return matches.length === 1 ? matches[0] : undefined;
}

async function preparePlan(env: HostedEnv, c: Customer, plan: Plan) {
  assert(
    plan === "finance" || env.BUDGET_ORIGIN,
    503,
    "Budget is unavailable.",
  );
  const priceId = prices(env)[plan];
  assert(
    priceId && planForPrice(env, priceId) === plan,
    503,
    "This plan is awaiting payment configuration.",
  );
  const price = await stripe(env, "prices/" + encodeURIComponent(priceId));
  assert(
    price.id === priceId && isAnnualPrice(price, plan),
    503,
    `The $${annualPrices[plan]} annual price is unavailable.`,
  );
  const reserved = await reserve(env, c.id, plan !== "finance");
  if (plan !== "finance") {
    const ready = await env.CONTROL.prepare(
      `SELECT 1 FROM budget_households WHERE id=? AND binding=?
       AND ((state='ready' AND owner IS NULL) OR (state='active' AND owner=(SELECT storage_owner FROM budget_entitlements e WHERE e.household=budget_households.id AND e.sponsor=?)))`,
    )
      .bind(reserved.id, "BUDGET_DB_" + reserved.id.replaceAll("-", "_"), c.id)
      .first();
    const probe =
      ready &&
      env.BUDGET &&
      (await env.BUDGET.fetch(
        new Request(
          "https://budget-internal.invalid/ready/" +
            encodeURIComponent(reserved.id),
        ),
      ));
    assert(
      probe?.status === 204,
      503,
      "Budget capacity is temporarily unavailable. No charge was made.",
    );
  }
  return priceId;
}

// Keep plan changes out of the general billing portal. An upgrade requires
// explicit confirmation on Stripe and a reconciled payment before access.
export const canAddBudget = (env: HostedEnv, c: Customer) =>
  !!(
    env.STRIPE_UPGRADE_PORTAL &&
    env.BUDGET_ORIGIN &&
    c.stripe_customer &&
    c.subscription &&
    c.plan === "finance" &&
    c.paid_until > now() &&
    c.gift_until <= now() &&
    c.trial_ends_at <= now() &&
    !c.complimentary &&
    !c.is_admin
  );

export async function addBudget(env: HostedEnv, c: Customer) {
  assert(
    canAddBudget(env, c),
    409,
    "This subscription cannot be upgraded here.",
  );
  const sub = await stripe(
    env,
    "subscriptions/" + encodeURIComponent(c.subscription!),
  );
  const item = sub.items?.data?.[0];
  assert(
    sub.id === c.subscription &&
      sub.customer === c.stripe_customer &&
      sub.status === "active" &&
      !sub.cancel_at_period_end &&
      !sub.cancel_at &&
      item?.id &&
      item.quantity === 1 &&
      sub.items.data.length === 1 &&
      !sub.items.has_more &&
      planForPrice(env, item.price?.id) === "finance",
    409,
    "Review your current subscription in Manage billing.",
  );
  const price = await preparePlan(env, c, "bundle");
  const back = portal(env) + "/cloud/account";
  const session = await stripe(env, "billing_portal/sessions", {
    configuration: env.STRIPE_UPGRADE_PORTAL!,
    customer: c.stripe_customer!,
    return_url: back,
    "flow_data[type]": "subscription_update_confirm",
    "flow_data[subscription_update_confirm][subscription]": sub.id,
    "flow_data[subscription_update_confirm][items][0][id]": item.id,
    "flow_data[subscription_update_confirm][items][0][price]": price,
    "flow_data[subscription_update_confirm][items][0][quantity]": "1",
    "flow_data[after_completion][type]": "redirect",
    "flow_data[after_completion][redirect][return_url]": back,
  });
  return session.url as string;
}

export async function checkout(env: HostedEnv, c: Customer, plan: unknown) {
  assert(
    !c.is_admin,
    409,
    "Administrator accounts already include dashboard access.",
  );
  assert(
    !c.complimentary,
    409,
    "Your account already has complimentary access.",
  );
  assert(c.paid_until <= now(), 409, "Your subscription is already active.");
  assert(isPlan(plan), 400, "Choose Budget, Finance or Finance with Budget.");
  if (c.subscription) {
    const previous = await stripe(
      env,
      "subscriptions/" + encodeURIComponent(c.subscription),
    );
    if (!["canceled", "incomplete_expired"].includes(previous.status))
      return billingPortal(env, c);
  }
  const priceId = await preparePlan(env, c, plan);
  if (!c.stripe_customer) {
    const account = await stripe(
      env,
      "customers",
      { email: c.email, "metadata[phooey_customer]": c.id },
      "customer-" + c.id,
    );
    await env.CONTROL.prepare(
      "UPDATE customers SET stripe_customer=? WHERE id=? AND stripe_customer IS NULL",
    )
      .bind(account.id, c.id)
      .run();
  }
  c = (await env.CONTROL.prepare("SELECT * FROM customers WHERE id=?")
    .bind(c.id)
    .first<Customer>())!;
  if (c.checkout_id) {
    const prior = await stripe(
      env,
      "checkout/sessions/" + encodeURIComponent(c.checkout_id),
    );
    assert(
      prior.customer === c.stripe_customer,
      409,
      "Check the billing assignment.",
    );
    if (prior.status === "open") {
      if (
        prior.metadata?.price === priceId &&
        prior.metadata.offer === checkoutOffer(c)
      )
        return prior.url as string;
      // Replace links issued under a different price or trial offer.
      await stripe(
        env,
        "checkout/sessions/" + encodeURIComponent(c.checkout_id) + "/expire",
        {},
        "expire-" + c.checkout_id,
      );
    }
    if (prior.status === "complete" && prior.subscription) {
      await reconcile(env, prior.subscription);
      const after = await env.CONTROL.prepare(
        "SELECT paid_until FROM customers WHERE id=?",
      )
        .bind(c.id)
        .first<{ paid_until: number }>();
      if (after!.paid_until > now()) return portal(env) + "/cloud/account";
      assert(
        prior.subscription === c.subscription,
        409,
        "Your previous checkout is still being verified.",
      );
    }
    await env.CONTROL.prepare(
      "UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL,checkout_plan=NULL WHERE id=? AND checkout_id=?",
    )
      .bind(c.id, c.checkout_id)
      .run();
  }
  const attempt = await env.CONTROL.prepare(
    `UPDATE customers SET checkout_attempt=COALESCE(checkout_attempt,?),checkout_plan=?
     WHERE id=? AND paid_until<=? AND checkout_id IS NULL
       AND (checkout_plan IS NULL OR checkout_plan=?)
       AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id)
       AND NOT EXISTS(SELECT 1 FROM free_accounts WHERE customer=customers.id)
       AND NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=customers.id)
     RETURNING *`,
  )
    .bind(id(), plan, c.id, now(), plan)
    .first<Customer>();
  assert(attempt, 409, "The subscription has changed. Refresh your account.");
  const offer = checkoutOffer(attempt);
  const session = await stripe(
    env,
    "checkout/sessions",
    {
      mode: "subscription",
      ...(offer
        ? {
            "subscription_data[trial_period_days]": String(trialDays),
            "subscription_data[trial_settings][end_behavior][missing_payment_method]":
              "cancel",
            "metadata[offer]": offer,
            payment_method_collection: "if_required",
          }
        : {}),
      "payment_method_types[0]": "card",
      "automatic_tax[enabled]":
        env.STRIPE_AUTOMATIC_TAX === "true" ? "true" : "false",
      ...(env.STRIPE_AUTOMATIC_TAX === "true"
        ? { "customer_update[address]": "auto" }
        : {}),
      customer: c.stripe_customer!,
      "metadata[price]": priceId,
      "metadata[plan]": plan,
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: portal(env) + "/cloud/account?checkout=complete",
      cancel_url: portal(env) + "/cloud/account?plan=" + plan,
    },
    (offer ? offer + "-" : "") +
      "checkout-" +
      attempt.checkout_attempt +
      "-" +
      priceId,
  );
  await env.CONTROL.prepare(
    "UPDATE customers SET checkout_id=? WHERE id=? AND checkout_attempt=?",
  )
    .bind(session.id, c.id, attempt.checkout_attempt)
    .run();
  return session.url as string;
}
export async function billingPortal(env: HostedEnv, c: Customer) {
  assert(c.stripe_customer, 400, "There is no billing account yet.");
  return (
    await stripe(env, "billing_portal/sessions", {
      customer: c.stripe_customer,
      return_url: portal(env) + "/cloud/account",
    })
  ).url as string;
}
async function reconcile(env: HostedEnv, subscriptionId: string) {
  // Read the current provider state after taking the revision snapshot. Concurrent deliveries retry.
  const probe = await stripe(
    env,
    "subscriptions/" + encodeURIComponent(subscriptionId),
  );
  const customer = await env.CONTROL.prepare(
    "SELECT * FROM customers WHERE stripe_customer=?",
  )
    .bind(probe.customer)
    .first<Customer>();
  if (
    !customer ||
    (await env.CONTROL.prepare("SELECT 1 FROM suite_closures WHERE customer=?")
      .bind(customer.id)
      .first())
  )
    return;
  const sub = await stripe(
    env,
    "subscriptions/" +
      encodeURIComponent(subscriptionId) +
      "?expand[]=latest_invoice",
  );
  const items = sub.items?.data;
  if (
    sub.customer !== customer.stripe_customer ||
    sub.id !== subscriptionId ||
    !Array.isArray(items) ||
    items.length !== 1 ||
    sub.items.has_more ||
    items[0]?.quantity !== 1
  )
    return;
  const price = items[0].price;
  const plan = planForPrice(env, price?.id);
  if (!plan) return;
  // An archived Stripe price can still renew. Only the historical suite
  // allowlist may differ from today's annual amounts.
  if (price.id === prices(env)[plan] && !isAnnualPrice(price, plan, true))
    return;
  if (
    customer.subscription &&
    customer.subscription !== sub.id &&
    customer.paid_until > now()
  )
    return;
  const invoice = sub.latest_invoice;
  const active =
    sub.status === "active" &&
    invoice?.status === "paid" &&
    (!sub.trial_end || invoice.billing_reason !== "subscription_create");
  // Failed renewals must not grant a fresh unpaid year. Keep only an already earned term.
  const trialEnd = sub.status === "trialing" ? sub.trial_end : 0;
  if (sub.status === "trialing")
    assert(
      Number.isSafeInteger(trialEnd) && trialEnd > 0,
      502,
      "Invalid trial end from Stripe.",
    );
  const until =
    trialEnd ||
    (active
      ? sub.current_period_end
      : Math.min(customer.paid_until, sub.ended_at ?? customer.paid_until));
  const result = await env.CONTROL.prepare(
    "UPDATE customers SET subscription=?,plan=?,paid_until=MAX(?,gift_until),trial_ends_at=?,billing_revision=billing_revision+1 WHERE id=? AND billing_revision=?",
  )
    .bind(
      sub.id,
      active || trialEnd ? plan : customer.plan,
      until,
      trialEnd,
      customer.id,
      customer.billing_revision,
    )
    .run();
  assert(result.meta.changes === 1, 503, "Concurrent billing update. Retry.");
  if (active)
    await env.CONTROL.prepare(
      "INSERT OR IGNORE INTO milestones(customer,event,day) VALUES(?,'paid',date('now'))",
    )
      .bind(customer.id)
      .run();
}
export async function webhook(env: HostedEnv, request: Request) {
  assert(
    env.STRIPE_WEBHOOK_SECRET,
    503,
    "Billing notifications are not configured.",
  );
  const body = await readText(request, 250_000);
  const parts = (request.headers.get("Stripe-Signature") || "").split(",");
  const time = parts.find((x) => x.startsWith("t="))?.slice(2) ?? "";
  assert(
    /^\d+$/.test(time) && Math.abs(now() - Number(time)) <= 300,
    400,
    "Invalid signature.",
  );
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.STRIPE_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  let valid = false;
  for (const part of parts.filter((x) => /^v1=[0-9a-f]{64}$/.test(x))) {
    const bytes = Uint8Array.from(part.slice(3).match(/../g)!, (v) =>
      parseInt(v, 16),
    );
    if (
      await crypto.subtle.verify(
        "HMAC",
        key,
        bytes,
        encoder.encode(time + "." + body),
      )
    )
      valid = true;
  }
  assert(valid, 400, "Invalid signature.");
  const event = JSON.parse(body);
  if (
    [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
    ].includes(event.type) &&
    event.data.object.metadata?.suite_gift
  ) {
    await reconcileGift(env, event.data.object.id);
  }
  if (event.type.startsWith("customer.subscription."))
    await reconcile(env, event.data.object.id);
  if (
    [
      "checkout.session.completed",
      "invoice.paid",
      "invoice.payment_failed",
    ].includes(event.type) &&
    event.data.object.subscription
  )
    await reconcile(env, event.data.object.subscription);
  return Response.json({ received: true });
}

// A completed checkout may contain a subscription whose first webhook has
// not reached the portal. Expire open checkouts before cancellation.
export async function closeBilling(env: HostedEnv, c: Customer) {
  const subscriptions = new Set<string>(c.subscription ? [c.subscription] : []);
  if (c.checkout_id) {
    const path = "checkout/sessions/" + encodeURIComponent(c.checkout_id);
    const checkout = await stripe(env, path);
    assert(
      checkout.customer === c.stripe_customer,
      409,
      "Check the billing assignment.",
    );
    if (checkout.status === "open")
      await stripe(env, path + "/expire", {}, "close-" + c.checkout_id);
    if (checkout.subscription) subscriptions.add(checkout.subscription);
  }
  for (const subId of subscriptions) {
    const path = "subscriptions/" + encodeURIComponent(subId);
    const sub = await stripe(env, path);
    assert(
      c.stripe_customer &&
        sub.customer === c.stripe_customer &&
        sub.id === subId,
      409,
      "Check the billing assignment.",
    );
    if (!["canceled", "incomplete_expired"].includes(sub.status)) {
      const closed = await stripe(env, path, undefined, undefined, "DELETE");
      assert(
        closed.status === "canceled" && closed.id === subId,
        502,
        "Cancellation is pending.",
      );
    }
  }
}
