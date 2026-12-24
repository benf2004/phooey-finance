import { assert } from "../../finance/src/server/util";
import type { HostedEnv } from "./control";
export async function stripe(
  env: HostedEnv,
  path: string,
  form?: Record<string, string>,
  key?: string,
  method?: "DELETE",
) {
  assert(
    env.STRIPE_SECRET && env.STRIPE_PRICE,
    503,
    "Checkout is awaiting payment configuration.",
  );
  const headers: Record<string, string> = {
    Authorization: "Bearer " + env.STRIPE_SECRET,
    "Stripe-Version": "2024-06-20",
  };
  if (key) headers["Idempotency-Key"] = key;
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method: method ?? (form ? "POST" : "GET"),
    headers,
    body: form ? new URLSearchParams(form) : undefined,
    redirect: "manual",
  });
  assert(res.ok, 502, "The payment provider is unavailable. Please retry.");
  return (await res.json()) as any;
}
