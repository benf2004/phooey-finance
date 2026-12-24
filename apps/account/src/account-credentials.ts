import { z } from "zod";
import { recordLoginEmail } from "./identities";
import { rateLimit } from "../../finance/src/server/auth";
import { AppError, assert, hash, id, now, randomToken } from "../../finance/src/server/util";
import {
  finishSession,
  portal,
  identityNamespace,
  readCookie,
  type Customer,
  type HostedEnv,
} from "./control";

const emailSchema = z.email().max(254);
const credential = z.object({ authId: z.string().min(1), email: emailSchema });
type Login = { authId: string | null; email: string };
type Change = Login & {
  customer: string;
  newEmail?: string;
  stage: "current" | "new" | "password";
  proof?: string;
};
const lifetime = 600;
const expired = "This verification expired. Start again to get a new code.";
const unavailable = "We couldn’t reach the sign-in service. Try again shortly.";
const identityPrefix = (env: HostedEnv) => "melody:" + identityNamespace(env) + "|";

// The public proxy only forwards identity/v1 and the authorization UI. This
// private service call never inherits a user-supplied URL, cookie or header.
async function melody(env: HostedEnv, body: object) {
  assert(env.MELODY, 503, unavailable);
  const response = await env.MELODY.fetch(
    new Request("https://finance-internal.invalid/account", {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  ).catch(() => null);
  assert(response, 503, unavailable);
  const result = await response.json<{ error?: string }>().catch(() => null);
  assert(result, 503, unavailable);
  if (!response.ok) {
    switch (result.error) {
      case "taken":
        throw new AppError(
          409,
          "That address already has a sign-in. Choose a different email or connect the existing sign-in under Sign-in and security.",
        );
      case "same":
        throw new AppError(400, "Choose a password you aren’t using now.");
      case "weak":
        throw new AppError(
          400,
          "Use at least 8 characters with uppercase and lowercase letters, a number and a symbol.",
        );
      case "stale":
        throw new AppError(
          409,
          "Your sign-in changed. Refresh the page and start again.",
        );
      default:
        throw new AppError(503, unavailable);
    }
  }
  return result;
}

// An Apple/Google subject is not a password credential. Only edit an identity
// already mapped to this customer, never an identity found by matching email.
export async function passwordLogin(
  env: HostedEnv,
  c: Customer,
): Promise<Login> {
  const prefix = identityPrefix(env);
  if (c.subject.startsWith(prefix))
    return { authId: c.subject.slice(prefix.length), email: c.email };
  const linked = await env.CONTROL.prepare(
    "SELECT subject FROM login_identities WHERE customer=? AND substr(subject,1,?)=? ORDER BY rowid LIMIT 1",
  )
    .bind(c.id, prefix.length, prefix)
    .first<{ subject: string }>();
  if (!linked) return { authId: null, email: c.email };
  const authId = linked.subject.slice(prefix.length);
  const record = credential.parse(
    await melody(env, { action: "lookup", authId }),
  );
  assert(record.authId === authId, 503, unavailable);
  return record;
}

export function accountJson(value: object, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

// Only the browser has the random ticket. A database dump alone can't be
// used to guess a six-digit code. One active flow per signed-in browser.
async function nextStep(
  env: HostedEnv,
  audience: string,
  change: Change,
  retry?: { error: string; expires: number },
) {
  const ticket = randomToken();
  const email = change.stage === "new" ? change.newEmail! : change.email;
  if (change.stage !== "password") {
    await rateLimit(
      env.CONTROL,
      "account-mail:" + change.customer,
      10,
      lifetime,
    );
    await rateLimit(
      env.CONTROL,
      "account-inbox:" + (await hash(email.toLowerCase())),
      6,
      lifetime,
    );
    const sent = await melody(env, {
      action: "send",
      email,
      purpose: change.newEmail ? change.stage : "password",
    });
    const { code } = z
      .object({ code: z.string().regex(/^\d{6}$/) })
      .parse(sent);
    change.proof = await hash(ticket + "." + code);
  } else delete change.proof;
  await env.CONTROL.batch([
    env.CONTROL.prepare("DELETE FROM challenges WHERE audience=?").bind(
      audience,
    ),
    env.CONTROL.prepare("INSERT INTO challenges VALUES(?,?,?,?)").bind(
      await hash(ticket),
      audience,
      JSON.stringify(change),
      retry?.expires ?? now() + lifetime,
    ),
  ]);
  if (retry) return accountJson({ ticket, error: retry.error }, 400);
  return accountJson({
    ticket,
    step: change.stage,
    email: change.stage === "password" ? change.newEmail || email : email,
  });
}

const command = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("email"),
    email: z.string().trim().toLowerCase().pipe(emailSchema),
  }),
  z.object({ action: z.literal("password") }),
  z.object({ action: z.literal("resend"), ticket: z.string().length(43) }),
  z.object({
    action: z.literal("verify"),
    ticket: z.string().length(43),
    code: z.string().regex(/^\d{6}$/),
  }),
  z.object({
    action: z.literal("save"),
    ticket: z.string().length(43),
    password: z.string().min(1).max(256),
  }),
]);

