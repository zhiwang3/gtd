import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
	addCalendarDays,
	resolveLocalDateTimeInTz,
	type Area,
	type ClockContext,
	type IsoUtc,
	type OverdueTriageAction,
	type PlainDate,
	type Project,
	type SeriesEndAction,
	type Task,
	type TaskId,
	type TaskStatus,
	type TodayOverdueItem,
	type TodayScheduledSuggestion,
	type TodayWindow,
	type TodayWindowItem,
} from "@gtd/domain";
import type { BatchOverdueTriagePayloadItem, TransitionTaskPayload } from "../api.js";
import { DEFAULT_BEIJING_TZ, DEFAULT_WAITING_ON, FIXED_AREAS, getAreaLabel } from "../areas.js";
import {
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	useI18n,
} from "../i18n.js";
import { parseDeadlineDraft, type DeadlineDraft } from "../validation.js";
import { AlertColorBar, taskHasDate } from "./AlertColorBar.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface TodayViewProps {
	readonly today: TodayWindow;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddToToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onRemoveFromToday: (
		taskId: TaskId,
		expectedVersion: number,
		currentStatus?: TaskStatus,
	) => Promise<void>;
	readonly onBatchOverdueTriage: (items: readonly BatchOverdueTriagePayloadItem[]) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

type PromptKind =
	| { readonly kind: "wait"; readonly task: Task }
	| { readonly kind: "drop"; readonly task: Task };

type OverdueInlinePrompt =
	| { readonly kind: "reschedule_scheduled"; readonly task: Task }
	| { readonly kind: "reschedule_deadline"; readonly task: Task }
	| { readonly kind: "reschedule_followup"; readonly task: Task }
	| { readonly kind: "wait"; readonly task: Task }
	| { readonly kind: "drop"; readonly task: Task };

type BatchOverdueKind = "reschedule" | "wait" | "someday" | "done" | "drop";
type RescheduleMode = "today" | "scheduled";

function dueKindBadgeClass(dueKind: "scheduled" | "hardDeadline" | "waitingFollowUp"): string {
	switch (dueKind) {
		case "hardDeadline":
			return "badge-danger";
		case "waitingFollowUp":
			return "badge-warn";
		case "scheduled":
			return "badge-info";
	}
}

function overdueKindBadgeClass(overdueKind: "scheduled" | "hardDeadline" | "waitingFollowUp"): string {
	return overdueKind === "hardDeadline" ? "badge-danger" : "badge-warn";
}

