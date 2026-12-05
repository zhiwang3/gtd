import { useMemo, useState, type FormEvent } from "react";
import {
	addCalendarDays,
	type Area,
	type ClockContext,
	type DropReason,
	type IsoUtc,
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
	formatAlertLevelLabel,
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	formatLocalizedWorkItemAge,
	formatPriorityLabel,
	useI18n,
} from "../i18n.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { PaginatedList } from "./PaginatedList.js";

export interface TodayViewProps {
	readonly today: TodayWindow;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddToToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onRemoveFromToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onBatchOverdueTriage: (items: readonly BatchOverdueTriagePayloadItem[]) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

type PromptKind =
	| { readonly kind: "wait"; readonly task: Task }
	| { readonly kind: "drop"; readonly task: Task };

type BatchOverdueKind = "reschedule" | "defer" | "wait" | "someday" | "done" | "skip" | "drop";
type RescheduleMode = "today" | "scheduled";

export function TodayView({
	today,
	projects,
	areas,
	clock,
	onTransitionTask,
	onAddToToday,
	onRemoveFromToday,
	onBatchOverdueTriage,
	onOpenTask,
}: TodayViewProps) {
	const { lang, t } = useI18n();
	const [areaFilter, setAreaFilter] = useState<string>(today.activeAreaId ?? "__all__");
	const [tagFilter, setTagFilter] = useState<string>("__all__");
	const [prompt, setPrompt] = useState<PromptKind | null>(null);
	const [waitOn, setWaitOn] = useState("");
	const [waitFollowUp, setWaitFollowUp] = useState<IsoUtc | "">("");
	const [dropReason, setDropReason] = useState<DropReason>("cancelled");
	const [seriesAction, setSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyTaskId, setBusyTaskId] = useState<TaskId | null>(null);

	// Batch overdue triage state
	const [selectedOverdue, setSelectedOverdue] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [overdueKind, setOverdueKind] = useState<BatchOverdueKind>("reschedule");
	const [rescheduleMode, setRescheduleMode] = useState<RescheduleMode>("today");
	const [overdueScheduledDate, setOverdueScheduledDate] = useState<PlainDate | "">(() =>
		addCalendarDays(today.localDate, 1),
	);
	const [overdueDeferDate, setOverdueDeferDate] = useState<PlainDate | "">(() =>
		addCalendarDays(today.localDate, 1),
	);
	const [overdueWaitOn, setOverdueWaitOn] = useState("");
	const [overdueWaitFollowUp, setOverdueWaitFollowUp] = useState<IsoUtc | "">("");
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
			for (const tg of item.task.tags) tags.add(tg);
		}
		for (const s of today.scheduledDueItems) {
			for (const tg of s.task.tags) tags.add(tg);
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
				setActionError(t.inbox.waitingOnError);
				return;
			}
			await runTaskAction(task.id, async () => {
				await onTransitionTask(task.id, {
					targetStatus: "Waiting",
					expectedVersion: task.version,
					waitingOn: waitOn.trim(),
					followUpAt: waitFollowUp === "" ? null : waitFollowUp,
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
		}
	}

	async function handleBatchOverdueSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const targetItems = overdueItems.filter((item) => selectedOverdue.has(item.task.id));
		if (targetItems.length === 0) {
			setOverdueError(t.today.selectOverdueError);
			return;
		}

		let action: OverdueTriageAction;
		switch (overdueKind) {
			case "reschedule": {
				if (rescheduleMode === "today") {
					action = { kind: "reschedule", committedForDate: today.localDate };
				} else {
					if (overdueScheduledDate === "") {
						setOverdueError(t.today.scheduledDateError);
						return;
					}
					action = {
						kind: "reschedule",
						committedForDate: null,
						scheduled: overdueScheduledDate,
					};
				}
				break;
			}
			case "defer": {
				if (overdueDeferDate === "") {
					setOverdueError(t.today.deferDateError);
					return;
				}
				action = { kind: "defer", deferUntil: overdueDeferDate };
				break;
			}
			case "wait": {
				if (overdueWaitOn.trim().length === 0) {
					setOverdueError(t.today.waitError);
					return;
				}
				action = {
					kind: "wait",
					waitingOn: overdueWaitOn.trim(),
					followUpAt: overdueWaitFollowUp === "" ? null : overdueWaitFollowUp,
				};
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
				<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>
					{formatPriorityLabel(task.priority, lang)}
				</span>
				<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>
					{formatAlertLevelLabel(task.alertLevel, lang)}
				</span>
				{task.recurrenceRuleId !== null ? (
					<span className="badge badge-info">{t.today.recurringBadge}</span>
				) : null}
				{task.tags.map((tg) => (
					<span key={tg} className="badge badge-tag">
						{tg}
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
							aria-label={t.today.waitingOnAria}
							placeholder={t.today.waitingOnPlaceholder}
							value={waitOn}
							onChange={(e) => setWaitOn(e.target.value)}
						/>
						<DateTimePicker
							value={waitFollowUp}
							tz={clock.tz}
							referenceDate={clock.localDate}
							ariaLabel={t.today.followUpAt}
							onChange={setWaitFollowUp}
						/>
					</>
				) : null}
				{prompt.kind === "drop" ? (
					<>
						<select
							aria-label={t.today.dropReasonAria}
							value={dropReason}
							onChange={(e) => setDropReason(e.target.value as DropReason)}
						>
							<option value="cancelled">{t.dropReason.cancelled}</option>
							<option value="handed_off">{t.dropReason.handed_off}</option>
							<option value="superseded">{t.dropReason.superseded}</option>
						</select>
						{prompt.task.recurrenceRuleId !== null ? (
							<select
								aria-label={t.today.seriesActionAria}
								value={seriesAction}
								onChange={(e) => setSeriesAction(e.target.value as SeriesEndAction)}
							>
								<option value="advance_next">{t.seriesAction.advance_next}</option>
								<option value="end_series">{t.seriesAction.end_series}</option>
							</select>
						) : null}
					</>
				) : null}
				<div className="btn-row">
					<button type="submit" className="btn btn-primary btn-sm" disabled={busyTaskId === taskId}>
						{t.common.confirm}
					</button>
					<button type="button" className="btn btn-ghost btn-sm" onClick={() => setPrompt(null)}>
						{t.common.cancel}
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
						<h2>{t.today.title}</h2>
						<p className="muted-text">
							{t.today.localDateLine(formatLocalDate(today.localDate, lang), clock.tz)}
						</p>
					</div>
					<div className="wip-meter" data-testid="wip-meter">
						<div className="wip-meter-labels">
							<span>{t.today.softWip}</span>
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
						<strong>{t.today.wipWarning(today.wipCount, today.wipCap)}</strong>
					</div>
				) : null}

				<div className="filter-bar">
					<div className="chip-group" role="group" aria-label={t.today.areaFilterAria}>
						<button
							type="button"
							className={`chip ${areaFilter === "__all__" ? "chip-active" : ""}`}
							onClick={() => setAreaFilter("__all__")}
						>
							{t.today.allAreas}
						</button>
						{today.activeAreaId !== null ? (
							<button
								type="button"
								className={`chip ${areaFilter === "__focus__" ? "chip-active" : ""}`}
								onClick={() => setAreaFilter("__focus__")}
							>
								{t.today.activeFocus(areaById.get(today.activeAreaId)?.name ?? "")}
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

					<div className="chip-group" role="group" aria-label={t.today.tagFilterAria}>
						<button
							type="button"
							className={`chip ${tagFilter === "__all__" ? "chip-active" : ""}`}
							onClick={() => setTagFilter("__all__")}
						>
							{t.today.allTags}
						</button>
						{availableTags.map((tg) => (
							<button
								key={tg}
								type="button"
								className={`chip ${tagFilter === tg ? "chip-active" : ""}`}
								onClick={() => setTagFilter(tg)}
							>
								{tg}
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
					<h3>{t.today.inProgressHeading(inProgressItems.length)}</h3>
				</div>
				<PaginatedList
					items={inProgressItems}
					emptyText={t.today.inProgressEmpty}
					getKey={(item) => item.task.id}
					renderItem={(item: TodayWindowItem) => {
						const { task } = item;
						const stateEnteredAt =
							task.lifecycle.status === "InProgress" ? task.lifecycle.stateEnteredAt : task.updatedAt;
						const busy = busyTaskId === task.id;

						return (
							<div className="task-card" data-testid={`today-item-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<button
												type="button"
												className="task-title-btn"
												onClick={() => onOpenTask(task.id)}
											>
												{task.title}
											</button>
											<span className="badge badge-active">{t.taskStatus.InProgress}</span>
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line">
											<span>
												{t.today.ageLabel}:{" "}
												{formatLocalizedWorkItemAge(task.firstStartedAt, stateEnteredAt, clock.nowUtc, lang)}
											</span>
											{task.hardDeadline !== null ? (
												<span>
													{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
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
											{t.today.pause}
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
											{t.today.wait}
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
											{t.today.done}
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
												{t.today.skip}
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
											{t.today.drop}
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
								{renderPromptForm(task.id)}
							</div>
						);
					}}
				/>
			</div>

			{/* Committed Section */}
			<div className="panel" data-testid="today-committed-section">
				<div className="panel-header">
					<h3>{t.today.committedHeading(committedItems.length)}</h3>
				</div>
				<PaginatedList
					items={committedItems}
					emptyText={t.today.committedEmpty}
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
											<button
												type="button"
												className="task-title-btn"
												onClick={() => onOpenTask(task.id)}
											>
												{task.title}
											</button>
											{availability !== null ? (
												<span className={`badge badge-avail-${availability.toLowerCase()}`}>
													{t.availability[availability]}
												</span>
											) : (
												<span className="badge badge-warn">{t.taskStatus[task.lifecycle.status]}</span>
											)}
											{isAdvanceCommitment && task.committedForDate !== null ? (
												<span className="badge badge-advance" data-testid={`advance-badge-${task.id}`}>
													{t.today.advanceCommitment(formatLocalDate(task.committedForDate, lang))}
												</span>
											) : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line">
											{task.committedForDate !== null ? (
												<span>
													{t.today.committedLabel}: {formatLocalDate(task.committedForDate, lang)}
												</span>
											) : null}
											{task.lifecycle.status === "Waiting" ? (
												<span>
													{t.today.waitingOnLabel}: {task.lifecycle.waitingOn}
													{task.lifecycle.followUpAt !== null
														? ` · ${t.today.followUpLabel}: ${formatDateTime(task.lifecycle.followUpAt, clock.tz, lang)}`
														: ""}
												</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>
													{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
												</span>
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
											{t.today.start}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`today-toggle-${task.id}`}
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onRemoveFromToday(task.id, task.version),
												)
											}
										>
											{t.todayToggle.removeFromToday}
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
											{t.today.done}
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
											{t.today.wait}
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
												{t.today.skip}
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
											{t.today.drop}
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
								{renderPromptForm(task.id)}
							</div>
						);
					}}
				/>
			</div>

			{/* Scheduled Due Pull Candidates */}
			<div className="panel" data-testid="today-scheduled-section">
				<div className="panel-header">
					<h3>{t.today.scheduledHeading(scheduledDueItems.length)}</h3>
				</div>
				<PaginatedList
					items={scheduledDueItems}
					emptyText={t.today.scheduledEmpty}
					getKey={(item) => item.task.id}
					renderItem={(item: TodayScheduledSuggestion) => {
						const { task, isPastDue } = item;
						const busy = busyTaskId === task.id;
						return (
							<div className="task-card" data-testid={`scheduled-candidate-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<button
												type="button"
												className="task-title-btn"
												onClick={() => onOpenTask(task.id)}
											>
												{task.title}
											</button>
											{isPastDue ? <span className="badge badge-warn">{t.today.pastScheduled}</span> : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line">
											{task.scheduled !== null ? (
												<span>
													{t.today.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
												</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>
													{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-testid={`today-toggle-${task.id}`}
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onAddToToday(task.id, task.version),
												)
											}
										>
											{t.todayToggle.addToToday}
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
							</div>
						);
					}}
				/>
			</div>

			{/* Low-Shame Batch Overdue Triage */}
			<div className="panel" data-testid="today-overdue-section">
				<div className="panel-header">
					<div>
						<h3>{t.today.overdueHeading(overdueItems.length)}</h3>
						<p className="muted-text">{t.today.overdueSubtitle}</p>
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
									{t.today.selectAll(overdueItems.length)}
								</button>
								{selectedOverdue.size > 0 ? (
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() => setSelectedOverdue(new Set())}
									>
										{t.common.clear}
									</button>
								) : null}
								<span className="mono">{t.today.selectedCount(selectedOverdue.size)}</span>
							</div>
							<button
								type="submit"
								className="btn btn-primary btn-sm"
								disabled={overdueSubmitting || selectedOverdue.size === 0}
							>
								{overdueSubmitting ? t.today.applying : t.today.applyOverdue}
							</button>
						</div>

						<div className="batch-fields">
							<div>
								<label htmlFor="overdue-action-kind" className="field-label">
									{t.today.actionLabel}
								</label>
								<select
									id="overdue-action-kind"
									value={overdueKind}
									onChange={(e) => setOverdueKind(e.target.value as BatchOverdueKind)}
								>
									<option value="reschedule">{t.today.overdueActions.reschedule}</option>
									<option value="defer">{t.today.overdueActions.defer}</option>
									<option value="wait">{t.today.overdueActions.wait}</option>
									<option value="someday">{t.today.overdueActions.someday}</option>
									<option value="done">{t.today.overdueActions.done}</option>
									<option value="skip">{t.today.overdueActions.skip}</option>
									<option value="drop">{t.today.overdueActions.drop}</option>
								</select>
							</div>

							{overdueKind === "reschedule" ? (
								<>
									<div>
										<label htmlFor="overdue-resched-mode" className="field-label">
											{t.today.rescheduleModeLabel}
										</label>
										<select
											id="overdue-resched-mode"
											value={rescheduleMode}
											onChange={(e) => setRescheduleMode(e.target.value as RescheduleMode)}
										>
											<option value="today">{t.today.rescheduleToToday}</option>
											<option value="scheduled">{t.today.rescheduleToScheduled}</option>
										</select>
									</div>
									{rescheduleMode === "scheduled" ? (
										<div>
											<label htmlFor="overdue-resched-scheduled" className="field-label">
												{t.today.rescheduleScheduledDate}
											</label>
											<DatePicker
												id="overdue-resched-scheduled"
												value={overdueScheduledDate}
												referenceDate={today.localDate}
												ariaLabel={t.today.rescheduleScheduledDate}
												onChange={setOverdueScheduledDate}
											/>
										</div>
									) : null}
								</>
							) : null}

							{overdueKind === "defer" ? (
								<div>
									<label htmlFor="overdue-defer-date" className="field-label">
										{t.today.deferUntil}
									</label>
									<DatePicker
										id="overdue-defer-date"
										value={overdueDeferDate}
										referenceDate={today.localDate}
										ariaLabel={t.today.deferUntil}
										onChange={setOverdueDeferDate}
									/>
								</div>
							) : null}

							{overdueKind === "wait" ? (
								<>
									<div>
										<label htmlFor="overdue-wait-on" className="field-label">
											{t.today.waitingOnRequired}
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
											{t.today.followUpAt}
										</label>
										<DateTimePicker
											id="overdue-wait-follow"
											value={overdueWaitFollowUp}
											tz={clock.tz}
											referenceDate={today.localDate}
											ariaLabel={t.today.followUpAt}
											onChange={setOverdueWaitFollowUp}
										/>
									</div>
								</>
							) : null}

							{overdueKind === "drop" ? (
								<>
									<div>
										<label htmlFor="overdue-drop-reason" className="field-label">
											{t.today.dropReason}
										</label>
										<select
											id="overdue-drop-reason"
											value={overdueDropReason}
											onChange={(e) => setOverdueDropReason(e.target.value as DropReason)}
										>
											<option value="cancelled">{t.dropReason.cancelled}</option>
											<option value="handed_off">{t.dropReason.handed_off}</option>
											<option value="superseded">{t.dropReason.superseded}</option>
										</select>
									</div>
									<div>
										<label htmlFor="overdue-series-action" className="field-label">
											{t.today.seriesAction}
										</label>
										<select
											id="overdue-series-action"
											value={overdueSeriesAction}
											onChange={(e) => setOverdueSeriesAction(e.target.value as SeriesEndAction)}
										>
											<option value="advance_next">{t.seriesAction.advance_next}</option>
											<option value="end_series">{t.seriesAction.end_series}</option>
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
					emptyText={t.today.overdueEmpty}
					getKey={(item) => item.task.id}
					renderItem={(item: TodayOverdueItem) => {
						const { task } = item;
						return (
							<div className="task-card" data-testid={`overdue-item-${task.id}`}>
								<div className="task-row">
									<div className="task-main">
										<input
											type="checkbox"
											aria-label={t.today.selectOverdueAria(task.title)}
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
												<button
													type="button"
													className="task-title-btn"
													onClick={() => onOpenTask(task.id)}
												>
													{task.title}
												</button>
												<span className="badge badge-warn">{t.today.daysOverdue(item.daysOverdue)}</span>
												{renderTodayTaskMeta(task, item.effectiveAreaId)}
											</div>
											<div className="task-meta-line">
												<span>
													{t.today.committedLabel}: {formatLocalDate(item.committedForDate, lang)}
												</span>
												<span>
													{t.today.statusLabel}: {t.taskStatus[task.lifecycle.status]}
												</span>
											</div>
										</div>
									</div>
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
						);
					}}
				/>
			</div>
		</section>
	);
}
