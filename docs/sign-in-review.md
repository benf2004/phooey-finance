# Finance sign-in pre-launch review

**Verification incomplete.** The local journeys passed. Before release, run the live handoffs and device checks below with two isolated staging accounts. No production accounts, mailboxes, subscriptions or deployments were changed.

## Tested build

Finance 0.1.0 working tree based on `7d320cd`, with the local portal and Melody changes. The review used Node 24.22.3 on macOS and a fresh copy of Melody `da208cd90545b7f5b42891d7e3dd83f91c5e984f` with the installer’s patches and overlays. The browser checks used Chrome 159 and Playwright WebKit 27.2, a 320 × 390 viewport with reduced motion and a 1280 × 780 desktop viewport. WebKit here is a desktop test engine.

Hosted customers can use a password, Google, Apple or an enrolled primary passkey. An authenticator or secondary key may be required after the first method. New accounts require a name and verified email. Complimentary invitations and workspace access remain subject to the existing portal rules. Self-hosted owners use their configured admin key or username and password. Standalone Invoicer uses an admin key.

The evidence below distinguishes local tests using real application code from simulated inboxes, user identities, browser responses and devices. All identifying data in the fixtures is synthetic.

| Check and scope | Result | Evidence and remaining work |
| --- | --- | --- |
| E1 · Entry and return | Pass | Local portal tests covered the default destination, settings, Invoicer, admin, checkout and authorization requests. The second-factor challenge retained the destination and withheld the session until completion. Unsafe return URLs fell back to the default. |
| E2 · Method choice | Pass | Inspection and component tests showed configured providers, passkey and password entry. Settings linking shows only the requested provider. A typed email reveals no method list. No remembered-method or workspace SSO policy is configured. |
| E3 · Sign-out and account separation | Pass | Local tests rejected the old session after logout and requests for another owner’s workspace. Switching accounts during a profile or link request cannot apply that form to the new account. |
| E3 · Browser history | Blocked | The local applications reload restored private pages. Verify Back, reload and account switching with real browser history caching and two staging sessions. |
| E4 · Expiry | Pass | Local tests rejected a write with an expired session before forwarding it. Client inspection confirmed a new sign-in for the safe page path without resubmitting the write or including private filters. Expired second-factor requests offered restart. |
| E5 · Release settings | Pass | Inspection of the pinned overlay, client SQL and installer found the Finance callback on the app domain, marketing-site terms and privacy links, and separate preview and sign-in paths. Test controls are confined to fixtures. |
| E5 · Live handoff | Blocked | Verify the registered provider callbacks, iPhone system-browser return and final workspace on the release candidate. Local browser tests intercepted all requests. |
| P1 · Returning user | Pass | Chrome and WebKit simulations covered malformed email, neutral credential failure, show/hide, keyboard submit, recovery and successful callback. Local tests authenticated the newly created password and challenged an unverified legacy login. |
| P2 · Verify email | Pass | Simulated mail and local service tests covered leading zeroes, retry, failed delivery, resend, expiry, five guesses and a changed address. No password field or new user existed before server verification. |
| P3 · Create password | Pass | UI and database tests checked the read-only username, password requirements, required name, optional business name and two-factor choice. Change email cleared the password. A ticket bound to the address and authorization could create only one account. Sign-in with the resulting password worked. |
| P4 · Email links | N/A | The release sends codes for signup and password recovery. It does not offer email-link login. |
| P5 · Reset | Pass | Local tests checked neutral requests, verification, expiry, old-password rejection, new-password success, replay denial and session revocation. Both simulated browsers completed the reset form. |
| P2, P5 · Delivery | Blocked | Inspect actual sender, subject, content, code arrival and resend order in a staging inbox. Local tests captured outgoing mail requests only. |
| S1 · Google and Apple | Pass | Simulated verified identities required profile confirmation before a Finance customer was created. A returning subject kept its account after an address change. Tests covered invitation eligibility. Melody can record the provider identity before the Finance profile is confirmed. |
| S2 · Cancellation and switching | Pass | Simulated Apple cancellation, Google failure and retry, wrong-provider callbacks, stale sessions and reused state left methods unchanged. |
| S3 · Matching email | Pass | Local tests required an existing-account sign-in and explicit review before linking. Password signup for an address in use directs the verified owner to sign in. Adding a password requires the account session and inbox check. |
| S4 · Method changes | Pass | Local tests exercised linking from sign-in and settings, decline, session changes, conflicting ownership, linked sign-in and unlinking. Last-method protection and the notification mail request were checked. |
| S1–S4 · Live providers | Blocked | Repeat both provider journeys with real account selectors, cancellation, an Apple relay address and two staging profiles. Confirm actual owner notification delivery. |
| K1 · Enrollment | Pass | Simulated authenticator registration created a stored key. Settings and optional enrollment preserved their destinations. Setup could be skipped. |
| K2 · Primary passkey | Pass | A simulated signed assertion reached the required next state. Both test browsers cancelled a mocked system prompt, restored focus and allowed password sign-in without reopening the prompt. |
| K3 · Required verification | Pass | Local tests checked authenticator and secondary key roles, expiry, replay denial and successful session issuance. Access remained pending on failure. |
| K4 · Key management | Pass | Local tests renamed a stored key, blocked removal of a sole primary route, accepted a replacement and rejected the removed credential. The existing key store has no creation or last-use timestamps. |
| K5 · Lost device | Pass | A simulated customer signed in through a linked method, enrolled a replacement and revoked the old key. The required-check screen offers other enrolled methods and support. |
| K1–K5 · Device and recovery | Blocked | On a real device, try registration cancellation, retry, missing credentials, another device and a required second factor. Verify the support process for losing every enrolled factor. The app can revoke other sessions but has no per-device session list. |
| U1 · Interrupted requests | Pass | Simulated delivery failure and slow responses allowed retry. Duplicate clicks and concurrent requests produced one intended operation. |
| U2 · Change direction | Pass | A late verification response could not advance a changed address. Browser Back restored editable email. An abandoned form could not confirm another session’s link. |
| U3 · Keyboard and semantics | Pass | Chrome and WebKit simulations checked Tab, visible focus, Enter, new-field focus and keyboard-only password sign-in. DOM tests inspected labels, alerts, status and current steps. |
| U4 · Narrow screen | Pass | Browser simulations checked scrolling to submit, horizontal fit, 125% text on the password step, reduced motion, autofill attributes and insertion of all six digits at once. |
| U3, U4 · Assistive technology and mobile | Blocked | Test spoken feedback with VoiceOver or another screen reader. Check a physical phone with the keyboard open, actual clipboard paste, OTP suggestions and password-manager save and fill. |
| U5 · Local privacy | Pass | Inspection and tests checked neutral errors, redacted challenge storage, private reset headers and absence of credentials in portal signup state. Melody’s production logger is configured silent. No live analytics or provider logs were inspected. |
| U5 · Release telemetry | Blocked | Check a staging trace for query strings, codes, passwords and tokens before release. Keep only redacted evidence. |

## Repeating the checks

Run `npm run check` for the Finance and Invoicer builds, type checks and tests. The self-hosted build supplies the invoice assets required by the Finance test suite. The local run passed 300 Finance tests and 37 Invoicer tests. The opt-in live SimpleFIN test was skipped.

Build the pinned overlay with `node scripts/deploy-melody.mjs build`. From its server directory, run `npm run type:check` and the following tests. The review passed 646 tests across 62 files.

```sh
node_modules/.bin/vitest run src/pages src/__tests__/Finance*.test.ts src/__tests__/normal/identity-other/reset-password.test.ts
```

From the Finance project root, run `node scripts/check-sign-in.mjs` with Chrome and Playwright WebKit installed. Set `MELODY_SERVER` to test a separate built checkout. The script serves the local assets with intercepted responses. The separate self-hosted browser smoke test exercised username/password and admin-key visibility, failed submission and narrow-screen layout. Deployment-owner recovery uses the configured server secret. Self-hosted installations have no public signup or inbox reset.
