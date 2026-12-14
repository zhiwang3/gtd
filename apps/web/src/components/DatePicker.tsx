import { useEffect, useMemo, useRef, useState } from "react";
import {
	addCalendarDays,
	daysInMonth,
	parsePlainDate,
	parsePlainDateParts,
	weekdayOfPlainDate,
	type PlainDate,
} from "@gtd/domain";
import { formatLocalDate, formatMonthYear, useI18n } from "../i18n.js";

export interface DatePickerProps {
	readonly id?: string | undefined;
	readonly value: PlainDate | "";
	readonly onChange: (next: PlainDate | "") => void;
	readonly referenceDate?: PlainDate | undefined;
	readonly placeholder?: string | undefined;
	readonly ariaLabel?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly clearable?: boolean | undefined;
	readonly testId?: string | undefined;
}

function twoDigits(n: number): string {
	return n < 10 ? `0${n}` : `${n}`;
}

export function getBrowserLocalToday(): PlainDate {
	const now = new Date();
	const raw = `${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}`;
	const parsed = parsePlainDate(raw);
	if (!parsed.ok) {
		throw new Error(`Invalid local date ${raw}`);
	}
	return parsed.value;
}

export function makePlainDate(year: number, month: number, day: number): PlainDate {
	const raw = `${year}-${twoDigits(month)}-${twoDigits(day)}`;
	const parsed = parsePlainDate(raw);
	if (!parsed.ok) {
		throw new Error(`Invalid calendar date ${raw}`);
	}
	return parsed.value;
}

export function nextMondayFrom(date: PlainDate): PlainDate {
	const weekday = weekdayOfPlainDate(date); // 0=Sun, 1=Mon ... 6=Sat
	const delta = (1 - weekday + 7) % 7 || 7;
	return addCalendarDays(date, delta);
}

export function DatePicker({
	id,
	value,
	onChange,
	referenceDate,
	placeholder,
	ariaLabel,
	disabled = false,
	clearable = true,
	testId,
}: DatePickerProps) {
	const { lang, t } = useI18n();
	const todayDate = referenceDate ?? getBrowserLocalToday();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);

	const initialParts = useMemo(
		() => parsePlainDateParts(value !== "" ? value : todayDate),
		[value, todayDate],
	);
	const [viewYear, setViewYear] = useState(initialParts.year);
	const [viewMonth, setViewMonth] = useState(initialParts.month);

	useEffect(() => {
		if (!open) {
			return;
		}
		const parts = parsePlainDateParts(value !== "" ? value : todayDate);
		setViewYear(parts.year);
		setViewMonth(parts.month);
	}, [open, value, todayDate]);

	useEffect(() => {
		if (!open) {
			return;
		}
		const onOutsideDown = (event: Event): void => {
			if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
				setOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", onOutsideDown);
		document.addEventListener("mousedown", onOutsideDown);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onOutsideDown);
			document.removeEventListener("mousedown", onOutsideDown);
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open]);

	const calendarDays = useMemo(() => {
		if (!open) {
			return [] as readonly (PlainDate | null)[];
		}
		const firstOfMonth = makePlainDate(viewYear, viewMonth, 1);
		const firstWeekday = weekdayOfPlainDate(firstOfMonth);
		// Monday-first grid: Mon=0 ... Sun=6
		const leadingBlanks = (firstWeekday + 6) % 7;
		const totalDays = daysInMonth(viewYear, viewMonth);
		const cells: (PlainDate | null)[] = [];
		for (let i = 0; i < leadingBlanks; i += 1) {
			cells.push(null);
		}
		for (let d = 1; d <= totalDays; d += 1) {
			cells.push(makePlainDate(viewYear, viewMonth, d));
		}
		return cells;
	}, [open, viewYear, viewMonth]);

	function goPrevMonth(): void {
		if (viewMonth === 1) {
			setViewYear((y) => y - 1);
			setViewMonth(12);
		} else {
			setViewMonth((m) => m - 1);
		}
	}

	function goNextMonth(): void {
		if (viewMonth === 12) {
			setViewYear((y) => y + 1);
			setViewMonth(1);
		} else {
			setViewMonth((m) => m + 1);
		}
	}

	function pickDate(next: PlainDate | ""): void {
		onChange(next);
		setOpen(false);
	}

	const displayText =
		value !== "" ? formatLocalDate(value, lang) : (placeholder ?? t.datePicker.placeholder);

	return (
		<div className="picker-root" ref={rootRef} data-testid={testId}>
			<button
				id={id}
				type="button"
				className={`picker-trigger ${value === "" ? "picker-trigger-empty" : ""}`}
				aria-label={ariaLabel}
				aria-expanded={open}
				aria-haspopup="dialog"
				disabled={disabled}
				onClick={() => setOpen((prev) => !prev)}
			>
				<span className="picker-trigger-text">{displayText}</span>
				<span className="picker-caret" aria-hidden="true">
					▾
				</span>
			</button>

			{open ? (
				<div className="picker-popover" role="dialog" aria-label={ariaLabel ?? t.datePicker.placeholder}>
					<div className="calendar-header">
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							aria-label={t.datePicker.prevMonth}
							onClick={goPrevMonth}
						>
							&lt;
						</button>
						<strong className="calendar-month-label">{formatMonthYear(viewYear, viewMonth, lang)}</strong>
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							aria-label={t.datePicker.nextMonth}
							onClick={goNextMonth}
						>
							&gt;
						</button>
					</div>

					<div className="calendar-grid">
						{t.datePicker.weekdays.map((wd) => (
							<div key={wd} className="calendar-weekday">
								{wd}
							</div>
						))}
						{calendarDays.map((cellDate, idx) =>
							cellDate === null ? (
								<div key={`blank-${idx}`} className="calendar-blank" />
							) : (
								<button
									key={cellDate}
									type="button"
									data-date={cellDate}
									aria-pressed={value === cellDate}
									aria-current={cellDate === todayDate ? "date" : undefined}
									className={`calendar-day ${value === cellDate ? "calendar-day-selected" : ""} ${
										cellDate === todayDate ? "calendar-day-today" : ""
									}`}
									onClick={() => pickDate(cellDate)}
								>
									{Number(cellDate.slice(8, 10))}
								</button>
							),
						)}
					</div>

					<div className="picker-chips">
						<button type="button" className="chip" onClick={() => pickDate(todayDate)}>
							{t.datePicker.today}
						</button>
						<button
							type="button"
							className="chip"
							onClick={() => pickDate(addCalendarDays(todayDate, 1))}
						>
							{t.datePicker.tomorrow}
						</button>
						<button
							type="button"
							className="chip"
							onClick={() => pickDate(nextMondayFrom(todayDate))}
						>
							{t.datePicker.nextMonday}
						</button>
						<button
							type="button"
							className="chip"
							onClick={() => pickDate(addCalendarDays(todayDate, 7))}
						>
							{t.datePicker.plusOneWeek}
						</button>
						{clearable ? (
							<button type="button" className="chip" onClick={() => pickDate("")}>
								{t.datePicker.clear}
							</button>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	);
}
