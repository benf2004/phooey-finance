import { isEmail, isStrongPassword, isUUID } from 'class-validator'
import type { Context } from 'hono'
import { html } from 'hono/html'
import { messageConfig, typeConfig } from 'configs'
import { userModel } from 'models'
import { emailService, kvService } from 'services'
import Layout from 'templates/components/Layout'
import { cryptoUtil } from 'utils'

const instructions = {
  current: 'Approve the change to your sign-in email',
  new: 'Confirm your new sign-in email',
  password: 'Confirm your password change',
}

function address(value: unknown) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return isEmail(email) ? email : null
}

function validPassword(value: unknown): value is string {
  // bcrypt only considers the first 72 bytes.
  return typeof value === 'string' && new TextEncoder().encode(value).length <= 72 && isStrongPassword(value)
}

async function sendCode(c: Context<typeConfig.Context>, email: string, purpose: keyof typeof instructions) {
  const code = cryptoUtil.genRandom6DigitString()
  const title = instructions[purpose]
  const content = Layout({
    branding: { emailLogoUrl: '' },
    locale: 'en',
    children: html`
      <h1 style="margin:0 0 12px;font-size:26px;line-height:32px;letter-spacing:-0.7px;">${title}</h1>
      <p style="margin:0 0 20px;">Enter this code in your account settings.</p>
      <p style="margin:0;padding:18px 8px;text-align:center;background:#f0e5ef;border-radius:4px;color:#4b2948;font-size:14px;">
        <strong style="display:block;font:bold 36px/44px 'Courier New',monospace;letter-spacing:5px;">${code}</strong>
        This code expires in 10 minutes.
      </p>
      <p style="margin:20px 0 0;font-size:14px;color:#70636d;">
        Don’t share this code. If you didn’t request this change, review your sign-in methods in Account settings.
      </p>`,
  })
  const sent = await emailService.sendEmail(c, email, `${title} · phooey! finance`, content.toString())
  return sent ? c.json({ code }) : c.json({ error: 'unavailable' }, 503)
}

// This private Worker has no public route. Only the portal service binding can
// call this URL. The portal owns the session, rate limits and one-use challenges.
export async function financeAccount(c: Context<typeConfig.Context>) {
  if (c.req.url !== 'https://finance-internal.invalid/account') return c.notFound()
  c.header('Cache-Control', 'no-store')
  const stale = () => c.json({ error: 'stale' }, 409)
  const taken = () => c.json({ error: 'taken' }, 409)
  const weak = () => c.json({ error: 'weak' }, 400)
  try {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null)
    if (!body) return stale()
    const { action, authId, purpose, password } = body
    const email = address(body.email)
    const { DB, KV } = c.env
    // The private gateway has verified the provider signature, audience and nonce.
    // Login checks never provision a profile or search by email.
    if (action === 'provider-login') {
      const { subject, provider } = body
      if (typeof subject !== 'string' || !subject || subject.length > 255 ||
          (provider !== 'apple' && provider !== 'google')) return stale()
      const profile = provider === 'apple'
        ? await userModel.getAppleUserByAppleId(DB, subject)
        : await userModel.getGoogleUserByGoogleId(DB, subject)
      if (!profile?.isActive || !profile.emailVerified || !profile.email || profile.socialAccountId !== subject) return stale()
      return c.json({ subject })
    }
    if (action === 'notify') {
      if (!email || (body.provider !== 'google' && body.provider !== 'apple') ||
          (body.change !== 'linked' && body.change !== 'unlinked')) return stale()
      const provider = body.provider === 'google' ? 'Google' : 'Apple'
      const title = `${provider} sign-in was ${body.change}`
      const content = Layout({
        branding: { emailLogoUrl: '' }, locale: 'en',
        children: html`<h1>${title}</h1><p>Your other sessions were signed out. If you didn’t make this change, review your sign-in methods in Finance Account settings and contact support.</p>`,
      })
      const sent = await emailService.sendEmail(c, email, `${title} · phooey! finance`, content.toString())
      return sent ? c.json({ sent }) : c.json({ error: 'unavailable' }, 503)
    }
    if (action === 'send') {
      if (!email || (purpose !== 'current' && purpose !== 'new' && purpose !== 'password')) return stale()
      return await sendCode(c, email, purpose)
    }
    if (typeof authId !== 'string' || !isUUID(authId, '4')) return stale()
    const user = await userModel.getByAuthId(DB, authId)
    if (action === 'close') {
      if (!user) return c.json({ removed: true })
      await Promise.all([
        kvService.deletePasswordResetCode(KV, user.id),
        kvService.invalidRefreshTokensByUser(KV, user.id),
      ])
      // Never select an identity by email. Retries are safe after deletion.
      await DB.prepare('DELETE FROM "user" WHERE id=? AND "authId"=?')
        .bind(user.id, authId).run()
      return c.json({ removed: true })
    }
    if (action === 'create') {
      if (!email || user) return stale()
      if (!validPassword(password)) return weak()
      if (await userModel.getNormalUserByEmail(DB, email)) return taken()
      await userModel.create(DB, {
        authId, email, emailVerified: 1, password: cryptoUtil.bcryptText(password),
        otpSecret: cryptoUtil.genOtpSecret(), orgSlug: '', locale: 'en',
        socialAccountId: null, socialAccountType: null, firstName: null, lastName: null,
      })
      return c.json({ authId, email })
    }

    if (!user?.isActive || !user.emailVerified || !user.email || !user.password ||
      user.socialAccountId !== null || user.socialAccountType !== null) return stale()
    if (action === 'lookup') return c.json({ authId, email: user.email })
    if (user.email !== email) return stale()
    let nextEmail = email
    let nextPassword = user.password
    if (action === 'email') {
      const newEmail = address(body.newEmail)
      if (!newEmail) return stale()
      if (newEmail === email) return c.json({ error: 'same' }, 400)
      if (await userModel.getNormalUserByEmail(DB, newEmail)) return taken()
      nextEmail = newEmail
    } else if (action === 'password') {
      if (!validPassword(password)) return weak()
      if (cryptoUtil.bcryptCompare(password, user.password)) return c.json({ error: 'same' }, 400)
      nextPassword = cryptoUtil.bcryptText(password)
    } else return stale()

    await Promise.all([
      kvService.deletePasswordResetCode(KV, user.id),
      kvService.invalidRefreshTokensByUser(KV, user.id),
    ])
    if (!await userModel.updateCredentials(DB, user, nextEmail, nextPassword)) return stale()
    return c.json({ authId, email: nextEmail })
  } catch (error) {
    // Another signup or change may have claimed this address after our check.
    if (error instanceof Error && (error.message === messageConfig.RequestError.UniqueKey ||
      error.message.includes('UNIQUE constraint failed'))) return taken()
    return c.json({ error: 'unavailable' }, 503)
  }
}
