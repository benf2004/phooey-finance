import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { rateLimit } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON } from "../../finance/src/server/util";
import {
  afterPrimary,
  challenge,
  consume,
  cookie,
  readCookie,
  type HostedEnv,
} from "./control";
import { beginNativeBudget } from "./budget-domain";
import { socialAccounts, type Provider } from "./identities";

const bundle = "foo.phooey.budget";
export const budgetAssociation = {
  webcredentials: { apps: ["BCU8ZR2922." + bundle] },
};
const keys = {
  apple: createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys")),
  google: createRemoteJWKSet(
    new URL("https://www.googleapis.com/oauth2/v3/certs"),
  ),
};

export async function budgetProvider(
  env: HostedEnv,
  req: Request,
  provider: Provider,
  start: boolean,
) {
  const { issuer, name } = socialAccounts[provider];
  const google = provider === "google";
  const audience = google ? env.BUDGET_GOOGLE_SERVER_CLIENT : bundle;
  assert(
    env.MELODY &&
      env.BUDGET_ORIGIN &&
      audience &&
      (!google || env.BUDGET_GOOGLE_IOS_CLIENT),
    503,
    name + " sign-in is unavailable.",
  );
  await rateLimit(
    env.CONTROL,
    "budget-provider:" + (req.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  const entry = readCookie(req, "budget_nonce");
  const purpose = "budget-ios:" + provider;
  if (start) {
    // Accept a prior Budget start or create one with the app's PKCE challenge
    // here, avoiding two redirects before the system prompt.
    const nonce =
      entry || (await beginNativeBudget(req, env, await readJSON(req, 1024)));
    const budget = await hash(nonce);
    if (entry) {
      assert(
        await env.CONTROL.prepare(
          "SELECT 1 FROM challenges WHERE digest=? AND audience=? AND expires>?",
        )
          .bind(budget, "budget-native-start:" + env.BUDGET_ORIGIN, now())
          .first(),
        400,
        "Start sign-in from Budget.",
      );
    }
    // The provider sees a digest. Its ID token alone cannot redeem this attempt.
    const secret = await challenge(env, purpose, { budget }, 300);
    const response = Response.json(
      {
        nonce: await hash(secret),
        ...(google
          ? { clientID: env.BUDGET_GOOGLE_IOS_CLIENT, serverClientID: audience }
          : {}),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": cookie("ceremony", secret, 300),
        },
      },
    );
    if (!entry)
      response.headers.append("Set-Cookie", cookie("budget_nonce", nonce, 600));
    return response;
  }
  const { identityToken } = z
    .object({ identityToken: z.string().min(1).max(8192) })
    .parse(await readJSON(req, 10000));
  const secret = readCookie(req, "ceremony");
  const attempt = await consume(env, purpose, secret);
  assert(
    attempt.budget === (await hash(entry)),
    403,
    "Restart Budget sign-in.",
  );
  const verified = await jwtVerify(identityToken, keys[provider], {
    issuer: google ? [issuer, "accounts.google.com"] : issuer,
    audience,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "iat", "sub", "nonce"],
    maxTokenAge: "5m",
  }).catch(() => null);
  const claims = verified?.payload;
  assert(
    claims?.sub &&
      claims.sub.length <= 255 &&
      claims.aud === audience &&
      claims.nonce === (await hash(secret)) &&
      (!google || claims.azp === env.BUDGET_GOOGLE_IOS_CLIENT),
    401,
    "Couldn’t verify " + name + " sign-in. Try again.",
  );

  // Require both a verified Melody profile and an existing Phooey link.
  // Email can change or be absent. It must never select a household.
  const missing =
    "Sign in another way and connect " +
    name +
    " in your Phooey account settings.";
  const response = await env.MELODY.fetch(
    new Request("https://finance-internal.invalid/account", {
      method: "POST",
      // Workers supports manual redirects. Only a successful JSON response
      // from the private binding can authorize this identity.
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "provider-login",
        provider,
        subject: claims.sub,
      }),
    }),
  ).catch(() => null);
  assert(response?.status !== 409, 403, missing);
  const verifiedProfile = response?.ok
    ? await response.json<{ subject?: string }>().catch(() => null)
    : null;
  assert(
    verifiedProfile?.subject === claims.sub,
    503,
    "Account verification is unavailable. Try again later.",
  );
  const account = await env.CONTROL.prepare(
    `SELECT c.id,c.security_version FROM login_identities i JOIN customers c ON c.id=i.customer
     WHERE i.subject=? AND c.pending_free=0
     AND NOT EXISTS(SELECT 1 FROM retired_budget_login_subjects r WHERE r.subject=i.subject)`,
  )
    .bind(issuer + "|" + claims.sub)
    .first<{ id: string; security_version: number }>();
  assert(account, 403, missing);
  return afterPrimary(
    env,
    account.id,
    false,
    account.security_version,
    "/cloud/budget",
  );
}
