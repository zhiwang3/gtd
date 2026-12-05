import { useMemo, useState, type FormEvent } from "react";
import {
	formatDeadlineSummary,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type DropReason,
	type Priority,
	type Project,
	type ProjectId,
	type Task,
	type TaskId,
	type TaskStatus,
} from "@gtd/domain";
import type { TriageTaskPayload } from "../api.js";
import {
	createEmptyDeadlineDraft,
	deadlineToDraft,
	parseDeadlineDraft,
	parseLocalDateTimeToIsoUtc,
	parseOptionalPlainDateField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel: AlertLevel;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onOpenQuickCapture: () => void;
}

type TriageTargetStatus = "Active" | "Waiting" | "Someday" | "Dropped";

interface TriageEditorState {
	readonly targetStatus: TriageTargetStatus;
	readonly waitingOn: string;
	readonly followUpAt: string;
	readonly dropReason: DropReason;
	readonly projectId: string;
	readonly areaId: string;
	readonly tagsRaw: string;
	readonly priority: Priority;
	readonly scheduled: string;
	readonly deferUntil: string;
	readonly committedForDate: string;
	readonly warningLeadDays: string;
	readonly alertLevel: AlertLevel;
	readonly deadline: DeadlineDraft;
}

function createEditorStateFromTask(task: Task, defaultTz: string): TriageEditorState {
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
		committedForDate: task.committedForDate ?? "",
		warningLeadDays: task.warningLeadDays !== null ? String(task.warningLeadDays) : "",
		alertLevel: task.alertLevel,
		deadline: deadlineToDraft(task.hardDeadline, defaultTz),
	};
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel,
	onTriageTask,
	onOpenQuickCapture,
}: InboxViewProps) {
	const [search, setSearch] = useState("");
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [editingTaskId, setEditingTaskId] = useState<TaskId | null>(null);
	const [editorState, setEditorState] = useState<TriageEditorState | null>(null);
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());

	// Batch triage form state
	const [batchStatus, setBatchStatus] = useState<TriageTargetStatus>("Active");
	const [batchWaitingOn, setBatchWaitingOn] = useState("");
	const [batchFollowUpAt, setBatchFollowUpAt] = useState("");
	const [batchDropReason, setBatchDropReason] = useState<DropReason>("cancelled");
	const [batchProjectId, setBatchProjectId] = useState<string>("__unchanged__");
	const [batchAreaId, setBatchAreaId] = useState<string>("__unchanged__");
	const [batchTagsRaw, setBatchTagsRaw] = useState("");
	const [batchScheduled, setBatchScheduled] = useState("");
	const [batchDeferUntil, setBatchDeferUntil] = useState("");
	const [batchCommitDate, setBatchCommitDate] = useState("");
	const [batchAlertLevel, setBatchAlertLevel] = useState<string>("__unchanged__");
	const [batchError, setBatchError] = useState<string | null>(null);
	const [batchSubmitting, setBatchSubmitting] = useState(false);

	const openProjects = useMemo(
		() =>
			projects.filter(
				(p) => p.deletedAt === null && p.conflictOf === null && (p.status === "Active" || p.status === "OnHold"),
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
				(t) =>
					t.deletedAt === null &&
					t.conflictOf === null &&
					t.lifecycle.status === "Inbox" &&
					(needle === "" ||
						t.title.toLowerCase().includes(needle) ||
						t.tags.some((tag) => tag.toLowerCase().includes(needle))),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

	const taskById = useMemo(() => new Map(inboxTasks.map((t) => [t.id, t])), [inboxTasks]);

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
		setSelectedIds(new Set(inboxTasks.map((t) => t.id)));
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
			setRowError(err instanceof Error ? err.message : "Failed to move task to Active.");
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
		setEditorState(createEditorStateFromTask(task, clock.tz));
		setRowError(null);
	}

	async function handleRowSave(e: FormEvent, task: Task): Promise<void> {
		e.preventDefault();
		if (editorState === null) {
			return;
		}

		if (editorState.targetStatus === "Waiting" && editorState.waitingOn.trim().length === 0) {
			setRowError("Waiting status requires non-empty Waiting On (INV-02).");
			return;
		}
		const followUpRes = parseLocalDateTimeToIsoUtc(editorState.followUpAt, clock.tz, "Follow-up at");
		if (!followUpRes.ok) {
			setRowError(followUpRes.error);
			return;
		}
		const tagsRes = parseTagsInput(editorState.tagsRaw);
		if (!tagsRes.ok) {
			setRowError(tagsRes.error);
			return;
		}
		const schedRes = parseOptionalPlainDateField(editorState.scheduled, "Scheduled");
		if (!schedRes.ok) {
			setRowError(schedRes.error);
			return;
		}
		const deferRes = parseOptionalPlainDateField(editorState.deferUntil, "Defer until");
		if (!deferRes.ok) {
			setRowError(deferRes.error);
			return;
		}
		const commitRes = parseOptionalPlainDateField(editorState.committedForDate, "Committed for date");
		if (!commitRes.ok) {
			setRowError(commitRes.error);
			return;
		}
		const dlRes = parseDeadlineDraft(editorState.deadline);
		if (!dlRes.ok) {
			setRowError(dlRes.error);
			return;
		}
		const leadTrimmed = editorState.warningLeadDays.trim();
		let warningLeadDays: number | null = null;
		if (leadTrimmed.length > 0) {
			if (!/^\d+$/.test(leadTrimmed)) {
				setRowError("Warning lead days must be a non-negative integer.");
				return;
			}
			warningLeadDays = Number(leadTrimmed);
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
							followUpAt: followUpRes.value,
						}
					: {}),
				...(editorState.targetStatus === "Dropped"
					? { dropReason: editorState.dropReason }
					: {}),
				projectId: editorState.projectId ? (editorState.projectId as ProjectId) : null,
				areaId: editorState.projectId ? null : editorState.areaId ? (editorState.areaId as AreaId) : null,
				tags: tagsRes.tags,
				priority: editorState.priority,
				scheduled: schedRes.value,
				deferUntil: deferRes.value,
				committedForDate: commitRes.value,
				hardDeadline: dlRes.value,
				warningLeadDays,
				alertLevel: editorState.alertLevel,
			};
			await onTriageTask(task.id, payload);
			setEditingTaskId(null);
			setEditorState(null);
		} catch (err) {
			setRowError(err instanceof Error ? err.message : "Failed to triage task.");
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
			setBatchError("Select at least one Inbox item first.");
			return;
		}
		if (batchStatus === "Waiting" && batchWaitingOn.trim().length === 0) {
			setBatchError("Waiting status requires non-empty Waiting On (INV-02).");
			return;
		}
		const followUpRes = parseLocalDateTimeToIsoUtc(batchFollowUpAt, clock.tz, "Batch follow-up at");
		if (!followUpRes.ok) {
			setBatchError(followUpRes.error);
			return;
		}
		const tagsRes =
			batchTagsRaw.trim().length > 0 ? parseTagsInput(batchTagsRaw) : { ok: true as const, tags: null };
		if (!tagsRes.ok) {
			setBatchError(tagsRes.error);
			return;
		}
		const schedRes = parseOptionalPlainDateField(batchScheduled, "Batch scheduled");
		if (!schedRes.ok) {
			setBatchError(schedRes.error);
			return;
		}
		const deferRes = parseOptionalPlainDateField(batchDeferUntil, "Batch defer until");
		if (!deferRes.ok) {
			setBatchError(deferRes.error);
			return;
		}
		const commitRes = parseOptionalPlainDateField(batchCommitDate, "Batch commit date");
		if (!commitRes.ok) {
			setBatchError(commitRes.error);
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
						? { waitingOn: batchWaitingOn.trim(), followUpAt: followUpRes.value }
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
					...(schedRes.value !== null ? { scheduled: schedRes.value } : {}),
					...(deferRes.value !== null ? { deferUntil: deferRes.value } : {}),
					...(commitRes.value !== null ? { committedForDate: commitRes.value } : {}),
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
			setBatchCommitDate("");
		} catch (err) {
			setBatchError(err instanceof Error ? err.message : "Batch triage failed.");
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
						<h2>Inbox Triage</h2>
						<p className="muted-text">
							Clarify captured items into Active, Waiting, Someday, or Dropped. Default alert level:{" "}
							<span className="mono">{defaultAlertLevel}</span>.
						</p>
					</div>
					<div className="btn-row">
						<input
							type="search"
							aria-label="Filter inbox tasks"
							placeholder="Search inbox..."
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							className="search-input"
						/>
						<button type="button" className="btn btn-primary" onClick={onOpenQuickCapture}>
							Quick Capture (c)
						</button>
					</div>
				</div>

				{inboxTasks.length > 0 ? (
					<form onSubmit={(e) => void handleBatchSubmit(e)} className="batch-box" data-testid="inbox-batch-form">
						<div className="batch-header">
							<div className="btn-row">
								<button type="button" className="btn btn-ghost btn-sm" onClick={selectAllVisible}>
									Select all ({inboxTasks.length})
								</button>
								{selectedCount > 0 ? (
									<button type="button" className="btn btn-ghost btn-sm" onClick={clearSelection}>
										Clear ({selectedCount})
									</button>
								) : null}
								<span className="mono">{selectedCount} selected</span>
							</div>
							<button
								type="submit"
								className="btn btn-primary btn-sm"
								disabled={batchSubmitting || selectedCount === 0}
							>
								{batchSubmitting ? "Applying..." : `Batch Triage (${selectedCount})`}
							</button>
						</div>

						<div className="batch-fields">
							<div>
								<label htmlFor="batch-status" className="field-label">
									Target Status
								</label>
								<select
									id="batch-status"
									value={batchStatus}
									onChange={(e) => setBatchStatus(e.target.value as TriageTargetStatus)}
								>
									<option value="Active">Active</option>
									<option value="Waiting">Waiting</option>
									<option value="Someday">Someday</option>
									<option value="Dropped">Dropped</option>
								</select>
							</div>

							{batchStatus === "Waiting" ? (
								<>
									<div>
										<label htmlFor="batch-waiting-on" className="field-label">
											Waiting On *
										</label>
										<input
											id="batch-waiting-on"
											type="text"
											placeholder="Who or what..."
											value={batchWaitingOn}
											onChange={(e) => setBatchWaitingOn(e.target.value)}
										/>
									</div>
									<div>
										<label htmlFor="batch-follow-up" className="field-label">
											Follow-up At
										</label>
										<input
											id="batch-follow-up"
											type="text"
											placeholder="YYYY-MM-DDTHH:MM"
											value={batchFollowUpAt}
											onChange={(e) => setBatchFollowUpAt(e.target.value)}
										/>
									</div>
								</>
							) : null}

							{batchStatus === "Dropped" ? (
								<div>
									<label htmlFor="batch-drop-reason" className="field-label">
										Drop Reason *
									</label>
									<select
										id="batch-drop-reason"
										value={batchDropReason}
										onChange={(e) => setBatchDropReason(e.target.value as DropReason)}
									>
										<option value="cancelled">cancelled</option>
										<option value="handed_off">handed_off</option>
										<option value="superseded">superseded</option>
									</select>
								</div>
							) : null}

							<div>
								<label htmlFor="batch-project" className="field-label">
									Project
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
									<option value="__unchanged__">Keep unchanged</option>
									<option value="">None</option>
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="batch-area" className="field-label">
									Area
								</label>
								<select
									id="batch-area"
									value={batchAreaId}
									disabled={batchProjectId !== "__unchanged__" && batchProjectId !== ""}
									onChange={(e) => setBatchAreaId(e.target.value)}
								>
									<option value="__unchanged__">Keep unchanged</option>
									<option value="">None</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="batch-commit" className="field-label">
									Commit for Date
								</label>
								<input
									id="batch-commit"
									type="date"
									value={batchCommitDate}
									onChange={(e) => setBatchCommitDate(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="batch-scheduled" className="field-label">
									Scheduled
								</label>
								<input
									id="batch-scheduled"
									type="date"
									value={batchScheduled}
									onChange={(e) => setBatchScheduled(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="batch-defer" className="field-label">
									Defer Until
								</label>
								<input
									id="batch-defer"
									type="date"
									value={batchDeferUntil}
									onChange={(e) => setBatchDeferUntil(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="batch-tags" className="field-label">
									Tags (override)
								</label>
								<input
									id="batch-tags"
									type="text"
									placeholder="@5min, office"
									value={batchTagsRaw}
									onChange={(e) => setBatchTagsRaw(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="batch-alert" className="field-label">
									Alert Level
								</label>
								<select
									id="batch-alert"
									value={batchAlertLevel}
									onChange={(e) => setBatchAlertLevel(e.target.value)}
								>
									<option value="__unchanged__">Keep unchanged</option>
									<option value="Silent">Silent</option>
									<option value="Nudge">Nudge</option>
									<option value="Critical">Critical</option>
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
					emptyText="Inbox is clear. Press c or Ctrl+K anytime to capture."
					getKey={(t) => t.id}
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
											aria-label={`Select ${task.title}`}
											checked={selectedIds.has(task.id)}
											onChange={() => toggleSelection(task.id)}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>
													{task.priority}
												</span>
												<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>
													{task.alertLevel}
												</span>
												{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
												{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
												{task.tags.map((tag) => (
													<span key={tag} className="badge badge-tag">
														{tag}
													</span>
												))}
											</div>
											<div className="task-meta-line mono">
												<span>v{task.version}</span>
												{task.scheduled !== null ? <span>sched {task.scheduled}</span> : null}
												{task.committedForDate !== null ? (
													<span>commit {task.committedForDate}</span>
												) : null}
												{task.hardDeadline !== null ? (
													<span>due {formatDeadlineSummary(task.hardDeadline, clock)}</span>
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
											Send to Active
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											onClick={() => openRowEditor(task)}
										>
											{isEditing ? "Close" : "Triage..."}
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
												Target Status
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
												<option value="Active">Active</option>
												<option value="Waiting">Waiting</option>
												<option value="Someday">Someday</option>
												<option value="Dropped">Dropped</option>
											</select>
										</div>

										<div>
											<label htmlFor={`triage-priority-${task.id}`} className="field-label">
												Priority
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
												<option value="P1">P1</option>
												<option value="P2">P2</option>
												<option value="P3">P3</option>
											</select>
										</div>

										{editorState.targetStatus === "Waiting" ? (
											<>
												<div>
													<label htmlFor={`triage-wait-${task.id}`} className="field-label">
														Waiting On *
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
														Follow-up At
													</label>
													<input
														id={`triage-followup-${task.id}`}
														type="text"
														placeholder="YYYY-MM-DDTHH:MM"
														value={editorState.followUpAt}
														onChange={(e) =>
															setEditorState({ ...editorState, followUpAt: e.target.value })
														}
													/>
												</div>
											</>
										) : null}

										{editorState.targetStatus === "Dropped" ? (
											<div>
												<label htmlFor={`triage-drop-${task.id}`} className="field-label">
													Drop Reason *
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
													<option value="cancelled">cancelled</option>
													<option value="handed_off">handed_off</option>
													<option value="superseded">superseded</option>
												</select>
											</div>
										) : null}

										<div>
											<label htmlFor={`triage-project-${task.id}`} className="field-label">
												Project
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
												<option value="">None</option>
												{openProjects.map((p) => (
													<option key={p.id} value={p.id}>
														{p.title}
													</option>
												))}
											</select>
										</div>

										<div>
											<label htmlFor={`triage-area-${task.id}`} className="field-label">
												Area
											</label>
											<select
												id={`triage-area-${task.id}`}
												value={editorState.areaId}
												disabled={editorState.projectId !== ""}
												onChange={(e) =>
													setEditorState({ ...editorState, areaId: e.target.value })
												}
											>
												<option value="">None</option>
												{liveAreas.map((a) => (
													<option key={a.id} value={a.id}>
														{a.name}
													</option>
												))}
											</select>
										</div>

										<div>
											<label htmlFor={`triage-tags-${task.id}`} className="field-label">
												Tags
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
												Alert Level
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
												<option value="Silent">Silent</option>
												<option value="Nudge">Nudge</option>
												<option value="Critical">Critical</option>
											</select>
										</div>

										<div>
											<label htmlFor={`triage-sched-${task.id}`} className="field-label">
												Scheduled
											</label>
											<input
												id={`triage-sched-${task.id}`}
												type="date"
												value={editorState.scheduled}
												onChange={(e) =>
													setEditorState({ ...editorState, scheduled: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`triage-defer-${task.id}`} className="field-label">
												Defer until
											</label>
											<input
												id={`triage-defer-${task.id}`}
												type="date"
												value={editorState.deferUntil}
												onChange={(e) =>
													setEditorState({ ...editorState, deferUntil: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`triage-commit-${task.id}`} className="field-label">
												Commit for date
											</label>
											<input
												id={`triage-commit-${task.id}`}
												type="date"
												value={editorState.committedForDate}
												onChange={(e) =>
													setEditorState({
														...editorState,
														committedForDate: e.target.value,
													})
												}
											/>
										</div>

										<div>
											<label htmlFor={`triage-lead-${task.id}`} className="field-label">
												Warning lead days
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
												onChange={(next) => setEditorState({ ...editorState, deadline: next })}
											/>
										</div>

										<div className="span-2 btn-row-end">
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => openRowEditor(task)}
											>
												Cancel
											</button>
											<button type="submit" className="btn btn-primary btn-sm" disabled={isBusy}>
												Apply Triage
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
