import { useT } from "../i18n.js";
import { UiHint } from "./UiHint.js";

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
			<label
				htmlFor={id}
				className="field-label"
				data-i18n-key={import.meta.env.DEV ? "alerts.popupAlertLabel" : undefined}
			>
				{t.alerts.popupAlertLabel}
				{inheritedHint !== undefined && inheritedHint !== "" ? (
					<UiHint id="popupAlert.inheritedHint" as="span" className="muted-text">
						{" "}
						({inheritedHint})
					</UiHint>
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
