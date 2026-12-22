import { localeConfig, typeConfig, variableConfig } from 'configs'
import Layout, { Branding } from 'templates/components/Layout'

const EmailMfa = ({
  branding, locale, mfaCode, email, emailVerified, firstName,
}: {
  branding: Branding;
  locale: typeConfig.Locale;
  mfaCode: string;
  email: string;
  emailVerified: boolean;
  firstName?: string | null;
}) => {
  const copy = localeConfig.emailMfaEmail
  const name = firstName?.trim()
  const greeting = name ? copy.greeting[locale].replace('{{name}}', () => name)
    : (emailVerified ? copy.welcomeBack : copy.welcome)[locale]
  const minutes = variableConfig.systemConfig.emailMfaCodeExpiresIn / 60

  return (
    <Layout branding={branding} locale={locale}>
      <h1 style="margin:0 0 12px;font-size:26px;line-height:32px;letter-spacing:-0.7px;color:#382c36;">
        {(emailVerified ? copy.signInTitle : copy.title)[locale]}
      </h1>
      <p style="margin:0 0 20px;overflow-wrap:anywhere;">
        {greeting} {(emailVerified ? copy.signIn : copy.confirm)[locale]}{' '}
        <strong dir="ltr" style="display:inline-block;max-width:100%;overflow-wrap:anywhere;word-break:break-word;">{email}{copy.period[locale]}</strong>
      </p>
      <p style="margin:0;padding:18px 8px;text-align:center;background:#f0e5ef;border-radius:4px;color:#4b2948;font-size:14px;line-height:21px;">
        <span dir="ltr" style="display:block;font:bold 36px/44px 'Courier New',monospace;letter-spacing:5px;padding-left:5px;margin-bottom:4px;">{mfaCode}</span>
        {copy.desc[locale].replace('{{expiresIn}}', String(minutes))}
      </p>
      <p style="margin:20px 0 0;font-size:14px;line-height:21px;color:#70636d;">
        {copy.safety[locale]}
      </p>
    </Layout>
  )
}

export default EmailMfa
