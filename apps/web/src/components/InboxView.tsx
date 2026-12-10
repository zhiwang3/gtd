import { useMemo, useState } from "react";
import type {
	AlertLevel,
	Area,
	ClockContext,
	Project,
	Task,
	TaskId,
} from "@gtd/domain";
import type {
	CaptureTaskPayload,
	TransitionTaskPayload,
	TriageTaskPayload,
} from "../api.js";
import { getAreaLabel } from "../areas.js";
import { formatDeadline, formatLocalDate, useI18n } from "../i18n.js";
import { AlertColorBar, taskHasDate } from "./AlertColorBar.js";
import { CompleteCircleButton } from "./CompleteCircleButton.js";
import { TaskCreateForm, type CaptureClarifiedTaskPayload } from "./CreateForms.js";
import { ItemSubtitle } from "./ItemSubtitle.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { RowOverflowMenu } from "./RowOverflowMenu.js";
import { UiBadge } from "./UiBadge.js";

export type { CaptureClarifiedTaskPayload };

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly onCaptureTask: (payload: CaptureTaskPayload) => Promise<void>;
	readonly onCaptureClarifiedTask?: ((payload: CaptureClarifiedTaskPayload) => Promise<void>) | undefined;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onCompleteTask: (task: Task) => Promise<void>;
	readonly onAddToToday: (task: Task) => Promise<void>;
	readonly onMoveToInactive: (task: Task) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onSoftDeleteTask: (task: Task) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel = "Silent",
	lookaheadHorizonDays = 7,
	onCaptureTask,
	onCaptureClarifiedTask,
	onTriageTask,
	onCompleteTask,
	onAddToToday,
	onMoveToInactive,
	onTransitionTask,
	onSoftDeleteTask,
	onTogglePriority,
	onOpenTask,
}: InboxViewProps) {
	const { lang, t } = useI18n();
	const [search, setSearch] = useState("");
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());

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
						tItem.notes.toLowerCase().includes(needle)),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

	async function runRowAction(task: Task, fn: () => Promise<void>): Promise<void> {
		setRowError(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			await fn();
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

	function buildInboxDateText(task: Task): string | null {
		const parts: string[] = [];
		if (task.hardDeadline !== null) {
			parts.push(`${t.inbox.dueLabel} ${formatDeadline(task.hardDeadline, clock, lang)}`);
		}
		if (task.scheduled !== null) {
			parts.push(`${t.inbox.scheduledLabel} ${formatLocalDate(task.scheduled, lang)}`);
		}
		if (task.committedForDate !== null) {
			parts.push(`${t.inbox.committedLabel} ${formatLocalDate(task.committedForDate, lang)}`);
		}
		return parts.length > 0 ? parts.join(" · ") : null;
	}

	return (
		<section className="stack-lg" data-testid="inbox-view">
			{/* Task-only quick capture in Inbox */}
			<div className="panel">
				<TaskCreateForm
					projects={projects}
					clock={clock}
					defaultAlertLevel={defaultAlertLevel}
					lookaheadHorizonDays={lookaheadHorizonDays}
					idPrefix="inline-qc"
					onCaptureTask={onCaptureTask}
					onCaptureClarifiedTask={onCaptureClarifiedTask}
				/>
			</div>

			<div className="panel" data-testid="inbox-tasks-section">
				<div className="panel-header">
					<h3>{t.inbox.inboxListHeading(inboxTasks.length)}</h3>
					<input
						type="search"
						aria-label={t.inbox.searchLabel}
						placeholder={t.inbox.searchPlaceholder}
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						className="search-input"
					/>
				</div>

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
						const effectiveAreaId = task.projectId !== null ? (proj?.areaId ?? null) : task.areaId;
						const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId) : undefined;
						const isBusy = busyIds.has(task.id);

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`inbox-item-${task.id}`}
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
											testId={`inbox-complete-${task.id}`}
											disabled={isBusy}
											onComplete={() => runRowAction(task, () => onCompleteTask(task))}
										/>
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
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
											</div>
											<ItemSubtitle
												dateText={buildInboxDateText(task)}
												notes={task.notes}
												testId={`inbox-subtitle-${task.id}`}
											/>
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
											disabled={isBusy}
											onClick={() =>
												void runRowAction(task, () =>
													onTriageTask(task.id, {
														expectedVersion: task.version,
														targetStatus: "Active",
													}),
												)
											}
										>
											{t.inbox.sendToActive}
										</button>
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={isBusy}
										/>
										<RowOverflowMenu
											disabled={isBusy}
											testId={`inbox-more-${task.id}`}
											items={[
												{
													key: "today",
													label: t.todayToggle.addToToday,
													i18nKey: "sharedActions.addToToday",
													testId: `inbox-add-today-${task.id}`,
													onClick: () => runRowAction(task, () => onAddToToday(task)),
												},
												{
													key: "inactive",
													label: t.review.moveToInactive,
													i18nKey: "sharedActions.setInactive",
													testId: `inbox-inactive-${task.id}`,
													onClick: () => runRowAction(task, () => onMoveToInactive(task)),
												},
												{
													key: "abandon",
													label: t.today.drop,
													i18nKey: "sharedActions.abandon",
													danger: true,
													testId: `inbox-abandon-${task.id}`,
													onClick: () =>
														runRowAction(task, () =>
															onTransitionTask(task.id, {
																targetStatus: "Dropped",
																dropReason: "cancelled",
																expectedVersion: task.version,
															}),
														),
												},
												{
													key: "delete",
													label: t.common.delete,
													i18nKey: "sharedActions.delete",
													danger: true,
													testId: `inbox-delete-${task.id}`,
													onClick: () => runRowAction(task, () => onSoftDeleteTask(task)),
												},
											]}
										/>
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
