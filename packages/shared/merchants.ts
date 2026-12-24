// Keep directory identity stable. Two saved branches may intentionally have
// different defaults, even when the bank includes their locations.
const bankPrefix =
  /^(?:POS (?:DEBIT|PURCHASE)|DEBIT CARD PURCHASE|CARD PURCHASE|CHECKCARD)\s+/i;
const processor = /^(?:SQ|TST|PAYPAL|SP|PP|SQUARE)\s*\*+\s*/i;
export function cardLabel(raw: string) {
  const value = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  const stripped = value.replace(bankPrefix, "");
  const label = stripped.replace(processor, "").replace(/\s+#\s*\d+$/, "");
  return (
    (processor.test(stripped)
      ? label.replace(/\s+\d{3,}$/, "")
      : label
    ).trim() || value
  );
}

// Only strip a trailing city with an uppercase US state code. Keep store
// numbers that belong to the merchant (7-Eleven, Forever 21, etc.).
const region =
  /,? (?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)(?: \d{5}(?:-\d{4})?)?$/;
const city =
  / (?:Salt Lake City|West Valley City|American Fork|Spanish Fork|Pleasant Grove|New York|San Francisco|Los Angeles|Las Vegas|San Diego|[\p{L}.'’-]+)$/iu;
const nonPurchase =
  /^(?:ACH|DEPOSIT|TRANSFER|WITHDRAWAL|WIRE|PAYROLL|PAYMENT|ZELLE|CHECK)\b/i;
export function merchantName(raw: string) {
  const label = cardLabel(raw);
  if (nonPurchase.test(label)) return label;
  if (/^Cougar Express Provo,? UT(?: \d{5})?$/i.test(label))
    return "BYU Cougar Express";
  const place = label.replace(region, "");
  if (place === label) return label;
  const business = place.replace(city, "");
  if (business === place) return label;
  const name = cardLabel(
    business.replace(/,?\s+(?:#\s*)?\d{3,}$/, "").replace(/,$/, ""),
  );
  return name.replace(/’/g, "'") || label;
}
export function extractedMerchant(raw: string) {
  const value = raw.trim();
  return bankPrefix.test(value) || processor.test(value);
}
