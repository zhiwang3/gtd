import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	isOpenLifecycleStatus,
	isTerminalLifecycleStatus,
	type AlertLevel,
	type AnchoredDeadline,
	type AreaId,
	type ClockContext,
	type IsoUtc,
	type PlainDate,
	type Project,
	type ProjectId,
	type SeriesEndAction,
	type Task,
	type TaskId,
	type TaskStatus,
} from "@gtd/domain";
import { TaskConflictError, type TransitionTaskPayload, type TriageTaskPayload } from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ, DEFAULT_WAITING_ON } from "../areas.js";
import { formatDateTime, useI18n } from "../i18n.js";
import {
	deadlineToDraft,
	isRecurringSeriesEndingCheckNeeded,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	type DeadlineDraft,
} from "../validation.js";
import { AlertColorBar, taskHasDate } from "./AlertColorBar.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PopupAlertDotToggle } from "./PopupAlertDotToggle.js";
import { CANONICAL_TASK_STATUS_ORDER, StatusRadioGroup } from "./StatusRadioGroup.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

const ALLOWED_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
	Inbox: ["Active", "Waiting", "Someday", "Dropped"],
	Active: ["InProgress", "Waiting", "Someday", "Done", "Skipped", "Dropped"],
	InProgress: ["Active", "Waiting", "Done", "Skipped", "Dropped"],
	Waiting: ["Active", "InProgress", "Done", "Skipped", "Dropped"],
	Someday: ["Active", "Dropped"],
	Done: ["Active"],
	Skipped: ["Active"],
	Dropped: ["Active"],
};

function toDisplayStatus(status: TaskStatus): TaskStatus {
	if (status === "InProgress") return "Active";
	if (status === "Skipped") return "Dropped";
	return status;
}

