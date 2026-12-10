import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
	addCalendarDays,
	resolveLocalDateTimeInTz,
	type Area,
	type AreaId,
	type ClockContext,
	type IsoUtc,
	type OverdueTriageAction,
	type PlainDate,
	type Project,
	type Task,
	type TaskId,
	type TaskStatus,
	type TodayOverdueItem,
	type TodayScheduledSuggestion,
	type TodayWindow,
	type TodayWindowItem,
} from "@gtd/domain";
import type { BatchOverdueTriagePayloadItem, TransitionTaskPayload } from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ, FIXED_AREAS, getAreaLabel, isFixedAreaId } from "../areas.js";
import {
	formatDeadline,
	formatLocalDate,
	useI18n,
} from "../i18n.js";
import { parseDeadlineDraft, type DeadlineDraft } from "../validation.js";
import { AlertColorBar, taskHasDate } from "./AlertColorBar.js";
import { CompleteCircleButton } from "./CompleteCircleButton.js";
import { DatePicker } from "./DatePicker.js";
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { ItemSubtitle } from "./ItemSubtitle.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { RowOverflowMenu } from "./RowOverflowMenu.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface TodayViewProps {
	readonly today: TodayWindow;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly onQuickAddToToday: (title: string, areaId: AreaId) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddToToday: (
		taskId: TaskId,
		expectedVersion: number,
		activateIfWaiting?: boolean,
	) => Promise<void>;
	readonly onRemoveFromToday: (
		taskId: TaskId,
		expectedVersion: number,
		currentStatus?: TaskStatus,
	) => Promise<void>;
	readonly onMoveToInactive?: ((task: Task) => Promise<void>) | undefined;
	readonly onSoftDeleteTask?: ((task: Task) => Promise<void>) | undefined;
	readonly onBatchOverdueTriage: (items: readonly BatchOverdueTriagePayloadItem[]) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

type OverdueInlinePrompt =
	| { readonly kind: "reschedule_scheduled"; readonly task: Task }
	| { readonly kind: "reschedule_deadline"; readonly task: Task }
	| { readonly kind: "reschedule_followup"; readonly task: Task };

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
	onQuickAddToToday,
	onTransitionTask,
	onAddToToday,
	onRemoveFromToday,
	onMoveToInactive,
	onSoftDeleteTask,
	onBatchOverdueTriage,
	onTogglePriority,
	onOpenTask,
}: TodayViewProps) {
	const { lang, t } = useI18n();
	const [areaFilter, setAreaFilter] = useState<string>(today.activeAreaId ?? "__all__");

	useEffect(() => {
		setAreaFilter(today.activeAreaId ?? "__all__");
	}, [today.activeAreaId]);

	const [actionError, setActionError] = useState<string | null>(null);
	const [busyTaskId, setBusyTaskId] = useState<TaskId | null>(null);
	const [quickAddTitle, setQuickAddTitle] = useState("");
	const [quickAddBusy, setQuickAddBusy] = useState(false);
	const [quickAddError, setQuickAddError] = useState<string | null>(null);
	const [quickAddSuccess, setQuickAddSuccess] = useState<string | null>(null);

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
	const [overdueError, setOverdueError] = useState<string | null>(null);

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

	async function handleQuickAddSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmed = quickAddTitle.trim();
		if (trimmed.length === 0) {
			setQuickAddError(t.quickCapture.titleRequired);
			setQuickAddSuccess(null);
			return;
		}
		const targetAreaId: AreaId = isFixedAreaId(areaFilter)
			? areaFilter
			: today.activeAreaId !== null
				? today.activeAreaId
				: DEFAULT_AREA_ID;
		setQuickAddError(null);
		setQuickAddSuccess(null);
		setQuickAddBusy(true);
		try {
			await onQuickAddToToday(trimmed, targetAreaId);
			setQuickAddTitle("");
			setQuickAddSuccess(t.inbox.createdAndRouted(t.inbox.destTodayCommitted));
		} catch (err) {
			setQuickAddError(err instanceof Error ? err.message : t.quickCapture.failed);
		} finally {
			setQuickAddBusy(false);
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

	function buildTaskDateText(task: Task): string | null {
		if (task.hardDeadline !== null) {
			return `${t.today.dueLabel} ${formatDeadline(task.hardDeadline, clock, lang)}`;
		}
		if (task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null) {
			return `${t.today.followUpLabel} ${formatLocalDate(task.lifecycle.followUpAt.slice(0, 10), lang)}`;
		}
		if (task.scheduled !== null) {
			return `${t.today.scheduledLabel} ${formatLocalDate(task.scheduled, lang)}`;
		}
		return null;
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

	return (
		<section className="stack-lg" data-testid="today-view">
			{/* Top Quick-Add Bar + Filter Strip + WIP Warning */}
			<div className="panel">
				<form
					onSubmit={(e) => void handleQuickAddSubmit(e)}
					className="stack-md"
					data-testid="today-quick-add-form"
				>
					<div className="quick-create-row">
						<input
							type="text"
							className="quick-create-input"
							data-testid="today-quick-add-input"
							aria-label={t.today.quickAddAria}
							placeholder={t.today.quickAddPlaceholder}
							disabled={quickAddBusy}
							value={quickAddTitle}
							onChange={(e) => setQuickAddTitle(e.target.value)}
						/>
						<button
							type="submit"
							className="btn btn-primary"
							data-testid="today-quick-add-submit"
							data-i18n-key={import.meta.env.DEV ? "today.quickAddSubmit" : undefined}
							disabled={quickAddBusy}
						>
							{quickAddBusy ? t.inbox.inlineSubmitting : t.today.quickAddSubmit}
						</button>
					</div>
					{quickAddError !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{quickAddError}
						</div>
					) : null}
					{quickAddSuccess !== null ? (
						<div
							className="alert-inline alert-success"
							role="status"
							data-testid="today-quick-add-success"
						>
							{quickAddSuccess}
						</div>
					) : null}
				</form>

				<UiHint id="today.localDate" as="p" className="muted-text">
					{t.today.localDateLine(formatLocalDate(today.localDate, lang))}
				</UiHint>
				<div className="panel-header">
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
				</div>

				{today.wipExceeded ? (
					<div className="alert-inline alert-warn" role="alert" data-testid="wip-warning-banner">
						<strong>{t.today.wipWarning(today.wipCount, today.wipCap)}</strong>
					</div>
				) : null}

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
									<div className="task-main">
										<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
										<CompleteCircleButton
											testId={`today-complete-${task.id}`}
											disabled={busy}
											onComplete={() =>
												runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "Done",
														expectedVersion: task.version,
													}),
												)
											}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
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
											<ItemSubtitle
												dateText={buildTaskDateText(task)}
												notes={task.notes}
												testId={`today-subtitle-${task.id}`}
											/>
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={busy}
										/>
										<RowOverflowMenu
											disabled={busy}
											testId={`today-more-${task.id}`}
											items={[
												{
													key: "remove",
													label: t.todayToggle.removeFromToday,
													i18nKey: "sharedActions.removeFromToday",
													testId: `today-toggle-${task.id}`,
													onClick: () =>
														runTaskAction(task.id, () =>
															onRemoveFromToday(task.id, task.version, task.lifecycle.status),
														),
												},
												...(onMoveToInactive !== undefined
													? [
															{
																key: "inactive",
																label: t.review.moveToInactive,
																i18nKey: "sharedActions.setInactive",
																testId: `today-inactive-${task.id}`,
																onClick: () => runTaskAction(task.id, () => onMoveToInactive(task)),
															},
														]
													: []),
												{
													key: "abandon",
													label: t.today.drop,
													i18nKey: "sharedActions.abandon",
													danger: true,
													testId: `today-abandon-${task.id}`,
													onClick: () =>
														runTaskAction(task.id, () =>
															onTransitionTask(task.id, {
																targetStatus: "Dropped",
																dropReason: "cancelled",
																expectedVersion: task.version,
															}),
														),
												},
												...(onSoftDeleteTask !== undefined
													? [
															{
																key: "delete",
																label: t.common.delete,
																i18nKey: "sharedActions.delete",
																danger: true,
																testId: `today-delete-${task.id}`,
																onClick: () => runTaskAction(task.id, () => onSoftDeleteTask(task)),
															},
														]
													: []),
											]}
										/>
									</div>
								</div>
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
									<div className="task-main">
										<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
										<CompleteCircleButton
											testId={`due-done-${task.id}`}
											disabled={busy}
											onComplete={() =>
												runTaskAction(task.id, () =>
													onTransitionTask(task.id, {
														targetStatus: "Done",
														expectedVersion: task.version,
													}),
												)
											}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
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
											<ItemSubtitle
												dateText={buildTaskDateText(task)}
												notes={task.notes}
												testId={`due-subtitle-${task.id}`}
											/>
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-testid={`today-toggle-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
											disabled={busy}
											onClick={() =>
												void runTaskAction(task.id, () =>
													onAddToToday(task.id, task.version, isWaiting),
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
										<RowOverflowMenu
											disabled={busy}
											testId={`due-more-${task.id}`}
											items={[
												...(onMoveToInactive !== undefined
													? [
															{
																key: "inactive",
																label: t.review.moveToInactive,
																i18nKey: "sharedActions.setInactive",
																testId: `due-inactive-${task.id}`,
																onClick: () => runTaskAction(task.id, () => onMoveToInactive(task)),
															},
														]
													: []),
												{
													key: "abandon",
													label: t.today.drop,
													i18nKey: "sharedActions.abandon",
													danger: true,
													testId: `due-abandon-${task.id}`,
													onClick: () =>
														runTaskAction(task.id, () =>
															onTransitionTask(task.id, {
																targetStatus: "Dropped",
																dropReason: "cancelled",
																expectedVersion: task.version,
															}),
														),
												},
												...(onSoftDeleteTask !== undefined
													? [
															{
																key: "delete",
																label: t.common.delete,
																i18nKey: "sharedActions.delete",
																danger: true,
																testId: `due-delete-${task.id}`,
																onClick: () => runTaskAction(task.id, () => onSoftDeleteTask(task)),
															},
														]
													: []),
											]}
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

				{overdueError !== null ? (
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
										<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
										<CompleteCircleButton
											testId={`overdue-done-${task.id}`}
											disabled={busy}
											onComplete={() => runSingleOverdueAction(task, { kind: "done" })}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<UiBadge
													category="overdueKind"
													i18nKey={`today.overdueKinds.${overdueKind}`}
													className={`badge ${overdueKindBadgeClass(overdueKind)}`}
													testId={`overdue-kind-badge-${task.id}`}
												>
													{t.today.overdueKinds[overdueKind]}
												</UiBadge>
												{renderTodayTaskMeta(task, item.effectiveAreaId)}
											</div>
											<ItemSubtitle
												dateText={`${formatLocalDate(item.committedForDate, lang)} · ${t.today.daysOverdue(item.daysOverdue)}`}
												dateOverdue={true}
												notes={task.notes}
												testId={`overdue-subtitle-${task.id}`}
											/>
										</div>
									</div>

									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-testid={`overdue-today-${task.id}`}
											data-i18n-key={import.meta.env.DEV ? "today.overdueAddToToday" : undefined}
											title={overdueKind === "waitingFollowUp" ? t.today.overdueAddToTodayWaitingHint : undefined}
											disabled={busy}
											onClick={() =>
												void runSingleOverdueAction(task, {
													kind: "reschedule",
													committedForDate: today.localDate,
													...(overdueKind === "waitingFollowUp" ? { activateIfWaiting: true } : {}),
												})
											}
										>
											{t.today.overdueAddToToday}
										</button>

										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={busy}
										/>

										<RowOverflowMenu
											disabled={busy}
											testId={`overdue-more-${task.id}`}
											items={[
												{
													key: "reschedule",
													label:
														overdueKind === "waitingFollowUp"
															? t.today.overdueRescheduleFollowUp
															: overdueKind === "hardDeadline"
																? t.today.overdueRescheduleDeadline
																: t.today.overdueRescheduleScheduled,
													testId:
														overdueKind === "waitingFollowUp"
															? `overdue-reschedule-fu-${task.id}`
															: overdueKind === "hardDeadline"
																? `overdue-reschedule-dl-${task.id}`
																: `overdue-reschedule-${task.id}`,
													onClick: () => {
														setOverdueError(null);
														if (overdueKind === "waitingFollowUp") {
															setItemFollowUp(
																resolveLocalDateTimeInTz(tomorrow, "09:00:00", DEFAULT_BEIJING_TZ),
															);
															setOverduePrompt({ kind: "reschedule_followup", task });
														} else if (overdueKind === "hardDeadline") {
															setItemDeadline({
																kind: "date",
																date: tomorrow,
																utc: "",
																tz: DEFAULT_BEIJING_TZ,
															});
															setOverduePrompt({ kind: "reschedule_deadline", task });
														} else {
															setItemSchedDate(tomorrow);
															setOverduePrompt({ kind: "reschedule_scheduled", task });
														}
													},
												},
												{
													key: "abandon",
													label: t.today.drop,
													i18nKey: "sharedActions.abandon",
													danger: true,
													testId: `overdue-abandon-${task.id}`,
													onClick: () =>
														runTaskAction(task.id, () =>
															onTransitionTask(task.id, {
																targetStatus: "Dropped",
																dropReason: "cancelled",
																expectedVersion: task.version,
															}),
														),
												},
												...(onSoftDeleteTask !== undefined
													? [
															{
																key: "delete",
																label: t.common.delete,
																i18nKey: "sharedActions.delete",
																danger: true,
																testId: `overdue-delete-${task.id}`,
																onClick: () => runTaskAction(task.id, () => onSoftDeleteTask(task)),
															},
														]
													: []),
											]}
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
