// Finance's SignUp view runs inside Melody's existing authorization request.
import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import { object, string } from 'yup'
import { messageConfig, routeConfig, typeConfig } from 'configs'
import FinanceMethods from 'pages/blocks/FinanceMethods'
import { Field, PasswordField, PrimaryButton, SecondaryButton, SubmitError, ViewTitle } from 'pages/components'
import { useInitialProps, useSubmitError, View } from 'pages/hooks'
import { confirmPasswordField, emailField, passwordField, validate } from 'pages/tools/form'
import { resetPassword, signUp, validateError } from 'pages/tools/locale'
import { getAuthorizeParams } from 'pages/tools/param'
import { handleAuthorizeStep, parseAuthorizeBaseValues, parseResponse } from 'pages/tools/request'

const labels = {
  en: {
    contact: 'Contact information', displayName: 'Your name', businessName: 'Business name (optional)',
    password: 'Create your password',
    setupMfa: 'Set up two-factor authentication next',
    intro: 'If you sign up with email, we’ll send you a six-digit code to confirm your address.',
    send: 'Send verification code', title: 'Confirm your email', sent: 'Enter the six-digit code we sent to',
    expiry: 'The code expires in 5 minutes.', code: 'Verification code', create: 'Confirm email and create account',
    edit: 'Edit details', resent: 'We sent a new code. Use the latest email.',
    invalid: 'Enter the latest six-digit code or request a new one.',
    unavailable: 'We couldn’t send the code. Please try again.',
    expired: 'This signup session has expired.', restart: 'Start again',
    nameLimit: (max: number) => `Use one line with up to ${max} characters.`,
  },
  fr: {
    contact: 'Coordonnées', displayName: 'Votre nom', businessName: 'Nom de l’entreprise (facultatif)',
    password: 'Créez votre mot de passe',
    setupMfa: 'Configurer ensuite l’authentification à deux facteurs',
    intro: 'Si vous vous inscrivez par e-mail, nous vous enverrons un code à six chiffres pour confirmer votre adresse.',
    send: 'Envoyer le code de vérification', title: 'Confirmez votre e-mail', sent: 'Saisissez le code à six chiffres envoyé à',
    expiry: 'Le code expire dans 5 minutes.', code: 'Code de vérification', create: 'Confirmer l’adresse et créer mon compte',
    edit: 'Modifier mes informations', resent: 'Nouveau code envoyé. Utilisez le dernier e-mail.',
    invalid: 'Saisissez le dernier code à six chiffres ou demandez-en un nouveau.',
    unavailable: 'Impossible d’envoyer le code. Veuillez réessayer.',
    expired: 'Cette session d’inscription a expiré.', restart: 'Recommencer',
    nameLimit: (max: number) => `Utilisez une seule ligne de ${max} caractères maximum.`,
  },
  zh: {
    contact: '联系信息', displayName: '您的姓名', businessName: '企业名称（选填）',
    password: '创建密码',
    setupMfa: '下一步设置双重身份验证',
    intro: '如果您使用邮箱注册，我们将发送六位验证码以确认您的邮箱。',
    send: '发送验证码', title: '确认您的邮箱', sent: '请输入发送至以下邮箱的六位验证码',
    expiry: '验证码将在 5 分钟后失效。', code: '验证码', create: '确认邮箱并创建账户',
    edit: '修改信息', resent: '已发送新验证码，请查看最新邮件。',
    invalid: '请输入最新的六位验证码或重新获取。',
    unavailable: '无法发送验证码，请重试。',
    expired: '本次注册已过期。', restart: '重新开始',
    nameLimit: (max: number) => `请使用单行文字，最多 ${max} 个字符。`,
  },
}

export interface SignUpProps {
  locale: typeConfig.Locale
  onSwitchView: (view: View) => void
}

const emptyForm = { displayName: '', businessName: '', email: '', password: '', confirmPassword: '' }

