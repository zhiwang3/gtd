import type { AlertLevel, Project, Task } from "@gtd/domain";
import { useT } from "../i18n.js";
import { UiBadge } from "./UiBadge.js";

export function taskHasDate(task: Task): boolean {
	return (
		task.scheduled !== null ||
		task.hardDeadline !== null ||
		(task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null)
	);
}

export function projectHasDate(project: Project): boolean {
	return project.hardDeadline !== null;
}

export interface AlertColorBarProps {
	readonly alertLevel: AlertLevel;
	readonly hasDate: boolean;
	readonly className?: string | undefined;
}

export function AlertColorBar({ alertLevel, hasDate, className }: AlertColorBarProps) {
	const t = useT();
	const isPopup = hasDate && alertLevel === "Critical";
	const isViewAlert = hasDate && !isPopup;
	const label = isPopup
		? t.alerts.popupAlertLabel
		: isViewAlert
			? t.alerts.viewAlertLabel
			: t.alertLevel.Silent;
	const variantClass = isPopup ? "alert-color-bar-popup" : "alert-color-bar-subtle";
	const fullClass = className ? `alert-color-bar ${variantClass} ${className}` : `alert-color-bar ${variantClass}`;
	const testId = isPopup
		? "alert-color-bar-popup"
		: isViewAlert
			? "alert-color-bar-view"
			: "alert-color-bar-none";
	const i18nKey = isPopup
		? "alerts.popupAlertLabel"
		: isViewAlert
			? "alerts.viewAlertLabel"
			: "alertLevel.Silent";

	return (
		<UiBadge
			category="alertBar"
			i18nKey={i18nKey}
			className={fullClass}
			title={hasDate ? label : undefined}
			ariaLabel={hasDate ? label : undefined}
			testId={testId}
		/>
	);
}
