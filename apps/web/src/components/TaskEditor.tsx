import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
	computeAvailability,
	isOpenLifecycleStatus,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type DropReason,
	type IsoUtc,
	type PlainDate,
	type Priority,
	type Project,
	type ProjectId,
	type SeriesEndAction,
	type Task,
	type TaskDependency,
	type TaskId,
	type TaskStatus,
} from "@gtd/domain";
import { TaskConflictError, type TransitionTaskPayload, type TriageTaskPayload } from "../api.js";
import {
	formatAlertLevelLabel,
	formatDateTime,
	formatLocalDate,
	formatPriorityLabel,
	useI18n,
} from "../i18n.js";
import {
	deadlineToDraft,
	isRecurringSeriesEndingCheckNeeded,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";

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

export interface TaskEditorProps {
	readonly task: Task | null;
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly dependencies: readonly TaskDependency[];
	readonly clock: ClockContext;
	readonly onClose: () => void;
	readonly onUpdateTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddToToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onRemoveFromToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onSoftDeleteTask: (
		taskId: TaskId,
		payload: { readonly expectedVersion?: number; readonly seriesAction?: SeriesEndAction },
	) => Promise<void>;
}

export function TaskEditor({
	task,
	tasks,
	projects,
	areas,
	dependencies,
	clock,
	onClose,
	onUpdateTask,
	onTransitionTask,
	onAddToToday,
	onRemoveFromToday,
	onSoftDeleteTask,
}: TaskEditorProps) {
	const { lang, t } = useI18n();

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [projectId, setProjectId] = useState("");
	const [areaId, setAreaId] = useState("");
	const [tagsRaw, setTagsRaw] = useState("");
	const [priority, setPriority] = useState<Priority>("P2");
	const [alertLevel, setAlertLevel] = useState<AlertLevel>("Silent");
	const [scheduled, setScheduled] = useState<PlainDate | "">("");
	const [deferUntil, setDeferUntil] = useState<PlainDate | "">("");
	const [warningLeadDays, setWarningLeadDays] = useState("");
	const [deadline, setDeadline] = useState<DeadlineDraft>(() => deadlineToDraft(null, clock.tz));
	const [waitingOn, setWaitingOn] = useState("");
	const [followUpAt, setFollowUpAt] = useState<IsoUtc | "">("");

	// Transition controls
	const [targetStatus, setTargetStatus] = useState<TaskStatus>("Active");
	const [transWaitingOn, setTransWaitingOn] = useState("");
	const [transFollowUpAt, setTransFollowUpAt] = useState<IsoUtc | "">("");
	const [dropReason, setDropReason] = useState<DropReason>("cancelled");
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
	const prevTaskIdRef = useRef<TaskId | null>(null);

	const openProjects = useMemo(
		() =>
			projects.filter(
				(p) =>
					p.deletedAt === null &&
					p.conflictOf === null &&
					(p.status === "Active" || p.status === "OnHold" || p.id === task?.projectId),
			),
		[projects, task?.projectId],
	);
	const liveAreas = useMemo(
		() => areas.filter((a) => a.deletedAt === null && a.conflictOf === null),
		[areas],
	);

	const allowedTargets = useMemo(() => {
		if (task === null) {
			return [] as readonly TaskStatus[];
		}
		return ALLOWED_TRANSITIONS[task.lifecycle.status].filter(
			(st) => st !== "Skipped" || task.recurrenceRuleId !== null,
		);
	}, [task]);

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
			return;
		}
		setTitle(task.title);
		setNotes(task.notes);
		setProjectId(task.projectId ?? "");
		setAreaId(task.areaId ?? "");
		setTagsRaw(task.tags.join(", "));
		setPriority(task.priority);
		setAlertLevel(task.alertLevel);
		setScheduled(task.scheduled ?? "");
		setDeferUntil(task.deferUntil ?? "");
		setWarningLeadDays(task.warningLeadDays !== null ? String(task.warningLeadDays) : "");
		setDeadline(deadlineToDraft(task.hardDeadline, clock.tz));
		setWaitingOn(task.lifecycle.status === "Waiting" ? task.lifecycle.waitingOn : "");
		setFollowUpAt(
			task.lifecycle.status === "Waiting" ? (task.lifecycle.followUpAt ?? "") : "",
		);

		const targets = ALLOWED_TRANSITIONS[task.lifecycle.status].filter(
			(st) => st !== "Skipped" || task.recurrenceRuleId !== null,
		);
		setTargetStatus(targets[0] ?? "Active");
		setTransWaitingOn(task.lifecycle.status === "Waiting" ? task.lifecycle.waitingOn : "");
		setTransFollowUpAt(
			task.lifecycle.status === "Waiting" ? (task.lifecycle.followUpAt ?? "") : "",
		);
		setDropReason("cancelled");
		setSeriesAction("advance_next");
		setSupersedeSuccessor(hasOpenRecurringSuccessor);
		setConfirmDelete(false);
		setDeleteSeriesAction("advance_next");
		setError(null);
		if (prevTaskIdRef.current !== taskId) {
			setSavedMessage(null);
			prevTaskIdRef.current = taskId;
		}
	}, [taskId, taskVersion, clock.tz]);

	if (task === null) {
		return null;
	}

	const currentProject =
		task.projectId !== null ? (projects.find((p) => p.id === task.projectId) ?? null) : null;
	const taskById = new Map(tasks.map((item) => [item.id, item]));
	const upstreams = dependencies
		.filter((d) => d.downstreamTaskId === task.id)
		.map((d) => taskById.get(d.upstreamTaskId))
		.filter((u): u is Task => u !== undefined);
	const availability = computeAvailability(task, currentProject, upstreams, clock.localDate);
	const isConflictCopy = task.conflictOf !== null;
	const canCommitForToday =
		task.lifecycle.status === "Active" ||
		task.lifecycle.status === "InProgress" ||
		task.lifecycle.status === "Waiting";
	const needsSeriesAction = isRecurringSeriesEndingCheckNeeded(task);
	const isReopenTransition =
		(task.lifecycle.status === "Done" ||
			task.lifecycle.status === "Skipped" ||
			task.lifecycle.status === "Dropped") &&
		targetStatus === "Active";

	async function handleSave(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (task === null) return;
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.taskEditor.titleRequired);
			return;
		}
		if (task.lifecycle.status === "Waiting" && waitingOn.trim().length === 0) {
			setError(t.taskEditor.waitingOnRequired);
			return;
		}
		const tagsRes = parseTagsInput(tagsRaw, t.quickCapture.invalidTag);
		if (!tagsRes.ok) {
			setError(tagsRes.error);
			return;
		}
		const leadRes = parseOptionalPositiveIntField(warningLeadDays, 0, t.taskEditor.warningLeadLabel, {
			mustBeInt: t.settings.errors.mustBeInt,
			minValue: t.settings.errors.minValue,
		});
		if (!leadRes.ok) {
			setError(leadRes.error);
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

		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			const payload: TriageTaskPayload = {
				expectedVersion: task.version,
				title: trimmedTitle,
				notes,
				projectId: projectId ? (projectId as ProjectId) : null,
				areaId: projectId ? null : areaId ? (areaId as AreaId) : null,
				tags: tagsRes.tags,
				priority,
				alertLevel,
				scheduled: scheduled === "" ? null : scheduled,
				deferUntil: deferUntil === "" ? null : deferUntil,
				hardDeadline: dlRes.value,
				warningLeadDays: leadRes.value,
				...(task.lifecycle.status === "Waiting"
					? {
							waitingOn: waitingOn.trim(),
							followUpAt: followUpAt === "" ? null : followUpAt,
						}
					: {}),
			};
			await onUpdateTask(task.id, payload);
			setSavedMessage(t.taskEditor.savedNotice);
		} catch (err) {
			if (err instanceof TaskConflictError) {
				onClose();
				return;
			}
			setError(err instanceof Error ? err.message : "Failed to update task.");
		} finally {
			setBusy(false);
		}
	}

	async function handleTransition(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (task === null) return;
		if (targetStatus === "Waiting" && transWaitingOn.trim().length === 0) {
			setError(t.taskEditor.waitingOnRequired);
			return;
		}
		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			await onTransitionTask(task.id, {
				targetStatus,
				expectedVersion: task.version,
				...(targetStatus === "Waiting"
					? {
							waitingOn: transWaitingOn.trim(),
							followUpAt: transFollowUpAt === "" ? null : transFollowUpAt,
						}
					: {}),
				...(targetStatus === "Dropped"
					? {
							dropReason,
							...(needsSeriesAction ? { seriesAction } : {}),
						}
					: {}),
				...(isReopenTransition && task.recurrenceRuleId !== null && supersedeSuccessor
					? { supersedeOpenSuccessor: true }
					: {}),
			});
			setSavedMessage(t.taskEditor.savedNotice);
		} catch (err) {
			if (err instanceof TaskConflictError) {
				onClose();
				return;
			}
			setError(err instanceof Error ? err.message : "Transition failed.");
		} finally {
			setBusy(false);
		}
	}

	async function handleTodayAction(action: "add" | "remove"): Promise<void> {
		if (task === null) return;
		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			if (action === "add") {
				await onAddToToday(task.id, task.version);
			} else {
				await onRemoveFromToday(task.id, task.version);
			}
			setSavedMessage(t.taskEditor.savedNotice);
		} catch (err) {
			if (err instanceof TaskConflictError) {
				onClose();
				return;
			}
			setError(err instanceof Error ? err.message : "Failed to update Today commitment.");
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
						<h2 id="task-editor-heading">{t.taskEditor.heading}</h2>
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
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				{/* Read-only metadata summary */}
				<div className="task-summary-box">
					<div className="task-title-line">
						<span className="badge badge-neutral">
							{t.taskEditor.statusLabel}: {t.taskStatus[task.lifecycle.status]}
						</span>
						{availability !== null ? (
							<span className={`badge badge-avail-${availability.toLowerCase()}`}>
								{t.taskEditor.availabilityLabel}: {t.availability[availability]}
							</span>
						) : null}
						<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>
							{formatPriorityLabel(task.priority, lang)}
						</span>
						<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>
							{formatAlertLevelLabel(task.alertLevel, lang)}
						</span>
						{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
							<span className="badge badge-info mono">
								{t.taskEditor.recurrenceLabel} #{task.occurrenceIndex}
							</span>
						) : null}
					</div>

					<div className="task-meta-line">
						<span>
							{t.taskEditor.createdAtLabel}: {formatDateTime(task.createdAt, clock.tz, lang)}
						</span>
						<span>
							{t.taskEditor.updatedAtLabel}: {formatDateTime(task.updatedAt, clock.tz, lang)}
						</span>
					</div>

					{task.lifecycle.status === "Waiting" ? (
						<div className="task-meta-line">
							<span>
								{t.taskEditor.waitingOnLabel}: <strong>{task.lifecycle.waitingOn}</strong>
							</span>
							{task.lifecycle.followUpAt !== null ? (
								<span>
									{t.taskEditor.followUpAtLabel}:{" "}
									{formatDateTime(task.lifecycle.followUpAt, clock.tz, lang)}
								</span>
							) : null}
						</div>
					) : null}

					{task.lifecycle.status === "Dropped" ? (
						<div className="task-meta-line">
							<span>
								{t.taskEditor.dropReasonLabel}: {t.dropReason[task.lifecycle.dropReason]}
							</span>
						</div>
					) : null}

					<div className="btn-row-between" style={{ marginTop: "6px" }}>
						<span className="muted-text">
							{t.taskEditor.todayStatusLabel}:{" "}
							<strong>
								{task.committedForDate !== null
									? t.taskEditor.committedFor(formatLocalDate(task.committedForDate, lang))
									: t.taskEditor.notCommitted}
							</strong>
						</span>
						{canCommitForToday && !isConflictCopy ? (
							<div className="btn-row">
								{task.committedForDate !== clock.localDate ? (
									<button
										type="button"
										className="btn btn-primary btn-sm"
										data-testid="task-editor-add-today"
										disabled={busy}
										onClick={() => void handleTodayAction("add")}
									>
										{t.todayToggle.addToToday}
									</button>
								) : null}
								{task.committedForDate !== null ? (
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										data-testid="task-editor-remove-today"
										disabled={busy}
										onClick={() => void handleTodayAction("remove")}
									>
										{t.todayToggle.removeFromToday}
									</button>
								) : null}
							</div>
						) : null}
					</div>
				</div>

				{isConflictCopy ? (
					<div className="alert-inline alert-warn">{t.taskEditor.conflictNotice}</div>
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
								<label htmlFor="te-title" className="field-label">
									{t.taskEditor.titleLabel}
								</label>
								<input
									id="te-title"
									type="text"
									value={title}
									onChange={(e) => setTitle(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label htmlFor="te-notes" className="field-label">
									{t.taskEditor.notesLabel}
								</label>
								<textarea
									id="te-notes"
									rows={2}
									value={notes}
									onChange={(e) => setNotes(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="te-project" className="field-label">
									{t.taskEditor.projectLabel}
								</label>
								<select
									id="te-project"
									value={projectId}
									onChange={(e) => {
										setProjectId(e.target.value);
										if (e.target.value) setAreaId("");
									}}
								>
									<option value="">{t.common.none}</option>
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="te-area" className="field-label">
									{t.taskEditor.areaLabel}
								</label>
								<select
									id="te-area"
									value={areaId}
									disabled={projectId !== ""}
									onChange={(e) => setAreaId(e.target.value)}
								>
									<option value="">{t.common.none}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="te-priority" className="field-label">
									{t.taskEditor.priorityLabel}
								</label>
								<select
									id="te-priority"
									value={priority}
									onChange={(e) => setPriority(e.target.value as Priority)}
								>
									<option value="P1">{formatPriorityLabel("P1", lang)}</option>
									<option value="P2">{formatPriorityLabel("P2", lang)}</option>
									<option value="P3">{formatPriorityLabel("P3", lang)}</option>
								</select>
							</div>

							<div>
								<label htmlFor="te-alert" className="field-label">
									{t.taskEditor.alertLevelLabel}
								</label>
								<select
									id="te-alert"
									value={alertLevel}
									onChange={(e) => setAlertLevel(e.target.value as AlertLevel)}
								>
									<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
									<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
									<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
								</select>
							</div>

							<div className="span-2">
								<label htmlFor="te-tags" className="field-label">
									{t.taskEditor.tagsLabel}
								</label>
								<input
									id="te-tags"
									type="text"
									placeholder={t.quickCapture.tagsPlaceholder}
									value={tagsRaw}
									onChange={(e) => setTagsRaw(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="te-scheduled" className="field-label">
									{t.taskEditor.scheduledLabel}
								</label>
								<DatePicker
									id="te-scheduled"
									value={scheduled}
									referenceDate={clock.localDate}
									ariaLabel={t.taskEditor.scheduledLabel}
									onChange={setScheduled}
								/>
							</div>

							<div>
								<label htmlFor="te-defer" className="field-label">
									{t.taskEditor.deferUntilLabel}
								</label>
								<DatePicker
									id="te-defer"
									value={deferUntil}
									referenceDate={clock.localDate}
									ariaLabel={t.taskEditor.deferUntilLabel}
									onChange={setDeferUntil}
								/>
							</div>

							{task.lifecycle.status === "Waiting" ? (
								<>
									<div>
										<label htmlFor="te-wait-on" className="field-label">
											{t.taskEditor.waitingOnLabel}
										</label>
										<input
											id="te-wait-on"
											type="text"
											value={waitingOn}
											onChange={(e) => setWaitingOn(e.target.value)}
										/>
									</div>
									<div>
										<label htmlFor="te-follow-up" className="field-label">
											{t.taskEditor.followUpAtLabel}
										</label>
										<DateTimePicker
											id="te-follow-up"
											value={followUpAt}
											tz={clock.tz}
											referenceDate={clock.localDate}
											ariaLabel={t.taskEditor.followUpAtLabel}
											onChange={setFollowUpAt}
										/>
									</div>
								</>
							) : null}

							<div>
								<label htmlFor="te-lead" className="field-label">
									{t.taskEditor.warningLeadLabel}
								</label>
								<input
									id="te-lead"
									type="number"
									min={0}
									value={warningLeadDays}
									onChange={(e) => setWarningLeadDays(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<DeadlineEditor
									idPrefix="te-dl"
									value={deadline}
									referenceDate={clock.localDate}
									onChange={setDeadline}
								/>
							</div>

							<div className="span-2 btn-row-end">
								<button type="submit" className="btn btn-primary" disabled={busy} data-testid="task-editor-save">
									{busy ? t.taskEditor.saving : t.taskEditor.saveChanges}
								</button>
							</div>
						</form>

						{/* Lifecycle Transition */}
						<form
							onSubmit={(e) => void handleTransition(e)}
							className="inline-editor stack-md"
							data-testid="task-editor-transition-form"
						>
							<h3>{t.taskEditor.transitionsHeading}</h3>
							<div className="detail-grid">
								<div>
									<label htmlFor="te-trans-target" className="field-label">
										{t.taskEditor.transitionTo}
									</label>
									<select
										id="te-trans-target"
										value={targetStatus}
										onChange={(e) => setTargetStatus(e.target.value as TaskStatus)}
									>
										{allowedTargets.map((st) => (
											<option key={st} value={st}>
												{t.taskStatus[st]}
											</option>
										))}
									</select>
								</div>

								{targetStatus === "Waiting" ? (
									<>
										<div>
											<label htmlFor="te-trans-wait" className="field-label">
												{t.taskEditor.waitingOnLabel} *
											</label>
											<input
												id="te-trans-wait"
												type="text"
												value={transWaitingOn}
												onChange={(e) => setTransWaitingOn(e.target.value)}
											/>
										</div>
										<div className="span-2">
											<label htmlFor="te-trans-followup" className="field-label">
												{t.taskEditor.followUpAtLabel}
											</label>
											<DateTimePicker
												id="te-trans-followup"
												value={transFollowUpAt}
												tz={clock.tz}
												referenceDate={clock.localDate}
												ariaLabel={t.taskEditor.followUpAtLabel}
												onChange={setTransFollowUpAt}
											/>
										</div>
									</>
								) : null}

								{targetStatus === "Dropped" ? (
									<>
										<div>
											<label htmlFor="te-trans-drop-reason" className="field-label">
												{t.taskEditor.dropReason}
											</label>
											<select
												id="te-trans-drop-reason"
												value={dropReason}
												onChange={(e) => setDropReason(e.target.value as DropReason)}
											>
												<option value="cancelled">{t.dropReason.cancelled}</option>
												<option value="handed_off">{t.dropReason.handed_off}</option>
												<option value="superseded">{t.dropReason.superseded}</option>
											</select>
										</div>
										{needsSeriesAction ? (
											<div>
												<label htmlFor="te-trans-series" className="field-label">
													{t.taskEditor.seriesAction}
												</label>
												<select
													id="te-trans-series"
													value={seriesAction}
													onChange={(e) => setSeriesAction(e.target.value as SeriesEndAction)}
												>
													<option value="advance_next">{t.seriesAction.advance_next}</option>
													<option value="end_series">{t.seriesAction.end_series}</option>
												</select>
											</div>
										) : null}
									</>
								) : null}
							</div>

							{targetStatus === "InProgress" && availability !== "Ready" ? (
								<div className="muted-text">{t.taskEditor.readyRequiredHint}</div>
							) : null}

							{isReopenTransition && task.recurrenceRuleId !== null && hasOpenRecurringSuccessor ? (
								<label className="checkbox-label">
									<input
										type="checkbox"
										checked={supersedeSuccessor}
										onChange={(e) => setSupersedeSuccessor(e.target.checked)}
									/>
									<span>{t.taskEditor.supersedeSuccessor}</span>
								</label>
							) : null}

							<div className="btn-row-end">
								<button
									type="submit"
									className="btn btn-ghost btn-sm"
									disabled={busy || (targetStatus === "InProgress" && availability !== "Ready")}
								>
									{t.taskEditor.applyTransition}
								</button>
							</div>
						</form>

						{/* Soft Delete */}
						<div className="btn-row-between" data-testid="task-editor-delete-zone">
							{!confirmDelete ? (
								<button
									type="button"
									className="btn btn-ghost btn-sm text-danger"
									disabled={busy}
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
										onClick={() => void handleDelete()}
									>
										{t.taskEditor.confirmDelete}
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										disabled={busy}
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