export default function SignUp({ locale, onSwitchView }: SignUpProps) {
  const { initialProps } = useInitialProps()
  const { termsLink, privacyPolicyLink } = initialProps
  const params = useMemo(getAuthorizeParams, [])
  const copy = labels[locale]
  const { submitError, handleSubmitError } = useSubmitError({ locale, onSwitchView })
  const [values, setValues] = useState(emptyForm)
  const [setupMfa, setSetupMfa] = useState(false)
  const [touched, setTouched] = useState(false)
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')
  const [resent, setResent] = useState(false)
  const [expired, setExpired] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<'send' | 'create' | null>(null)
  const busy = useRef(false)
  const input = useRef<HTMLInputElement | null>(null)
  const form = useRef<HTMLFormElement | null>(null)

  useEffect(() => {
    if (challenge) input.current?.focus()
  }, [challenge])

  const nameField = (max: number) => string().trim()
    .matches(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, copy.nameLimit(max))
    .max(max, copy.nameLimit(max))
  const errors = validate(object({
    displayName: nameField(80).required(validateError.fieldIsRequired[locale]),
    businessName: nameField(160),
    email: emailField(locale).max(254, validateError.wrongEmailFormat[locale]),
    password: passwordField(locale).test('length', resetPassword.tooLong[locale],
      value => new TextEncoder().encode(value).length <= 72),
    confirmPassword: confirmPasswordField(locale).required(validateError.passwordNotMatch[locale]),
  }), values)

  function clearMessages() {
    handleSubmitError(null)
    setError('')
    setResent(false)
  }

  function field(name: keyof typeof values) {
    return {
      name, required: name !== 'businessName', value: values[name], error: touched ? errors[name] : undefined,
      onChange: (value: string) => {
        clearMessages()
        setValues(current => ({ ...current, [name]: name === 'email' ? value.trim() : value }))
      },
    }
  }

  async function submit(action: 'send' | 'create') {
    if (busy.current) return
    clearMessages()
    if (Object.values(errors).some(Boolean)) {
      setTouched(true)
      const first = Object.keys(values).find(name => errors[name as keyof typeof values])
      form.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus()
      return
    }
    if (action === 'create' && !/^\d{6}$/.test(code)) {
      setError(copy.invalid)
      input.current?.focus()
      return
    }

    busy.current = true
    setPending(action)
    try {
      // Keep the password in this view until the user provides the emailed code.
      const base = { ...parseAuthorizeBaseValues(params, locale), email: values.email }
      const body = action === 'send' ? { ...base, action } : {
        ...base, challenge, mfaCode: code, password: values.password,
        displayName: values.displayName.trim(), businessName: values.businessName.trim() || undefined,
        setupMfa: setupMfa || undefined,
      }
      const response = await fetch(routeConfig.IdentityRoute.AuthorizeAccount, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      })
      if (response.status === 410) {
        setValues(emptyForm)
        setCode('')
        setExpired(true)
        return
      }
      if (action === 'send' && response.status >= 500) {
        setError(copy.unavailable)
        return
      }
      const data = await parseResponse(response)
      if (action === 'send') {
        if (!data || typeof data !== 'object' || !('challenge' in data) || typeof data.challenge !== 'string' || !data.challenge) {
          setError(copy.unavailable)
          return
        }
        setResent(Boolean(challenge))
        setCode('')
        setChallenge(data.challenge)
      } else {
        handleAuthorizeStep(data, locale, onSwitchView)
      }
    } catch (err) {
      if (String(err).includes(messageConfig.RequestError.WrongCode)) {
        setError(copy.invalid)
        setCode('')
        input.current?.focus()
      } else if (action === 'send' && err instanceof TypeError) {
        setError(copy.unavailable)
      } else {
        handleSubmitError(err)
      }
    } finally {
      busy.current = false
      setPending(null)
    }
  }

  if (expired) return (
    <>
      <ViewTitle title={signUp.title[locale]} />
      <p role='alert'>{copy.expired}</p>
      <a className='finance-link-cancel' href='/cloud/signup'>{copy.restart}</a>
    </>
  )

  const legal = (termsLink || privacyPolicyLink) && (
    <p className='signup-legal'>
      {signUp.bySignUp[locale]}{' '}
      {termsLink && <a target='_blank' href={termsLink} rel='noreferrer'>{signUp.terms[locale]}</a>}
      {termsLink && privacyPolicyLink && ` ${signUp.linkConnect[locale]} `}
      {privacyPolicyLink && <a target='_blank' href={privacyPolicyLink} rel='noreferrer'>{signUp.privacyPolicy[locale]}</a>}
    </p>
  )

  if (challenge) return (
    <section className='finance-confirm'>
      <ViewTitle title={copy.title} />
      <p className='finance-intro'>{copy.sent} <strong dir='ltr'>{values.email}</strong>. {copy.expiry}</p>
      <form onSubmit={e => { e.preventDefault(); void submit('create') }} noValidate>
        <label for='signup-code'>{copy.code}</label>
        <input id='signup-code' ref={input} name='mfaCode' type='text' inputMode='numeric' required
          autoComplete='one-time-code' maxLength={6} pattern='[0-9]{6}' value={code}
          readOnly={Boolean(pending)} aria-invalid={error === copy.invalid ? 'true' : 'false'}
          onInput={e => { clearMessages(); setCode((e.currentTarget as HTMLInputElement).value.replace(/\D/g, '')) }} />
        {resent && <p role='status'>{copy.resent}</p>}
        <SubmitError error={error || submitError} />
        <PrimaryButton title={copy.create} type='submit' isLoading={pending === 'create'} disabled={Boolean(pending)} />
        {legal}
        <div className='signup-actions'>
          <SecondaryButton title={copy.edit} disabled={Boolean(pending)}
            onClick={() => { clearMessages(); setChallenge(''); setCode('') }} />
          <SecondaryButton title={resetPassword.resend[locale]} isLoading={pending === 'send'} disabled={Boolean(pending)}
            onClick={() => void submit('send')} />
        </div>
      </form>
    </section>
  )

  return (
    <div className='finance-signup'>
      <header>
        <ViewTitle title={signUp.title[locale]} />
        <p className='finance-intro'>{copy.intro}</p>
        <SecondaryButton title={signUp.signIn[locale]} onClick={() => onSwitchView(View.SignIn)} disabled={Boolean(pending)} />
      </header>
      <div className='signup-main'>
        <FinanceMethods signUp {...{ initialProps, locale, params, onSubmitError: handleSubmitError, onSwitchView }} />
        <form ref={form} autoComplete='on' noValidate onSubmit={e => { e.preventDefault(); void submit('send') }}>
          <fieldset disabled={Boolean(pending)}>
            <legend>{copy.contact}</legend>
            <div className='signup-pair'>
              <Field label={copy.displayName} type='text' autoComplete='name' {...field('displayName')} />
              <Field label={copy.businessName} type='text' autoComplete='organization' {...field('businessName')} />
            </div>
            <Field label={signUp.email[locale]} type='email' autoComplete='email' {...field('email')} />
          </fieldset>
          <fieldset disabled={Boolean(pending)} aria-describedby='signup-password-hint'>
            <legend>{copy.password}</legend>
            <div className='signup-pair'>
              <PasswordField label={signUp.password[locale]} autoComplete='new-password' {...field('password')} />
              <PasswordField label={signUp.confirmPassword[locale]} autoComplete='new-password' {...field('confirmPassword')} />
            </div>
            <p id='signup-password-hint' className='finance-hint'>{resetPassword.passwordHint[locale]}</p>
          </fieldset>
          <label className='signup-mfa'>
            <input type='checkbox' name='setupMfa' checked={setupMfa} disabled={Boolean(pending)}
              onChange={e => setSetupMfa((e.currentTarget as HTMLInputElement).checked)} />
            <span>{copy.setupMfa}</span>
          </label>
          <SubmitError error={error || submitError} />
          <PrimaryButton title={copy.send} type='submit' isLoading={pending === 'send'} />
          {legal}
        </form>
      </div>
    </div>
  )
}
