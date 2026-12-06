import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
	isOpenLifecycleStatus,
	type AlertLevel,
	type AnchoredDeadline,
	type AreaId,
	type ClockContext,
	type Project,
	type ProjectChildDisposition,
	type ProjectId,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type RecurrenceRule,
	type Task,
} from "@gtd/domain";
import type {
	SoftDeleteProjectPayload,
	TransitionProjectPayload,
	UpdateProjectPayload,
} from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ } from "../areas.js";
import { useI18n } from "../i18n.js";
import {
	deadlineToDraft,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	type DeadlineDraft,
} from "../validation.js";
import { AlertColorBar, projectHasDate } from "./AlertColorBar.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PopupAlertDotToggle } from "./PopupAlertDotToggle.js";
import type { MutationOptions } from "./TaskEditor.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

const ALLOWED_PROJECT_TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
	Active: ["OnHold", "Completed", "Dropped"],
	OnHold: ["Active", "Completed", "Dropped"],
	Completed: ["Active"],
	Dropped: ["Active"],
};

const PROJECT_STATUS_ORDER: readonly ProjectStatus[] = [
	"Active",
	"OnHold",
	"Completed",
	"Dropped",
];

function getAllowedProjectStatusOptions(status: ProjectStatus): readonly ProjectStatus[] {
	const allowed = ALLOWED_PROJECT_TRANSITIONS[status];
	return [status, ...PROJECT_STATUS_ORDER.filter((s) => s !== status && allowed.includes(s))];
}

function deadlinesEqual(a: AnchoredDeadline | null, b: AnchoredDeadline | null): boolean {
	if (a === null && b === null) return true;
	if (a === null || b === null) return false;
	if (a.kind !== b.kind) return false;
	if (a.kind === "date" && b.kind === "date") {
		return a.date === b.date && a.tz === b.tz;
	}
	if (a.kind === "instant" && b.kind === "instant") {
		return a.utc === b.utc && a.originTz === b.originTz;
	}
	return false;
}

