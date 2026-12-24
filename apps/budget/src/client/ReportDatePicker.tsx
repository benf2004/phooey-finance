import { useId, useRef, useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { calendarRange } from "./format";
import { Dialog } from "./shared";
import {
  presets,
  reportDates,
  type ReportDates,
  type ReportRange,
} from "./report-range";

export function ReportDatePicker({
  today,
  value,
  onChange,
}: {
  today: string;
  value: ReportRange;
  onChange: (range: ReportRange) => void;
}) {
  const trigger = useRef<HTMLSelectElement>(null);
  const [draft, setDraft] = useState<ReportDates>();
  const dates = reportDates(today, value);
  const preset = typeof value === "string" ? value : undefined;
  const description = useId();
  const summary = calendarRange(dates.start, dates.end);
  const reversed = !!draft?.end && draft.start > draft.end;

  return (
    <>
      <label className="report-range">
        <CalendarDays aria-hidden />
        <span aria-hidden>
          {preset && <strong>{presets[preset]}</strong>}
          <span id={description}>{summary}</span>
        </span>
        <ChevronDown aria-hidden />
        <select
          ref={trigger}
          aria-label="Date range"
          aria-describedby={preset ? description : undefined}
          value={preset ?? "applied"}
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === "custom") setDraft(dates);
            else if (Object.hasOwn(presets, choice))
              onChange(choice as keyof typeof presets);
          }}
        >
          {Object.entries(presets).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
          {/* Keep Custom selectable when editing an already applied range. */}
          {!preset && (
            <option hidden disabled value="applied">
              {summary}
            </option>
          )}
          <option value="custom">Custom</option>
        </select>
      </label>
      {draft && (
        <Dialog
          title="Custom date range"
          action="Apply"
          close={() => {
            setDraft(undefined);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
          saveDisabled={!draft.start || !draft.end || reversed}
          onSave={async () => onChange(draft)}
        >
          <div className="pair">
            <label>
              From
              <input
                type="date"
                max="9999-12-31"
                required
                data-focus
                value={draft.start}
                onChange={(e) => setDraft({ ...draft, start: e.target.value })}
              />
            </label>
            <label>
              Through
              <input
                type="date"
                max="9999-12-31"
                required
                value={draft.end}
                onChange={(e) => setDraft({ ...draft, end: e.target.value })}
              />
            </label>
          </div>
          {reversed && (
            <p className="negative" role="alert">
              Choose an end date on or after the start date.
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
