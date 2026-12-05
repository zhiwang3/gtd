import { useMemo, useState, type FormEvent } from "react";
import type {
	AlertLevel,
	Area,
	AreaId,
	ClockContext,
	DropReason,
	IsoUtc,
	PlainDate,
	Priority,
	Project,
	ProjectId,
	Task,
	TaskId,
	TaskStatus,
} from "@gtd/domain";
import type { TriageTaskPayload } from "../api.js";
import {
	formatAlertLevelLabel,
	formatDeadline,
	formatLocalDate,
	formatPriorityLabel,
	useI18n,
} from "../i18n.js";
import {
	deadlineToDraft,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenQuickCapture: () => void;
}

type TriageTargetStatus = "Active" | "Waiting" | "Someday" | "Dropped";
type BatchTodayChoice = "__unchanged__" | "add" | "clear";

interface TriageEditorState {
	readonly targetStatus: TriageTargetStatus;
	readonly waitingOn: string;
	readonly followUpAt: IsoUtc | "";
	readonly dropReason: DropReason;
	readonly projectId: string;
	readonly areaId: string;
	readonly tagsRaw: string;
	readonly priority: Priority;
	readonly scheduled: PlainDate | "";
	readonly deferUntil: PlainDate | "";
	readonly commitToToday: boolean;
	readonly warningLeadDays: string;
	readonly alertLevel: AlertLevel;
	readonly deadline: DeadlineDraft;
}

