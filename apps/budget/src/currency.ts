const available = new Set(Intl.supportedValuesOf("currency"));
const scales = new Map<string, number>();
export function currencyDigits(code: string) {
  if (!available.has(code))
    throw Error("Choose a valid three-letter currency code.");
  if (!scales.has(code))
    scales.set(
      code,
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: code,
      }).resolvedOptions().maximumFractionDigits ?? 2,
    );
  return scales.get(code)!;
}
// Legacy records and budget targets default to hundredths.
export function supportedCurrency(code: string, precision = 2) {
  return available.has(code) && currencyDigits(code) === precision;
}
export function parseCurrency(input: string, currency: string) {
  const n = currencyDigits(currency);
  const value = input.trim().replace(/^([+-]?)\./, "$10.");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/.test(value))
    throw Error("Enter a monetary amount.");
  const [whole, fraction = ""] = value
    .replaceAll(",", "")
    .replace(/^[+-]/, "")
    .split(".");
  if (/[1-9]/.test(fraction.slice(n)))
    throw Error(currency + " accepts " + n + " decimal places.");
  const result = Number(whole + fraction.slice(0, n).padEnd(n, "0"));
  if (!Number.isSafeInteger(result) || result > 1e12)
    throw Error("Amount outside the supported range.");
  return result === 0 ? 0 : value.startsWith("-") ? -result : result;
}
export function inputFor(value: number, currency: string) {
  const precision = currencyDigits(currency);
  return (value / 10 ** precision).toFixed(precision);
}
