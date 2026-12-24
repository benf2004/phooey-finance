// Run after npm run build. Exercise the packaged gateway in workerd, including
// Request construction, provider verification and the private Melody binding.
// All identities, signing keys and D1 data are disposable. No external network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const portal = "https://account.phooey.foo";
const budget = "https://budget.phooey.foo";
const issuer = "https://accounts.google.com";
const ios = "ios.apps.googleusercontent.com";
const server = "server.apps.googleusercontent.com";
const keys = await generateKeyPair("RS256");
const key = { ...(await exportJWK(keys.publicKey)), kid: "fixture" };
const config = JSON.parse(
  await readFile("apps/account/hosted/worker.example.json", "utf8"),
);
let lookups = 0;
const mf = new Miniflare(
  convertV4MiniflareOptions({
    cf: false,
    modules: true,
    scriptPath: "dist/hosted/worker.js",
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: { CONTROL: "control" },
    bindings: {
      ACCOUNT_ORIGIN: portal,
      APP_ORIGIN: "https://finance.example.test",
      PORTAL_ORIGIN: "https://site.example.test",
      BUDGET_ORIGIN: budget,
      BUDGET_GOOGLE_IOS_CLIENT: ios,
      BUDGET_GOOGLE_SERVER_CLIENT: server,
      MELODY_CLIENT: "test",
    },
    outboundService: (req) => {
      assert.equal(req.url, "https://www.googleapis.com/oauth2/v3/certs");
      return Response.json({ keys: [key] });
    },
    serviceBindings: {
      BUDGET: () => new Response("Unexpected Budget call", { status: 500 }),
      MELODY: async (req) => {
        assert.equal(req.url, "https://finance-internal.invalid/account");
        assert.deepEqual(await req.json(), {
          action: "provider-login",
          provider: "google",
          subject: "linked",
        });
        lookups++;
        return Response.json({ subject: "linked" });
      },
    },
  }),
);

async function request(url, status, cookie = "", body) {
  const response = await mf.dispatchFetch(url, {
    redirect: "manual",
    method: body ? "POST" : "GET",
    headers: {
      Origin: new URL(url).origin,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(
    response.status,
    status,
    new URL(url).pathname + " returned " + response.status,
  );
  return response;
}
function cookie(res, name) {
  const value = res.headers
    .getSetCookie()
    .find((v) => v.startsWith("__Host-phooey_" + name + "="));
  assert(value, name);
  return value.split(";")[0];
}

async function login(combined) {
  const verifier = "v".repeat(43);
  const proof = {
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: "s".repeat(43),
  };
  const path = portal + "/cloud/security/budget/google";
  let entry, nonce, options;
  if (combined) {
    options = await request(path + "/options", 200, "", proof);
    nonce = cookie(options, "budget_nonce");
    entry = "__Host-phooey_budget_enter=ios." + nonce.split("=")[1];
  } else {
    const start = await request(
      budget + "/auth/mobile/start?" + new URLSearchParams(proof),
      303,
    );
    entry = cookie(start, "budget_enter");
    nonce = cookie(
      await request(start.headers.get("location"), 303),
      "budget_nonce",
    );
    options = await request(path + "/options", 200, nonce, {});
  }
  const values = await options.json();
  assert.equal(values.clientID, ios);
  assert.equal(values.serverClientID, server);
  const identityToken = await new SignJWT({
    sub: "linked",
    azp: ios,
    nonce: values.nonce,
  })
    .setProtectedHeader({ alg: "RS256", kid: key.kid })
    .setIssuer(issuer)
    .setAudience(server)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keys.privateKey);
  const attempt = nonce + "; " + cookie(options, "ceremony");
  const finish = await request(path + "/finish", 200, attempt, {
    identityToken,
  });
  await request(path + "/finish", 400, attempt, { identityToken });
  const next = (await finish.json()).next;
  assert.equal(next, portal + "/cloud/budget");
  const handoff = await request(
    next,
    303,
    nonce + "; " + cookie(finish, "session"),
  );
  const accept = await request(handoff.headers.get("location"), 303, entry);
  const callback = new URL(accept.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), proof.state);
  const exchange = await request(budget + "/auth/mobile/exchange", 200, "", {
    code: callback.searchParams.get("code"),
    verifier,
  });
  assert(cookie(exchange, "session"));
}
try {
  const db = await mf.getD1Database("CONTROL");
  const dir = "apps/account/hosted/migrations";
  for (const file of (await readdir(dir))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = await readFile(dir + "/" + file, "utf8");
    await db.exec(sql.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
  }
  await db
    .prepare(
      "INSERT INTO customers(id,email,subject) VALUES('owner','fixture@example.test',?)",
    )
    .bind(issuer + "|linked")
    .run();
  await login(false);
  await login(true);
  assert.equal(lookups, 2);
  console.log("Budget Google sign-in passed in workerd for both launch flows");
} finally {
  await mf.dispose();
}
