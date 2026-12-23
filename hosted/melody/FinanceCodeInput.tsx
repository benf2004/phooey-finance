import FieldLabel from 'pages/components/vanilla/FieldLabel'
import FieldError from 'pages/components/vanilla/FieldError'
import type { CodeInputProps } from 'pages/components/vanilla/CodeInput'

// Keep Melody's array contract while presenting one pasteable autofill target.
export default function FinanceCodeInput({ label, required, code, setCode, error }: CodeInputProps) {
  return <section className='flex flex-col gap-2'>
    {label && <FieldLabel fieldName='code' label={label} required={required} />}
    <input id='form-code' name='mfaCode' className='code-input border text-center'
      type='text' inputMode='numeric' autoComplete='one-time-code' maxLength={6}
      value={code.join('')} aria-required={required} aria-invalid={Boolean(error)}
      aria-describedby={error ? 'error-code' : undefined}
      onInput={event => {
        const input = event.currentTarget as HTMLInputElement
        input.value = input.value.replace(/\D/g, '')
        setCode(input.value.split(''))
      }} />
    <FieldError id='error-code' error={error} />
  </section>
}
