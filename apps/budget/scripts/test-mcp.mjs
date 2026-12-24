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
  assert(meta.scopes_supported.includes("categories:write"));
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
  const route = base + "/connections";
  async function authorize(days) {
    const enter = await fetch(auth.authorization_endpoint + "?" + q, {
      redirect: "manual",
    });
    assert.equal(enter.status, 302);
    const cookie = owner + "; " + enter.headers.get("set-cookie").split(";")[0];
    assert.equal(
      (await api(route, cookie)).value.consent.label,
      "Local fixture",
    );
    const consent = { action: "consent", client: client_id, scopes: [], days };
    if (days === undefined)
      await api(route, cookie, { ...consent, days: 366 }, 400);
    const start = Math.floor(Date.now() / 1000);
    const redirect = new URL(
      (await api(route, cookie, consent)).value.redirect,
    );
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
    const { access_token: token, expires_in } = await (
      await redeem(verifier)
    ).json();
    assert(token);
    const expected = (days ?? 90) * 86400;
    assert(
      expires_in <= expected &&
        expires_in >= expected - (Math.floor(Date.now() / 1000) - start),
    );
    assert.equal((await redeem(verifier)).status, 400);
    return token;
  }
  const token = await authorize();
  await authorize(365);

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
      categoryId: "bakery",
    },
  ];
  const request = { revision, actions, requestKey: randomUUID() };
  assert.equal(await call(token, "budget_change", request), null);
  const create = async (who, label, days) => {
    const start = Math.floor(Date.now() / 1000);
    const { value } = await api(route, who, {
      action: "create",
      label,
      scopes:
        who === owner
          ? ["transactions:write", "targets:write"]
          : ["transactions:write"],
      days,
    });
    const record = (await api(route, who)).value.grants.find(
      (g) => g.label === label,
    );
    const issued = record.expires - (days ?? 90) * 86400;
    assert(issued >= start && issued <= Math.floor(Date.now() / 1000));
    return value.token;
  };
  for (const days of [0, 1.5, 366])
    await api(route, owner, { action: "create", label: "Invalid", days }, 400);
  await create(owner, "One day", 1);
  const editor = await create(guest, "Editor", 365),
    writer = await create(owner, "Assistant");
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
  const preview = await call(editor, "budget_change", {
    ...request,
    preview: true,
  });
  assert.equal(preview.result.approvalRequired, false);
  assert.equal(preview.result.changedCount, 36);
  assert.deepEqual((await api(route, guest)).value.approvals, []);
  await api(
    base + "/members/" + viewer,
    owner,
    { role: "viewer" },
    200,
    "PATCH",
  );
  assert.equal(await call(editor, "budget_change", request), null);
  assert.equal((await api(base + "/data", owner)).value.revision, revision);

  const submitted = await call(writer, "budget_change", request);
  assert.equal(submitted.result.applied, true);
  assert.equal(submitted.result.approvalId, undefined);
  assert.equal(submitted.revision, revision + 1);
  assert.deepEqual((await api(route, owner)).value.approvals, []);
  // Only a retry with the same payload may reuse a committed request key.
  assert.equal(
    (await call(writer, "budget_change", request)).result.applied,
    true,
  );
  assert.equal(
    await call(writer, "budget_change", {
      ...request,
      requestKey: randomUUID(),
    }),
    null,
  );
  assert.equal(
    await call(writer, "budget_change", {
      ...request,
      revision: submitted.revision,
      actions: [{ ...actions[0], categoryId: "food" }],
    }),
    null,
  );
  const saved = (await api(base + "/data", owner)).value;
  assert.equal(saved.revision, revision + 1);
  assert.deepEqual(
    saved.transactions
      .filter((t) => t.categoryId === "bakery")
      .map((t) => t.id)
      .sort(),
    [...actions[0].ids].sort(),
  );

  const batch = await call(writer, "budget_change", {
    revision: saved.revision,
    requestKey: randomUUID(),
    actions: actions[0].ids.slice(0, 2).map((id) => ({
      kind: "categorize",
      categoryId: "food",
      ids: [id],
    })),
  });
  assert.equal(batch.result.applied, true);
  assert.equal(batch.revision, saved.revision + 1);

  const ids = actions[0].ids.slice(0, 2);
  const trash = {
    revision: batch.revision,
    requestKey: randomUUID(),
    actions: [{ kind: "trashRows", ids }],
  };
  const trashPreview = await call(writer, "budget_change", {
    ...trash,
    preview: true,
  });
  assert.equal(trashPreview.result.approvalRequired, false);
  assert.equal(trashPreview.result.changedCount, ids.length);
  assert.equal(await call(token, "budget_change", trash), null);
  // An old approval request must never be silently treated as a new direct write.
  assert.equal(
    await call(writer, "budget_change", { ...trash, approvalId: randomUUID() }),
    null,
  );
  assert.equal(
    (await api(base + "/data", owner)).value.revision,
    batch.revision,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const moved = await call(writer, "budget_change", trash);
    assert.equal(moved.result.applied, true);
    assert.equal(moved.result.approvalId, undefined);
    assert.equal(moved.revision, batch.revision + 1);
  }
  const after = (await api(base + "/data", owner)).value;
  assert.equal(
    after.transactions.length,
    saved.transactions.length - ids.length,
  );
  assert.deepEqual(
    after.trash
      .at(-1)
      .rows.map((t) => t.id)
      .sort(),
    [...ids].sort(),
  );
  assert.deepEqual((await api(route, owner)).value.approvals, []);
  const record = (await api(route, owner)).value.grants.find(
    (g) => g.label === "Assistant",
  );
  // A scoped assistant can move transactions to trash, but cannot purge them.
  assert.equal(
    await call(writer, "budget_change", {
      revision: after.revision,
      requestKey: randomUUID(),
      actions: [{ kind: "purgeRows", id: after.trash.at(-1).id }],
    }),
    null,
  );
  await api(route, owner, { action: "revoke", id: record.id });
  await call(writer, "budget_accounts", {}, 401);
  // Exercise recovery and leave the full ledger for the export browser test.
  const restored = await api(base + "/actions", owner, {
    revision: after.revision,
    requestKey: randomUUID(),
    action: [{ kind: "restoreRows", id: after.trash.at(-1).id }],
  });
  assert.equal(restored.value.transactions.length, saved.transactions.length);
  const categoryToken = async (scopes) =>
    (
      await api(route, owner, {
        action: "create",
        label: "Category test",
        scopes: ["categories:write", ...scopes],
      })
    ).value.token;
  const categories = await categoryToken([]);
  const withoutRules = await categoryToken([
    "transactions:write",
    "targets:write",
  ]);
  const replacer = await categoryToken([
    "transactions:write",
    "targets:write",
    "rules:write",
  ]);
  const id = "mcp-test";
  const purchase = actions[0].ids[2];
  const split = restored.value.transactions.find(
    (t) => t.id === actions[0].ids[3],
  );
  const fixture = await api(base + "/actions", owner, {
    revision: restored.value.revision,
    requestKey: randomUUID(),
    action: [
      {
        kind: "category",
        value: { id, name: "Test", color: "#abcd12", defaultTags: ["Local"] },
      },
      {
        kind: "rule",
        value: { id: "test-rule", match: "Synthetic test", categoryId: id },
      },
      { kind: "categorize", ids: [purchase], categoryId: id },
      {
        kind: "transaction",
        value: {
          ...split,
          splits: [
            { categoryId: id, amount: -1 },
            { categoryId: "food", amount: split.amount + 1 },
          ],
        },
      },
    ],
  });
  const readCategory = async () => {
    const { result } = await call(token, "budget_categories", {
      categoryId: id,
    });
    assert.equal(result.count, 1);
    return result.items[0];
  };
  const original = await readCategory();
  const edit = {
    revision: fixture.value.revision,
    requestKey: randomUUID(),
    actions: [{ kind: "category", value: { id, name: "Renamed" } }],
  };
  assert.equal(await call(token, "budget_change", edit), null);
  const renamed = { ...original, name: "Renamed" };
  const proposed = await call(categories, "budget_change", {
    ...edit,
    preview: true,
  });
  assert.deepEqual(proposed.result.categoryChanges, [
    { id, before: original, after: renamed },
  ]);
  assert.deepEqual(await readCategory(), original);
  const edited = await call(categories, "budget_change", edit);
  assert.deepEqual(await readCategory(), renamed);
  assert.equal(
    (await call(categories, "budget_change", edit)).result.applied,
    true,
  );
  assert.equal(
    await call(categories, "budget_change", {
      ...edit,
      requestKey: randomUUID(),
    }),
    null,
  );
  const replace = {
    revision: edited.revision,
    requestKey: randomUUID(),
    actions: [{ kind: "removeCategory", id, replace: "bakery" }],
  };
  for (const action of [
    { kind: "removeCategory", id, replace: id },
    { kind: "removeCategory", id },
    { kind: "category", value: { id: "missing", name: "Typo" } },
    { kind: "category", value: { id: "trips", archived: true } },
  ])
    assert.equal(
      await call(replacer, "budget_change", { ...replace, actions: [action] }),
      null,
    );
  assert.equal(await call(categories, "budget_change", replace), null);
  assert.equal(await call(withoutRules, "budget_change", replace), null);
  const removal = await call(replacer, "budget_change", {
    ...replace,
    preview: true,
  });
  assert.equal(removal.result.changedCount, 2);
  const sample = new Map(removal.result.sample.map((row) => [row.id, row]));
  assert.equal(sample.get(purchase).after.category, "bakery");
  assert.equal(sample.get(split.id).before.splits[0].categoryId, id);
  assert.equal(sample.get(split.id).after.splits[0].categoryId, "bakery");
  assert.deepEqual(await readCategory(), renamed);
  const removed = await call(replacer, "budget_change", replace);
  assert.equal(removed.revision, edited.revision + 1);
  assert.equal((await readCategory()).archived, true);
  const final = (await api(base + "/data", owner)).value;
  assert.equal(
    final.transactions.find((t) => t.id === purchase).categoryId,
    "bakery",
  );
  assert.equal(
    final.rules.find((r) => r.id === "test-rule").categoryId,
    "bakery",
  );
  console.log(
    "Budget MCP · category edits and replacement, grouped budgets, funding permissions, PKCE, expiry, pagination, direct 36-row edits and trash, demotion, replay and revocation passed.",
  );
}
