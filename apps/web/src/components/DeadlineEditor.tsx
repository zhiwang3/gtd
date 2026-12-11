import { useMemo } from "react";
import { resolveLocalDateTimeInTz, utcToLocalDateTimeInTz, type PlainDate } from "@gtd/domain";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import { useT } from "../i18n.js";
import type { DeadlineDraft } from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { HOUR_OPTIONS, MINUTE_OPTIONS } from "./DateTimePicker.js";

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

	const instantParts = useMemo(
		() => (value.kind === "instant" && value.utc !== "" ? utcToLocalDateTimeInTz(value.utc, DEFAULT_BEIJING_TZ) : null),
		[value.kind, value.utc],
	);

	const selectedDate: PlainDate | "" =
		value.kind === "instant"
			? (instantParts?.date ?? "")
			: value.kind === "date"
				? value.date
				: "";

	const selectedHour = value.kind === "instant" && instantParts !== null ? instantParts.timeHM.slice(0, 2) : "";
	const selectedMinute = value.kind === "instant" && instantParts !== null ? instantParts.timeHM.slice(3, 5) : "00";

	function handleDateChange(nextDate: PlainDate | ""): void {
		if (nextDate === "") {
			onChange({
				kind: "none",
				date: "",
				utc: "",
				tz: DEFAULT_BEIJING_TZ,
			});
			return;
		}
		if (selectedHour !== "") {
			onChange({
				kind: "instant",
				date: nextDate,
				utc: resolveLocalDateTimeInTz(nextDate, `${selectedHour}:${selectedMinute}:00`, DEFAULT_BEIJING_TZ),
				tz: DEFAULT_BEIJING_TZ,
			});
			return;
		}
		onChange({
			kind: "date",
			date: nextDate,
			utc: "",
			tz: DEFAULT_BEIJING_TZ,
		});
	}

	function handleHourChange(nextHour: string): void {
		if (selectedDate === "") return;
		if (nextHour === "") {
			onChange({
				kind: "date",
				date: selectedDate,
				utc: "",
				tz: DEFAULT_BEIJING_TZ,
			});
			return;
		}
		const mm = selectedHour !== "" ? selectedMinute : "00";
		onChange({
			kind: "instant",
			date: selectedDate,
			utc: resolveLocalDateTimeInTz(selectedDate, `${nextHour}:${mm}:00`, DEFAULT_BEIJING_TZ),
			tz: DEFAULT_BEIJING_TZ,
		});
	}

	function handleMinuteChange(nextMinute: string): void {
		if (selectedDate === "" || selectedHour === "") return;
		onChange({
			kind: "instant",
			date: selectedDate,
			utc: resolveLocalDateTimeInTz(selectedDate, `${selectedHour}:${nextMinute}:00`, DEFAULT_BEIJING_TZ),
			tz: DEFAULT_BEIJING_TZ,
		});
	}

	return (
		<div className="deadline-editor">
			<label htmlFor={`${idPrefix}-date`} className="field-label">
				{label ?? t.deadline.label}
			</label>
			<div className="deadline-controls">
				<DatePicker
					id={`${idPrefix}-date`}
					value={selectedDate}
					referenceDate={referenceDate}
					ariaLabel={t.deadline.dateAria}
					disabled={disabled}
					clearable={true}
					onChange={handleDateChange}
				/>
				<select
					id={`${idPrefix}-hour`}
					aria-label={t.deadline.hourAria}
					className="datetime-time-select"
					value={selectedHour}
					disabled={disabled || selectedDate === ""}
					onChange={(e) => handleHourChange(e.target.value)}
				>
					<option value="">{t.deadline.allDay}</option>
					{HOUR_OPTIONS.map((hh) => (
						<option key={hh} value={hh}>
							{hh}
						</option>
					))}
				</select>
				{selectedDate !== "" && selectedHour !== "" ? (
					<select
						id={`${idPrefix}-minute`}
						aria-label={t.deadline.minuteAria}
						className="datetime-time-select"
						value={selectedMinute}
						disabled={disabled}
						onChange={(e) => handleMinuteChange(e.target.value)}
					>
						{MINUTE_OPTIONS.map((mm) => (
							<option key={mm} value={mm}>
								{mm}
							</option>
						))}
					</select>
				) : null}
			</div>
		</div>
	);
}
