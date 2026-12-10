import type { ProjectStatus, TaskStatus } from "@gtd/domain";

export interface StatusRadioOption<T extends string> {
	readonly value: T;
	readonly label: string;
	readonly disabled?: boolean | undefined;
}

export interface StatusRadioGroupProps<T extends string> {
	readonly name: string;
	readonly value: T;
	readonly options: readonly StatusRadioOption<T>[];
	readonly onChange: (next: T) => void;
	readonly disabled?: boolean | undefined;
	readonly ariaLabel?: string | undefined;
	readonly testId?: string | undefined;
	readonly testIdPrefix?: string | undefined;
}

/**
 * Canonical status lifecycle ordering shared across all Create and Edit windows
 * so status chip order never jumps based on the item's current status.
 */
export const CANONICAL_TASK_STATUS_ORDER: readonly TaskStatus[] = [
	"Inbox",
	"Active",
	"Waiting",
	"Someday",
	"Done",
	"Dropped",
];

export const CANONICAL_CREATE_TASK_STATUS_ORDER: readonly (
	| "Inbox"
	| "Active"
	| "Waiting"
	| "Someday"
)[] = ["Inbox", "Active", "Waiting", "Someday"];

export const CANONICAL_PROJECT_STATUS_ORDER: readonly ProjectStatus[] = [
	"Active",
	"OnHold",
	"Completed",
	"Dropped",
];

export const CANONICAL_CREATE_PROJECT_STATUS_ORDER: readonly ("Active" | "OnHold")[] = [
	"Active",
	"OnHold",
];

export const CANONICAL_RECURRENCE_STATUS_ORDER: readonly ("true" | "false")[] = [
	"true",
	"false",
];

export function StatusRadioGroup<T extends string>({
	name,
	value,
	options,
	onChange,
	disabled = false,
	ariaLabel,
	testId,
	testIdPrefix,
}: StatusRadioGroupProps<T>) {
	return (
		<div
			className="area-radio-group"
			role="radiogroup"
			aria-label={ariaLabel}
			data-testid={testId}
		>
			{options.map((opt) => {
				const selected = value === opt.value;
				const isDisabled = disabled || opt.disabled === true;
				return (
					<label
						key={opt.value}
						className={`area-radio-option ${selected ? "area-radio-option-active" : ""} ${
							isDisabled ? "area-radio-option-disabled" : ""
						}`}
					>
						<input
							type="radio"
							name={name}
							value={opt.value}
							checked={selected}
							disabled={isDisabled}
							data-testid={testIdPrefix ? `${testIdPrefix}-${opt.value}` : undefined}
							onChange={() => onChange(opt.value)}
						/>
						<span>{opt.label}</span>
					</label>
				);
			})}
		</div>
	);
}
