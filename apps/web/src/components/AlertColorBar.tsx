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
	if (!hasDate) {
		return null;
	}
	const isPopup = alertLevel === "Critical";
	const label = isPopup ? t.alerts.popupAlertLabel : t.alerts.viewAlertLabel;
	const variantClass = isPopup ? "alert-color-bar-popup" : "alert-color-bar-view";
	const fullClass = className ? `alert-color-bar ${variantClass} ${className}` : `alert-color-bar ${variantClass}`;

	return (
		<UiBadge
			category="alertBar"
			i18nKey={isPopup ? "alerts.popupAlertLabel" : "alerts.viewAlertLabel"}
			className={fullClass}
			title={label}
			ariaLabel={label}
			testId={isPopup ? "alert-color-bar-popup" : "alert-color-bar-view"}
		/>
	);
}
