import { Field } from "./ui";

export function TransactionTaxFields({
  jurisdiction,
  year,
  setJurisdiction,
  setTaxYear,
}: {
  jurisdiction: string;
  year: string;
  setJurisdiction: (value: string) => void;
  setTaxYear: (value: string) => void;
}) {
  return (
    <div className="field-row">
      <Field label="Jurisdiction">
        <select
          required
          value={jurisdiction}
          onChange={(e) => setJurisdiction(e.target.value)}
        >
          <option disabled value="">
            Choose…
          </option>
          <option value="federal">Federal</option>
          <option value="state">State</option>
        </select>
      </Field>
      <Field label="Tax year">
        <input
          type="number"
          min="2000"
          max="2100"
          required
          value={year}
          onChange={(e) => setTaxYear(e.target.value)}
        />
      </Field>
    </div>
  );
}
