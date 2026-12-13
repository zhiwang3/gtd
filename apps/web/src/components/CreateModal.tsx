import { useState } from "react";
import type {
	AlertLevel,
	ClockContext,
	Project,
	RecurrenceRule,
	RecurrenceRuleId,
} from "@gtd/domain";
import type {
	CaptureTaskPayload,
	CreateProjectPayload,
	CreateRecurrencePayload,
	UpdateRecurrencePayload,
} from "../api.js";
import { useI18n } from "../i18n.js";
import {
	ProjectCreateForm,
	RecurrenceCreateForm,
	TaskCreateForm,
	type CaptureClarifiedTaskPayload,
} from "./CreateForms.js";

export type CreateModalMode = "quick" | "project" | "recurrence";

export interface CreateModalProps {
	readonly open: boolean;
	readonly initialMode?: CreateModalMode | undefined;
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly idPrefix?: string | undefined;
	readonly onClose: () => void;
	readonly onCaptureTask: (payload: CaptureTaskPayload) => Promise<void>;
	readonly onCaptureClarifiedTask?: ((payload: CaptureClarifiedTaskPayload) => Promise<void>) | undefined;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<RecurrenceRule | void>;
	readonly onUpdateRecurrence: (
		ruleId: RecurrenceRuleId,
		payload: UpdateRecurrencePayload,
	) => Promise<RecurrenceRule | void>;
}

export function CreateModal({
	open,
	initialMode = "quick",
	projects,
	clock,
	defaultAlertLevel = "Silent",
	lookaheadHorizonDays = 7,
	idPrefix = "modal-qc",
	onClose,
	onCaptureTask,
	onCaptureClarifiedTask,
	onCreateProject,
	onCreateRecurrence,
	onUpdateRecurrence,
}: CreateModalProps) {
	const { t } = useI18n();
	const [mode, setMode] = useState<CreateModalMode>(initialMode);

	if (!open) {
		return null;
	}

	return (
		<div className="modal-backdrop" role="presentation" onClick={onClose}>
			<div
				className="modal-card task-editor-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="create-modal-heading"
				data-testid="create-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<h2
						id="create-modal-heading"
						data-i18n-key={import.meta.env.DEV ? "createModal.heading" : undefined}
					>
						{t.createModal.heading}
					</h2>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						aria-label={t.createModal.closeAria}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.close" : undefined}
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				<div className="subtab-bar" role="tablist" aria-label={t.createModal.heading}>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "quick"}
						data-testid="new-task-mode-quick"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeQuick" : undefined}
						className={`subtab ${mode === "quick" ? "subtab-active" : ""}`}
						onClick={() => setMode("quick")}
					>
						{t.inbox.modeQuick}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "project"}
						data-testid="new-task-mode-project"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeProject" : undefined}
						className={`subtab ${mode === "project" ? "subtab-active" : ""}`}
						onClick={() => setMode("project")}
					>
						{t.inbox.modeProject}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "recurrence"}
						data-testid="new-task-mode-recurrence"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeRecurrence" : undefined}
						className={`subtab ${mode === "recurrence" ? "subtab-active" : ""}`}
						onClick={() => setMode("recurrence")}
					>
						{t.inbox.modeRecurrence}
					</button>
				</div>

				{mode === "quick" ? (
					<TaskCreateForm
						projects={projects}
						clock={clock}
						defaultAlertLevel={defaultAlertLevel}
						lookaheadHorizonDays={lookaheadHorizonDays}
						idPrefix={idPrefix}
						alwaysExpanded={true}
						onCaptureTask={onCaptureTask}
						onCaptureClarifiedTask={onCaptureClarifiedTask}
						onCreated={onClose}
					/>
				) : null}

				{mode === "project" ? (
					<ProjectCreateForm
						clock={clock}
						defaultAlertLevel={defaultAlertLevel}
						alwaysExpanded={true}
						onCreateProject={onCreateProject}
						onCreated={onClose}
					/>
				) : null}

				{mode === "recurrence" ? (
					<RecurrenceCreateForm
						projects={projects}
						clock={clock}
						defaultAlertLevel={defaultAlertLevel}
						onCreateRecurrence={onCreateRecurrence}
						onUpdateRecurrence={onUpdateRecurrence}
						onCreated={onClose}
					/>
				) : null}
			</div>
		</div>
	);
}
