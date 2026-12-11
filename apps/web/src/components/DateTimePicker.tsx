import { useMemo } from "react";
import {
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
	type IanaTimeZone,
	type IsoUtc,
	type PlainDate,
} from "@gtd/domain";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import { useT } from "../i18n.js";
import { DatePicker, getBrowserLocalToday } from "./DatePicker.js";

function twoDigits(n: number): string {
	return n < 10 ? `0${n}` : `${n}`;
}

export const HOUR_OPTIONS: readonly string[] = Array.from({ length: 24 }, (_, h) => twoDigits(h));
export const MINUTE_OPTIONS: readonly string[] = Array.from({ length: 60 }, (_, m) => twoDigits(m));

export interface DateTimePickerProps {
	readonly id?: string | undefined;
	readonly value: IsoUtc | "";
	readonly tz?: IanaTimeZone | undefined;
	readonly onChange: (next: IsoUtc | "") => void;
	readonly referenceDate?: PlainDate | undefined;
	readonly ariaLabel?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly clearable?: boolean | undefined;
	readonly testId?: string | undefined;
}

export function DateTimePicker({
	id,
	value,
	tz = DEFAULT_BEIJING_TZ,
	onChange,
	referenceDate,
	ariaLabel,
	disabled = false,
	clearable = true,
	testId,
}: DateTimePickerProps) {
	const t = useT();
	const todayDate = referenceDate ?? getBrowserLocalToday();

	const localParts = useMemo(
		() => (value !== "" ? utcToLocalDateTimeInTz(value, tz) : null),
		[value, tz],
	);

	const selectedDate: PlainDate | "" = localParts !== null ? localParts.date : "";
	const selectedHour = localParts !== null ? localParts.timeHM.slice(0, 2) : "";
	const selectedMinute = localParts !== null ? localParts.timeHM.slice(3, 5) : "";

	function handleDateChange(nextDate: PlainDate | ""): void {
		if (nextDate === "") {
			onChange("");
			return;
		}
		const hh = selectedHour !== "" ? selectedHour : "09";
		const mm = selectedMinute !== "" ? selectedMinute : "00";
		onChange(resolveLocalDateTimeInTz(nextDate, `${hh}:${mm}:00`, tz));
	}

	function handleHourChange(nextHour: string): void {
		if (selectedDate === "" || nextHour === "") return;
		const mm = selectedMinute !== "" ? selectedMinute : "00";
		onChange(resolveLocalDateTimeInTz(selectedDate, `${nextHour}:${mm}:00`, tz));
	}

	function handleMinuteChange(nextMinute: string): void {
		if (selectedDate === "" || nextMinute === "") return;
		const hh = selectedHour !== "" ? selectedHour : "09";
		onChange(resolveLocalDateTimeInTz(selectedDate, `${hh}:${nextMinute}:00`, tz));
	}

	const timeDisabled = disabled || selectedDate === "";

	return (
		<div className="datetime-picker" data-testid={testId}>
			<div className="datetime-controls">
				<DatePicker
					id={id}
					value={selectedDate}
					onChange={handleDateChange}
					referenceDate={todayDate}
					placeholder={t.dateTimePicker.datePlaceholder}
					ariaLabel={ariaLabel}
					disabled={disabled}
					clearable={clearable}
				/>
				<select
					id={id ? `${id}-hour` : undefined}
					data-testid={testId ? `${testId}-hour` : undefined}
					aria-label={ariaLabel ? `${ariaLabel} ${t.dateTimePicker.hourAria}` : t.dateTimePicker.hourAria}
					className="datetime-time-select"
					value={selectedHour}
					disabled={timeDisabled}
					onChange={(e) => handleHourChange(e.target.value)}
				>
					{selectedDate === "" ? <option value="">--</option> : null}
					{HOUR_OPTIONS.map((hh) => (
						<option key={hh} value={hh}>
							{hh}
						</option>
					))}
				</select>
				<select
					id={id ? `${id}-minute` : undefined}
					data-testid={testId ? `${testId}-minute` : undefined}
					aria-label={ariaLabel ? `${ariaLabel} ${t.dateTimePicker.minuteAria}` : t.dateTimePicker.minuteAria}
					className="datetime-time-select"
					value={selectedMinute}
					disabled={timeDisabled}
					onChange={(e) => handleMinuteChange(e.target.value)}
				>
					{selectedDate === "" ? <option value="">--</option> : null}
					{MINUTE_OPTIONS.map((mm) => (
						<option key={mm} value={mm}>
							{mm}
						</option>
					))}
				</select>
			</div>
		</div>
	);
}