export function TodayView({
	today,
	projects,
	areas,
	clock,
	onTransitionTask,
	onAddToToday,
	onRemoveFromToday,
	onBatchOverdueTriage,
	onTogglePriority,
	onOpenTask,
}: TodayViewProps) {
	const { lang, t } = useI18n();
	const [areaFilter, setAreaFilter] = useState<string>(today.activeAreaId ?? "__all__");

	useEffect(() => {
		setAreaFilter(today.activeAreaId ?? "__all__");
	}, [today.activeAreaId]);

	const [prompt, setPrompt] = useState<PromptKind | null>(null);
	const [waitFollowUp, setWaitFollowUp] = useState<IsoUtc | "">("");
	const [seriesAction, setSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyTaskId, setBusyTaskId] = useState<TaskId | null>(null);

	// Per-item overdue inline prompt state
	const [overduePrompt, setOverduePrompt] = useState<OverdueInlinePrompt | null>(null);
	const [itemSchedDate, setItemSchedDate] = useState<PlainDate | "">(() =>
		addCalendarDays(today.localDate, 1),
	);
	const [itemDeadline, setItemDeadline] = useState<DeadlineDraft>(() => ({
		kind: "date",
		date: addCalendarDays(today.localDate, 1),
		utc: "",
		tz: DEFAULT_BEIJING_TZ,
	}));
	const [itemFollowUp, setItemFollowUp] = useState<IsoUtc | "">("");
	const [itemWaitFollowUp, setItemWaitFollowUp] = useState<IsoUtc | "">("");
	const [itemSeriesAction, setItemSeriesAction] = useState<SeriesEndAction>("advance_next");

	// Batch overdue triage state
	const [selectedOverdue, setSelectedOverdue] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [overdueKind, setOverdueKind] = useState<BatchOverdueKind>("reschedule");
	const [rescheduleMode, setRescheduleMode] = useState<RescheduleMode>("today");
	const [overdueScheduledDate, setOverdueScheduledDate] = useState<PlainDate | "">(() =>
		addCalendarDays(today.localDate, 1),
	);
	const [overdueWaitFollowUp, setOverdueWaitFollowUp] = useState<IsoUtc | "">("");
	const [overdueSeriesAction, setOverdueSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [overdueError, setOverdueError] = useState<string | null>(null);
	const [overdueSubmitting, setOverdueSubmitting] = useState(false);

	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);

	function matchesFilters(effectiveAreaId: string | null): boolean {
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
		return true;
	}

	const committedItems = useMemo(
		() => today.items.filter((item) => matchesFilters(item.effectiveAreaId)),
		[today.items, areaFilter, today.activeAreaId],
	);

	const scheduledDueItems = useMemo(
		() => today.scheduledDueItems.filter((item) => matchesFilters(item.effectiveAreaId)),
		[today.scheduledDueItems, areaFilter, today.activeAreaId],
	);

	const overdueItems = useMemo(
		() => today.overdueTriageItems.filter((item) => matchesFilters(item.effectiveAreaId)),
		[today.overdueTriageItems, areaFilter, today.activeAreaId],
	);

	const selectedOverdueHasRecurring = useMemo(
		() =>
			overdueItems.some(
				(item) => selectedOverdue.has(item.task.id) && item.task.recurrenceRuleId !== null,
			),
		[overdueItems, selectedOverdue],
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

	async function runSingleOverdueAction(task: Task, action: OverdueTriageAction): Promise<void> {
		setOverdueError(null);
		setBusyTaskId(task.id);
		try {
			await onBatchOverdueTriage([
				{
					taskId: task.id,
					expectedVersion: task.version,
					action,
				},
			]);
			setOverduePrompt((prev) => (prev?.task.id === task.id ? null : prev));
		} catch (err) {
			setOverdueError(err instanceof Error ? err.message : "Overdue triage failed.");
		} finally {
			setBusyTaskId(null);
		}
	}

	async function handlePromptSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (prompt === null) return;
		const { task } = prompt;
		if (prompt.kind === "wait") {
			await runTaskAction(task.id, async () => {
				await onTransitionTask(task.id, {
					targetStatus: "Waiting",
					expectedVersion: task.version,
					waitingOn: DEFAULT_WAITING_ON,
					followUpAt: waitFollowUp === "" ? null : waitFollowUp,
				});
				setPrompt(null);
				setWaitFollowUp("");
			});
			return;
		}
		await runTaskAction(task.id, async () => {
			await onTransitionTask(task.id, {
				targetStatus: "Dropped",
				expectedVersion: task.version,
				dropReason: "cancelled",
				...(task.recurrenceRuleId !== null ? { seriesAction } : {}),
			});
			setPrompt(null);
		});
	}

	async function handleOverdueInlineSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (overduePrompt === null) return;
		const { task } = overduePrompt;

		switch (overduePrompt.kind) {
			case "reschedule_scheduled": {
				if (itemSchedDate === "") {
					setOverdueError(t.today.scheduledDateError);
					return;
				}
				await runSingleOverdueAction(task, {
					kind: "reschedule",
					committedForDate: null,
					scheduled: itemSchedDate,
				});
				return;
			}
			case "reschedule_deadline": {
				const dlRes = parseDeadlineDraft(itemDeadline, {
					dateRequired: t.deadline.dateRequiredError,
					instantRequired: t.deadline.instantRequiredError,
				});
				if (!dlRes.ok) {
					setOverdueError(dlRes.error);
					return;
				}
				await runSingleOverdueAction(task, {
					kind: "reschedule",
					hardDeadline: dlRes.value,
				});
				return;
			}
			case "reschedule_followup": {
				if (itemFollowUp === "") {
					setOverdueError(t.today.followUpDateError);
					return;
				}
				await runSingleOverdueAction(task, {
					kind: "reschedule",
					followUpAt: itemFollowUp,
				});
				return;
			}
			case "wait": {
				await runSingleOverdueAction(task, {
					kind: "wait",
					waitingOn: DEFAULT_WAITING_ON,
					followUpAt: itemWaitFollowUp === "" ? null : itemWaitFollowUp,
				});
				return;
			}
			case "drop": {
				await runSingleOverdueAction(task, {
					kind: "drop",
					dropReason: "cancelled",
					...(task.recurrenceRuleId !== null ? { seriesAction: itemSeriesAction } : {}),
				});
				return;
			}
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
					action = {
						kind: "reschedule",
						committedForDate: today.localDate,
						activateIfWaiting: true,
					};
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
			case "wait": {
				action = {
					kind: "wait",
					waitingOn: DEFAULT_WAITING_ON,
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
			case "drop":
				action = {
					kind: "drop",
					dropReason: "cancelled",
					seriesAction: overdueSeriesAction,
				};
				break;
		}

		const payload: BatchOverdueTriagePayloadItem[] = targetItems.map((item) => {
			if (action.kind === "drop" && item.task.recurrenceRuleId === null) {
				return {
					taskId: item.task.id,
					expectedVersion: item.task.version,
					action: { kind: "drop", dropReason: "cancelled" },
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
				{proj !== undefined ? (
					<UiBadge category="project" className="badge badge-neutral">
						{proj.title}
					</UiBadge>
				) : null}
				{effectiveAreaId !== null ? (
					<UiBadge category="area" className="badge badge-neutral">
						{getAreaLabel(effectiveAreaId, lang, area?.name)}
					</UiBadge>
				) : null}
				{task.recurrenceRuleId !== null ? (
					<UiBadge
						category="recurring"
						i18nKey="today.recurringBadge"
						className="badge badge-info"
					>
						{t.today.recurringBadge}
					</UiBadge>
				) : null}
			</>
		);
	}

	function renderPromptForm(taskId: TaskId) {
		if (prompt === null || prompt.task.id !== taskId) {
			return null;
		}
		return (
			<form
				onSubmit={(e) => void handlePromptSubmit(e)}
				onClick={(e) => e.stopPropagation()}
				className="inline-editor inline-prompt"
			>
				{prompt.kind === "wait" ? (
					<DateTimePicker
						value={waitFollowUp}
						tz={DEFAULT_BEIJING_TZ}
						referenceDate={clock.localDate}
						ariaLabel={t.today.followUpAt}
						onChange={setWaitFollowUp}
					/>
				) : null}
				{prompt.kind === "drop" && prompt.task.recurrenceRuleId !== null ? (
					<select
						aria-label={t.today.seriesActionAria}
						value={seriesAction}
						onChange={(e) => setSeriesAction(e.target.value as SeriesEndAction)}
					>
						<option value="advance_next">{t.seriesAction.advance_next}</option>
						<option value="end_series">{t.seriesAction.end_series}</option>
					</select>
				) : null}
				<div className="btn-row">
					<button
						type="submit"
						className="btn btn-primary btn-sm"
						data-i18n-key={import.meta.env.DEV ? "sharedActions.confirm" : undefined}
						disabled={busyTaskId === taskId}
					>
						{t.common.confirm}
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
						onClick={() => setPrompt(null)}
					>
						{t.common.cancel}
					</button>
				</div>
			</form>
		);
	}

	function renderOverdueInlineForm(taskId: TaskId) {
		if (overduePrompt === null || overduePrompt.task.id !== taskId) {
			return null;
		}
		const busy = busyTaskId === taskId;
		return (
			<form
				onSubmit={(e) => void handleOverdueInlineSubmit(e)}
				onClick={(e) => e.stopPropagation()}
				className="inline-editor inline-prompt"
				data-testid={`overdue-inline-form-${taskId}`}
			>
				{overduePrompt.kind === "reschedule_scheduled" ? (
					<DatePicker
						id={`overdue-item-sched-${taskId}`}
						value={itemSchedDate}
						referenceDate={today.localDate}
						ariaLabel={t.today.rescheduleScheduledDate}
						clearable={false}
						onChange={setItemSchedDate}
					/>
				) : null}
				{overduePrompt.kind === "reschedule_deadline" ? (
					<DeadlineEditor
						idPrefix={`overdue-item-dl-${taskId}`}
						value={itemDeadline}
						referenceDate={today.localDate}
						onChange={setItemDeadline}
					/>
				) : null}
				{overduePrompt.kind === "reschedule_followup" ? (
					<DateTimePicker
						id={`overdue-item-fu-${taskId}`}
						value={itemFollowUp}
						tz={DEFAULT_BEIJING_TZ}
						referenceDate={today.localDate}
						ariaLabel={t.today.followUpAt}
						clearable={false}
						onChange={setItemFollowUp}
					/>
				) : null}
				{overduePrompt.kind === "wait" ? (
					<DateTimePicker
						id={`overdue-item-wait-${taskId}`}
						value={itemWaitFollowUp}
						tz={DEFAULT_BEIJING_TZ}
						referenceDate={today.localDate}
						ariaLabel={t.today.followUpAt}
						onChange={setItemWaitFollowUp}
					/>
				) : null}
				{overduePrompt.kind === "drop" && overduePrompt.task.recurrenceRuleId !== null ? (
					<>
						<UiHint
							id="today.overdueDropPrompt"
							i18nKey="today.overdueDropConfirmPrompt"
							as="span"
							className="muted-text"
						>
							{t.today.overdueDropConfirmPrompt}
						</UiHint>
						<select
							aria-label={t.today.seriesActionAria}
							value={itemSeriesAction}
							onChange={(e) => setItemSeriesAction(e.target.value as SeriesEndAction)}
						>
							<option value="advance_next">{t.seriesAction.advance_next}</option>
							<option value="end_series">{t.seriesAction.end_series}</option>
						</select>
					</>
				) : null}
				<div className="btn-row">
					<button
						type="submit"
						className="btn btn-primary btn-sm"
						disabled={busy}
						data-testid={`overdue-inline-confirm-${taskId}`}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.confirm" : undefined}
					>
						{t.common.confirm}
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						disabled={busy}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
						onClick={() => setOverduePrompt(null)}
					>
						{t.common.cancel}
					</button>
				</div>
			</form>
		);
	}

	function triggerAbandonTask(task: Task): void {
		if (task.recurrenceRuleId !== null) {
			setSeriesAction("advance_next");
			setPrompt({ kind: "drop", task });
			return;
		}
		void runTaskAction(task.id, () =>
			onTransitionTask(task.id, {
				targetStatus: "Dropped",
				expectedVersion: task.version,
				dropReason: "cancelled",
			}),
		);
	}

	function triggerOverdueAbandon(task: Task): void {
		if (task.recurrenceRuleId !== null) {
			setOverdueError(null);
			setItemSeriesAction("advance_next");
			setOverduePrompt({ kind: "drop", task });
			return;
		}
		void runSingleOverdueAction(task, { kind: "drop", dropReason: "cancelled" });
	}

	return (
		<section className="stack-lg" data-testid="today-view">
			{/* WIP Meter + Filter Strip */}
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2 data-i18n-key={import.meta.env.DEV ? "today.title" : undefined}>
							{t.today.title}
						</h2>
						<UiHint id="today.localDate" as="p" className="muted-text">
							{t.today.localDateLine(formatLocalDate(today.localDate, lang))}
						</UiHint>
					</div>
					<div className="wip-meter" data-testid="wip-meter">
						<div className="wip-meter-labels">
							<span data-i18n-key={import.meta.env.DEV ? "today.softWip" : undefined}>
								{t.today.softWip}
							</span>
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
							data-i18n-key={import.meta.env.DEV ? "today.allAreas" : undefined}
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
								{t.today.activeFocus(
									getAreaLabel(
										today.activeAreaId,
										lang,
										areaById.get(today.activeAreaId)?.name,
									),
								)}
							</button>
						) : null}
						{FIXED_AREAS.map((area) => (
							<button
								key={area.id}
								type="button"
								className={`chip ${areaFilter === area.id ? "chip-active" : ""}`}
								onClick={() => setAreaFilter(area.id)}
							>
								{area[lang]}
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

			{/* Committed for Today Section */}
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
						const isWaiting = task.lifecycle.status === "Waiting";

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`today-item-${task.id}`}
								onClick={() => onOpenTask(task.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenTask(task.id);
									}
								}}
							>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
											<span className="task-title">{task.title}</span>
											{isWaiting ? (
												<UiBadge category="status" i18nKey="taskStatus.Waiting" className="badge badge-warn">
													{t.taskStatus.Waiting}
												</UiBadge>
											) : availability !== null && availability !== "Ready" ? (
												<UiBadge
													category="status"
													i18nKey={`availability.${availability}`}
													className={`badge badge-avail-${availability.toLowerCase()}`}
												>
													{t.availability[availability]}
												</UiBadge>
											) : (
												<UiBadge
													category="status"
													i18nKey={`taskStatus.${task.lifecycle.status}`}
													className="badge badge-neutral"
												>
													{t.taskStatus[task.lifecycle.status]}
												</UiBadge>
											)}
											{isAdvanceCommitment && task.committedForDate !== null ? (
												<UiBadge
													category="advance"
													className="badge badge-advance"
													testId={`advance-badge-${task.id}`}
												>
													{t.today.advanceCommitment(formatLocalDate(task.committedForDate, lang))}
												</UiBadge>
											) : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line">
											{task.committedForDate !== null ? (
												<span>
													{t.today.committedLabel}: {formatLocalDate(task.committedForDate, lang)}
												</span>
											) : null}
											{task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null ? (
												<span>
													{t.today.followUpLabel}:{" "}
													{formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
												</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>
													{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										{isWaiting ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`today-activate-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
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
												{t.today.setActive}
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`today-toggle-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.removeFromToday" : undefined}
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onRemoveFromToday(task.id, task.version, task.lifecycle.status),
												)
											}
										>
											{t.todayToggle.removeFromToday}
										</button>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.complete" : undefined}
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
										{!isWaiting ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-i18n-key={import.meta.env.DEV ? "sharedActions.wait" : undefined}
												disabled={busy}
												onClick={() => {
													setWaitFollowUp("");
													setPrompt({ kind: "wait", task });
												}}
											>
												{t.today.wait}
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.abandon" : undefined}
											disabled={busy}
											onClick={() => triggerAbandonTask(task)}
										>
											{t.today.drop}
										</button>
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={busy}
										/>
									</div>
								</div>
								{renderPromptForm(task.id)}
							</div>
						);
					}}
				/>
			</div>

			{/* Due Today Section */}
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
						const dueKind = item.dueKind ?? "scheduled";
						const busy = busyTaskId === task.id;
						const isWaiting = task.lifecycle.status === "Waiting";

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`scheduled-candidate-${task.id}`}
								onClick={() => onOpenTask(task.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenTask(task.id);
									}
								}}
							>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
											<span className="task-title">{task.title}</span>
											<UiBadge
												category="dueKind"
												i18nKey={`today.dueKinds.${dueKind}`}
												className={`badge ${dueKindBadgeClass(dueKind)}`}
												testId={`due-kind-badge-${task.id}`}
											>
												{t.today.dueKinds[dueKind]}
											</UiBadge>
											{isPastDue ? (
												<UiBadge
													category="overdueKind"
													i18nKey="today.pastScheduled"
													className="badge badge-warn"
												>
													{t.today.pastScheduled}
												</UiBadge>
											) : null}
											{renderTodayTaskMeta(task, item.effectiveAreaId)}
										</div>
										<div className="task-meta-line">
											{task.scheduled !== null ? (
												<span>
													{t.today.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
												</span>
											) : null}
											{task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null ? (
												<span>
													{t.today.followUpLabel}:{" "}
													{formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
												</span>
											) : null}
											{task.hardDeadline !== null ? (
												<span>
													{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										{isWaiting ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`due-activate-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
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
												{t.today.setActive}
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-testid={`today-toggle-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onAddToToday(task.id, task.version),
												)
											}
										>
											{t.todayToggle.addToToday}
										</button>
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={busy}
										/>
									</div>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Gentle Overdue Triage */}
			<div className="panel" data-testid="today-overdue-section">
				<div className="panel-header">
					<div>
						<h3>{t.today.overdueHeading(overdueItems.length)}</h3>
						<UiHint
							id="today.overdueSubtitle"
							i18nKey="today.overdueSubtitle"
							as="p"
							className="muted-text"
						>
							{t.today.overdueSubtitle}
						</UiHint>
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
										data-i18n-key={import.meta.env.DEV ? "sharedActions.clear" : undefined}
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
								data-i18n-key={import.meta.env.DEV ? "today.applyOverdue" : undefined}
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
									<option value="wait">{t.today.overdueActions.wait}</option>
									<option value="someday">{t.today.overdueActions.someday}</option>
									<option value="done">{t.today.overdueActions.done}</option>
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

							{overdueKind === "wait" ? (
								<div>
									<label htmlFor="overdue-wait-follow" className="field-label">
										{t.today.followUpAt}
									</label>
									<DateTimePicker
										id="overdue-wait-follow"
										value={overdueWaitFollowUp}
										tz={DEFAULT_BEIJING_TZ}
										referenceDate={today.localDate}
										ariaLabel={t.today.followUpAt}
										onChange={setOverdueWaitFollowUp}
									/>
								</div>
							) : null}

							{overdueKind === "drop" && selectedOverdueHasRecurring ? (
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
							) : null}
						</div>

						{overdueError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{overdueError}
							</div>
						) : null}
					</form>
				) : null}

				{overdueItems.length === 0 && overdueError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{overdueError}
					</div>
				) : null}

				<PaginatedList
					items={overdueItems}
					emptyText={t.today.overdueEmpty}
					getKey={(item) => item.task.id}
					renderItem={(item: TodayOverdueItem) => {
						const { task } = item;
						const overdueKind = item.overdueKind ?? "scheduled";
						const busy = busyTaskId === task.id;
						const tomorrow = addCalendarDays(today.localDate, 1);

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`overdue-item-${task.id}`}
								onClick={() => onOpenTask(task.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenTask(task.id);
									}
								}}
							>
								<div className="task-row">
									<div className="task-main">
										<input
											type="checkbox"
											aria-label={t.today.selectOverdueAria(task.title)}
											checked={selectedOverdue.has(task.id)}
											onClick={(e) => e.stopPropagation()}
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
												<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
												<span className="task-title">{task.title}</span>
												<UiBadge
													category="overdueKind"
													i18nKey={`today.overdueKinds.${overdueKind}`}
													className={`badge ${overdueKindBadgeClass(overdueKind)}`}
													testId={`overdue-kind-badge-${task.id}`}
												>
													{t.today.overdueKinds[overdueKind]}
												</UiBadge>
												<UiBadge category="overdueKind" className="badge badge-neutral">
													{t.today.daysOverdue(item.daysOverdue)}
												</UiBadge>
												{renderTodayTaskMeta(task, item.effectiveAreaId)}
											</div>
											<div className="task-meta-line">
												{overdueKind === "waitingFollowUp" &&
												task.lifecycle.status === "Waiting" &&
												task.lifecycle.followUpAt !== null ? (
													<span>
														{t.today.followUpLabel}:{" "}
														{formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
													</span>
												) : overdueKind === "hardDeadline" && task.hardDeadline !== null ? (
													<span>
														{t.today.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
													</span>
												) : (
													<span>
														{t.today.committedLabel}: {formatLocalDate(item.committedForDate, lang)}
													</span>
												)}
												<span>
													{t.today.statusLabel}: {t.taskStatus[task.lifecycle.status]}
												</span>
											</div>
										</div>
									</div>

									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										{overdueKind === "waitingFollowUp" ? (
											<>
												<button
													type="button"
													className="btn btn-primary btn-sm"
													data-testid={`overdue-today-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueAddToToday" : undefined}
													title={t.today.overdueAddToTodayWaitingHint}
													disabled={busy}
													onClick={() =>
														void runSingleOverdueAction(task, {
															kind: "reschedule",
															committedForDate: today.localDate,
															activateIfWaiting: true,
														})
													}
												>
													{t.today.overdueAddToToday}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													data-testid={`overdue-reschedule-fu-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueRescheduleFollowUp" : undefined}
													disabled={busy}
													onClick={() => {
														setOverdueError(null);
														setItemFollowUp(
															resolveLocalDateTimeInTz(tomorrow, "09:00:00", DEFAULT_BEIJING_TZ),
														);
														setOverduePrompt({ kind: "reschedule_followup", task });
													}}
												>
													{t.today.overdueRescheduleFollowUp}
												</button>
											</>
										) : overdueKind === "hardDeadline" ? (
											<>
												<button
													type="button"
													className="btn btn-primary btn-sm"
													data-testid={`overdue-today-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueAddToToday" : undefined}
													disabled={busy}
													onClick={() =>
														void runSingleOverdueAction(task, {
															kind: "reschedule",
															committedForDate: today.localDate,
														})
													}
												>
													{t.today.overdueAddToToday}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													data-testid={`overdue-reschedule-dl-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueRescheduleDeadline" : undefined}
													disabled={busy}
													onClick={() => {
														setOverdueError(null);
														setItemDeadline({
															kind: "date",
															date: tomorrow,
															utc: "",
															tz: DEFAULT_BEIJING_TZ,
														});
														setOverduePrompt({ kind: "reschedule_deadline", task });
													}}
												>
													{t.today.overdueRescheduleDeadline}
												</button>
											</>
										) : (
											<>
												<button
													type="button"
													className="btn btn-primary btn-sm"
													data-testid={`overdue-today-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueAddToToday" : undefined}
													disabled={busy}
													onClick={() =>
														void runSingleOverdueAction(task, {
															kind: "reschedule",
															committedForDate: today.localDate,
														})
													}
												>
													{t.today.overdueAddToToday}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													data-testid={`overdue-reschedule-${task.id}`}
													data-i18n-key={import.meta.env.DEV ? "today.overdueRescheduleScheduled" : undefined}
													disabled={busy}
													onClick={() => {
														setOverdueError(null);
														setItemSchedDate(tomorrow);
														setOverduePrompt({ kind: "reschedule_scheduled", task });
													}}
												>
													{t.today.overdueRescheduleScheduled}
												</button>
											</>
										)}

										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`overdue-done-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.complete" : undefined}
											disabled={busy}
											onClick={() => void runSingleOverdueAction(task, { kind: "done" })}
										>
											{t.today.done}
										</button>

										{overdueKind !== "waitingFollowUp" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`overdue-wait-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.wait" : undefined}
												disabled={busy}
												onClick={() => {
													setOverdueError(null);
													setItemWaitFollowUp("");
													setOverduePrompt({ kind: "wait", task });
												}}
											>
												{t.today.wait}
											</button>
										) : null}

										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											data-testid={`overdue-drop-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.abandon" : undefined}
											disabled={busy}
											onClick={() => triggerOverdueAbandon(task)}
										>
											{t.today.drop}
										</button>

										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={busy}
										/>
									</div>
								</div>
								{renderOverdueInlineForm(task.id)}
							</div>
						);
					}}
				/>
			</div>
		</section>
	);
}
