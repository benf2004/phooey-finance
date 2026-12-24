import { expect, it, vi } from "vitest";
import { issueSession } from "../apps/account/src/control";
import worker from "../apps/account/src/worker";
import { app, gatewayFixture } from "./fixtures/hosted";

const account = "https://account.phooey.foo";
const targetAuthId = "00000000-0000-4000-8000-000000000017";
const targetEmail = "temporary@example.test";
const targetSubject = "melody:" + app + "|" + targetAuthId;

async function setup() {
  const { db, env } = gatewayFixture();
  env.ACCOUNT_ORIGIN = account;
  const raw = db.raw;
  raw.exec("INSERT INTO account_admins(customer) VALUES('owner')");
  raw
    .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
    .run("target", targetSubject, targetEmail);
  raw
    .prepare("INSERT INTO login_identity_emails VALUES(?,?)")
    .run(targetSubject, targetEmail);
  raw.exec(
    "INSERT INTO login_keys VALUES('key','target','primary','key',0,'Synthetic key')",
  );
  raw.exec(
    "INSERT INTO login_identities VALUES('https://accounts.google.com|synthetic','target')",
  );
  raw.exec("INSERT INTO milestones VALUES('target','signup',date('now'))");
  const cookies = {
    admin: (await issueSession(env, "owner", account)).split(";")[0],
    target: (await issueSession(env, "target", account)).split(";")[0],
    finance: (await issueSession(env, "target", app)).split(";")[0],
  };
  const identity = vi.fn(async (req: Request) => {
    expect(req.url).toBe("https://finance-internal.invalid/account");
    expect(await req.json()).toEqual({ action: "close", authId: targetAuthId });
    return Response.json({ removed: true });
  });
  env.MELODY = { fetch: identity } as unknown as Fetcher;
  const pending: Promise<unknown>[] = [];
  const request = (path: string, init: RequestInit = {}) =>
    worker.fetch(
      new Request(account + path, {
        ...init,
        headers: { Cookie: cookies.admin, ...init.headers },
      }),
      env,
      {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      } as unknown as ExecutionContext,
    );
  const review = (id = "target", Cookie = cookies.admin) =>
    request("/admin?delete=" + id, { headers: { Cookie } });
  const ticket = async (id = "target") => {
    const res = await review(id);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("No financial workspace");
    return html.match(/name="ticket" value="([^"]+)"/)![1];
  };
  const post = (
    t: string,
    opts: {
      target?: string;
      cookie?: string;
      origin?: string;
      confirmation?: string;
    } = {},
  ) =>
    request("/admin", {
      method: "POST",
      headers: {
        Origin: opts.origin ?? account,
        Cookie: opts.cookie ?? cookies.admin,
      },
      body: new URLSearchParams({
        action: "delete",
        target: opts.target ?? "target",
        ticket: t,
        confirmation: opts.confirmation ?? "DELETE ACCOUNT",
      }),
    });
  return {
    db,
    raw,
    env,
    cookies,
    request,
    review,
    ticket,
    post,
    identity,
    pending,
  };
}

it("offers deletion only for an eligible account and requires explicit confirmed, fresh admin session", async () => {
  const f = await setup();
  const directory = await (await f.request("/admin")).text();
  expect(directory).toContain(
    'aria-label="Delete account temporary@example.test"',
  );
  expect(directory).toContain("Administrator protected");
  expect((await f.review("owner")).status).toBe(409);
  expect((await f.review("target", f.cookies.target)).status).toBe(403);
  expect((await f.review("missing")).status).toBe(404);
  const ticket = await f.ticket();
  expect((await f.post(ticket, { confirmation: "DELETE" })).status).toBe(400);
  expect((await f.post(ticket, { origin: app })).status).toBe(403);
  expect((await f.post(ticket, { cookie: f.cookies.target })).status).toBe(403);
  f.raw.exec(
    "UPDATE sessions SET expires=unixepoch()+60 WHERE customer='owner'",
  );
  expect(await (await f.review()).text()).toContain("Sign in again");
  expect((await f.post(ticket)).status).toBe(403);
  expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  expect(f.identity).not.toHaveBeenCalled();
});

