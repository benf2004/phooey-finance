import { currencyDigits, parseCurrency } from "./currency";

// Untrusted feed discovery can return unsupported codes. Keep them visible
// for diagnosis but disable selection before parsing any account amounts.
export function bankCurrency(code: string) {
  try {
    return currencyDigits(code) <= 4;
  } catch {
    return false;
  }
}

export function statementAmount(raw: string, currency: string) {
  const value = raw
    .trim()
    .replace(/^\((.*)\)$/, "-$1")
    .replace(/^([+-]?)\s*[$£€¥￥]\s*/, "$1")
    .replace(/^([+-]?)\s*([A-Za-z]{3})\s*/, (_, sign: string, code: string) => {
      if (code.toUpperCase() !== currency)
        throw Error("Account currency differs from the amount.");
      return sign;
    });
  return parseCurrency(value, currency);
}
