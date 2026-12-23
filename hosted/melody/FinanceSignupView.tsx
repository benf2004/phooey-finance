// Finance's SignUp view runs inside Melody's existing authorization request.
import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import { object, string } from 'yup'
import { messageConfig, routeConfig, typeConfig } from 'configs'
import FinanceMethods from 'pages/blocks/FinanceMethods'
import { Field, PasswordField, PrimaryButton, SecondaryButton, SubmitError, ViewTitle } from 'pages/components'
import { useInitialProps, useSubmitError, View } from 'pages/hooks'
import { emailField, passwordField, validate } from 'pages/tools/form'
import { resetPassword, signUp, validateError } from 'pages/tools/locale'
import { getAuthorizeParams } from 'pages/tools/param'
import { handleAuthorizeStep, parseAuthorizeBaseValues, parseResponse } from 'pages/tools/request'

const labels = {
  en: {
    first: 'Step 1 of 2 · Verify email', second: 'Step 2 of 2 · Create password',
    businessName: 'Business name (optional)', displayName: 'Your name', verified: 'Verified email', password: 'Create your password',
    setupMfa: 'Set up two-factor authentication next',
    send: 'Send code', verify: 'Verify email', title: 'Check your email', sent: 'Enter the six-digit code we sent to',
    expiry: 'The code expires in 5 minutes.', code: 'Verification code',
    resent: 'We sent a new code. Use the latest email.',
    invalid: 'Enter the latest six-digit code or request a new one.',
    unavailable: 'We couldn’t send the code. Please try again.',
    expired: 'This signup session has expired.', restart: 'Start again',
    existing: 'Sign in to your account to manage your password in Account settings.',
    nameLimit: 'Use one line with up to 80 characters.',
  },
  fr: {
    first: 'Étape 1 sur 2 · Vérifier l’adresse', second: 'Étape 2 sur 2 · Créer le mot de passe',
    businessName: 'Nom de l’entreprise (facultatif)', displayName: 'Votre nom', verified: 'Adresse vérifiée', password: 'Créez votre mot de passe',
    setupMfa: 'Configurer ensuite l’authentification à deux facteurs',
    send: 'Envoyer le code', verify: 'Vérifier l’adresse', title: 'Consultez vos e-mails', sent: 'Saisissez le code à six chiffres envoyé à',
    expiry: 'Le code expire dans 5 minutes.', code: 'Code de vérification',
    resent: 'Nouveau code envoyé. Utilisez le dernier e-mail.',
    invalid: 'Saisissez le dernier code à six chiffres ou demandez-en un nouveau.',
    unavailable: 'Impossible d’envoyer le code. Veuillez réessayer.',
    expired: 'Cette session d’inscription a expiré.', restart: 'Recommencer',
    existing: 'Connectez-vous pour gérer votre mot de passe dans les paramètres du compte.',
    nameLimit: 'Utilisez une seule ligne de 80 caractères maximum.',
  },
  zh: {
    first: '第 1 步，共 2 步 · 验证邮箱', second: '第 2 步，共 2 步 · 创建密码',
    businessName: '企业名称（选填）', displayName: '您的姓名', verified: '已验证邮箱', password: '创建密码',
    setupMfa: '下一步设置双重身份验证',
    send: '发送验证码', verify: '验证邮箱', title: '查看您的邮箱', sent: '请输入发送到以下邮箱的六位验证码',
    expiry: '验证码将在 5 分钟后失效。', code: '验证码',
    resent: '已发送新验证码，请查看最新邮件。',
    invalid: '请输入最新的六位验证码或重新获取。',
    unavailable: '无法发送验证码，请重试。',
    expired: '本次注册已过期。', restart: '重新开始',
    existing: '请登录后在账户设置中管理密码。',
    nameLimit: '请使用单行文字，最多 80 个字符。',
  },
}

export interface SignUpProps {
  locale: typeConfig.Locale
  onSwitchView: (view: View) => void
}

type Step = 'email' | 'code' | 'password' | 'existing' | 'expired'
type Action = 'send' | 'verify' | 'create'

