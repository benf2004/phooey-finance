import { useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import "./sync-dates.css";

export type SyncRange = { start: string; end: string };

export function SyncDates({
  range,
  onChange,
  today,
  min,
  disabled,
}: {
  range: SyncRange;
  onChange: (dates: SyncRange) => void;
  today: string;
  min: string;
  disabled?: boolean;
}) {
  return (
    <div className="sync-dates">
      <label className="field">
        <span>Start date</span>
        <input
          type="date"
          required
          min={min}
          max={today}
          disabled={disabled}
          value={range.start}
          onChange={(e) => onChange({ ...range, start: e.target.value })}
        />
      </label>
      <label className="field">
        <span>End date</span>
        <input
          type="date"
          required
          min={range.start || min}
          max={today}
          disabled={disabled}
          value={range.end}
          onChange={(e) => onChange({ ...range, end: e.target.value })}
        />
      </label>
      {range.start && range.end && range.end < range.start && (
        <small role="alert">
          Choose an end date on or after the start date.
        </small>
      )}
    </div>
  );
}

export function SyncDateRange({
  today,
  min,
  disabled,
  submit,
  children,
}: {
  today: string;
  min: string;
  disabled: boolean;
  submit: (range: SyncRange) => void;
  children: ReactNode;
}) {
  const [range, setRange] = useState(() => ({
    start: new Date(Date.parse(today) - 29 * 86400000)
      .toISOString()
      .slice(0, 10),
    end: today,
  }));
  return (
    <details className="sync-date-range">
      <summary>
        <CalendarDays size={17} aria-hidden />
        Sync a date range
        <ChevronDown size={16} aria-hidden />
      </summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled) submit(range);
        }}
      >
        <SyncDates
          range={range}
          onChange={setRange}
          today={today}
          min={min}
          disabled={disabled}
        />
        {children}
      </form>
      <small>This one-time sync includes both dates.</small>
    </details>
  );
}
