import type { PlainDate } from "@gtd/domain";
import { useT } from "../i18n.js";
import type { DeadlineDraft } from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { TimeZoneSelect } from "./TimeZoneSelect.js";

export interface DeadlineEditorProps {
	readonly idPrefix: string;
	readonly value: DeadlineDraft;
	readonly onChange: (next: DeadlineDraft) => void;
	readonly referenceDate?: PlainDate | undefined;
	readonly label?: string | undefined;
}

export function DeadlineEditor({
	idPrefix,
	value,
	onChange,
	referenceDate,
	label,
}: DeadlineEditorProps) {
	const t = useT();

	return (
		<div className="deadline-editor">
			<label htmlFor={`${idPrefix}-kind`} className="field-label">
				{label ?? t.deadline.label}
			</label>
			<div className="deadline-controls">
				<select
					id={`${idPrefix}-kind`}
					value={value.kind}
					onChange={(e) =>
						onChange({
							...value,
							kind: e.target.value as DeadlineDraft["kind"],
						})
					}
				>
					<option value="none">{t.deadline.kindNone}</option>
					<option value="date">{t.deadline.kindDate}</option>
					<option value="instant">{t.deadline.kindInstant}</option>
				</select>

				{value.kind === "date" ? (
					<>
						<DatePicker
							id={`${idPrefix}-date`}
							value={value.date}
							referenceDate={referenceDate}
							ariaLabel={t.deadline.dateAria}
							onChange={(nextDate) => onChange({ ...value, date: nextDate })}
						/>
						<TimeZoneSelect
							id={`${idPrefix}-tz`}
							value={value.tz}
							ariaLabel={t.deadline.tzAria}
							onChange={(nextTz) => onChange({ ...value, tz: nextTz })}
						/>
					</>
				) : null}

				{value.kind === "instant" ? (
					<>
						<DateTimePicker
							id={`${idPrefix}-dt`}
							value={value.utc}
							tz={value.tz}
							referenceDate={referenceDate}
							ariaLabel={t.deadline.dateTimeAria}
							onChange={(nextUtc) => onChange({ ...value, utc: nextUtc })}
						/>
						<TimeZoneSelect
							id={`${idPrefix}-tz`}
							value={value.tz}
							ariaLabel={t.deadline.originTzAria}
							onChange={(nextTz) => onChange({ ...value, tz: nextTz })}
						/>
					</>
				) : null}
			</div>
		</div>
	);
}
