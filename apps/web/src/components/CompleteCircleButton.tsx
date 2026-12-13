import { useT } from "../i18n.js";

export interface CompleteCircleButtonProps {
	readonly onComplete: () => Promise<void> | void;
	readonly disabled?: boolean | undefined;
	readonly completed?: boolean | undefined;
	readonly testId?: string | undefined;
	readonly ariaLabel?: string | undefined;
}

export function CompleteCircleButton({
	onComplete,
	disabled = false,
	completed = false,
	testId,
	ariaLabel,
}: CompleteCircleButtonProps) {
	const t = useT();
	const label = ariaLabel ?? t.sharedActions.complete;

	return (
		<button
			type="button"
			className={completed ? "check-circle check-circle-completed" : "check-circle"}
			disabled={disabled || completed}
			aria-label={label}
			title={label}
			data-testid={testId}
			data-i18n-key={import.meta.env.DEV ? "sharedActions.complete" : undefined}
			onClick={(e) => {
				e.stopPropagation();
				if (!completed) {
					void onComplete();
				}
			}}
		>
			✓
		</button>
	);
}
