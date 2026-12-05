import { useMemo, useState, type FormEvent } from "react";
import {
	addCalendarDays,
	formatAvailabilityLabel,
	formatDeadlineSummary,
	type Area,
	type ClockContext,
	type DropReason,
	type OverdueTriageAction,
	type PlainDate,
	type Project,
	type SeriesEndAction,
	type Task,
	type TaskId,
	type TodayOverdueItem,
	type TodayScheduledSuggestion,
	type TodayWindow,
	type TodayWindowItem,
} from "@gtd/domain";
import type { BatchOverdueTriagePayloadItem, TransitionTaskPayload } from "../api.js";
import {
	formatWorkItemAge,
	parseLocalDateTimeToIsoUtc,
	parseOptionalPlainDateField,
} from "../validation.js";
import { PaginatedList } from "./PaginatedList.js";

export interface TodayViewProps {
	readonly today: TodayWindow;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onExtendTimebox: (taskId: TaskId, expectedVersion: number, newCapMinutes?: number | null) => Promise<void>;
	readonly onCommitForToday: (
		taskId: TaskId,
		expectedVersion: number,
		committedForDate: PlainDate | null,
	) => Promise<void>;
	readonly onBatchOverdueTriage: (items: readonly BatchOverdueTriagePayloadItem[]) => Promise<void>;
}

type PromptKind =
	| { readonly kind: "wait"; readonly task: Task }
	| { readonly kind: "drop"; readonly task: Task }
	| { readonly kind: "extend"; readonly task: Task };

type BatchOverdueKind = "reschedule" | "defer" | "wait" | "someday" | "done" | "skip" | "drop";

