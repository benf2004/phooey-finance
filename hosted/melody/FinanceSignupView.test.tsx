import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/dom'
import { flushSync, render } from 'hono/jsx/dom'
import { messageConfig, routeConfig } from 'configs'
import { View } from 'pages/hooks'
import SignUp from './SignUp'

const values = {
  displayName: ' Sam Lee ', businessName: ' Studio & Co ', email: 'sam@example.test',
  password: 'Password1!', confirmPassword: 'Password1!',
}

function setup() {
  const root = document.getElementById('root')!
  const onSwitchView = vi.fn()
  render(<SignUp locale='en' onSwitchView={onSwitchView} />, root)
  const input = (name: string) => root.querySelector<HTMLInputElement>(`[name="${name}"]`)!
  const fill = (changes: Partial<typeof values> = {}) => flushSync(() => {
    for (const [name, value] of Object.entries({ ...values, ...changes })) {
      fireEvent.input(input(name), { target: { value } })
    }
  })
  const submit = () => fireEvent.click(root.querySelector('button[type="submit"]')!)
  const click = (title: string) => fireEvent.click(
    Array.from(root.querySelectorAll('button')).find(b => b.textContent?.includes(title))!,
  )
  const typeCode = (value: string) => flushSync(() => fireEvent.input(input('mfaCode'), { target: { value } }))
  const request = (index: number) => JSON.parse(String(vi.mocked(fetch).mock.calls[index][1]?.body))
  return { root, onSwitchView, input, fill, submit, click, typeCode, request }
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  window.history.replaceState({}, '', '/identity/v1/view/authorize?step=sign_up&state=example&code_challenge=pkce')
  vi.stubGlobal('__initialProps', { termsLink: '/terms', privacyPolicyLink: '/privacy' })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ challenge: 'first' })))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('Finance signup form', () => {
  it('starts with contact and password fields, both legal links and a sign-in option', () => {
    const { root, onSwitchView, input, click } = setup()
    expect(input('displayName').autocomplete).toBe('name')
    expect(input('businessName').autocomplete).toBe('organization')
    expect(input('email').autocomplete).toBe('email')
    expect(root.textContent).toContain('Business name (optional)')
    for (const name of Object.keys(values)) {
      expect(input(name).getAttribute('aria-required')).toBe(String(name !== 'businessName'))
    }
    expect(input('setupMfa').checked).toBe(false)
    expect(input('setupMfa').labels?.[0].textContent).toBe('Set up two-factor authentication next')
    expect(root.querySelectorAll('a')).toHaveLength(2)
    expect(root.querySelector('[type="submit"]')?.textContent).toBe('Send verification code')
    expect(input('mfaCode')).toBeNull()
    click('Sign in')
    expect(onSwitchView).toHaveBeenCalledWith(View.SignIn)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['displayName', '    '], ['displayName', 'a'.repeat(81)],
    ['businessName', 'a'.repeat(161)], ['email', 'no-email'], ['password', 'weak'],
    ['confirmPassword', ''], ['confirmPassword', 'Different1!'],
  ])('checks %s before sending', async (name, value) => {
    const { fill, submit, input } = setup()
    fill({ [name]: value })
    await waitFor(() => expect(input(name).value).toBe(value))
    submit()
    await waitFor(() => expect(input(name).getAttribute('aria-invalid')).toBe('true'))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('allows a blank business name and keeps the two-factor choice through edits until confirmation', async () => {
    const { input, fill, submit, click, typeCode, request, onSwitchView } = setup()
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ challenge: 'first' }))
      .mockResolvedValueOnce(Response.json({ challenge: 'second' }))
      .mockResolvedValueOnce(Response.json({ nextPage: View.Consent }))
    fill({ businessName: '   ' })
    flushSync(() => fireEvent.click(input('setupMfa')))
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    expect(request(0)).not.toHaveProperty('setupMfa')
    click('Edit details')
    await waitFor(() => expect(input('setupMfa')?.checked).toBe(true))
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    typeCode('012345')
    submit()
    await waitFor(() => expect(onSwitchView).toHaveBeenCalledWith(View.Consent))
    expect(request(2)).toMatchObject({ displayName: 'Sam Lee', setupMfa: true, mfaCode: '012345' })
    expect(request(2)).not.toHaveProperty('businessName')
  })

  it('sends no password or profile until the code is entered, then retries with a fresh code', async () => {
    const { root, input, fill, submit, click, typeCode, request, onSwitchView } = setup()
    const send = vi.mocked(fetch)
    send.mockResolvedValueOnce(Response.json({ challenge: 'first' }))
      .mockResolvedValueOnce(new Response(messageConfig.RequestError.WrongCode, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ challenge: 'second' }))
      .mockResolvedValueOnce(Response.json({ nextPage: View.Consent }))
    fill()
    await waitFor(() => expect(input('confirmPassword').value).toBe(values.password))
    submit()
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toBe(routeConfig.IdentityRoute.AuthorizeAccount)
    expect(request(0)).toMatchObject({ action: 'send', email: values.email, state: 'example', codeChallenge: 'pkce' })
    for (const name of ['password', 'confirmPassword', 'displayName', 'businessName']) {
      expect(request(0)).not.toHaveProperty(name)
    }
    expect(input('mfaCode').autocomplete).toBe('one-time-code')
    expect(root.textContent).toContain(values.email)
    expect(input('password')).toBeNull()
    typeCode('123')
    submit()
    expect(send).toHaveBeenCalledOnce()
    typeCode('001234')
    submit()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(request(1)).toMatchObject({ challenge: 'first', mfaCode: '001234' })
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('latest'))
    expect(onSwitchView).not.toHaveBeenCalled()
    click('Resend code')
    await waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toContain('new code'))
    expect(request(2)).toEqual(request(0))
    typeCode('654321')
    submit()
    await waitFor(() => expect(onSwitchView).toHaveBeenCalledWith(View.Consent))
    expect(request(3)).toMatchObject({
      state: 'example', codeChallenge: 'pkce', email: values.email, password: values.password,
      displayName: 'Sam Lee', businessName: 'Studio & Co', challenge: 'second', mfaCode: '654321',
    })
    expect(request(3)).not.toHaveProperty('confirmPassword')
    expect(request(3)).not.toHaveProperty('setupMfa')
  })

  it('keeps the form editable after delivery errors and allows correcting the address', async () => {
    const { root, input, fill, submit, click, request } = setup()
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }))
    fill()
    await waitFor(() => expect(input('confirmPassword').value).toBe(values.password))
    submit()
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('send'))
    expect(input('mfaCode')).toBeNull()
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    click('Edit details')
    await waitFor(() => expect(input('displayName')?.value).toBe(values.displayName))
    expect(input('password').value).toBe(values.password)
    flushSync(() => fireEvent.input(input('email'), { target: { value: 'new@example.test' } }))
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    expect(request(2)).toMatchObject({ action: 'send', email: 'new@example.test' })
  })

  it('offers a fresh signup if the authorization has expired', async () => {
    const { root, input, fill, submit, typeCode } = setup()
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ challenge: 'first' }))
      .mockResolvedValueOnce(new Response('', { status: 410 }))
    fill()
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    typeCode('654321')
    submit()
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('expired'))
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/cloud/signup')
    expect(root.querySelector('input')).toBeNull()
  })
})
