import { useMemo } from "react";
import { resolveLocalDateTimeInTz, utcToLocalDateTimeInTz, type PlainDate } from "@gtd/domain";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import { useT } from "../i18n.js";
import type { DeadlineDraft } from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { TimePicker } from "./TimePicker.js";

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

	const selectedTimeHM: string =
		value.kind === "instant" && instantParts !== null ? instantParts.timeHM : "";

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
		if (selectedTimeHM !== "") {
			onChange({
				kind: "instant",
				date: nextDate,
				utc: resolveLocalDateTimeInTz(nextDate, `${selectedTimeHM}:00`, DEFAULT_BEIJING_TZ),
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

	function handleTimeChange(nextHM: string): void {
		if (selectedDate === "") return;
		if (nextHM === "") {
			onChange({
				kind: "date",
				date: selectedDate,
				utc: "",
				tz: DEFAULT_BEIJING_TZ,
			});
			return;
		}
		onChange({
			kind: "instant",
			date: selectedDate,
			utc: resolveLocalDateTimeInTz(selectedDate, `${nextHM}:00`, DEFAULT_BEIJING_TZ),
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
				<TimePicker
					id={`${idPrefix}-time`}
					value={selectedTimeHM}
					placeholder={t.deadline.timePlaceholder}
					ariaLabel={t.deadline.timeAria}
					disabled={disabled || selectedDate === ""}
					clearable={true}
					onChange={handleTimeChange}
				/>
			</div>
		</div>
	);
}
