import type { DeadlineDraft } from "../validation.js";

export interface DeadlineEditorProps {
	readonly idPrefix: string;
	readonly value: DeadlineDraft;
	readonly onChange: (next: DeadlineDraft) => void;
	readonly label?: string;
}

export function DeadlineEditor({
	idPrefix,
	value,
	onChange,
	label = "Hard deadline",
}: DeadlineEditorProps) {
	return (
		<div className="deadline-editor">
			<label htmlFor={`${idPrefix}-kind`} className="field-label">
				{label}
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
					<option value="none">None</option>
					<option value="date">Anchored Date</option>
					<option value="instant">Exact Instant</option>
				</select>

				{value.kind === "date" ? (
					<>
						<input
							id={`${idPrefix}-date`}
							type="date"
							aria-label="Deadline date"
							value={value.date}
							onChange={(e) => onChange({ ...value, date: e.target.value })}
						/>
						<input
							id={`${idPrefix}-tz`}
							type="text"
							aria-label="Deadline time zone"
							placeholder="UTC or America/New_York"
							value={value.tz}
							onChange={(e) => onChange({ ...value, tz: e.target.value })}
						/>
					</>
				) : null}

				{value.kind === "instant" ? (
					<>
						<input
							id={`${idPrefix}-dt`}
							type="text"
							aria-label="Deadline instant"
							placeholder="YYYY-MM-DDTHH:MM or ...Z"
							value={value.dateTimeLocal}
							onChange={(e) => onChange({ ...value, dateTimeLocal: e.target.value })}
						/>
						<input
							id={`${idPrefix}-tz`}
							type="text"
							aria-label="Origin time zone"
							placeholder="Origin TZ (e.g. UTC)"
							value={value.tz}
							onChange={(e) => onChange({ ...value, tz: e.target.value })}
						/>
					</>
				) : null}
			</div>
		</div>
	);
}
