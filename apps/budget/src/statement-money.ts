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

// A security price may be quoted below a minor unit. Round that quote once,
// using decimal digits. Cash, transaction and balance amounts remain exact.
export function quotedAmount(raw: string, code: string) {
  if (!/^\d+(\.\d+)?$/.test(raw)) throw Error("Invalid quoted amount.");
  const n = currencyDigits(code),
    [whole, decimals = ""] = raw.split(".");
  const result =
    parseCurrency(whole + "." + decimals.slice(0, n), code) +
    (Number(decimals[n]) >= 5 ? 1 : 0);
  if (result > 1e12) throw Error("Amount outside the supported range.");
  return result;
}
