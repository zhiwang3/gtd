import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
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

const UI_TASK_STATUSES: readonly TaskStatus[] = [
	"Inbox",
	"Active",
	"Waiting",
	"Someday",
	"Done",
	"Dropped",
];

function toDisplayStatus(status: TaskStatus): TaskStatus {
	if (status === "InProgress") return "Active";
	if (status === "Skipped") return "Dropped";
	return status;
}

function getAllowedTaskStatusOptions(status: TaskStatus): readonly TaskStatus[] {
	const current = toDisplayStatus(status);
	const allowedSet = new Set<TaskStatus>([current]);
	for (const target of ALLOWED_TRANSITIONS[status]) {
		if (UI_TASK_STATUSES.includes(target)) {
			allowedSet.add(target);
		}
	}
	return [current, ...UI_TASK_STATUSES.filter((s) => s !== current && allowedSet.has(s))];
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

export function TaskEditor({
	task,
	tasks,
	projects,
	clock,
	onClose,
	onUpdateTask,
	onTransitionTask,
	onSoftDeleteTask,
	onRefresh,
}: TaskEditorProps) {
	const { lang, t } = useI18n();

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [selectedStatus, setSelectedStatus] = useState<TaskStatus>("Active");
	const [areaId, setAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [popupAlert, setPopupAlert] = useState(false);
	const [scheduled, setScheduled] = useState<PlainDate | "">("");
	const [warningLeadDays, setWarningLeadDays] = useState("");
	const [deadline, setDeadline] = useState<DeadlineDraft>(() =>
		deadlineToDraft(null, DEFAULT_BEIJING_TZ),
	);
	const [followUpAt, setFollowUpAt] = useState<IsoUtc | "">("");

	const [seriesAction, setSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [supersedeSuccessor, setSupersedeSuccessor] = useState(false);

	// Delete confirmation
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleteSeriesAction, setDeleteSeriesAction] = useState<SeriesEndAction>("advance_next");

	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedMessage, setSavedMessage] = useState<string | null>(null);

	const taskId = task?.id ?? null;
	const taskVersion = task?.version ?? 0;
	const taskStatus = task?.lifecycle.status ?? null;
	const prevTaskIdRef = useRef<TaskId | null>(null);

	const hasOpenRecurringSuccessor = useMemo(() => {
		if (task === null || task.recurrenceRuleId === null) {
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

	useEffect(() => {
		if (task === null) {
			prevTaskIdRef.current = null;
			return;
		}
		setTitle(task.title);
		setNotes(task.notes);
		setSelectedStatus(toDisplayStatus(task.lifecycle.status));
		setAreaId(task.areaId ?? DEFAULT_AREA_ID);
		setPopupAlert(task.alertLevel === "Critical");
		setScheduled(task.scheduled ?? "");
		setWarningLeadDays(task.warningLeadDays !== null ? String(task.warningLeadDays) : "");
		setDeadline(deadlineToDraft(task.hardDeadline, DEFAULT_BEIJING_TZ));
		setFollowUpAt(
			task.lifecycle.status === "Waiting" ? (task.lifecycle.followUpAt ?? "") : "",
		);

		setSeriesAction("advance_next");
		setSupersedeSuccessor(hasOpenRecurringSuccessor);
		setConfirmDelete(false);
		setDeleteSeriesAction("advance_next");
		setError(null);
		if (prevTaskIdRef.current !== taskId) {
			setSavedMessage(null);
			prevTaskIdRef.current = taskId;
		}
	}, [taskId, taskVersion, taskStatus]);

	if (task === null) {
		return null;
	}

	const currentProject =
		task.projectId !== null ? (projects.find((p) => p.id === task.projectId) ?? null) : null;
	const availability = computeAvailability(task, currentProject, [], clock.localDate);
	const isConflictCopy = task.conflictOf !== null;
	const isTerminal = isTerminalLifecycleStatus(task.lifecycle.status);
	const currentDisplayStatus = toDisplayStatus(task.lifecycle.status);
	const allowedStatusOptions = getAllowedTaskStatusOptions(task.lifecycle.status);
	const isReopeningToActive = isTerminal && selectedStatus === "Active";
	const isFormReadOnly = task.deletedAt !== null || (isTerminal && !isReopeningToActive);
	const isStatusSelectDisabled = task.deletedAt !== null || busy;
	const isProjectBound = task.projectId !== null;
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
	const displayedPopupAlert = isProjectBound
		? currentProject?.alertLevel === "Critical"
		: popupAlert;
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

		const statusChanged =
			task.lifecycle.status === "Skipped"
				? selectedStatus !== "Dropped"
				: selectedStatus !== task.lifecycle.status;
		const titleChanged = trimmedTitle !== task.title;
		const notesChanged = notes !== task.notes;
		const areaChanged = !isProjectBound && areaId !== (task.areaId ?? DEFAULT_AREA_ID);
		const alertChanged = !isProjectBound && nextAlertLevel !== task.alertLevel;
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
			areaChanged ||
			alertChanged ||
			scheduledChanged ||
			deadlineChanged ||
			leadChanged ||
			followUpChanged;

		setError(null);
		setSavedMessage(null);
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
					...(!isProjectBound ? { areaId, alertLevel: nextAlertLevel } : {}),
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

			setSavedMessage(t.taskEditor.savedNotice);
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
				...(needsSeriesAction ? { seriesAction: deleteSeriesAction } : {}),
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
					<div>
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
						<div className="task-meta-line mono">
							<span>
								{t.common.idPrefix} {task.id}
							</span>
							<span>
								{t.taskEditor.versionLabel} {t.common.versionPrefix}
								{task.version}
							</span>
						</div>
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

					<div className="task-meta-line">
						<span>
							{t.taskEditor.createdAtLabel}: {formatDateTime(task.createdAt, DEFAULT_BEIJING_TZ, lang)}
						</span>
						<span>
							{t.taskEditor.updatedAtLabel}: {formatDateTime(task.updatedAt, DEFAULT_BEIJING_TZ, lang)}
						</span>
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
				{savedMessage !== null ? (
					<div className="alert-inline alert-success" role="status">
						{savedMessage}
					</div>
				) : null}

				{!isConflictCopy ? (
					<>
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
									htmlFor="te-status"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "taskEditor.statusFieldLabel" : undefined}
								>
									{t.taskEditor.statusFieldLabel}
								</label>
								<select
									id="te-status"
									data-testid="task-editor-status"
									disabled={isStatusSelectDisabled}
									value={selectedStatus}
									onChange={(e) => setSelectedStatus(e.target.value as TaskStatus)}
								>
									{allowedStatusOptions.map((st) => (
										<option key={st} value={st}>
											{t.taskStatus[st]}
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

									<div className="span-2">
										<DeadlineEditor
											idPrefix="te-dl"
											value={deadline}
											referenceDate={clock.localDate}
											disabled={isFormReadOnly || busy}
											onChange={setDeadline}
										/>
									</div>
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
								<div className="span-2">
									<PopupAlertDotToggle
										id="te-alert"
										testId="task-editor-alert"
										enabled={displayedPopupAlert}
										disabled={isFormReadOnly || busy || isProjectBound}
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

							<div className="span-2 btn-row-end">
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

						{/* Soft Delete */}
						<div className="btn-row-between divider-top" data-testid="task-editor-delete-zone">
							{!confirmDelete ? (
								<button
									type="button"
									className="btn btn-ghost btn-sm text-danger"
									disabled={task.deletedAt !== null || busy}
									data-testid="task-editor-delete"
									data-i18n-key={import.meta.env.DEV ? "sharedActions.delete" : undefined}
									onClick={() => setConfirmDelete(true)}
								>
									{t.taskEditor.deleteTask}
								</button>
							) : (
								<div className="btn-row">
									<span className="muted-text text-danger">{t.taskEditor.confirmDeletePrompt}</span>
									{needsSeriesAction ? (
										<select
											aria-label={t.taskEditor.seriesAction}
											value={deleteSeriesAction}
											onChange={(e) => setDeleteSeriesAction(e.target.value as SeriesEndAction)}
										>
											<option value="advance_next">{t.seriesAction.advance_next}</option>
											<option value="end_series">{t.seriesAction.end_series}</option>
										</select>
									) : null}
									<button
										type="button"
										className="btn btn-ghost btn-sm text-danger"
										disabled={busy}
										data-testid="task-editor-confirm-delete"
										data-i18n-key={import.meta.env.DEV ? "sharedActions.confirmDelete" : undefined}
										onClick={() => void handleDelete()}
									>
										{t.taskEditor.confirmDelete}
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
							)}
						</div>
					</>
				) : null}
			</div>
		</div>
	);
}
