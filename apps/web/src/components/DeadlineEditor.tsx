import type { PlainDate } from "@gtd/domain";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import { useT } from "../i18n.js";
import type { DeadlineDraft } from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";

export interface DeadlineEditorProps {
	readonly idPrefix: string;
	readonly value: DeadlineDraft;
	readonly onChange: (next: DeadlineDraft) => void;
	readonly referenceDate?: PlainDate | undefined;
	readonly label?: string | undefined;
	readonly disabled?: boolean | undefined;
}

export function DeadlineEditor({
	idPrefix,
	value,
	onChange,
	referenceDate,
	label,
	disabled = false,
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
					disabled={disabled}
					onChange={(e) =>
						onChange({
							...value,
							kind: e.target.value as DeadlineDraft["kind"],
							tz: value.tz || DEFAULT_BEIJING_TZ,
						})
					}
				>
					<option value="none">{t.deadline.kindNone}</option>
					<option value="date">{t.deadline.kindDate}</option>
					<option value="instant">{t.deadline.kindInstant}</option>
				</select>

				{value.kind === "date" ? (
					<DatePicker
						id={`${idPrefix}-date`}
						value={value.date}
						referenceDate={referenceDate}
						ariaLabel={t.deadline.dateAria}
						disabled={disabled}
						onChange={(nextDate) => onChange({ ...value, date: nextDate })}
					/>
				) : null}

				{value.kind === "instant" ? (
					<DateTimePicker
						id={`${idPrefix}-dt`}
						value={value.utc}
						tz={DEFAULT_BEIJING_TZ}
						referenceDate={referenceDate}
						ariaLabel={t.deadline.dateTimeAria}
						disabled={disabled}
						onChange={(nextUtc) => onChange({ ...value, utc: nextUtc, tz: DEFAULT_BEIJING_TZ })}
					/>
				) : null}
			</div>
		</div>
	);
}