function getAllowedTaskStatusSet(status: TaskStatus): ReadonlySet<TaskStatus> {
	const current = toDisplayStatus(status);
	const allowedSet = new Set<TaskStatus>([current]);
	for (const target of ALLOWED_TRANSITIONS[status]) {
		if (CANONICAL_TASK_STATUS_ORDER.includes(target)) {
			allowedSet.add(target);
		}
	}
	return allowedSet;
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

export interface MutationOptions {
	readonly skipRefresh?: boolean;
}

export interface TaskEditorProps {
	readonly task: Task | null;
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly onClose: () => void;
	readonly onUpdateTask: (
		taskId: TaskId,
		payload: TriageTaskPayload,
		options?: MutationOptions,
	) => Promise<Task | undefined>;
	readonly onTransitionTask: (
		taskId: TaskId,
		payload: TransitionTaskPayload,
		options?: MutationOptions,
	) => Promise<Task | undefined>;
	readonly onSoftDeleteTask: (
		taskId: TaskId,
		payload: { readonly expectedVersion?: number; readonly seriesAction?: SeriesEndAction },
	) => Promise<void>;
	readonly onRefresh?: (() => Promise<void>) | undefined;
}

export function TaskEditor(props: TaskEditorProps) {
	if (props.task === null) {
		return null;
	}
	return (
		<TaskEditorContent
			key={`${props.task.id}:${props.task.version}:${props.task.lifecycle.status}`}
			{...props}
			task={props.task}
		/>
	);
}

function TaskEditorContent({
	task,
	tasks,
	projects,
	clock,
	onClose,
	onUpdateTask,
	onTransitionTask,
	onSoftDeleteTask,
	onRefresh,
}: Omit<TaskEditorProps, "task"> & { readonly task: Task }) {
	const { lang, t } = useI18n();

	const hasOpenRecurringSuccessor = useMemo(() => {
		if (task.recurrenceRuleId === null) {
			return false;
		}
		return tasks.some(
			(other) =>
				other.id !== task.id &&
				other.recurrenceRuleId === task.recurrenceRuleId &&
				other.deletedAt === null &&
				other.conflictOf === null &&
				isOpenLifecycleStatus(other.lifecycle.status),
		);
	}, [task, tasks]);

	const [title, setTitle] = useState(task.title);
	const [notes, setNotes] = useState(task.notes);
	const [projectId, setProjectId] = useState(task.projectId ?? "");
	const [selectedStatus, setSelectedStatus] = useState<TaskStatus>(() =>
		toDisplayStatus(task.lifecycle.status),
	);
	const [areaId, setAreaId] = useState<AreaId>(task.areaId ?? DEFAULT_AREA_ID);
	const [popupAlert, setPopupAlert] = useState(task.alertLevel === "Critical");
	const [scheduled, setScheduled] = useState<PlainDate | "">(task.scheduled ?? "");
	const [warningLeadDays, setWarningLeadDays] = useState(
		task.warningLeadDays !== null ? String(task.warningLeadDays) : "",
	);
	const [deadline, setDeadline] = useState<DeadlineDraft>(() =>
		deadlineToDraft(task.hardDeadline, DEFAULT_BEIJING_TZ),
	);
	const [followUpAt, setFollowUpAt] = useState<IsoUtc | "">(
		task.lifecycle.status === "Waiting" ? (task.lifecycle.followUpAt ?? "") : "",
	);

	const [seriesAction, setSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [supersedeSuccessor, setSupersedeSuccessor] = useState(hasOpenRecurringSuccessor);

	// Delete confirmation
	const [confirmDelete, setConfirmDelete] = useState(false);

	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const openProjects = useMemo(
		() =>
			projects.filter(
				(p) =>
					p.deletedAt === null &&
					p.conflictOf === null &&
					(p.status === "Active" || p.status === "OnHold"),
			),
		[projects],
	);

	const currentProject =
		projectId !== "" ? (projects.find((p) => p.id === projectId) ?? null) : null;
	const availability = computeAvailability(task, currentProject, [], clock.localDate);
	const isConflictCopy = task.conflictOf !== null;
	const isTerminal = isTerminalLifecycleStatus(task.lifecycle.status);
	const allowedStatusSet = getAllowedTaskStatusSet(task.lifecycle.status);
	const isReopeningToActive = isTerminal && selectedStatus === "Active";
	const isFormReadOnly = task.deletedAt !== null || (isTerminal && !isReopeningToActive);
	const isStatusSelectDisabled = task.deletedAt !== null || busy;
	const isProjectBound = projectId !== "";
	const displayedAreaId: AreaId = isProjectBound
		? (currentProject?.areaId ?? DEFAULT_AREA_ID)
		: areaId;
	const needsSeriesAction = isRecurringSeriesEndingCheckNeeded(task);
	const showSchedulingFields = selectedStatus === "Active" || selectedStatus === "Someday";
	const showWarningLeadField = showSchedulingFields && deadline.kind !== "none";
	const showWaitingFollowUpField = selectedStatus === "Waiting";
	const editorHasDate =
		(showSchedulingFields && (scheduled !== "" || deadline.kind !== "none")) ||
		(showWaitingFollowUpField && followUpAt !== "");
	const showPopupAlertToggle =
		editorHasDate ||
		(isProjectBound && taskHasDate(task) && (showSchedulingFields || showWaitingFollowUpField));
	const displayedPopupAlert = popupAlert;
	const nextAlertLevel: AlertLevel =
		selectedStatus === "Done" || selectedStatus === "Dropped"
			? task.alertLevel
			: selectedStatus === "Inbox"
				? taskHasDate(task)
					? task.alertLevel
					: "Silent"
				: editorHasDate
					? popupAlert
						? "Critical"
						: "Nudge"
					: "Silent";

	async function handleSave(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (task === null || isFormReadOnly) return;

		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.taskEditor.titleRequired);
			return;
		}

		let parsedDeadline: AnchoredDeadline | null = task.hardDeadline;
		let parsedLead: number | null = task.warningLeadDays;
		if (showSchedulingFields) {
			const dlRes = parseDeadlineDraft(deadline, {
				dateRequired: t.deadline.dateRequiredError,
				instantRequired: t.deadline.instantRequiredError,
			});
			if (!dlRes.ok) {
				setError(dlRes.error);
				return;
			}
			parsedDeadline = dlRes.value;

			if (deadline.kind !== "none") {
				const leadRes = parseOptionalPositiveIntField(
					warningLeadDays,
					0,
					t.taskEditor.warningLeadLabel,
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
			} else {
				parsedLead = null;
			}
		}

		const nextScheduled = scheduled === "" ? null : scheduled;
		const nextFollowUpAt = followUpAt === "" ? null : followUpAt;
		const nextProjectId = projectId !== "" ? (projectId as ProjectId) : null;

		const statusChanged =
			task.lifecycle.status === "Skipped"
				? selectedStatus !== "Dropped"
				: selectedStatus !== task.lifecycle.status;
		const titleChanged = trimmedTitle !== task.title;
		const notesChanged = notes !== task.notes;
		const projectChanged = nextProjectId !== task.projectId;
		const areaChanged = !isProjectBound && areaId !== (task.areaId ?? DEFAULT_AREA_ID);
		const alertChanged = nextAlertLevel !== task.alertLevel;
		const scheduledChanged = showSchedulingFields && nextScheduled !== task.scheduled;
		const deadlineChanged = showSchedulingFields && !deadlinesEqual(parsedDeadline, task.hardDeadline);
		const leadChanged = showSchedulingFields && parsedLead !== task.warningLeadDays;
		const followUpChanged =
			!statusChanged &&
			selectedStatus === "Waiting" &&
			nextFollowUpAt !== (task.lifecycle.status === "Waiting" ? task.lifecycle.followUpAt : null);

		const hasFieldChanges =
			titleChanged ||
			notesChanged ||
			projectChanged ||
			areaChanged ||
			alertChanged ||
			scheduledChanged ||
			deadlineChanged ||
			leadChanged ||
			followUpChanged;

		setError(null);
		setBusy(true);
		let didMutate = false;
		try {
			let currentTask: Task = task;

			if (statusChanged) {
				const allowedDirect = ALLOWED_TRANSITIONS[task.lifecycle.status].includes(selectedStatus);
				const steps: readonly TaskStatus[] = allowedDirect
					? [selectedStatus]
					: ["Active", selectedStatus];

				for (let i = 0; i < steps.length; i += 1) {
					const stepTarget = steps[i]!;
					const hasMoreWork = i < steps.length - 1 || hasFieldChanges;
					const transitionPayload: TransitionTaskPayload = {
						targetStatus: stepTarget,
						expectedVersion: currentTask.version,
						...(stepTarget === "Waiting"
							? {
									waitingOn: DEFAULT_WAITING_ON,
									followUpAt: nextFollowUpAt,
								}
							: {}),
						...(stepTarget === "Dropped"
							? {
									dropReason: "cancelled",
									...(needsSeriesAction ? { seriesAction } : {}),
								}
							: {}),
						...(isTerminal &&
						stepTarget === "Active" &&
						task.recurrenceRuleId !== null &&
						supersedeSuccessor
							? { supersedeOpenSuccessor: true }
							: {}),
					};
					const transitioned = await onTransitionTask(
						task.id,
						transitionPayload,
						hasMoreWork ? { skipRefresh: true } : undefined,
					);
					didMutate = true;
					if (transitioned !== undefined) {
						currentTask = transitioned;
					}
				}
			}

			if (!statusChanged || hasFieldChanges) {
				const updatePayload: TriageTaskPayload = {
					expectedVersion: currentTask.version,
					title: trimmedTitle,
					notes,
					...(projectChanged ? { projectId: nextProjectId } : {}),
					...(!isProjectBound ? { areaId } : {}),
					alertLevel: nextAlertLevel,
					...(showSchedulingFields
						? {
								scheduled: nextScheduled,
								hardDeadline: parsedDeadline,
								warningLeadDays: parsedLead,
							}
						: {}),
					...(!statusChanged && selectedStatus === "Waiting"
						? {
								followUpAt: nextFollowUpAt,
							}
						: {}),
				};
				await onUpdateTask(task.id, updatePayload);
				didMutate = true;
			}

			onClose();
		} catch (err) {
			if (err instanceof TaskConflictError) {
				onClose();
				return;
			}
			if (didMutate && onRefresh !== undefined) {
				try {
					await onRefresh();
				} catch {
					// Preserve primary mutation error message below.
				}
			}
			setError(err instanceof Error ? err.message : "Failed to update task.");
		} finally {
			setBusy(false);
		}
	}

	async function handleDelete(): Promise<void> {
		if (task === null) return;
		setError(null);
		setBusy(true);
		try {
			await onSoftDeleteTask(task.id, {
				expectedVersion: task.version,
				...(needsSeriesAction ? { seriesAction: "end_series" as const } : {}),
			});
			onClose();
		} catch (err) {
			if (err instanceof TaskConflictError) {
				onClose();
				return;
			}
			setError(err instanceof Error ? err.message : "Failed to delete task.");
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
				aria-labelledby="task-editor-heading"
				data-testid="task-editor-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<div className="task-title-line">
						<h2
							id="task-editor-heading"
							data-i18n-key={import.meta.env.DEV ? "taskEditor.heading" : undefined}
						>
							{t.taskEditor.heading}
						</h2>
						<UiBadge
							category="entityType"
							i18nKey="taskEditor.entityBadge"
							className="badge badge-neutral"
							testId="task-editor-entity-badge"
						>
							{t.taskEditor.entityBadge}
						</UiBadge>
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						aria-label={t.taskEditor.closeAria}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.close" : undefined}
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				{/* Read-only metadata summary */}
				<div className="task-summary-box">
					<div className="task-title-line">
						<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
						<UiBadge category="status" className="badge badge-neutral">
							{t.taskEditor.statusLabel}: {t.taskStatus[task.lifecycle.status]}
						</UiBadge>
						{availability !== null && availability !== "Ready" ? (
							<UiBadge
								category="status"
								className={`badge badge-avail-${availability.toLowerCase()}`}
							>
								{t.taskEditor.availabilityLabel}: {t.availability[availability]}
							</UiBadge>
						) : null}
						{taskHasDate(task) ? (
							<UiBadge
								category="warning"
								i18nKey={
									task.alertLevel === "Critical" ? "alerts.popupAlertLabel" : "alerts.viewAlertLabel"
								}
								className={`badge ${
									task.alertLevel === "Critical" ? "badge-alert-critical" : "badge-alert-nudge"
								}`}
							>
								{task.alertLevel === "Critical"
									? t.alerts.popupAlertLabel
									: t.alerts.viewAlertLabel}
							</UiBadge>
						) : null}
						{currentProject !== null ? (
							<UiBadge category="project" className="badge badge-neutral">
								{currentProject.title}
							</UiBadge>
						) : null}
						{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
							<UiBadge category="recurring" className="badge badge-info mono">
								{t.taskEditor.recurrenceLabel} #{task.occurrenceIndex}
							</UiBadge>
						) : null}
					</div>

					{task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null ? (
						<div className="task-meta-line">
							<span>
								{t.taskEditor.followUpAtLabel}:{" "}
								{formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
							</span>
						</div>
					) : null}

					{task.lifecycle.status === "Dropped" && task.lifecycle.dropReason !== "cancelled" ? (
						<div className="task-meta-line">
							<span>
								{t.taskEditor.dropReasonLabel}: {t.dropReason[task.lifecycle.dropReason]}
							</span>
						</div>
					) : null}
				</div>

				{isConflictCopy ? (
					<UiHint
						id="taskEditor.conflictNotice"
						i18nKey="taskEditor.conflictNotice"
						as="div"
						className="alert-inline alert-warn"
					>
						{t.taskEditor.conflictNotice}
					</UiHint>
				) : null}

				{!isConflictCopy && isFormReadOnly ? (
					<UiHint
						id="taskEditor.readonlyNotice"
						i18nKey="taskEditor.readonlyNotice"
						as="div"
						className="readonly-banner"
						testId="task-editor-readonly-notice"
					>
						{t.taskEditor.readonlyNotice}
					</UiHint>
				) : null}

				{error !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{error}
					</div>
				) : null}

				{!isConflictCopy ? (
					<form onSubmit={(e) => void handleSave(e)} className="detail-grid" data-testid="task-editor-form">
							<div className="span-2">
								<label
									htmlFor="te-title"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.titleLabel" : undefined}
								>
									{t.taskEditor.titleLabel}
								</label>
								<input
									id="te-title"
									type="text"
									disabled={isFormReadOnly || busy}
									value={title}
									onChange={(e) => setTitle(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label
									htmlFor="te-notes"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.notesLabel" : undefined}
								>
									{t.taskEditor.notesLabel}
								</label>
								<textarea
									id="te-notes"
									rows={2}
									disabled={isFormReadOnly || busy}
									value={notes}
									onChange={(e) => setNotes(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label
									htmlFor="te-project"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.projectLabel" : undefined}
								>
									{t.taskEditor.projectLabel}
								</label>
								<select
									id="te-project"
									data-testid="task-editor-project"
									disabled={isFormReadOnly || busy || task.recurrenceRuleId !== null}
									value={projectId}
									onChange={(e) => {
										const nextId = e.target.value;
										setProjectId(nextId);
										const nextProj = nextId !== "" ? projects.find((p) => p.id === nextId) : undefined;
										if (nextProj !== undefined) {
											setPopupAlert(nextProj.alertLevel === "Critical");
										}
									}}
								>
									<option value="">{t.common.none}</option>
									{currentProject !== null && !openProjects.some((p) => p.id === currentProject.id) ? (
										<option value={currentProject.id} disabled>
											{currentProject.title} ({t.projectStatus[currentProject.status]})
										</option>
									) : null}
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div className="span-2">
								<span
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.areaLabel" : undefined}
								>
									{t.taskEditor.areaLabel}
									{currentProject !== null ? (
										<UiHint id="taskEditor.areaDerived" as="span" className="muted-text">
											{" "}
											({t.taskEditor.derivedFromProject(currentProject.title)})
										</UiHint>
									) : null}
								</span>
								<AreaRadioGroup
									name="te-area"
									value={displayedAreaId}
									disabled={isFormReadOnly || busy || isProjectBound}
									ariaLabel={t.taskEditor.areaLabel}
									testIdPrefix="te-area"
									onChange={(next) => {
										if (next !== "") setAreaId(next);
									}}
								/>
							</div>

							<div className="span-2">
								<span
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.statusFieldLabel" : undefined}
								>
									{t.taskEditor.statusFieldLabel}
								</span>
								<StatusRadioGroup
									name="te-status"
									value={selectedStatus}
									options={CANONICAL_TASK_STATUS_ORDER.map((st) => ({
										value: st,
										label: t.taskStatus[st],
										disabled: !allowedStatusSet.has(st),
									}))}
									disabled={isStatusSelectDisabled}
									ariaLabel={t.taskEditor.statusFieldLabel}
									testId="task-editor-status"
									testIdPrefix="task-editor-status"
									onChange={setSelectedStatus}
								/>
							</div>

							{showSchedulingFields ? (
								<>
									<div>
										<label
											htmlFor="te-scheduled"
											className="field-label"
											data-i18n-key={import.meta.env.DEV ? "taskEditor.scheduledLabel" : undefined}
										>
											{t.taskEditor.scheduledLabel}
										</label>
										<DatePicker
											id="te-scheduled"
											value={scheduled}
											referenceDate={clock.localDate}
											ariaLabel={t.taskEditor.scheduledLabel}
											disabled={isFormReadOnly || busy}
											onChange={setScheduled}
										/>
									</div>

									<div>
										<DeadlineEditor
											idPrefix="te-dl"
											value={deadline}
											referenceDate={clock.localDate}
											disabled={isFormReadOnly || busy}
											onChange={setDeadline}
										/>
									</div>

									{showWarningLeadField ? (
										<div>
											<label
												htmlFor="te-lead"
												className="field-label"
												data-i18n-key={import.meta.env.DEV ? "taskEditor.warningLeadLabel" : undefined}
											>
												{t.taskEditor.warningLeadLabel}
											</label>
											<input
												id="te-lead"
												type="number"
												min={0}
												disabled={isFormReadOnly || busy}
												value={warningLeadDays}
												onChange={(e) => setWarningLeadDays(e.target.value)}
											/>
										</div>
									) : null}
								</>
							) : null}

							{showWaitingFollowUpField ? (
								<div className="span-2">
									<label htmlFor="te-follow-up" className="field-label">
										{t.taskEditor.followUpAtLabel}
									</label>
									<DateTimePicker
										id="te-follow-up"
										value={followUpAt}
										tz={DEFAULT_BEIJING_TZ}
										referenceDate={clock.localDate}
										ariaLabel={t.taskEditor.followUpAtLabel}
										disabled={isFormReadOnly || busy}
										onChange={setFollowUpAt}
									/>
								</div>
							) : null}

							{showPopupAlertToggle ? (
								<div>
									<PopupAlertDotToggle
										id="te-alert"
										testId="task-editor-alert"
										enabled={displayedPopupAlert}
										disabled={isFormReadOnly || busy}
										inheritedHint={
											currentProject !== null
												? t.taskEditor.derivedFromProject(currentProject.title)
												: undefined
										}
										onChange={setPopupAlert}
									/>
								</div>
							) : null}

							{selectedStatus === "Dropped" && selectedStatus !== task.lifecycle.status && needsSeriesAction ? (
								<div className="span-2">
									<label htmlFor="te-series-action" className="field-label">
										{t.taskEditor.seriesAction}
									</label>
									<select
										id="te-series-action"
										disabled={isStatusSelectDisabled}
										value={seriesAction}
										onChange={(e) => setSeriesAction(e.target.value as SeriesEndAction)}
									>
										<option value="advance_next">{t.seriesAction.advance_next}</option>
										<option value="end_series">{t.seriesAction.end_series}</option>
									</select>
								</div>
							) : null}

							{isReopeningToActive && task.recurrenceRuleId !== null && hasOpenRecurringSuccessor ? (
								<div className="span-2">
									<label className="checkbox-label">
										<input
											type="checkbox"
											checked={supersedeSuccessor}
											disabled={busy}
											onChange={(e) => setSupersedeSuccessor(e.target.checked)}
										/>
										<span>{t.taskEditor.supersedeSuccessor}</span>
									</label>
								</div>
							) : null}

							<div className="span-2 editor-footer-actions divider-top">
								<div className="btn-row" data-testid="task-editor-delete-zone">
									{!confirmDelete ? (
										<button
											type="button"
											className="btn btn-ghost text-danger"
											disabled={task.deletedAt !== null || busy}
											data-testid="task-editor-delete"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.delete" : undefined}
											onClick={() => setConfirmDelete(true)}
										>
											{t.taskEditor.deleteTask}
										</button>
									) : (
										<>
											<button
												type="button"
												className="btn btn-ghost text-danger"
												disabled={busy}
												data-testid="task-editor-confirm-delete"
												data-i18n-key={import.meta.env.DEV ? "sharedActions.confirm" : undefined}
												onClick={() => void handleDelete()}
											>
												{t.common.confirm}
											</button>
											<button
												type="button"
												className="btn btn-ghost"
												disabled={busy}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
												onClick={() => setConfirmDelete(false)}
											>
												{t.common.cancel}
											</button>
										</>
									)}
								</div>
								<button
									type="submit"
									className="btn btn-primary"
									disabled={isFormReadOnly || busy}
									data-testid="task-editor-save"
									data-i18n-key={import.meta.env.DEV ? "sharedActions.save" : undefined}
								>
									{busy ? t.taskEditor.saving : t.taskEditor.saveChanges}
								</button>
							</div>
						</form>
				) : null}
			</div>
		</div>
	);
}
