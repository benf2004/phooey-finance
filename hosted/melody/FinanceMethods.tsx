// Mounted by both Finance authorization views. Melody owns provider state and callbacks.
import { useRef, useState } from 'hono/jsx'
import { AppleSignIn, GoogleSignIn, ViewTitle } from 'pages/components'
import type { GoogleSignInProps } from 'pages/components/vanilla/GoogleSignIn'
import type { InitialProps } from 'pages/hooks'
import { routeConfig } from 'configs'
import { Policy } from 'dtos/oauth'
import { getAuthorizeParams } from 'pages/tools/param'
import { signIn } from 'pages/tools/locale'

type Props = Pick<GoogleSignInProps, 'params' | 'locale' | 'onSubmitError' | 'onSwitchView'> & {
  initialProps: InitialProps
  signUp?: boolean
}

const emailDivider = {
  en: 'or continue with email',
  fr: 'ou continuer par e-mail',
  zh: '或使用邮箱继续',
}

// UI selection only. The portal verifies the one-use state, session and provider.
export function getFinanceLink() {
  if (window.location.pathname !== routeConfig.IdentityRoute.AuthorizeView) return null
  const params = getAuthorizeParams()
  const match = /^link-(google|apple)\.[A-Za-z0-9_-]{43}$/.exec(params.state)
  if (!match) return null
  return { params, provider: match[1] === 'google' ? 'Google' : 'Apple' }
}

type LinkProps = Pick<Props, 'initialProps' | 'locale' | 'onSwitchView'> &
  NonNullable<ReturnType<typeof getFinanceLink>>

export function FinanceLink({ initialProps, provider, locale, params, onSwitchView }: LinkProps) {
  const { googleClientId, appleClientId } = initialProps
  const google = provider === 'Google'
  const available = google ? googleClientId : appleClientId
  const [status, setStatus] = useState<'idle' | 'pending' | 'error'>('idle')
  const sending = useRef(false)
  const copy = {
    en: {
      title: `Link ${provider}`,
      intro: `You’ll be able to sign in to phooey! finance with this ${provider} account.`,
      unavailable: `${provider} is unavailable. Refresh the page or try again later.`,
      error: `We couldn’t link your ${provider} account. Please try again.`,
      pending: 'Linking your account…',
      cancel: 'Cancel',
    },
    fr: {
      title: `Associer ${provider}`,
      intro: `Vous pourrez vous connecter à phooey! finance avec ce compte ${provider}.`,
      unavailable: `${provider} est indisponible. Actualisez la page ou réessayez plus tard.`,
      error: `Impossible d’associer votre compte ${provider}. Veuillez réessayer.`,
      pending: 'Association en cours…',
      cancel: 'Annuler',
    },
    zh: {
      title: `关联 ${provider}`,
      intro: `关联后，您可以使用此 ${provider} 账号登录 phooey! finance。`,
      unavailable: `${provider} 暂时不可用。请刷新页面或稍后重试。`,
      error: `无法关联您的 ${provider} 账号。请重试。`,
      pending: '正在关联账号…',
      cancel: '取消',
    },
  }[locale]

  function onLinkStart() {
    if (sending.current) return false
    sending.current = true
    setStatus('pending')
    return true
  }
  function onSubmitError() {
    sending.current = false
    setStatus('error')
  }
  const auth = { params, locale, onSwitchView, onSubmitError, loadError: copy.unavailable }
  return (
    <>
      <ViewTitle title={copy.title} />
      <p className='finance-intro'>{copy.intro}</p>
      {available && (
        <div className='finance-methods' inert={status === 'pending'}>
          {google
            ? <GoogleSignIn googleClientId={googleClientId} onLinkStart={onLinkStart} {...auth} />
            : <AppleSignIn appleClientId={appleClientId} {...auth} />}
        </div>
      )}
      {status === 'pending' && <p role='status' className='finance-intro'>{copy.pending}</p>}
      {(!available || status === 'error') && <p role='alert' className='finance-link-error'>
        {available ? copy.error : copy.unavailable}
      </p>}
      <a className='finance-link-cancel' href='/cloud/account#social-accounts'>{copy.cancel}</a>
    </>
  )
}

export default function FinanceMethods({ initialProps, signUp, ...auth }: Props) {
  const { googleClientId, appleClientId } = initialProps
  const showFinancePasskey = !signUp && !initialProps.allowPasskey &&
    auth.params.policy === Policy.SignInOrSignUp &&
    window.location.pathname === '/identity/v1/view/authorize'
  if (!showFinancePasskey && !googleClientId && !appleClientId) return null
  return (
    <>
      <div className='finance-methods'>
        <GoogleSignIn googleClientId={googleClientId} {...auth} />
        <AppleSignIn appleClientId={appleClientId} {...auth} />
        {showFinancePasskey && (
          <>
            <button className='finance-passkey' type='button' data-action='login'>
              <svg aria-hidden='true' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'>
                <circle cx='7' cy='12' r='4' /><path d='M11 12h10m-3 0v3m-3-3v2' />
              </svg>
              {signIn.withPasskey[auth.locale]}
            </button>
            <p role='status' id='auth-status' />
          </>
        )}
      </div>
      <p className='finance-divider'>{emailDivider[auth.locale]}</p>
    </>
  )
}