export function TodayView({
	today,
	projects,
	areas,
	clock,
	onTransitionTask,
	onExtendTimebox,
	onCommitForToday,
	onBatchOverdueTriage,
}: TodayViewProps) {
	const [areaFilter, setAreaFilter] = useState<string>(today.activeAreaId ?? "__all__");
	const [tagFilter, setTagFilter] = useState<string>("__all__");
	const [prompt, setPrompt] = useState<PromptKind | null>(null);
	const [waitOn, setWaitOn] = useState("");
	const [waitFollowUp, setWaitFollowUp] = useState("");
	const [dropReason, setDropReason] = useState<DropReason>("cancelled");
	const [seriesAction, setSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [extendCap, setExtendCap] = useState("");
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyTaskId, setBusyTaskId] = useState<TaskId | null>(null);

	// Batch overdue triage state
	const [selectedOverdue, setSelectedOverdue] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [overdueKind, setOverdueKind] = useState<BatchOverdueKind>("reschedule");
	const [overdueRescheduleDate, setOverdueRescheduleDate] = useState<string>(today.localDate);
	const [overdueDeferDate, setOverdueDeferDate] = useState<string>(() =>
		addCalendarDays(today.localDate, 1),
	);
	const [overdueWaitOn, setOverdueWaitOn] = useState("");
	const [overdueWaitFollowUp, setOverdueWaitFollowUp] = useState("");
	const [overdueDropReason, setOverdueDropReason] = useState<DropReason>("cancelled");
	const [overdueSeriesAction, setOverdueSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [overdueError, setOverdueError] = useState<string | null>(null);
	const [overdueSubmitting, setOverdueSubmitting] = useState(false);

	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);
	const liveAreas = useMemo(
		() => areas.filter((a) => a.deletedAt === null && a.conflictOf === null),
		[areas],
	);

	const availableTags = useMemo(() => {
		const tags = new Set<string>(["@5min"]);
		for (const item of today.items) {
			for (const t of item.task.tags) tags.add(t);
		}
		for (const s of today.scheduledDueItems) {
			for (const t of s.task.tags) tags.add(t);
		}
		return [...tags].sort();
	}, [today]);

	function matchesFilters(task: Task, effectiveAreaId: string | null): boolean {
		if (areaFilter === "__focus__" && today.activeAreaId !== null && effectiveAreaId !== today.activeAreaId) {
			return false;
		}
		if (
			areaFilter !== "__all__" &&
			areaFilter !== "__focus__" &&
			effectiveAreaId !== areaFilter
		) {
			return false;
		}
		if (tagFilter !== "__all__" && !task.tags.includes(tagFilter as Task["tags"][number])) {
			return false;
		}
		return true;
	}

	const inProgressItems = useMemo(
		() =>
			today.items.filter(
				(item) =>
					item.task.lifecycle.status === "InProgress" &&
					matchesFilters(item.task, item.effectiveAreaId),
			),
		[today.items, areaFilter, tagFilter, today.activeAreaId],
	);

	const committedItems = useMemo(
		() =>
			today.items.filter(
				(item) =>
					item.task.lifecycle.status !== "InProgress" &&
					matchesFilters(item.task, item.effectiveAreaId),
			),
		[today.items, areaFilter, tagFilter, today.activeAreaId],
	);

	const scheduledDueItems = useMemo(
		() =>
			today.scheduledDueItems.filter((item) => matchesFilters(item.task, item.effectiveAreaId)),
		[today.scheduledDueItems, areaFilter, tagFilter, today.activeAreaId],
	);

	const overdueItems = useMemo(
		() =>
			today.overdueTriageItems.filter((item) => matchesFilters(item.task, item.effectiveAreaId)),
		[today.overdueTriageItems, areaFilter, tagFilter, today.activeAreaId],
	);

	const wipRatioPct =
		today.wipCap > 0 ? Math.min(100, Math.round((today.wipCount / today.wipCap) * 100)) : 100;

	async function runTaskAction(taskId: TaskId, fn: () => Promise<void>): Promise<void> {
		setActionError(null);
		setBusyTaskId(taskId);
		try {
			await fn();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Task action failed.");
		} finally {
			setBusyTaskId(null);
		}
	}

	async function handlePromptSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (prompt === null) return;
		const { task } = prompt;
		if (prompt.kind === "wait") {
			if (waitOn.trim().length === 0) {
				setActionError("Waiting status requires non-empty Waiting On (INV-02).");
				return;
			}
			const followRes = parseLocalDateTimeToIsoUtc(waitFollowUp, clock.tz, "Follow-up at");
			if (!followRes.ok) {
				setActionError(followRes.error);
				return;
			}
			await runTaskAction(task.id, async () => {
				await onTransitionTask(task.id, {
					targetStatus: "Waiting",
					expectedVersion: task.version,
					waitingOn: waitOn.trim(),
					followUpAt: followRes.value,
				});
				setPrompt(null);
				setWaitOn("");
				setWaitFollowUp("");
			});
			return;
		}
		if (prompt.kind === "drop") {
			await runTaskAction(task.id, async () => {
				await onTransitionTask(task.id, {
					targetStatus: "Dropped",
					expectedVersion: task.version,
					dropReason,
					...(task.recurrenceRuleId !== null ? { seriesAction } : {}),
				});
				setPrompt(null);
			});
			return;
		}
		if (prompt.kind === "extend") {
			const trimmed = extendCap.trim();
			let newCap: number | undefined;
			if (trimmed.length > 0) {
				if (!/^\d+$/.test(trimmed) || Number(trimmed) < 1) {
					setActionError("Timebox cap must be a positive integer.");
					return;
				}
				newCap = Number(trimmed);
			}
			await runTaskAction(task.id, async () => {
				await onExtendTimebox(task.id, task.version, newCap);
				setPrompt(null);
				setExtendCap("");
			});
		}
	}

	async function handleBatchOverdueSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const targetItems = overdueItems.filter((item) => selectedOverdue.has(item.task.id));
		if (targetItems.length === 0) {
			setOverdueError("Select at least one overdue item.");
			return;
		}

		let action: OverdueTriageAction;
		switch (overdueKind) {
			case "reschedule": {
				const dateRes = parseOptionalPlainDateField(overdueRescheduleDate, "Reschedule date");
				if (!dateRes.ok || dateRes.value === null) {
					setOverdueError("Reschedule requires a valid YYYY-MM-DD date.");
					return;
				}
				action = { kind: "reschedule", committedForDate: dateRes.value };
				break;
			}
			case "defer": {
				const dateRes = parseOptionalPlainDateField(overdueDeferDate, "Defer until");
				if (!dateRes.ok || dateRes.value === null) {
					setOverdueError("Defer requires a valid YYYY-MM-DD date.");
					return;
				}
				action = { kind: "defer", deferUntil: dateRes.value };
				break;
			}
			case "wait": {
				if (overdueWaitOn.trim().length === 0) {
					setOverdueError("Waiting requires non-empty Waiting On.");
					return;
				}
				const followRes = parseLocalDateTimeToIsoUtc(overdueWaitFollowUp, clock.tz, "Follow-up at");
				if (!followRes.ok) {
					setOverdueError(followRes.error);
					return;
				}
				action = { kind: "wait", waitingOn: overdueWaitOn.trim(), followUpAt: followRes.value };
				break;
			}
			case "someday":
				action = { kind: "someday" };
				break;
			case "done":
				action = { kind: "done" };
				break;
			case "skip":
				action = { kind: "skip" };
				break;
			case "drop":
				action = {
					kind: "drop",
					dropReason: overdueDropReason,
					seriesAction: overdueSeriesAction,
				};
				break;
		}

		const payload: BatchOverdueTriagePayloadItem[] = targetItems.map((item) => {
			if (action.kind === "drop" && item.task.recurrenceRuleId === null) {
				return {
					taskId: item.task.id,
					expectedVersion: item.task.version,
					action: { kind: "drop", dropReason: action.dropReason },
				};
			}
			return {
				taskId: item.task.id,
				expectedVersion: item.task.version,
				action,
			};
		});

		setOverdueError(null);
		setOverdueSubmitting(true);
		try {
			await onBatchOverdueTriage(payload);
			setSelectedOverdue(new Set());
		} catch (err) {
			setOverdueError(err instanceof Error ? err.message : "Batch overdue triage failed.");
		} finally {
			setOverdueSubmitting(false);
		}
	}

	function renderTodayTaskMeta(task: Task, effectiveAreaId: string | null) {
		const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
		const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId as Area["id"]) : undefined;
		return (
			<>
				{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
				{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
				<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>{task.priority}</span>
				<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>{task.alertLevel}</span>
				{task.recurrenceRuleId !== null ? <span className="badge badge-info">Recurring</span> : null}
				{task.tags.map((tag) => (
					<span key={tag} className="badge badge-tag">
						{tag}
					</span>
				))}
			</>
		);
	}

	function renderPromptForm(taskId: TaskId) {
		if (prompt === null || prompt.task.id !== taskId) {
			return null;
		}
		return (
			<form onSubmit={(e) => void handlePromptSubmit(e)} className="inline-editor inline-prompt">
				{prompt.kind === "wait" ? (
					<>
						<input
							type="text"
							aria-label="Waiting on"
							placeholder="Waiting on..."
							value={waitOn}
							onChange={(e) => setWaitOn(e.target.value)}
						/>
						<input
							type="text"
							aria-label="Follow-up timestamp"
							placeholder="Follow-up YYYY-MM-DDTHH:MM (optional)"
							value={waitFollowUp}
							onChange={(e) => setWaitFollowUp(e.target.value)}
						/>
					</>
				) : null}
				{prompt.kind === "drop" ? (
					<>
						<select
							aria-label="Drop reason"
							value={dropReason}
							onChange={(e) => setDropReason(e.target.value as DropReason)}
						>
							<option value="cancelled">cancelled</option>
							<option value="handed_off">handed_off</option>
							<option value="superseded">superseded</option>
						</select>
						{prompt.task.recurrenceRuleId !== null ? (
							<select
								aria-label="Recurrence series action"
								value={seriesAction}
								onChange={(e) => setSeriesAction(e.target.value as SeriesEndAction)}
							>
								<option value="advance_next">advance_next</option>
								<option value="end_series">end_series</option>
							</select>
						) : null}
					</>
				) : null}
				{prompt.kind === "extend" ? (
					<input
						type="number"
						min={1}
						aria-label="New timebox cap minutes"
						placeholder="New cap minutes (blank keeps current)"
						value={extendCap}
						onChange={(e) => setExtendCap(e.target.value)}
					/>
				) : null}
				<div className="btn-row">
					<button type="submit" className="btn btn-primary btn-sm" disabled={busyTaskId === taskId}>
						Confirm
					</button>
					<button type="button" className="btn btn-ghost btn-sm" onClick={() => setPrompt(null)}>
						Cancel
					</button>
				</div>
			</form>
		);
	}

	return (
		<section className="stack-lg" data-testid="today-view">
			{/* WIP Meter + Filter Strip */}
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2>Today Execution</h2>
						<p className="muted-text mono">
							Local date {today.localDate} · {clock.tz}
						</p>
					</div>
					<div className="wip-meter" data-testid="wip-meter">
						<div className="wip-meter-labels">
							<span>Soft WIP</span>
							<span className="mono">
								{today.wipCount} / {today.wipCap}
							</span>
						</div>
						<div className="wip-bar-track">
							<div
								className={`wip-bar-fill ${today.wipExceeded ? "wip-bar-exceeded" : ""}`}
								style={{ width: `${wipRatioPct}%` }}
							/>
						</div>
					</div>
				</div>

				{today.wipExceeded ? (
					<div className="alert-inline alert-warn" role="alert" data-testid="wip-warning-banner">
						<strong>Soft WIP cap exceeded ({today.wipCount} / {today.wipCap}).</strong> Pull carefully — finish, pause, or reschedule commitments rather than overloading Today.
					</div>
				) : null}

				<div className="filter-bar">
					<div className="chip-group" role="group" aria-label="Filter by Area">
						<button
							type="button"
							className={`chip ${areaFilter === "__all__" ? "chip-active" : ""}`}
							onClick={() => setAreaFilter("__all__")}
						>
							All Areas
						</button>
						{today.activeAreaId !== null ? (
							<button
								type="button"
								className={`chip ${areaFilter === "__focus__" ? "chip-active" : ""}`}
								onClick={() => setAreaFilter("__focus__")}
							>
								Active Focus ({areaById.get(today.activeAreaId)?.name ?? "Area"})
							</button>
						) : null}
						{liveAreas.map((area) => (
							<button
								key={area.id}
								type="button"
								className={`chip ${areaFilter === area.id ? "chip-active" : ""}`}
								onClick={() => setAreaFilter(area.id)}
							>
								{area.name}
							</button>
						))}
					</div>

					<div className="chip-group" role="group" aria-label="Filter by Tag">
						<button
							type="button"
							className={`chip ${tagFilter === "__all__" ? "chip-active" : ""}`}
							onClick={() => setTagFilter("__all__")}
						>
							All Tags
						</button>
						{availableTags.map((tag) => (
							<button
								key={tag}
								type="button"
								className={`chip ${tagFilter === tag ? "chip-active" : ""}`}
								onClick={() => setTagFilter(tag)}
							>
								{tag}
							</button>
						))}
					</div>
				</div>

				{actionError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{actionError}
					</div>
				) : null}
			</div>

			{/* InProgress Section */}
			<div className="panel" data-testid="today-inprogress-section">
				<div className="panel-header">
					<h3>In Progress ({inProgressItems.length})</h3>
				</div>
				<PaginatedList
					items={inProgressItems}
					emptyText="No tasks currently InProgress. Start a Ready commitment below."
					getKey={(item) => item.task.id}
					renderItem={(item: TodayWindowItem) => {
						const { task } = item;
						const stateEnteredAt =
							task.lifecycle.status === "InProgress" ? task.lifecycle.stateEnteredAt : task.updatedAt;
						const timeboxBaselineAt =
							task.lifecycle.status === "InProgress" ? task.lifecycle.timeboxBaselineAt : task.updatedAt;
						const elapsedTimeboxMin = Math.floor(
							Math.max(0, Date.parse(clock.nowUtc) - Date.parse(timeboxBaselineAt)) / 60_000,
						);
						const timeboxExceeded =
							task.timeboxCapMinutes !== null && elapsedTimeboxMin >= task.timeboxCapMinutes;
						const busy = busyTaskId === task.id;

						return (
							<div className="task-card" data-testid={`today-item-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{task.title}</span>
											<span className="badge badge-active">InProgress</span>
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line mono">
											<span>Age: {formatWorkItemAge(task.firstStartedAt, stateEnteredAt, clock.nowUtc)}</span>
											{task.timeboxCapMinutes !== null ? (
												<span className={timeboxExceeded ? "text-danger" : ""}>
													Timebox: {elapsedTimeboxMin}m / {task.timeboxCapMinutes}m
												</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>Due: {formatDeadlineSummary(task.hardDeadline, clock)}</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() => {
												setExtendCap(task.timeboxCapMinutes !== null ? String(task.timeboxCapMinutes) : "");
												setPrompt({ kind: "extend", task });
											}}
										>
											Extend Timebox
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "Active",
														expectedVersion: task.version,
													}),
												)
											}
										>
											Pause
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() => {
												setWaitOn("");
												setWaitFollowUp("");
												setPrompt({ kind: "wait", task });
											}}
										>
											Wait
										</button>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "Done",
														expectedVersion: task.version,
													}),
												)
											}
										>
											Done
										</button>
										{task.recurrenceRuleId !== null ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												disabled={busy}
												onClick={() =>
													void runTaskAction(task.id, () =>
														onTransitionTask(task.id, {
															targetStatus: "Skipped",
															expectedVersion: task.version,
														}),
													)
												}
											>
												Skip
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											disabled={busy}
											onClick={() => {
												setDropReason("cancelled");
												setSeriesAction("advance_next");
												setPrompt({ kind: "drop", task });
											}}
										>
											Drop
										</button>
									</div>
								</div>
								{renderPromptForm(task.id)}
							</div>
						);
					}}
				/>
			</div>

			{/* Committed Section */}
			<div className="panel" data-testid="today-committed-section">
				<div className="panel-header">
					<h3>Committed ({committedItems.length})</h3>
				</div>
				<PaginatedList
					items={committedItems}
					emptyText="No committed tasks for Today."
					getKey={(item) => item.task.id}
					renderItem={(item: TodayWindowItem) => {
						const { task, availability, isAdvanceCommitment } = item;
						const busy = busyTaskId === task.id;
						const canStart = availability === "Ready";

						return (
							<div className="task-card" data-testid={`today-item-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{task.title}</span>
											{availability !== null ? (
												<span className={`badge badge-avail-${availability.toLowerCase()}`}>
													{formatAvailabilityLabel(availability)}
												</span>
											) : (
												<span className="badge badge-warn">{task.lifecycle.status}</span>
											)}
											{isAdvanceCommitment ? (
												<span className="badge badge-advance" data-testid={`advance-badge-${task.id}`}>
													Advance Commitment ({task.committedForDate})
												</span>
											) : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line mono">
											{task.committedForDate !== null ? (
												<span>Committed: {task.committedForDate}</span>
											) : null}
											{task.lifecycle.status === "Waiting" ? (
												<span>Waiting on: {task.lifecycle.waitingOn}</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>Due: {formatDeadlineSummary(task.hardDeadline, clock)}</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={busy || !canStart}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "InProgress",
														expectedVersion: task.version,
													}),
												)
											}
										>
											Start
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onCommitForToday(task.id, task.version, null),
												)
											}
										>
											Uncommit
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "Done",
														expectedVersion: task.version,
													}),
												)
											}
										>
											Done
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() => {
												setWaitOn("");
												setWaitFollowUp("");
												setPrompt({ kind: "wait", task });
											}}
										>
											Wait
										</button>
										{task.recurrenceRuleId !== null ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												disabled={busy}
												onClick={() =>
													void runTaskAction(task.id, () =>
														onTransitionTask(task.id, {
															targetStatus: "Skipped",
															expectedVersion: task.version,
														}),
													)
												}
											>
												Skip
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											disabled={busy}
											onClick={() => {
												setDropReason("cancelled");
												setSeriesAction("advance_next");
												setPrompt({ kind: "drop", task });
											}}
										>
											Drop
										</button>
									</div>
								</div>
								{renderPromptForm(task.id)}
							</div>
						);
					}}
				/>
			</div>

			{/* Scheduled Due Pull Candidates */}
			<div className="panel" data-testid="today-scheduled-section">
				<div className="panel-header">
					<h3>Scheduled Due — Pull Candidates ({scheduledDueItems.length})</h3>
				</div>
				<PaginatedList
					items={scheduledDueItems}
					emptyText="No Ready scheduled candidates due today."
					getKey={(item) => item.task.id}
					renderItem={(item: TodayScheduledSuggestion) => {
						const { task, isPastDue } = item;
						const busy = busyTaskId === task.id;
						return (
							<div className="task-card" data-testid={`scheduled-candidate-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{task.title}</span>
											{isPastDue ? <span className="badge badge-warn">Past Scheduled</span> : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line mono">
											<span>Scheduled: {task.scheduled}</span>
											{task.hardDeadline !== null ? (
												<span>Due: {formatDeadlineSummary(task.hardDeadline, clock)}</span>
											) : null}
										</div>
									</div>
									<button
										type="button"
										className="btn btn-primary btn-sm"
										disabled={busy}
										onClick={() =>
											void runTaskAction(task.id, () =>
												onCommitForToday(task.id, task.version, today.localDate),
											)
										}
									>
										Commit to Today
									</button>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Low-Shame Batch Overdue Triage */}
			<div className="panel" data-testid="today-overdue-section">
				<div className="panel-header">
					<div>
						<h3>Low-Shame Overdue Triage ({overdueItems.length})</h3>
						<p className="muted-text">
							Prior commitments from earlier dates. Reset cleanly in batch without penalty.
						</p>
					</div>
				</div>

				{overdueItems.length > 0 ? (
					<form onSubmit={(e) => void handleBatchOverdueSubmit(e)} className="batch-box" data-testid="overdue-triage-form">
						<div className="batch-header">
							<div className="btn-row">
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									onClick={() => setSelectedOverdue(new Set(overdueItems.map((o) => o.task.id)))}
								>
									Select all ({overdueItems.length})
								</button>
								{selectedOverdue.size > 0 ? (
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() => setSelectedOverdue(new Set())}
									>
										Clear
									</button>
								) : null}
								<span className="mono">{selectedOverdue.size} selected</span>
							</div>
							<button
								type="submit"
								className="btn btn-primary btn-sm"
								disabled={overdueSubmitting || selectedOverdue.size === 0}
							>
								{overdueSubmitting ? "Applying..." : "Apply Overdue Triage"}
							</button>
						</div>

						<div className="batch-fields">
							<div>
								<label htmlFor="overdue-action-kind" className="field-label">
									Action
								</label>
								<select
									id="overdue-action-kind"
									value={overdueKind}
									onChange={(e) => setOverdueKind(e.target.value as BatchOverdueKind)}
								>
									<option value="reschedule">reschedule</option>
									<option value="defer">defer</option>
									<option value="wait">wait</option>
									<option value="someday">someday</option>
									<option value="done">done</option>
									<option value="skip">skip</option>
									<option value="drop">drop</option>
								</select>
							</div>

							{overdueKind === "reschedule" ? (
								<div>
									<label htmlFor="overdue-resched-date" className="field-label">
										Committed Date
									</label>
									<input
										id="overdue-resched-date"
										type="date"
										value={overdueRescheduleDate}
										onChange={(e) => setOverdueRescheduleDate(e.target.value)}
									/>
								</div>
							) : null}

							{overdueKind === "defer" ? (
								<div>
									<label htmlFor="overdue-defer-date" className="field-label">
										Defer Until
									</label>
									<input
										id="overdue-defer-date"
										type="date"
										value={overdueDeferDate}
										onChange={(e) => setOverdueDeferDate(e.target.value)}
									/>
								</div>
							) : null}

							{overdueKind === "wait" ? (
								<>
									<div>
										<label htmlFor="overdue-wait-on" className="field-label">
											Waiting On *
										</label>
										<input
											id="overdue-wait-on"
											type="text"
											value={overdueWaitOn}
											onChange={(e) => setOverdueWaitOn(e.target.value)}
										/>
									</div>
									<div>
										<label htmlFor="overdue-wait-follow" className="field-label">
											Follow-up At
										</label>
										<input
											id="overdue-wait-follow"
											type="text"
											placeholder="YYYY-MM-DDTHH:MM"
											value={overdueWaitFollowUp}
											onChange={(e) => setOverdueWaitFollowUp(e.target.value)}
										/>
									</div>
								</>
							) : null}

							{overdueKind === "drop" ? (
								<>
									<div>
										<label htmlFor="overdue-drop-reason" className="field-label">
											Drop Reason
										</label>
										<select
											id="overdue-drop-reason"
											value={overdueDropReason}
											onChange={(e) => setOverdueDropReason(e.target.value as DropReason)}
										>
											<option value="cancelled">cancelled</option>
											<option value="handed_off">handed_off</option>
											<option value="superseded">superseded</option>
										</select>
									</div>
									<div>
										<label htmlFor="overdue-series-action" className="field-label">
											Recurring Series Action
										</label>
										<select
											id="overdue-series-action"
											value={overdueSeriesAction}
											onChange={(e) => setOverdueSeriesAction(e.target.value as SeriesEndAction)}
										>
											<option value="advance_next">advance_next</option>
											<option value="end_series">end_series</option>
										</select>
									</div>
								</>
							) : null}
						</div>

						{overdueError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{overdueError}
							</div>
						) : null}
					</form>
				) : null}

				<PaginatedList
					items={overdueItems}
					emptyText="No overdue commitments."
					getKey={(item) => item.task.id}
					renderItem={(item: TodayOverdueItem) => {
						const { task } = item;
						return (
							<div className="task-card" data-testid={`overdue-item-${task.id}`}>
								<div className="task-row">
									<div className="task-main">
										<input
											type="checkbox"
											aria-label={`Select overdue ${task.title}`}
											checked={selectedOverdue.has(task.id)}
											onChange={() =>
												setSelectedOverdue((prev) => {
													const next = new Set(prev);
													if (next.has(task.id)) next.delete(task.id);
													else next.add(task.id);
													return next;
												})
											}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<span className="badge badge-warn mono">{item.daysOverdue}d overdue</span>
												{renderTodayTaskMeta(task, item.effectiveAreaId)}
											</div>
											<div className="task-meta-line mono">
												<span>Committed for: {item.committedForDate}</span>
												<span>Status: {task.lifecycle.status}</span>
											</div>
										</div>
									</div>
								</div>
							</div>
						);
					}}
				/>
			</div>
		</section>
	);
}