export async function changeCredential(
  req: Request,
  env: HostedEnv,
  c: Customer,
  input: unknown,
) {
  assert(env.MELODY, 403, "Manage sign-in with your identity provider.");
  const parsed = command.safeParse(input);
  assert(parsed.success, 400, "Check your entry and try again.");
  const data = parsed.data;
  const session = await hash(readCookie(req, "session"));
  const audience = "account:" + session;
  if (data.action === "email" || data.action === "password") {
    const login = await passwordLogin(env, c);
    if (data.action === "email") {
      assert(
        data.email !== login.email.toLowerCase(),
        400,
        "Enter a different email address.",
      );
      assert(
        data.email !== c.backup_email?.toLowerCase(),
        400,
        "Remove this address from backup contacts first.",
      );
    }
    return nextStep(env, audience, {
      ...login,
      customer: c.id,
      stage: "current",
      newEmail: data.action === "email" ? data.email : undefined,
    });
  }

  const digest = await hash(data.ticket);
  const row = await env.CONTROL.prepare(
    "SELECT payload,expires FROM challenges WHERE digest=? AND audience=? AND expires>?",
  )
    .bind(digest, audience, now())
    .first<{ payload: string; expires: number }>();
  assert(row, 410, expired);
  const change: Change = JSON.parse(row.payload);
  assert(change.customer === c.id, 403, expired);
  if (data.action !== "save") {
    assert(change.stage !== "password", 400, expired);
    if (data.action === "verify") {
      await rateLimit(env.CONTROL, "account-verify:" + c.id, 15, lifetime);
      assert(
        change.proof === (await hash(data.ticket + "." + data.code)),
        400,
        "That code didn’t match. Enter the latest six-digit code.",
      );
    }
  } else {
    assert(change.stage === "password", 403, expired);
    assert(
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}$/.test(
        data.password,
      ),
      400,
      "Use at least 8 characters with uppercase and lowercase letters, a number and a symbol.",
    );
    assert(
      new TextEncoder().encode(data.password).length <= 72,
      400,
      "Choose a shorter password (up to 72 bytes).",
    );
  }

  // Consume before advancing or writing credentials, even on concurrent POSTs.
  const claimed = await env.CONTROL.prepare(
    `DELETE FROM challenges WHERE digest=? AND audience=? AND expires>?
     AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND expires>?)
     RETURNING digest`,
  )
    .bind(digest, audience, now(), session, c.id, now())
    .first();
  assert(claimed, 410, expired);
  if (data.action === "resend") return nextStep(env, audience, change);
  if (change.stage === "current" && change.newEmail)
    return nextStep(env, audience, { ...change, stage: "new" });
  if (data.action === "verify" && (!change.newEmail || !change.authId))
    return nextStep(env, audience, { ...change, stage: "password" });

  const authId = change.authId ?? id();
  const email = change.newEmail ?? change.email;
  const action = !change.authId
    ? "create"
    : change.newEmail
      ? "email"
      : "password";
  const prefix = identityPrefix(env);
  if (action === "create") {
    // Reserve the new, random subject before the provider accepts a sign-in.
    // Two browsers cannot both attach the first password to a social login.
    const reserved = await env.CONTROL.prepare(
      `INSERT INTO login_identities(subject,customer)
       SELECT ?,id FROM customers WHERE id=? AND security_version=?
         AND NOT EXISTS(SELECT 1 FROM login_identities WHERE customer=? AND substr(subject,1,?)=?)
       RETURNING subject`,
    )
      .bind(
        prefix + authId,
        c.id,
        c.security_version,
        c.id,
        prefix.length,
        prefix,
      )
      .first();
    assert(reserved, 409, "Your sign-in changed. Refresh and try again.");
  }
  let record;
  try {
    record = credential.parse(
      await melody(env, {
        action,
        authId,
        email: action === "create" ? email : change.email,
        ...(action === "email" && { newEmail: email }),
        ...(data.action === "save" && { password: data.password }),
      }),
    );
  } catch (error) {
    if (action === "create") {
      await env.CONTROL.prepare(
        "DELETE FROM login_identities WHERE subject=? AND customer=?",
      )
        .bind(prefix + authId, c.id)
        .run();
    }
    // A rejected password can be corrected without repeating verification.
    if (
      data.action === "save" &&
      error instanceof AppError &&
      error.status === 400
    ) {
      return nextStep(env, audience, change, {
        error: error.message,
        expires: row.expires,
      });
    }
    throw error;
  }
  assert(
    record.authId === authId &&
      record.email.toLowerCase() === email.toLowerCase(),
    503,
    unavailable,
  );

  // The existing security_version trigger revokes all sessions and pending
  // factors. Only this browser gets a new token, as for 2FA changes.
  const [updated] = await env.CONTROL.batch([
    env.CONTROL.prepare(
      `UPDATE customers SET email=COALESCE(?,email), security_version=security_version+1,
       backup_email=CASE WHEN backup_email=? COLLATE NOCASE THEN NULL ELSE backup_email END
      WHERE id=? AND security_version=? RETURNING security_version`,
    ).bind(
      change.newEmail ?? null,
      change.newEmail ?? null,
      c.id,
      c.security_version,
    ),
    recordLoginEmail(env, prefix + authId, email, c.id),
  ]);
  assert(updated.results.length, 403, "Sign in again to see your changes.");
  const fresh = await finishSession(
    env,
    c.id,
    c.security_version + 1,
    "/cloud/account",
  );
  const response = accountJson({
    saved: change.newEmail ? "email" : "password",
  });
  for (const value of fresh.headers.getSetCookie())
    response.headers.append("Set-Cookie", value);
  return response;
}
