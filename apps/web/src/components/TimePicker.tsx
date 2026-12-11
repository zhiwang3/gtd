import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n.js";
import { HOUR_OPTIONS, MINUTE_OPTIONS } from "./DateTimePicker.js";

export interface TimePickerProps {
	readonly id?: string | undefined;
	readonly value: string; // "HH:mm" or ""
	readonly onChange: (nextHM: string) => void;
	readonly placeholder?: string | undefined;
	readonly ariaLabel?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly clearable?: boolean | undefined;
	readonly testId?: string | undefined;
}

export function TimePicker({
	id,
	value,
	onChange,
	placeholder,
	ariaLabel,
	disabled = false,
	clearable = true,
	testId,
}: TimePickerProps) {
	const t = useI18n().t;
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (!open) {
			return;
		}
		const onMouseDown = (event: MouseEvent): void => {
			if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
				setOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				setOpen(false);
			}
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	const selectedHour = value !== "" ? value.slice(0, 2) : "";
	const selectedMinute = value !== "" ? value.slice(3, 5) : "";

	function pickHour(hh: string): void {
		const mm = selectedMinute !== "" ? selectedMinute : "00";
		onChange(`${hh}:${mm}`);
	}

	function pickMinute(mm: string): void {
		const hh = selectedHour !== "" ? selectedHour : "09";
		onChange(`${hh}:${mm}`);
		setOpen(false);
	}

	return (
		<div ref={rootRef} className="picker-root" data-testid={testId}>
			<button
				id={id}
				type="button"
				disabled={disabled}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={ariaLabel ?? t.deadline.timeAria}
				className={`picker-trigger ${value === "" ? "picker-trigger-empty" : ""}`}
				onClick={() => {
					if (!disabled) setOpen((prev) => !prev);
				}}
			>
				<span className="picker-trigger-text">
					{value !== "" ? value : (placeholder ?? t.deadline.timePlaceholder)}
				</span>
				<span className="picker-caret" aria-hidden="true">
					▾
				</span>
			</button>

			{open && !disabled ? (
				<div
					className="picker-popover time-picker-popover"
					role="dialog"
					aria-label={ariaLabel ?? t.deadline.timeAria}
				>
					<div className="time-section-label">{t.deadline.hourLabel}</div>
					<div className="time-hour-grid">
						{HOUR_OPTIONS.map((hh) => (
							<button
								key={hh}
								type="button"
								data-hour={hh}
								className={`time-cell ${selectedHour === hh ? "time-cell-selected" : ""}`}
								onClick={() => pickHour(hh)}
							>
								{hh}
							</button>
						))}
					</div>

					<div className="time-section-label">{t.deadline.minuteLabel}</div>
					<div className="time-minute-grid">
						{MINUTE_OPTIONS.map((mm) => (
							<button
								key={mm}
								type="button"
								data-minute={mm}
								className={`time-cell ${selectedMinute === mm ? "time-cell-selected" : ""}`}
								onClick={() => pickMinute(mm)}
							>
								{mm}
							</button>
						))}
					</div>

					{clearable && value !== "" ? (
						<div className="picker-popover-footer">
							<button
								type="button"
								className="chip"
								onClick={() => {
									onChange("");
									setOpen(false);
								}}
							>
								{t.datePicker.clear}
							</button>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