export interface ProjectEditorProps {
	readonly project: Project | null;
	readonly tasks: readonly Task[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly onClose: () => void;
	readonly onUpdateProject: (
		projectId: ProjectId,
		payload: UpdateProjectPayload,
		options?: MutationOptions,
	) => Promise<Project | undefined>;
	readonly onTransitionProject: (
		projectId: ProjectId,
		payload: TransitionProjectPayload,
		options?: MutationOptions,
	) => Promise<Project | undefined>;
	readonly onSoftDeleteProject: (
		projectId: ProjectId,
		payload?: SoftDeleteProjectPayload,
	) => Promise<void>;
	readonly onRefresh?: (() => Promise<void>) | undefined;
}

export function ProjectEditor({
	project,
	tasks,
	recurrenceRules,
	clock,
	onClose,
	onUpdateProject,
	onTransitionProject,
	onSoftDeleteProject,
	onRefresh,
}: ProjectEditorProps) {
	const { lang, t } = useI18n();

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [areaId, setAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [selectedStatus, setSelectedStatus] = useState<ProjectStatus>("Active");
	const [popupAlert, setPopupAlert] = useState(false);
	const [deadline, setDeadline] = useState<DeadlineDraft>(() =>
		deadlineToDraft(null, DEFAULT_BEIJING_TZ),
	);
	const [warningLeadDays, setWarningLeadDays] = useState("");

	const [childDisp, setChildDisp] = useState<ProjectChildDisposition>("complete_remaining");
	const [recDisp, setRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");

	const [confirmDelete, setConfirmDelete] = useState(false);
	const [delChildDisp, setDelChildDisp] = useState<ProjectChildDisposition>("drop_remaining");
	const [delRecDisp, setDelRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");

	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedMessage, setSavedMessage] = useState<string | null>(null);

	const projectId = project?.id ?? null;
	const projectVersion = project?.version ?? 0;
	const projectStatus = project?.status ?? null;
	const prevProjectIdRef = useRef<ProjectId | null>(null);

	useEffect(() => {
		if (project === null) {
			prevProjectIdRef.current = null;
			return;
		}
		setTitle(project.title);
		setNotes(project.notes);
		setAreaId(project.areaId ?? DEFAULT_AREA_ID);
		setSelectedStatus(project.status);
		setPopupAlert(project.alertLevel === "Critical");
		setDeadline(deadlineToDraft(project.hardDeadline, DEFAULT_BEIJING_TZ));
		setWarningLeadDays(project.warningLeadDays !== null ? String(project.warningLeadDays) : "");
		setChildDisp("complete_remaining");
		setRecDisp("end_series");
		setConfirmDelete(false);
		setDelChildDisp("drop_remaining");
		setDelRecDisp("end_series");
		setError(null);
		if (prevProjectIdRef.current !== projectId) {
			setSavedMessage(null);
			prevProjectIdRef.current = projectId;
		}
	}, [projectId, projectVersion, projectStatus]);

	const openChildrenCount = useMemo(() => {
		if (project === null) return 0;
		return tasks.filter(
			(tItem) =>
				tItem.projectId === project.id &&
				tItem.deletedAt === null &&
				tItem.conflictOf === null &&
				isOpenLifecycleStatus(tItem.lifecycle.status),
		).length;
	}, [project, tasks]);

	const activeRulesCount = useMemo(() => {
		if (project === null) return 0;
		return recurrenceRules.filter(
			(r) =>
				r.projectId === project.id &&
				r.deletedAt === null &&
				r.conflictOf === null &&
				r.active,
		).length;
	}, [project, recurrenceRules]);

	if (project === null) {
		return null;
	}

	const isTerminalClosed = project.status === "Completed" || project.status === "Dropped";
	const isReopeningToActive = isTerminalClosed && selectedStatus === "Active";
	const isFormReadOnly = project.deletedAt !== null || (isTerminalClosed && !isReopeningToActive);
	const isStatusSelectDisabled = project.deletedAt !== null || busy;
	const allowedStatusOptions = getAllowedProjectStatusOptions(project.status);
	const showWarningLeadField = deadline.kind !== "none";
	const showClosureDispositions =
		(selectedStatus === "Completed" || selectedStatus === "Dropped") &&
		selectedStatus !== project.status &&
		(openChildrenCount > 0 || activeRulesCount > 0);
	const needsDeleteDisposition =
		!isTerminalClosed && project.deletedAt === null && (openChildrenCount > 0 || activeRulesCount > 0);

	async function handleSave(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (project === null || isFormReadOnly) return;

		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.projectEditor.titleRequired);
			return;
		}
		const dlRes = parseDeadlineDraft(deadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setError(dlRes.error);
			return;
		}

		let parsedLead: number | null = null;
		if (deadline.kind !== "none") {
			const leadRes = parseOptionalPositiveIntField(
				warningLeadDays,
				0,
				t.projectEditor.warningLeadLabel,
				{
					mustBeInt: t.settings.errors.mustBeInt,
					minValue: t.settings.errors.minValue,
				},
			);
			if (!leadRes.ok) {
				setError(leadRes.error);
				return;
			}
			parsedLead = leadRes.value;
		}

		const nextAlertLevel: AlertLevel =
			deadline.kind !== "none" ? (popupAlert ? "Critical" : "Nudge") : "Silent";
		const statusChanged = selectedStatus !== project.status;
		const titleChanged = trimmedTitle !== project.title;
		const notesChanged = notes !== project.notes;
		const areaChanged = areaId !== (project.areaId ?? DEFAULT_AREA_ID);
		const alertChanged = nextAlertLevel !== project.alertLevel;
		const deadlineChanged = !deadlinesEqual(dlRes.value, project.hardDeadline);
		const leadChanged = parsedLead !== project.warningLeadDays;
		const hasFieldChanges =
			titleChanged || notesChanged || areaChanged || alertChanged || deadlineChanged || leadChanged;

		setError(null);
		setSavedMessage(null);
		setBusy(true);
		let didMutate = false;
		try {
			let currentProject: Project = project;

			if (statusChanged) {
				const isClosing = selectedStatus === "Completed" || selectedStatus === "Dropped";
				const transitioned = await onTransitionProject(
					project.id,
					{
						targetStatus: selectedStatus,
						expectedVersion: currentProject.version,
						...(isClosing && openChildrenCount > 0 ? { childDisposition: childDisp } : {}),
						...(isClosing && activeRulesCount > 0 ? { recurrenceDisposition: recDisp } : {}),
					},
					hasFieldChanges ? { skipRefresh: true } : undefined,
				);
				didMutate = true;
				if (transitioned !== undefined) {
					currentProject = transitioned;
				}
			}

			if (!statusChanged || hasFieldChanges) {
				await onUpdateProject(project.id, {
					expectedVersion: currentProject.version,
					title: trimmedTitle,
					notes,
					areaId,
					alertLevel: nextAlertLevel,
					hardDeadline: dlRes.value,
					warningLeadDays: parsedLead,
				});
				didMutate = true;
			}

			setSavedMessage(t.projectEditor.savedNotice);
		} catch (err) {
			if (didMutate && onRefresh !== undefined) {
				try {
					await onRefresh();
				} catch {
					// Preserve primary mutation error message below.
				}
			}
			setError(err instanceof Error ? err.message : "Failed to update project.");
		} finally {
			setBusy(false);
		}
	}

	async function handleDeleteProject(): Promise<void> {
		if (project === null) return;
		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			await onSoftDeleteProject(project.id, {
				expectedVersion: project.version,
				...(!isTerminalClosed && openChildrenCount > 0 ? { childDisposition: delChildDisp } : {}),
				...(!isTerminalClosed && activeRulesCount > 0 ? { recurrenceDisposition: delRecDisp } : {}),
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to delete project.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="modal-backdrop" role="presentation" onClick={onClose}>
			<div
				className="modal-card task-editor-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="project-editor-heading"
				data-testid="project-editor-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<div>
						<div className="task-title-line">
							<h2
								id="project-editor-heading"
								data-i18n-key={import.meta.env.DEV ? "projectEditor.heading" : undefined}
							>
								{t.projectEditor.heading}
							</h2>
							<UiBadge
								category="entityType"
								i18nKey="projectEditor.entityBadge"
								className="badge badge-neutral"
								testId="project-editor-entity-badge"
							>
								{t.projectEditor.entityBadge}
							</UiBadge>
						</div>
						<div className="task-meta-line mono">
							<span>
								{t.common.idPrefix} {project.id}
							</span>
							<span>
								{t.projectEditor.versionLabel} {t.common.versionPrefix}
								{project.version}
							</span>
						</div>
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						aria-label={t.projectEditor.closeAria}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.close" : undefined}
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				<div className="task-summary-box">
					<div className="task-title-line">
						<AlertColorBar alertLevel={project.alertLevel} hasDate={projectHasDate(project)} />
						<UiBadge
							category="status"
							className={`badge badge-proj-${project.status.toLowerCase()}`}
						>
							{t.projectEditor.statusLabel}: {t.projectStatus[project.status]}
						</UiBadge>
						{projectHasDate(project) ? (
							<UiBadge
								category="warning"
								i18nKey={
									project.alertLevel === "Critical" ? "alerts.popupAlertLabel" : "alerts.viewAlertLabel"
								}
								className={`badge ${
									project.alertLevel === "Critical" ? "badge-alert-critical" : "badge-alert-nudge"
								}`}
							>
								{project.alertLevel === "Critical"
									? t.alerts.popupAlertLabel
									: t.alerts.viewAlertLabel}
							</UiBadge>
						) : null}
					</div>
				</div>

				{isFormReadOnly ? (
					<UiHint
						id="projectEditor.readonlyNotice"
						i18nKey="projectEditor.readonlyNotice"
						as="div"
						className="readonly-banner"
						testId="project-editor-readonly-notice"
					>
						{t.projectEditor.readonlyNotice}
					</UiHint>
				) : null}

				{error !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{error}
					</div>
				) : null}
				{savedMessage !== null ? (
					<div className="alert-inline alert-success" role="status">
						{savedMessage}
					</div>
				) : null}

				<form
					onSubmit={(e) => void handleSave(e)}
					className="detail-grid"
					data-testid="project-editor-form"
				>
					<div className="span-2">
						<label
							htmlFor="pe-title"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "projectEditor.titleLabel" : undefined}
						>
							{t.projectEditor.titleLabel}
						</label>
						<input
							id="pe-title"
							type="text"
							disabled={isFormReadOnly || busy}
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<label
							htmlFor="pe-notes"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "projectEditor.notesLabel" : undefined}
						>
							{t.projectEditor.notesLabel}
						</label>
						<textarea
							id="pe-notes"
							rows={2}
							disabled={isFormReadOnly || busy}
							value={notes}
							onChange={(e) => setNotes(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<label
							htmlFor="pe-status"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "projectEditor.statusFieldLabel" : undefined}
						>
							{t.projectEditor.statusFieldLabel}
						</label>
						<select
							id="pe-status"
							data-testid="project-editor-status"
							disabled={isStatusSelectDisabled}
							value={selectedStatus}
							onChange={(e) => {
								const next = e.target.value as ProjectStatus;
								setSelectedStatus(next);
								if (next === "Completed") {
									setChildDisp("complete_remaining");
									setRecDisp("end_series");
								} else if (next === "Dropped") {
									setChildDisp("drop_remaining");
									setRecDisp("end_series");
								}
							}}
						>
							{allowedStatusOptions.map((st) => (
								<option key={st} value={st}>
									{t.projectStatus[st]}
								</option>
							))}
						</select>
					</div>

					<div className="span-2">
						<span className="field-label">{t.projectEditor.areaLabel}</span>
						<AreaRadioGroup
							name="pe-area"
							value={areaId}
							disabled={isFormReadOnly || busy}
							ariaLabel={t.projectEditor.areaLabel}
							testIdPrefix="pe-area"
							onChange={(next) => {
								if (next !== "") setAreaId(next);
							}}
						/>
					</div>

					<div className="span-2">
						<DeadlineEditor
							idPrefix="pe-dl"
							value={deadline}
							referenceDate={clock.localDate}
							disabled={isFormReadOnly || busy}
							onChange={setDeadline}
						/>
					</div>

					{showWarningLeadField ? (
						<>
							<div>
								<label htmlFor="pe-lead" className="field-label">
									{t.projectEditor.warningLeadLabel}
								</label>
								<input
									id="pe-lead"
									data-testid="project-editor-lead"
									type="number"
									min={0}
									disabled={isFormReadOnly || busy}
									value={warningLeadDays}
									onChange={(e) => setWarningLeadDays(e.target.value)}
								/>
							</div>
							<div>
								<PopupAlertDotToggle
									id="pe-alert"
									testId="project-editor-alert"
									enabled={popupAlert}
									disabled={isFormReadOnly || busy}
									onChange={setPopupAlert}
								/>
							</div>
						</>
					) : null}

					{showClosureDispositions ? (
						<div className="span-2 batch-box" data-testid="project-editor-closure-prompt">
							<strong>
								{t.projectEditor.closingPrompt(
									project.title,
									t.projectStatus[selectedStatus],
								)}
							</strong>
							<div className="detail-grid">
								{openChildrenCount > 0 ? (
									<div>
										<label htmlFor="pe-child-disp" className="field-label">
											{t.projectEditor.childDisposition}
										</label>
										<select
											id="pe-child-disp"
											disabled={busy}
											value={childDisp}
											onChange={(e) => setChildDisp(e.target.value as ProjectChildDisposition)}
										>
											<option value="complete_remaining">{t.childDisposition.complete_remaining}</option>
											<option value="drop_remaining">{t.childDisposition.drop_remaining}</option>
											<option value="detach">{t.childDisposition.detach}</option>
										</select>
									</div>
								) : null}
								{activeRulesCount > 0 ? (
									<div>
										<label htmlFor="pe-rec-disp" className="field-label">
											{t.projectEditor.recurrenceDisposition}
										</label>
										<select
											id="pe-rec-disp"
											disabled={busy}
											value={recDisp}
											onChange={(e) => setRecDisp(e.target.value as ProjectRecurrenceDisposition)}
										>
											<option value="end_series">{t.recurrenceDisposition.end_series}</option>
											<option value="detach">{t.recurrenceDisposition.detach}</option>
										</select>
									</div>
								) : null}
							</div>
						</div>
					) : null}

					<div className="span-2 btn-row-end">
						<button
							type="submit"
							className="btn btn-primary"
							disabled={isFormReadOnly || busy}
							data-testid="project-editor-save"
							data-i18n-key={import.meta.env.DEV ? "sharedActions.save" : undefined}
						>
							{busy ? t.projectEditor.saving : t.projectEditor.saveChanges}
						</button>
					</div>
				</form>

				{project.deletedAt === null ? (
					<div className="stack-md divider-top" data-testid="project-editor-delete-zone">
						{!confirmDelete ? (
							<div className="btn-row">
								<button
									type="button"
									className="btn btn-ghost btn-sm text-danger"
									disabled={busy}
									data-testid="project-editor-delete"
									data-i18n-key={import.meta.env.DEV ? "sharedActions.delete" : undefined}
									onClick={() => {
										setDelChildDisp("drop_remaining");
										setDelRecDisp("end_series");
										setConfirmDelete(true);
									}}
								>
									{t.projectEditor.deleteProject}
								</button>
							</div>
						) : (
							<div className="batch-box" data-testid="project-editor-delete-prompt">
								<strong className="text-danger">{t.projectEditor.confirmDeletePrompt}</strong>
								{needsDeleteDisposition ? (
									<div className="detail-grid">
										{openChildrenCount > 0 ? (
											<div>
												<label htmlFor="pe-del-child-disp" className="field-label">
													{t.projectEditor.childDisposition}
												</label>
												<select
													id="pe-del-child-disp"
													value={delChildDisp}
													onChange={(e) => setDelChildDisp(e.target.value as ProjectChildDisposition)}
												>
													<option value="complete_remaining">{t.childDisposition.complete_remaining}</option>
													<option value="drop_remaining">{t.childDisposition.drop_remaining}</option>
													<option value="detach">{t.childDisposition.detach}</option>
												</select>
											</div>
										) : null}
										{activeRulesCount > 0 ? (
											<div>
												<label htmlFor="pe-del-rec-disp" className="field-label">
													{t.projectEditor.recurrenceDisposition}
												</label>
												<select
													id="pe-del-rec-disp"
													value={delRecDisp}
													onChange={(e) => setDelRecDisp(e.target.value as ProjectRecurrenceDisposition)}
												>
													<option value="end_series">{t.recurrenceDisposition.end_series}</option>
													<option value="detach">{t.recurrenceDisposition.detach}</option>
												</select>
											</div>
										) : null}
									</div>
								) : null}
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-ghost btn-sm text-danger"
										disabled={busy}
										data-testid="project-editor-confirm-delete"
										data-i18n-key={import.meta.env.DEV ? "sharedActions.confirmDelete" : undefined}
										onClick={() => void handleDeleteProject()}
									>
										{t.projectEditor.confirmDelete}
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										disabled={busy}
										data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
										onClick={() => setConfirmDelete(false)}
									>
										{t.common.cancel}
									</button>
								</div>
							</div>
						)}
					</div>
				) : null}
			</div>
		</div>
	);
}