export default function SignUp({ locale, onSwitchView }: SignUpProps) {
  const { initialProps } = useInitialProps()
  const { termsLink, privacyPolicyLink } = initialProps
  const params = useMemo(getAuthorizeParams, [])
  const copy = labels[locale]
  const { submitError, handleSubmitError } = useSubmitError({ locale, onSwitchView })
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [displayName, setName] = useState('')
  const [businessName, setBusinessName] = useState('')
  const [password, setPassword] = useState('')
  const [setupMfa, setSetupMfa] = useState(false)
  const [challenge, setChallenge] = useState('')
  const [ticket, setTicket] = useState('')
  const [code, setCode] = useState('')
  const [resent, setResent] = useState(false)
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Action | null>(null)
  const request = useRef<AbortController | null>(null)
  const form = useRef<HTMLFormElement | null>(null)

  const errors = validate(object({
    email: emailField(locale).max(254, validateError.wrongEmailFormat[locale]),
    displayName: string().trim().matches(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, copy.nameLimit)
      .max(80, copy.nameLimit).required(validateError.fieldIsRequired[locale]),
    businessName: string().trim().max(160, copy.nameLimit.replace('80', '160')),
    password: passwordField(locale).test('length', resetPassword.tooLong[locale],
      value => new TextEncoder().encode(value).length <= 72),
  }), { email, displayName, businessName, password })

  function clearMessages() {
    handleSubmitError(null)
    setError('')
    setResent(false)
  }

  function changeEmail() {
    request.current?.abort()
    request.current = null
    setPending(null)
    clearMessages()
    setChallenge('')
    setTicket('')
    setPassword('')
    setCode('')
    setTouched(false)
    setSetupMfa(false)
    setStep('email')
  }

  useEffect(() => {
    window.addEventListener('popstate', changeEmail)
    return () => {
      request.current?.abort()
      window.removeEventListener('popstate', changeEmail)
    }
  }, [])

  useEffect(() => {
    if (step === 'email' && (initialProps.googleClientId || initialProps.appleClientId) && !email) return
    form.current?.querySelector<HTMLElement>('input:not([readonly]), a, button')?.focus()
  }, [step, challenge])

  async function submit(action: Action) {
    if (request.current) return
    clearMessages()
    const invalid = action === 'send' ? (errors.email && 'email')
      : action === 'verify' ? (!/^\d{6}$/.test(code) && 'mfaCode')
        : (errors.displayName && 'displayName') || (errors.businessName && 'businessName') || (errors.password && 'password')
    if (invalid) {
      setTouched(true)
      if (invalid === 'mfaCode') setError(copy.invalid)
      if (invalid === 'businessName') form.current?.querySelector('details')?.setAttribute('open', '')
      form.current?.querySelector<HTMLInputElement>(`[name="${invalid}"]`)?.focus()
      return
    }
    const controller = new AbortController()
    request.current = controller
    setPending(action)
    try {
      const fields = action === 'send' ? { action }
        : action === 'verify' ? { action, challenge, mfaCode: code }
          : { ticket, password, displayName: displayName.trim(), businessName: businessName.trim() || undefined, setupMfa: setupMfa || undefined }
      const response = await fetch(routeConfig.IdentityRoute.AuthorizeAccount, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ...parseAuthorizeBaseValues(params, locale), email, ...fields }),
      })
      if (controller.signal.aborted) return
      if (response.status === 410) {
        changeEmail()
        setStep('expired')
        return
      }
      const data = await parseResponse(response) as Record<string, unknown>
      if (controller.signal.aborted) return
      setTouched(false)
      setCode('')
      if (action === 'send' && typeof data?.challenge === 'string' && data.challenge) {
        if (step === 'email') window.history.pushState({}, '', window.location.href)
        setResent(step === 'code')
        setChallenge(data.challenge)
        setStep('code')
      } else if (data?.signIn === true) {
        changeEmail()
        setStep('existing')
      } else if (action === 'verify' && typeof data?.ticket === 'string' && data.ticket) {
        setChallenge('')
        setTicket(data.ticket)
        setStep('password')
      } else if (action === 'create' && (data?.nextPage || data?.code)) {
        handleAuthorizeStep(data, locale, onSwitchView)
      } else {
        throw new TypeError()
      }
    } catch (err) {
      if (controller.signal.aborted) return
      if (String(err).includes(messageConfig.RequestError.WrongCode)) {
        setCode('')
        setTicket('')
        setPassword('')
        setStep('code')
        setError(copy.invalid)
        form.current?.querySelector<HTMLInputElement>('[name="mfaCode"]')?.focus()
      } else if (action === 'send' && (err instanceof TypeError || String(err).includes('unavailable'))) {
        setError(copy.unavailable)
      } else {
        handleSubmitError(err)
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setPending(null)
      }
    }
  }

  const signIn = () => { changeEmail(); onSwitchView(View.SignIn) }
  const action = step === 'email' ? 'send' : step === 'code' ? 'verify' : 'create'
  const title = step === 'email' ? copy.send : step === 'code' ? copy.verify : signUp.signUp[locale]
  const busy = pending !== null
  return (
    <div className='finance-signup'>
      <ViewTitle title={step === 'code' ? copy.title : step === 'password' ? copy.password : signUp.title[locale]} />
      {step === 'email' && <div inert={busy}>
        <FinanceMethods signUp {...{ initialProps, locale, params, onSubmitError: handleSubmitError, onSwitchView }} />
      </div>}
      <form ref={form} key={step} autoComplete='on' noValidate
        onSubmit={e => { e.preventDefault(); void submit(action) }}>
        {step === 'expired' ? <>
          <p role='alert'>{copy.expired}</p>
          <a className='finance-link-cancel' href='/cloud/signup'>{copy.restart}</a>
        </> : step === 'existing' ? <>
          <p role='status'>{copy.existing}</p>
          <PrimaryButton title={resetPassword.signIn[locale]} type='button' onClick={signIn} />
        </> : <>
          <p className='finance-intro' aria-current='step' role='status'>{step === 'password' ? copy.second : copy.first}</p>
          {step === 'email' && <Field label={signUp.email[locale]} type='email' name='email' required
            autoComplete='email' value={email} disabled={busy} error={touched ? errors.email : undefined}
            onChange={value => {
              clearMessages()
              if (value.trim() !== email) { setName(''); setBusinessName('') }
              setEmail(value.trim())
            }} />}
          {step === 'code' && <>
            <p className='finance-intro'>{copy.sent} <strong dir='ltr'>{email}</strong>. {copy.expiry}</p>
            <label for='signup-code'>{copy.code}</label>
            <input id='signup-code' name='mfaCode' type='text' inputMode='numeric' required
              autoComplete='one-time-code' maxLength={6} pattern='[0-9]{6}' value={code}
              readOnly={busy} aria-invalid={error === copy.invalid ? 'true' : 'false'}
              onInput={e => { clearMessages(); setCode((e.currentTarget as HTMLInputElement).value.replace(/\D/g, '')) }} />
            {resent && <p role='status'>{copy.resent}</p>}
          </>}
          {step === 'password' && <>
            <label>{copy.verified}<input type='email' name='email' autoComplete='username' value={email} readOnly /></label>
            <Field label={copy.displayName} type='text' name='displayName' required autoComplete='name'
              value={displayName} disabled={busy} error={touched ? errors.displayName : undefined}
              onChange={value => { clearMessages(); setName(value) }} />
            <details>
              <summary>{copy.businessName}</summary>
              <Field label={copy.businessName} type='text' name='businessName' required={false} autoComplete='organization'
                value={businessName} disabled={busy} error={touched ? errors.businessName : undefined}
                onChange={value => { clearMessages(); setBusinessName(value) }} />
            </details>
            <PasswordField label={signUp.password[locale]} name='password' required autoComplete='new-password'
              value={password} disabled={busy} error={touched ? errors.password : undefined}
              onChange={value => { clearMessages(); setPassword(value) }} />
            <p className='finance-hint'>{resetPassword.passwordHint[locale]}</p>
            <label className='signup-mfa'>
              <input type='checkbox' name='setupMfa' checked={setupMfa} disabled={busy}
                onChange={e => setSetupMfa((e.currentTarget as HTMLInputElement).checked)} />
              <span>{copy.setupMfa}</span>
            </label>
            {(termsLink || privacyPolicyLink) && <p className='signup-legal'>
              {signUp.bySignUp[locale]}{' '}
              {termsLink && <a target='_blank' href={termsLink} rel='noreferrer'>{signUp.terms[locale]}</a>}
              {termsLink && privacyPolicyLink && ` ${signUp.linkConnect[locale]} `}
              {privacyPolicyLink && <a target='_blank' href={privacyPolicyLink} rel='noreferrer'>{signUp.privacyPolicy[locale]}</a>}
            </p>}
          </>}
          <SubmitError error={error || submitError} />
          <PrimaryButton title={title} type='submit' isLoading={pending === action} disabled={busy || (step === 'code' && !challenge)} />
        </>}
        {step !== 'expired' && <div className='signup-actions'>
          {step === 'email' ? <SecondaryButton title={signUp.signIn[locale]} onClick={signIn} />
            : <SecondaryButton title={resetPassword.editEmail[locale]} disabled={pending === 'create'} onClick={changeEmail} />}
          {step === 'code' && <SecondaryButton title={resetPassword.resend[locale]} isLoading={pending === 'send'}
            disabled={busy} onClick={() => void submit('send')} />}
        </div>}
      </form>
    </div>
  )
}
