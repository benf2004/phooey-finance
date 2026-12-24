import { isByteLength, isUUID } from 'class-validator'
import type { Context } from 'hono'
import { env } from 'hono/adapter'
import { errorConfig, messageConfig, typeConfig, variableConfig } from 'configs'
import type { oauthDto } from 'dtos'
import { userModel } from 'models'
import { emailService, kvService, userAttributeService } from 'services'
import { requestUtil } from 'utils'

type SignupContext = Context<typeConfig.Context>
type Authorization = oauthDto.GetAuthorizeDto
const { RequestError } = messageConfig
const sendWindow = 30 * 60
const maxPerAddress = 10
const maxPerIP = 30
const maxAttempts = 5
const lifetime = variableConfig.systemConfig.emailMfaCodeExpiresIn

// Use separate domains for each digest. Only the browser receives the random
// challenge. A copy of D1 alone cannot be used to guess the six-digit code.
async function signupKeys(c: SignupContext, email: string, request: Authorization) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(await kvService.getSessionSecret(c)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  const digest = async (...values: unknown[]) => {
    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify(values)))
    return btoa(String.fromCharCode(...new Uint8Array(signature)))
  }
  // Changing the UI language should not invalidate an otherwise identical request.
  const binding = await digest('signup:request', email, request.clientId, request.redirectUri,
    request.responseType, request.state, request.codeChallenge, request.codeChallengeMethod,
    request.scopes, request.org, request.policy, request.authorizeMethod)
  return { binding, digest }
}

export async function sendSignupCode(c: SignupContext, email: string, request: Authorization) {
  const { DB } = c.env
  const { binding, digest } = await signupKeys(c, email, request)
  const challenge = crypto.randomUUID()
  const token = await digest('signup:challenge', challenge)
  const address = await digest('signup:email', email)
  const ip = await digest('signup:ip', requestUtil.getRequestIP(c) ?? 'unknown')

  // Reserve a send atomically before contacting the mailer. Failed sends count
  // towards the limits but cannot supersede a previously delivered code.
  await DB.prepare('DELETE FROM finance_signup WHERE sent <= unixepoch() - ?').bind(sendWindow).run()
  const reserved = await DB.prepare(`
    INSERT INTO finance_signup (address, ip, binding, challenge)
    SELECT ?, ?, ?, ?
    WHERE (SELECT count(*) FROM finance_signup WHERE address=?) < ?
      AND (SELECT count(*) FROM finance_signup WHERE ip=?) < ?
    RETURNING id
  `).bind(address, ip, binding, token, address, maxPerAddress, ip, maxPerIP).first()
  if (!reserved) throw new errorConfig.Forbidden(RequestError.EmailMfaLocked)

  const code = await emailService.sendEmailMfa(c, email, request.org ?? '', request.locale, {
    firstName: null, emailVerified: false,
  })
  if (!code) return c.json({ error: 'unavailable' }, 503)
  await DB.prepare('UPDATE finance_signup SET proof=? WHERE challenge=?')
    .bind(await digest('signup:proof', challenge, code), token).run()
  return c.json({ challenge })
}

export async function verifySignupCode(
  c: SignupContext, email: string, request: Authorization, body: Record<string, unknown>,
) {
  const { challenge, mfaCode } = body
  if (typeof challenge !== 'string' || !isUUID(challenge, '4') ||
      typeof mfaCode !== 'string' || !/^\d{6}$/.test(mfaCode)) {
    throw new errorConfig.Forbidden(RequestError.WrongCode)
  }
  const ticket = crypto.randomUUID()
  // Only the latest delivered code for this signup can win. A single conditional
  // write checks expiry and the attempt cap, counts failures and consumes success.
  const { binding, digest } = await signupKeys(c, email, request)
  const proof = await digest('signup:proof', challenge, mfaCode)
  const result = await c.env.DB.prepare(`
    UPDATE finance_signup SET attempts=attempts+1, consumed=(proof=?),
      proof=CASE WHEN proof=? THEN ? ELSE proof END
    WHERE challenge=? AND consumed=0 AND attempts < ? AND sent > unixepoch() - ?
      AND id=(SELECT max(id) FROM finance_signup WHERE binding=? AND proof IS NOT NULL)
    RETURNING consumed
  `).bind(proof, proof, await digest('signup:verified', ticket), await digest('signup:challenge', challenge),
    maxAttempts, lifetime, binding).first<{ consumed: number }>()
  if (result?.consumed !== 1) throw new errorConfig.Forbidden(RequestError.WrongCode)
  // Only disclose the need to sign in after proof of inbox ownership.
  if (body.financeExisting === true || await userModel.getNormalUserByEmail(c.env.DB, email)) {
    return c.json({ signIn: true })
  }
  return c.json({ ticket })
}

function signupName(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new errorConfig.Forbidden(RequestError.AttributeValidationFailed.replace('{{attributeName}}', label))
  }
  return value.trim()
}

export async function confirmSignup(
  c: SignupContext, email: string, request: Authorization, body: Record<string, unknown>,
) {
  const { ticket, password } = body
  // Match the reset form and avoid bcrypt silently truncating long passwords.
  if (typeof password !== 'string' || !isByteLength(password, 1, 72)) {
    throw new errorConfig.Forbidden('isStrongPassword')
  }
  if (typeof ticket !== 'string' || !isUUID(ticket, '4')) {
    throw new errorConfig.Forbidden(RequestError.WrongCode)
  }
  const name = signupName(body.displayName, 'Your name', 80)
  const business = body.businessName == null ||
    (typeof body.businessName === 'string' && !body.businessName.trim())
    ? undefined : signupName(body.businessName, 'Business name', 160)
  const attributes = await userAttributeService.getUserSignUpAttributes(c)
  const nameAttribute = attributes.find(a => a.name === 'displayName' && a.includeInUserInfo)
  const businessAttribute = attributes.find(a => a.name === 'businessName' && a.includeInUserInfo)
  if (!env(c).ENABLE_USER_ATTRIBUTE || !nameAttribute || (business && !businessAttribute)) {
    throw new errorConfig.InternalServerError(messageConfig.ConfigError.UserAttributeNotEnabled)
  }
  const values: Record<number, string> = { [nameAttribute.id]: name }
  if (business && businessAttribute) values[businessAttribute.id] = business

  // A successful verification replaces the code with a high-entropy ticket.
  // A newer delivery for this authorization invalidates that ticket too.
  const { binding, digest } = await signupKeys(c, email, request)
  const consumed = await c.env.DB.prepare(`
    UPDATE finance_signup SET consumed=2
    WHERE consumed=1 AND proof=? AND sent > unixepoch() - ?
      AND id=(SELECT max(id) FROM finance_signup WHERE binding=? AND proof IS NOT NULL)
    RETURNING id
  `).bind(await digest('signup:verified', ticket), 600, binding).first()
  if (!consumed) throw new errorConfig.Forbidden(RequestError.WrongCode)
  if (body.financeExisting === true) return null
  return values
}
