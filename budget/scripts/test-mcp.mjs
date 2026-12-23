import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
export async function testMCP({
  api,
  base,
  origin,
  mount,
  owner,
  guest,
  viewer,
}) {
  const issuer = origin + mount,
    resource = issuer + "/mcp",
    headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
  const denied = await fetch(resource, { method: "POST", headers, body: "{}" });
  assert.equal(denied.status, 401);
  const meta = await (
    await fetch(
      origin + "/.well-known/oauth-protected-resource" + mount + "/mcp",
    )
  ).json();
  assert.equal(meta.resource, resource);
  const auth = await (
    await fetch(origin + "/.well-known/oauth-authorization-server" + mount)
  ).json();
  assert.equal(auth.issuer, issuer);
  const redirect_uri = "http://127.0.0.1:8817/callback";
  const { client_id } = await (
    await fetch(auth.registration_endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        client_name: "Local fixture",
        redirect_uris: [redirect_uri],
      }),
    })
  ).json();
  assert(client_id);
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({
    resource,
    client_id,
    redirect_uri,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: "check",
    scope: "budget:read",
  });
  const enter = await fetch(auth.authorization_endpoint + "?" + q, {
    redirect: "manual",
  });
  assert.equal(enter.status, 302);
  const cookie = owner + "; " + enter.headers.get("set-cookie").split(";")[0];
  const route = base + "/connections";
  assert.equal((await api(route, cookie)).value.consent.label, "Local fixture");
  const consent = { action: "consent", client: client_id, scopes: [] };
  const redirect = new URL((await api(route, cookie, consent)).value.redirect);
  assert.equal(redirect.searchParams.get("state"), "check");
  const redeem = (code_verifier) =>
    fetch(auth.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        code_verifier,
        code: redirect.searchParams.get("code"),
        client_id,
        resource,
        grant_type: "authorization_code",
        redirect_uri,
      }),
    });
  assert.equal(
    (await redeem(verifier.split("").reverse().join(""))).status,
    400,
  );
  const token = (await (await redeem(verifier)).json()).access_token;
  assert(token);
  assert.equal((await redeem(verifier)).status, 400);
  async function call(bearer, name, args = {}, expected = 200) {
    const res = await fetch(resource, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + bearer },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    assert.equal(res.status, expected);
    if (expected !== 200) return;
    const rpc = await res.json();
    assert(!rpc.error, rpc.error?.message);
    const result = rpc.result;
    if (result.isError) return null;
    return JSON.parse(result.content[0].text);
  }
  const ledger = (await api(base + "/data", owner)).value;
  await api(base + "/actions", owner, {
    revision: ledger.revision,
    requestKey: randomUUID(),
    action: [
      {
        kind: "category",
        value: { id: "bakery", parentId: "food", name: "Bakery" },
      },
      { kind: "category", value: { id: "trips", name: "Trips" } },
      {
        kind: "funding",
        value: { id: "household", accounts: ["checking"], days: 18 },
      },
      {
        kind: "envelope",
        value: {
          id: "vacation",
          name: "Vacation",
          target: 50000,
          from: "2026-05-01",
          categories: ["trips"],
        },
        opening: 1500,
      },
    ],
  });
  const date = "2026-05-05";
  const { result: grouped } = await call(token, "budget_named_budgets", {
    date,
    categoryId: "bakery",
  });
  assert.equal(grouped.count, 1);
  const [food] = grouped.items;
  assert.equal(food.id, "food");
  assert.deepEqual(food.categoryIds.sort(), ["bakery", "food"]);
  assert.equal(food.target, 20000);
  assert.equal(food.remaining, 8250);
  const { result: legacy } = await call(token, "budget_budgets", { date });
  assert.equal(
    legacy.items.find((row) => row.categoryId === "food").spent,
    food.spent,
  );
  const { result: envelopes } = await call(token, "budget_envelopes");
  assert.equal(envelopes.count, 1);
  assert.equal(envelopes.items[0].id, "vacation");
  assert.equal(envelopes.items[0].balance, 1500);
  assert.equal(envelopes.held, 1500);
  const { result: reviews } = await call(token, "budget_funding_reviews");
  assert.equal(reviews.count, 0);
  assert.equal(reviews.available, envelopes.available);
  const { result, revision } = await call(token, "budget_transactions", {
    limit: 36,
  });
  assert.equal(result.items.length, 36);
  const actions = [
    {
      kind: "categorize",
      ids: result.items.map((t) => t.id),
      categoryId: "food",
    },
  ];
  const request = { revision, actions, requestKey: randomUUID() };
  assert.equal(await call(token, "budget_change", request), null);
  const create = async (who) =>
    (
      await api(route, who, {
        action: "create",
        label: "Assistant",
        scopes:
          who === owner
            ? ["transactions:write", "targets:write"]
            : ["transactions:write"],
        days: 1,
      })
    ).value.token;
  const editor = await create(guest),
    writer = await create(owner);
  for (const action of [
    { kind: "allocate", id: "cash", envelopeId: "vacation", amount: 1 },
    {
      kind: "target",
      value: {
        categoryId: "trips",
        from: "2026-05-01",
        rollover: false,
        amount: 500,
      },
    },
    {
      kind: "override",
      value: { categoryId: "bakery", period: "2026-05-01", amount: 500 },
    },
    {
      kind: "target",
      value: {
        categoryId: "food",
        from: "2026-05-01",
        amount: 500,
        rollover: false,
        branches: ["bakery"],
      },
    },
  ])
    assert.equal(
      await call(writer, "budget_change", {
        revision,
        actions: [action],
        requestKey: randomUUID(),
        preview: true,
      }),
      null,
    );
  const preview = await call(editor, "budget_change", request);
  assert(preview.result.approvalId);
  await api(route, guest, { action: "approve", id: preview.result.approvalId });
  await api(
    base + "/members/" + viewer,
    owner,
    { role: "viewer" },
    200,
    "PATCH",
  );
  assert.equal(
    await call(editor, "budget_change", {
      ...request,
      approvalId: preview.result.approvalId,
    }),
    null,
  );
  assert.equal((await api(base + "/data", owner)).value.revision, revision);
  const approvalId = (await call(writer, "budget_change", request)).result
    .approvalId;
  const approved = { ...request, approvalId };
  assert.equal(await call(writer, "budget_change", approved), null);
  await api(route, owner, { action: "approve", id: approvalId });
  assert.equal(
    await call(writer, "budget_change", {
      ...approved,
      requestKey: randomUUID(),
    }),
    null,
  );
  assert.equal(
    (await call(writer, "budget_change", approved)).result.applied,
    true,
  );
  assert.equal(await call(writer, "budget_change", approved), null);
  const record = (await api(route, owner)).value.grants.find(
    (g) => g.label === "Assistant",
  );
  await api(route, owner, { action: "revoke", id: record.id });
  await call(writer, "budget_accounts", {}, 401);
  console.log(
    "Budget MCP · grouped budgets, funding permissions, PKCE, pagination, 36-row approval, alteration, demotion, replay and revocation passed.",
  );
}