it("revokes only the target sessions and credentials, preserves workspaces and leaves an audited tombstone", async () => {
  const f = await setup();
  const ticket = await f.ticket();
  const res = await f.post(ticket);
  expect(res.status).toBe(303);
  expect(res.headers.get("Location")).toBe("/admin?deleted=1");
  expect(
    f.raw.prepare("SELECT * FROM sessions WHERE customer='target'").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT * FROM sessions WHERE customer='owner'").all(),
  ).toHaveLength(1);
  expect(
    f.raw
      .prepare(
        "SELECT stage,admin_actor,workspace,household FROM suite_closures WHERE customer='target'",
      )
      .get(),
  ).toMatchObject({ admin_actor: "owner", workspace: null, household: null });
  await Promise.all(f.pending);
  expect(f.identity).toHaveBeenCalledTimes(1);
  expect(
    f.raw
      .prepare("SELECT email,subject FROM customers WHERE id='target'")
      .get(),
  ).toMatchObject({ email: "", subject: "closed:target" });
  expect(
    f.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='target'")
      .get(),
  ).toMatchObject({ stage: "complete" });
  expect(
    f.raw
      .prepare("SELECT * FROM login_identities WHERE customer='target'")
      .all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT * FROM login_keys WHERE customer='target'").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='one'").get(),
  ).toMatchObject({ owner: "owner" });
  expect(await (await f.request("/admin?deleted=1")).text()).not.toContain(
    targetEmail,
  );
  expect((await f.post(ticket)).status).toBe(400);
  expect(() =>
    f.raw.exec(
      "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
    ),
  ).toThrow("Account deletion in progress");
  expect(() =>
    f.raw.exec("INSERT INTO suite_gifts(id,buyer) VALUES('gift','target')"),
  ).toThrow("Account deletion in progress");
  await expect(issueSession(f.env, "target", account)).rejects.toThrow(
    "Account closure in progress",
  );
});

it("rechecks the target's workspace, billing, separate login and admin status after review", async () => {
  for (const [sql, blocker] of [
    [
      "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
      "Assigned workspace",
    ],
    [
      "UPDATE customers SET stripe_customer='cus_synthetic' WHERE id='target'",
      "Billing or gift history",
    ],
    [
      "INSERT INTO suite_budget_invites VALUES('target','secondary@example.test','digest',unixepoch()+1000,1)",
      "Separate Budget sign-in",
    ],
    ["INSERT INTO account_admins VALUES('target')", "Administrator protected"],
    [
      "INSERT INTO budget_households(id,owner,binding,state) VALUES('home','target','BUDGET_DB_home','active')",
      "Budget access or household",
    ],
    [
      "INSERT INTO suite_gifts(id,buyer) VALUES('gift','target')",
      "Billing or gift history",
    ],
  ]) {
    const f = await setup();
    const ticket = await f.ticket();
    f.raw.exec(sql);
    expect((await f.post(ticket)).status).toBe(409);
    expect((await f.review()).status).toBe(409);
    expect(await (await f.request("/admin")).text()).toContain(blocker);
    expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
    expect(
      f.raw.prepare("SELECT * FROM sessions WHERE customer='target'").all(),
    ).toHaveLength(2);
    expect(f.identity).not.toHaveBeenCalled();
  }
});

it("rejects a review ticket replay from another admin session, and SQL blocks closure of admins or assigned targets", async () => {
  const f = await setup();
  const t = await f.ticket();
  const other = (await issueSession(f.env, "owner", account)).split(";")[0];
  expect((await f.post(t, { cookie: other })).status).toBe(403);
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,stage,admin_actor) VALUES('owner','identity','owner')",
    ),
  ).toThrow("different administrator");
  f.raw.exec(
    "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
  );
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,stage,admin_actor) VALUES('target','identity','owner')",
    ),
  ).toThrow("unassigned account");
});

it("preserves another account's shared-address waitlist entry", async () => {
  const f = await setup();
  f.raw
    .prepare(
      "INSERT INTO customers(id,email,subject) VALUES('other',?,'other-subject')",
    )
    .run(targetEmail);
  f.raw
    .prepare("INSERT INTO waitlist(email,joined) VALUES(?,unixepoch())")
    .run(targetEmail);
  const t = await f.ticket();
  expect((await f.post(t)).status).toBe(303);
  await Promise.all(f.pending);
  expect(
    f.raw.prepare("SELECT email FROM customers WHERE id='other'").get(),
  ).toMatchObject({ email: targetEmail });
  expect(f.raw.prepare("SELECT email FROM waitlist").get()).toMatchObject({
    email: targetEmail,
  });
});
