import { useMemo } from "react";
import {
	addCalendarDays,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
	type IanaTimeZone,
	type IsoUtc,
	type PlainDate,
} from "@gtd/domain";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import { useT } from "../i18n.js";
import { DatePicker, getBrowserLocalToday, nextMondayFrom } from "./DatePicker.js";

function twoDigits(n: number): string {
	return n < 10 ? `0${n}` : `${n}`;
}

const QUARTER_HOUR_SLOTS: readonly string[] = (() => {
	const slots: string[] = [];
	for (let h = 0; h < 24; h += 1) {
		for (let m = 0; m < 60; m += 15) {
			slots.push(`${twoDigits(h)}:${twoDigits(m)}`);
		}
	}
	return slots;
})();

const QUARTER_HOUR_SET = new Set<string>(QUARTER_HOUR_SLOTS);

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
	const selectedTimeHM: string = localParts !== null ? localParts.timeHM : "09:00";

	const timeOptions = useMemo(() => {
		if (localParts === null || QUARTER_HOUR_SET.has(localParts.timeHM)) {
			return QUARTER_HOUR_SLOTS;
		}
		return [...QUARTER_HOUR_SLOTS, localParts.timeHM].sort();
	}, [localParts]);

	function handleDateChange(nextDate: PlainDate | ""): void {
		if (nextDate === "") {
			onChange("");
			return;
		}
		const timePart = selectedDate !== "" ? selectedTimeHM : "09:00";
		onChange(resolveLocalDateTimeInTz(nextDate, `${timePart}:00`, tz));
	}

	function handleTimeChange(nextTimeHM: string): void {
		const datePart = selectedDate !== "" ? selectedDate : todayDate;
		onChange(resolveLocalDateTimeInTz(datePart, `${nextTimeHM}:00`, tz));
	}

	function applyQuickChip(date: PlainDate, timeHMS = "09:00:00"): void {
		onChange(resolveLocalDateTimeInTz(date, timeHMS, tz));
	}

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
					aria-label={ariaLabel ? `${ariaLabel} ${t.dateTimePicker.timeLabel}` : t.dateTimePicker.timeLabel}
					className="datetime-time-select"
					value={selectedTimeHM}
					disabled={disabled}
					onChange={(e) => handleTimeChange(e.target.value)}
				>
					{timeOptions.map((slot) => (
						<option key={slot} value={slot}>
							{slot}
						</option>
					))}
				</select>
			</div>

			<div className="picker-chips">
				<button
					type="button"
					className="chip"
					disabled={disabled}
					onClick={() => applyQuickChip(addCalendarDays(todayDate, 1))}
				>
					{t.dateTimePicker.tomorrowNine}
				</button>
				<button
					type="button"
					className="chip"
					disabled={disabled}
					onClick={() => applyQuickChip(addCalendarDays(todayDate, 3))}
				>
					{t.dateTimePicker.inThreeDays}
				</button>
				<button
					type="button"
					className="chip"
					disabled={disabled}
					onClick={() => applyQuickChip(nextMondayFrom(todayDate))}
				>
					{t.dateTimePicker.nextMonNine}
				</button>
				{clearable ? (
					<button
						type="button"
						className="chip"
						disabled={disabled}
						onClick={() => onChange("")}
					>
						{t.dateTimePicker.clear}
					</button>
				) : null}
			</div>
		</div>
	);
}
