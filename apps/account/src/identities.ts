import { AppError, assert, hash, now } from "../../finance/src/server/util";
import type { Customer, HostedEnv } from "./control";

export const socialAccounts = {
  google: { name: "Google", issuer: "https://accounts.google.com" },
  apple: { name: "Apple", issuer: "https://appleid.apple.com" },
} as const;
export type Provider = keyof typeof socialAccounts;
export const providers = Object.keys(socialAccounts) as Provider[];
export const providerOf = (subject: string) =>
  providers.find((key) => subject.startsWith(socialAccounts[key].issuer + "|"));

export class AccountLinkRequired extends AppError {
  constructor(
    provider: Provider,
    readonly destination: string,
    readonly subject: string,
    readonly email: string,
  ) {
    super(
      409,
      "A Phooey account already uses this email. Sign in with your existing method to review whether to link " +
        socialAccounts[provider].name +
        ".",
    );
  }
}

export const freshSession = (env: HostedEnv, digest: string) =>
  env.CONTROL.prepare("SELECT 1 FROM sessions WHERE digest=? AND expires>?")
    .bind(digest, now() + 86400 - 600)
    .first();

export const recordLoginEmail = (
  env: HostedEnv,
  subject: string,
  email: string,
  owner?: string,
) =>
  env.CONTROL.prepare(
    `INSERT INTO login_identity_emails(subject,email)
     SELECT subject,? FROM login_identities WHERE subject=? AND (? IS NULL OR customer=?)
     ON CONFLICT(subject) DO UPDATE SET email=excluded.email WHERE email<>excluded.email`,
  ).bind(email, subject, owner ?? null, owner ?? null);

export async function linkIdentity(
  env: HostedEnv,
  owner: Customer,
  session: string,
  subject: string,
  email: string,
  provider?: Provider,
) {
  const pattern = provider ? socialAccounts[provider].issuer + "|*" : null;
  const [, , updated] = await env.CONTROL.batch([
    env.CONTROL.prepare(
      `INSERT INTO login_identities(subject,customer)
       SELECT ?,id FROM customers WHERE id=? AND security_version=?
       AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND expires>?)
       AND NOT EXISTS(SELECT 1 FROM customers WHERE subject=?)
       AND NOT EXISTS(SELECT 1 FROM login_identities WHERE customer=? AND subject GLOB ?)
       ON CONFLICT(subject) DO NOTHING`,
    ).bind(
      subject,
      owner.id,
      owner.security_version,
      session,
      owner.id,
      now(),
      subject,
      owner.id,
      pattern,
    ),
    recordLoginEmail(env, subject, email, owner.id),
    env.CONTROL.prepare(
      `UPDATE customers SET security_version=security_version+1
       WHERE id=? AND security_version=?
       AND EXISTS(SELECT 1 FROM sessions WHERE digest=? AND customer=? AND expires>?)
       AND EXISTS(SELECT 1 FROM login_identities WHERE subject=? AND customer=?)
       RETURNING id`,
    ).bind(
      owner.id,
      owner.security_version,
      session,
      owner.id,
      now(),
      subject,
      owner.id,
    ),
  ]);
  assert(
    updated.results.length,
    409,
    provider
      ? "This sign-in is already linked. Check your connected accounts or choose a different " +
          socialAccounts[provider].name +
          " account."
      : "This login belongs to another account.",
  );
}

export async function socialLogins(env: HostedEnv, customer: string) {
  const { results } = await env.CONTROL.prepare(
    `SELECT i.subject,e.email FROM login_identities i
     LEFT JOIN login_identity_emails e ON e.subject=i.subject
     WHERE i.customer=? ORDER BY i.rowid`,
  )
    .bind(customer)
    .all<{ subject: string; email: string | null }>();
  const accounts = [];
  for (const row of results) {
    const provider = providerOf(row.subject);
    if (provider)
      accounts.push({ ...row, provider, key: await hash(row.subject) });
  }
  return accounts;
}