function createEditorStateFromTask(task: Task, clock: ClockContext): TriageEditorState {
	return {
		targetStatus: "Active",
		waitingOn: "",
		followUpAt: "",
		dropReason: "cancelled",
		projectId: task.projectId ?? "",
		areaId: task.areaId ?? "",
		tagsRaw: task.tags.join(", "),
		priority: task.priority,
		scheduled: task.scheduled ?? "",
		deferUntil: task.deferUntil ?? "",
		commitToToday: task.committedForDate !== null,
		warningLeadDays: task.warningLeadDays !== null ? String(task.warningLeadDays) : "",
		alertLevel: task.alertLevel,
		deadline: deadlineToDraft(task.hardDeadline, clock.tz),
	};
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel = "Silent",
	onTriageTask,
	onOpenTask,
	onOpenQuickCapture,
}: InboxViewProps) {
	const { lang, t } = useI18n();
	const [search, setSearch] = useState("");
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [editingTaskId, setEditingTaskId] = useState<TaskId | null>(null);
	const [editorState, setEditorState] = useState<TriageEditorState | null>(null);
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());

	// Batch triage form state
	const [batchStatus, setBatchStatus] = useState<TriageTargetStatus>("Active");
	const [batchWaitingOn, setBatchWaitingOn] = useState("");
	const [batchFollowUpAt, setBatchFollowUpAt] = useState<IsoUtc | "">("");
	const [batchDropReason, setBatchDropReason] = useState<DropReason>("cancelled");
	const [batchProjectId, setBatchProjectId] = useState<string>("__unchanged__");
	const [batchAreaId, setBatchAreaId] = useState<string>("__unchanged__");
	const [batchTagsRaw, setBatchTagsRaw] = useState("");
	const [batchScheduled, setBatchScheduled] = useState<PlainDate | "">("");
	const [batchDeferUntil, setBatchDeferUntil] = useState<PlainDate | "">("");
	const [batchTodayChoice, setBatchTodayChoice] = useState<BatchTodayChoice>("__unchanged__");
	const [batchAlertLevel, setBatchAlertLevel] = useState<string>("__unchanged__");
	const [batchError, setBatchError] = useState<string | null>(null);
	const [batchSubmitting, setBatchSubmitting] = useState(false);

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
	const liveAreas = useMemo(
		() => areas.filter((a) => a.deletedAt === null && a.conflictOf === null),
		[areas],
	);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);

	const inboxTasks = useMemo(() => {
		const needle = search.trim().toLowerCase();
		return tasks
			.filter(
				(tItem) =>
					tItem.deletedAt === null &&
					tItem.conflictOf === null &&
					tItem.lifecycle.status === "Inbox" &&
					(needle === "" ||
						tItem.title.toLowerCase().includes(needle) ||
						tItem.tags.some((tag) => tag.toLowerCase().includes(needle))),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

	const taskById = useMemo(() => new Map(inboxTasks.map((tItem) => [tItem.id, tItem])), [inboxTasks]);

	function toggleSelection(id: TaskId): void {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	}

	function selectAllVisible(): void {
		setSelectedIds(new Set(inboxTasks.map((tItem) => tItem.id)));
	}

	function clearSelection(): void {
		setSelectedIds(new Set());
	}

	async function handleQuickActivate(task: Task): Promise<void> {
		setRowError(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			await onTriageTask(task.id, {
				expectedVersion: task.version,
				targetStatus: "Active",
			});
			setSelectedIds((prev) => {
				if (!prev.has(task.id)) return prev;
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		} catch (err) {
			setRowError(err instanceof Error ? err.message : t.inbox.activateFailed);
		} finally {
			setBusyIds((prev) => {
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		}
	}

	function openRowEditor(task: Task): void {
		if (editingTaskId === task.id) {
			setEditingTaskId(null);
			setEditorState(null);
			setRowError(null);
			return;
		}
		setEditingTaskId(task.id);
		setEditorState(createEditorStateFromTask(task, clock));
		setRowError(null);
	}

	async function handleRowSave(e: FormEvent, task: Task): Promise<void> {
		e.preventDefault();
		if (editorState === null) {
			return;
		}

		if (editorState.targetStatus === "Waiting" && editorState.waitingOn.trim().length === 0) {
			setRowError(t.inbox.waitingOnError);
			return;
		}
		const tagsRes = parseTagsInput(editorState.tagsRaw, t.quickCapture.invalidTag);
		if (!tagsRes.ok) {
			setRowError(tagsRes.error);
			return;
		}
		const dlRes = parseDeadlineDraft(editorState.deadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setRowError(dlRes.error);
			return;
		}
		const leadRes = parseOptionalPositiveIntField(
			editorState.warningLeadDays,
			0,
			t.inbox.warningLeadDays,
			{
				mustBeInt: t.settings.errors.mustBeInt,
				minValue: t.settings.errors.minValue,
			},
		);
		if (!leadRes.ok) {
			setRowError(leadRes.error);
			return;
		}

		setRowError(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			const payload: TriageTaskPayload = {
				expectedVersion: task.version,
				targetStatus: editorState.targetStatus as TaskStatus,
				...(editorState.targetStatus === "Waiting"
					? {
							waitingOn: editorState.waitingOn.trim(),
							followUpAt: editorState.followUpAt === "" ? null : editorState.followUpAt,
						}
					: {}),
				...(editorState.targetStatus === "Dropped"
					? { dropReason: editorState.dropReason }
					: {}),
				projectId: editorState.projectId ? (editorState.projectId as ProjectId) : null,
				areaId: editorState.projectId
					? null
					: editorState.areaId
						? (editorState.areaId as AreaId)
						: null,
				tags: tagsRes.tags,
				priority: editorState.priority,
				scheduled: editorState.scheduled === "" ? null : editorState.scheduled,
				deferUntil: editorState.deferUntil === "" ? null : editorState.deferUntil,
				committedForDate: editorState.commitToToday ? clock.localDate : null,
				hardDeadline: dlRes.value,
				warningLeadDays: leadRes.value,
				alertLevel: editorState.alertLevel,
			};
			await onTriageTask(task.id, payload);
			setEditingTaskId(null);
			setEditorState(null);
		} catch (err) {
			setRowError(err instanceof Error ? err.message : t.inbox.triageFailed);
		} finally {
			setBusyIds((prev) => {
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		}
	}

	async function handleBatchSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const targetIds = [...selectedIds].filter((id) => taskById.has(id));
		if (targetIds.length === 0) {
			setBatchError(t.inbox.selectOneError);
			return;
		}
		if (batchStatus === "Waiting" && batchWaitingOn.trim().length === 0) {
			setBatchError(t.inbox.waitingOnError);
			return;
		}
		const tagsRes =
			batchTagsRaw.trim().length > 0
				? parseTagsInput(batchTagsRaw, t.quickCapture.invalidTag)
				: { ok: true as const, tags: null };
		if (!tagsRes.ok) {
			setBatchError(tagsRes.error);
			return;
		}

		setBatchError(null);
		setBatchSubmitting(true);
		try {
			for (const id of targetIds) {
				const task = taskById.get(id);
				if (task === undefined) continue;
				const payload: TriageTaskPayload = {
					expectedVersion: task.version,
					targetStatus: batchStatus,
					...(batchStatus === "Waiting"
						? {
								waitingOn: batchWaitingOn.trim(),
								followUpAt: batchFollowUpAt === "" ? null : batchFollowUpAt,
							}
						: {}),
					...(batchStatus === "Dropped" ? { dropReason: batchDropReason } : {}),
					...(batchProjectId !== "__unchanged__"
						? batchProjectId === ""
							? { projectId: null }
							: { projectId: batchProjectId as ProjectId, areaId: null }
						: {}),
					...(batchProjectId === "__unchanged__" || batchProjectId === ""
						? batchAreaId !== "__unchanged__"
							? { areaId: batchAreaId === "" ? null : (batchAreaId as AreaId) }
							: {}
						: {}),
					...(tagsRes.tags !== null ? { tags: tagsRes.tags } : {}),
					...(batchScheduled !== "" ? { scheduled: batchScheduled } : {}),
					...(batchDeferUntil !== "" ? { deferUntil: batchDeferUntil } : {}),
					...(batchTodayChoice === "add"
						? { committedForDate: clock.localDate }
						: batchTodayChoice === "clear"
							? { committedForDate: null }
							: {}),
					...(batchAlertLevel !== "__unchanged__"
						? { alertLevel: batchAlertLevel as AlertLevel }
						: {}),
				};
				await onTriageTask(id, payload);
			}
			setSelectedIds(new Set());
			setBatchWaitingOn("");
			setBatchFollowUpAt("");
			setBatchTagsRaw("");
			setBatchScheduled("");
			setBatchDeferUntil("");
			setBatchTodayChoice("__unchanged__");
		} catch (err) {
			setBatchError(err instanceof Error ? err.message : t.inbox.batchFailed);
		} finally {
			setBatchSubmitting(false);
		}
	}

	const selectedCount = [...selectedIds].filter((id) => taskById.has(id)).length;

	return (
		<section className="stack-lg" data-testid="inbox-view">
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2>{t.inbox.title}</h2>
						<p className="muted-text">
							{t.inbox.subtitlePrefix}{" "}
							<span className="mono">{formatAlertLevelLabel(defaultAlertLevel, lang)}</span>
						</p>
					</div>
					<div className="btn-row">
						<input
							type="search"
							aria-label={t.inbox.searchLabel}
							placeholder={t.inbox.searchPlaceholder}
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							className="search-input"
						/>
						<button type="button" className="btn btn-primary" onClick={onOpenQuickCapture}>
							{t.inbox.quickCaptureBtn}
						</button>
					</div>
				</div>

				{inboxTasks.length > 0 ? (
					<form onSubmit={(e) => void handleBatchSubmit(e)} className="batch-box" data-testid="inbox-batch-form">
						<div className="batch-header">
							<div className="btn-row">
								<button type="button" className="btn btn-ghost btn-sm" onClick={selectAllVisible}>
									{t.inbox.selectAll(inboxTasks.length)}
								</button>
								{selectedCount > 0 ? (
									<button type="button" className="btn btn-ghost btn-sm" onClick={clearSelection}>
										{t.inbox.clearCount(selectedCount)}
									</button>
								) : null}
								<span className="mono">{t.inbox.selectedCount(selectedCount)}</span>
							</div>
							<button
								type="submit"
								className="btn btn-primary btn-sm"
								disabled={batchSubmitting || selectedCount === 0}
							>
								{batchSubmitting ? t.inbox.applying : t.inbox.batchApply(selectedCount)}
							</button>
						</div>

						<div className="batch-fields">
							<div>
								<label htmlFor="batch-status" className="field-label">
									{t.inbox.targetStatus}
								</label>
								<select
									id="batch-status"
									value={batchStatus}
									onChange={(e) => setBatchStatus(e.target.value as TriageTargetStatus)}
								>
									<option value="Active">{t.taskStatus.Active}</option>
									<option value="Waiting">{t.taskStatus.Waiting}</option>
									<option value="Someday">{t.taskStatus.Someday}</option>
									<option value="Dropped">{t.taskStatus.Dropped}</option>
								</select>
							</div>

							{batchStatus === "Waiting" ? (
								<>
									<div>
										<label htmlFor="batch-waiting-on" className="field-label">
											{t.inbox.waitingOnRequired}
										</label>
										<input
											id="batch-waiting-on"
											type="text"
											placeholder={t.inbox.waitingOnPlaceholder}
											value={batchWaitingOn}
											onChange={(e) => setBatchWaitingOn(e.target.value)}
										/>
									</div>
									<div>
										<label htmlFor="batch-follow-up" className="field-label">
											{t.inbox.followUpAt}
										</label>
										<DateTimePicker
											id="batch-follow-up"
											value={batchFollowUpAt}
											tz={clock.tz}
											referenceDate={clock.localDate}
											ariaLabel={t.inbox.followUpAt}
											onChange={setBatchFollowUpAt}
										/>
									</div>
								</>
							) : null}

							{batchStatus === "Dropped" ? (
								<div>
									<label htmlFor="batch-drop-reason" className="field-label">
										{t.inbox.dropReasonLabel}
									</label>
									<select
										id="batch-drop-reason"
										value={batchDropReason}
										onChange={(e) => setBatchDropReason(e.target.value as DropReason)}
									>
										<option value="cancelled">{t.dropReason.cancelled}</option>
										<option value="handed_off">{t.dropReason.handed_off}</option>
										<option value="superseded">{t.dropReason.superseded}</option>
									</select>
								</div>
							) : null}

							<div>
								<label htmlFor="batch-project" className="field-label">
									{t.inbox.project}
								</label>
								<select
									id="batch-project"
									value={batchProjectId}
									onChange={(e) => {
										setBatchProjectId(e.target.value);
										if (e.target.value !== "__unchanged__" && e.target.value !== "") {
											setBatchAreaId("__unchanged__");
										}
									}}
								>
									<option value="__unchanged__">{t.common.keepUnchanged}</option>
									<option value="">{t.common.none}</option>
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="batch-area" className="field-label">
									{t.inbox.area}
								</label>
								<select
									id="batch-area"
									value={batchAreaId}
									disabled={batchProjectId !== "__unchanged__" && batchProjectId !== ""}
									onChange={(e) => setBatchAreaId(e.target.value)}
								>
									<option value="__unchanged__">{t.common.keepUnchanged}</option>
									<option value="">{t.common.none}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="batch-today-choice" className="field-label">
									{t.inbox.todayCommitment}
								</label>
								<select
									id="batch-today-choice"
									value={batchTodayChoice}
									onChange={(e) => setBatchTodayChoice(e.target.value as BatchTodayChoice)}
								>
									<option value="__unchanged__">{t.inbox.todayCommitKeep}</option>
									<option value="add">{t.inbox.todayCommitAdd}</option>
									<option value="clear">{t.inbox.todayCommitClear}</option>
								</select>
							</div>

							<div>
								<label htmlFor="batch-scheduled" className="field-label">
									{t.inbox.scheduled}
								</label>
								<DatePicker
									id="batch-scheduled"
									value={batchScheduled}
									referenceDate={clock.localDate}
									ariaLabel={t.inbox.scheduled}
									onChange={setBatchScheduled}
								/>
							</div>

							<div>
								<label htmlFor="batch-defer" className="field-label">
									{t.inbox.deferUntil}
								</label>
								<DatePicker
									id="batch-defer"
									value={batchDeferUntil}
									referenceDate={clock.localDate}
									ariaLabel={t.inbox.deferUntil}
									onChange={setBatchDeferUntil}
								/>
							</div>

							<div>
								<label htmlFor="batch-tags" className="field-label">
									{t.inbox.tagsOverride}
								</label>
								<input
									id="batch-tags"
									type="text"
									placeholder={t.quickCapture.tagsPlaceholder}
									value={batchTagsRaw}
									onChange={(e) => setBatchTagsRaw(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="batch-alert" className="field-label">
									{t.inbox.alertLevel}
								</label>
								<select
									id="batch-alert"
									value={batchAlertLevel}
									onChange={(e) => setBatchAlertLevel(e.target.value)}
								>
									<option value="__unchanged__">{t.common.keepUnchanged}</option>
									<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
									<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
									<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
								</select>
							</div>
						</div>

						{batchError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{batchError}
							</div>
						) : null}
					</form>
				) : null}

				{rowError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{rowError}
					</div>
				) : null}

				<PaginatedList
					items={inboxTasks}
					emptyText={t.inbox.emptyText}
					getKey={(tItem) => tItem.id}
					renderItem={(task) => {
						const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
						const area = task.areaId !== null ? areaById.get(task.areaId) : undefined;
						const isEditing = editingTaskId === task.id && editorState !== null;
						const isBusy = busyIds.has(task.id);

						return (
							<div className="task-card" data-testid={`inbox-item-${task.id}`}>
								<div className="task-row">
									<div className="task-main">
										<input
											type="checkbox"
											aria-label={t.inbox.selectItemAria(task.title)}
											checked={selectedIds.has(task.id)}
											onChange={() => toggleSelection(task.id)}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
												<button
													type="button"
													className="task-title-btn"
													onClick={() => onOpenTask(task.id)}
												>
													{task.title}
												</button>
												<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>
													{formatPriorityLabel(task.priority, lang)}
												</span>
												<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>
													{formatAlertLevelLabel(task.alertLevel, lang)}
												</span>
												{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
												{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
												{task.tags.map((tag) => (
													<span key={tag} className="badge badge-tag">
														{tag}
													</span>
												))}
											</div>
											<div className="task-meta-line">
												<span className="mono">
													{t.common.versionPrefix}
													{task.version}
												</span>
												{task.scheduled !== null ? (
													<span>
														{t.inbox.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
													</span>
												) : null}
												{task.deferUntil !== null ? (
													<span>
														{t.inbox.deferLabel}: {formatLocalDate(task.deferUntil, lang)}
													</span>
												) : null}
												{task.committedForDate !== null ? (
													<span>
														{t.inbox.committedLabel}: {formatLocalDate(task.committedForDate, lang)}
													</span>
												) : null}
												{task.hardDeadline !== null ? (
													<span>
														{t.inbox.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
													</span>
												) : null}
											</div>
										</div>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={isBusy}
											onClick={() => void handleQuickActivate(task)}
										>
											{t.inbox.sendToActive}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											onClick={() => openRowEditor(task)}
										>
											{isEditing ? t.inbox.closeBtn : t.inbox.triageBtn}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`edit-task-${task.id}`}
											onClick={() => onOpenTask(task.id)}
										>
											{t.taskEditor.editBtn}
										</button>
									</div>
								</div>

								{isEditing && editorState !== null ? (
									<form
										onSubmit={(e) => void handleRowSave(e, task)}
										className="inline-editor detail-grid"
										data-testid={`inbox-editor-${task.id}`}
									>
										<div>
											<label htmlFor={`triage-status-${task.id}`} className="field-label">
												{t.inbox.targetStatus}
											</label>
											<select
												id={`triage-status-${task.id}`}
												value={editorState.targetStatus}
												onChange={(e) =>
													setEditorState({
														...editorState,
														targetStatus: e.target.value as TriageTargetStatus,
													})
												}
											>
												<option value="Active">{t.taskStatus.Active}</option>
												<option value="Waiting">{t.taskStatus.Waiting}</option>
												<option value="Someday">{t.taskStatus.Someday}</option>
												<option value="Dropped">{t.taskStatus.Dropped}</option>
											</select>
										</div>

										<div>
											<label htmlFor={`triage-priority-${task.id}`} className="field-label">
												{t.inbox.priority}
											</label>
											<select
												id={`triage-priority-${task.id}`}
												value={editorState.priority}
												onChange={(e) =>
													setEditorState({
														...editorState,
														priority: e.target.value as Priority,
													})
												}
											>
												<option value="P1">{formatPriorityLabel("P1", lang)}</option>
												<option value="P2">{formatPriorityLabel("P2", lang)}</option>
												<option value="P3">{formatPriorityLabel("P3", lang)}</option>
											</select>
										</div>

										{editorState.targetStatus === "Waiting" ? (
											<>
												<div>
													<label htmlFor={`triage-wait-${task.id}`} className="field-label">
														{t.inbox.waitingOnRequired}
													</label>
													<input
														id={`triage-wait-${task.id}`}
														type="text"
														value={editorState.waitingOn}
														onChange={(e) =>
															setEditorState({ ...editorState, waitingOn: e.target.value })
														}
													/>
												</div>
												<div>
													<label htmlFor={`triage-followup-${task.id}`} className="field-label">
														{t.inbox.followUpAt}
													</label>
													<DateTimePicker
														id={`triage-followup-${task.id}`}
														value={editorState.followUpAt}
														tz={clock.tz}
														referenceDate={clock.localDate}
														ariaLabel={t.inbox.followUpAt}
														onChange={(nextFollowUp) =>
															setEditorState({ ...editorState, followUpAt: nextFollowUp })
														}
													/>
												</div>
											</>
										) : null}

										{editorState.targetStatus === "Dropped" ? (
											<div>
												<label htmlFor={`triage-drop-${task.id}`} className="field-label">
													{t.inbox.dropReasonLabel}
												</label>
												<select
													id={`triage-drop-${task.id}`}
													value={editorState.dropReason}
													onChange={(e) =>
														setEditorState({
															...editorState,
															dropReason: e.target.value as DropReason,
														})
													}
												>
													<option value="cancelled">{t.dropReason.cancelled}</option>
													<option value="handed_off">{t.dropReason.handed_off}</option>
													<option value="superseded">{t.dropReason.superseded}</option>
												</select>
											</div>
										) : null}

										<div>
											<label htmlFor={`triage-project-${task.id}`} className="field-label">
												{t.inbox.project}
											</label>
											<select
												id={`triage-project-${task.id}`}
												value={editorState.projectId}
												onChange={(e) =>
													setEditorState({
														...editorState,
														projectId: e.target.value,
														areaId: e.target.value ? "" : editorState.areaId,
													})
												}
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
											<label htmlFor={`triage-area-${task.id}`} className="field-label">
												{t.inbox.area}
											</label>
											<select
												id={`triage-area-${task.id}`}
												value={editorState.areaId}
												disabled={editorState.projectId !== ""}
												onChange={(e) =>
													setEditorState({ ...editorState, areaId: e.target.value })
												}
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
											<label htmlFor={`triage-tags-${task.id}`} className="field-label">
												{t.inbox.tags}
											</label>
											<input
												id={`triage-tags-${task.id}`}
												type="text"
												value={editorState.tagsRaw}
												onChange={(e) =>
													setEditorState({ ...editorState, tagsRaw: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`triage-alert-${task.id}`} className="field-label">
												{t.inbox.alertLevel}
											</label>
											<select
												id={`triage-alert-${task.id}`}
												value={editorState.alertLevel}
												onChange={(e) =>
													setEditorState({
														...editorState,
														alertLevel: e.target.value as AlertLevel,
													})
												}
											>
												<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
												<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
												<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
											</select>
										</div>

										<div>
											<label htmlFor={`triage-sched-${task.id}`} className="field-label">
												{t.inbox.scheduled}
											</label>
											<DatePicker
												id={`triage-sched-${task.id}`}
												value={editorState.scheduled}
												referenceDate={clock.localDate}
												ariaLabel={t.inbox.scheduled}
												onChange={(nextSched) =>
													setEditorState({ ...editorState, scheduled: nextSched })
												}
											/>
										</div>

										<div>
											<label htmlFor={`triage-defer-${task.id}`} className="field-label">
												{t.inbox.deferUntil}
											</label>
											<DatePicker
												id={`triage-defer-${task.id}`}
												value={editorState.deferUntil}
												referenceDate={clock.localDate}
												ariaLabel={t.inbox.deferUntil}
												onChange={(nextDefer) =>
													setEditorState({ ...editorState, deferUntil: nextDefer })
												}
											/>
										</div>

										<div>
											<span className="field-label">{t.inbox.todayCommitment}</span>
											<button
												type="button"
												id={`triage-today-${task.id}`}
												data-testid={`triage-today-${task.id}`}
												aria-pressed={editorState.commitToToday}
												className={`btn btn-sm ${editorState.commitToToday ? "btn-primary" : "btn-ghost"}`}
												onClick={() =>
													setEditorState({
														...editorState,
														commitToToday: !editorState.commitToToday,
													})
												}
											>
												{editorState.commitToToday
													? t.todayToggle.removeFromToday
													: t.todayToggle.addToToday}
											</button>
										</div>

										<div>
											<label htmlFor={`triage-lead-${task.id}`} className="field-label">
												{t.inbox.warningLeadDays}
											</label>
											<input
												id={`triage-lead-${task.id}`}
												type="number"
												min={0}
												value={editorState.warningLeadDays}
												onChange={(e) =>
													setEditorState({
														...editorState,
														warningLeadDays: e.target.value,
													})
												}
											/>
										</div>

										<div className="span-2">
											<DeadlineEditor
												idPrefix={`triage-dl-${task.id}`}
												value={editorState.deadline}
												referenceDate={clock.localDate}
												onChange={(next) => setEditorState({ ...editorState, deadline: next })}
											/>
										</div>

										<div className="span-2 btn-row-end">
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => openRowEditor(task)}
											>
												{t.common.cancel}
											</button>
											<button type="submit" className="btn btn-primary btn-sm" disabled={isBusy}>
												{t.inbox.applyTriage}
											</button>
										</div>
									</form>
								) : null}
							</div>
						);
					}}
				/>
			</div>
		</section>
	);
}
