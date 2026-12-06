import { useT } from "../i18n.js";

export interface PopupAlertDotToggleProps {
	readonly id?: string | undefined;
	readonly enabled: boolean;
	readonly disabled?: boolean | undefined;
	readonly onChange: (nextEnabled: boolean) => void;
	readonly inheritedHint?: string | undefined;
	readonly testId?: string | undefined;
}

export function PopupAlertDotToggle({
	id,
	enabled,
	disabled = false,
	onChange,
	inheritedHint,
	testId,
}: PopupAlertDotToggleProps) {
	const t = useT();
	const stateText = enabled ? t.alerts.popupEnabled : t.alerts.popupDisabled;

	return (
		<div className="popup-alert-field">
			<label htmlFor={id} className="field-label">
				{t.alerts.popupAlertLabel}
				{inheritedHint !== undefined && inheritedHint !== "" ? (
					<span className="muted-text"> ({inheritedHint})</span>
				) : null}
			</label>
			<div className="popup-alert-row">
				<button
					id={id}
					type="button"
					role="switch"
					aria-checked={enabled}
					disabled={disabled}
					data-testid={testId}
					className={`popup-alert-dot-btn ${enabled ? "popup-alert-dot-btn-active" : ""}`}
					onClick={() => onChange(!enabled)}
				>
					<span
						className={`popup-alert-dot ${enabled ? "popup-alert-dot-active" : ""}`}
						aria-hidden="true"
					/>
					<span className="popup-alert-dot-label">{stateText}</span>
				</button>
			</div>
		</div>
	);
}
