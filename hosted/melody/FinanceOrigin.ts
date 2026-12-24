// The Melody private service supports exactly two first-party hosts during
// the account migration. Retain the established Finance issuer for old
// requests; account-origin requests use their own issuer, origin checks,
// callback and reset/email links. A caller cannot select an arbitrary host.
const legacy = "https://finance.phooey.foo";
const account = "https://account.phooey.foo";
export function financeIdentityEnvironment<T extends { AUTH_SERVER_URL: string; ACCOUNT_AUTH_ORIGIN?: string; COMPANY_LOGO_URL?: string }>(
  env:T, url:string,
):T {
  if(env.AUTH_SERVER_URL!==legacy||env.ACCOUNT_AUTH_ORIGIN!==account||new URL(url).origin!==account)return env;
  return {...env,AUTH_SERVER_URL:account,COMPANY_LOGO_URL:account+"/business/assets/phooey.svg"};
}
