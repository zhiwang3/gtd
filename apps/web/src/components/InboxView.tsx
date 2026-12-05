import { useMemo, useState } from "react";
import type {
	AlertLevel,
	Area,
	ClockContext,
	Project,
	RecurrenceRule,
	Task,
	TaskId,
} from "@gtd/domain";
import { ApiError, type RestoreTaskPayload, type TriageTaskPayload } from "../api.js";
import { DEFAULT_BEIJING_TZ, getAreaLabel } from "../areas.js";
import {
	formatAlertLevelLabel,
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	useI18n,
} from "../i18n.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly recurrenceRules?: readonly RecurrenceRule[] | undefined;
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onRestoreTask?: ((taskId: TaskId, payload: RestoreTaskPayload) => Promise<void>) | undefined;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenQuickCapture: () => void;
}

export function InboxView({
	tasks,
	projects,
	areas,
	recurrenceRules = [],
	clock,
	defaultAlertLevel = "Silent",
	onTriageTask,
	onRestoreTask,
	onTogglePriority,
	onOpenTask,
	onOpenQuickCapture,
}: InboxViewProps) {
	const { lang, t } = useI18n();
	const [search, setSearch] = useState("");
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [trashOpen, setTrashOpen] = useState(false);
	const [trashError, setTrashError] = useState<string | null>(null);
	const [successorConflictTaskId, setSuccessorConflictTaskId] = useState<TaskId | null>(null);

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
					(needle === "" || tItem.title.toLowerCase().includes(needle)),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

	const deletedTasks = useMemo(
		() =>
			tasks
				.filter((tItem) => tItem.deletedAt !== null && tItem.conflictOf === null)
				.sort((a, b) => ((b.deletedAt ?? "") > (a.deletedAt ?? "") ? 1 : (b.deletedAt ?? "") < (a.deletedAt ?? "") ? -1 : 0)),
		[tasks],
	);

	const deletedProjects = useMemo(
		() =>
			projects
				.filter((p) => p.deletedAt !== null && p.conflictOf === null)
				.sort((a, b) => ((b.deletedAt ?? "") > (a.deletedAt ?? "") ? 1 : (b.deletedAt ?? "") < (a.deletedAt ?? "") ? -1 : 0)),
		[projects],
	);

	const deletedRules = useMemo(
		() =>
			recurrenceRules
				.filter((r) => r.deletedAt !== null && r.conflictOf === null)
				.sort((a, b) => ((b.deletedAt ?? "") > (a.deletedAt ?? "") ? 1 : (b.deletedAt ?? "") < (a.deletedAt ?? "") ? -1 : 0)),
		[recurrenceRules],
	);

	const totalDeletedCount = deletedTasks.length + deletedProjects.length + deletedRules.length;

	async function handleQuickActivate(task: Task): Promise<void> {
		setRowError(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			await onTriageTask(task.id, {
				expectedVersion: task.version,
				targetStatus: "Active",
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

	async function handleRecall(task: Task, supersedeOpenSuccessor = false): Promise<void> {
		if (onRestoreTask === undefined) return;
		setTrashError(null);
		setSuccessorConflictTaskId(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			await onRestoreTask(task.id, {
				expectedVersion: task.version,
				restoreToInbox: true,
				...(supersedeOpenSuccessor ? { supersedeOpenSuccessor: true } : {}),
			});
		} catch (err) {
			if (err instanceof ApiError && err.code === "SUCCESSOR_CONFLICT") {
				setSuccessorConflictTaskId(task.id);
				setTrashError(t.inbox.recallSuccessorHint);
			} else {
				setTrashError(err instanceof Error ? err.message : t.inbox.recallFailed);
			}
		} finally {
			setBusyIds((prev) => {
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		}
	}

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
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<span className={`badge badge-alert-${task.alertLevel.toLowerCase()}`}>
													{formatAlertLevelLabel(task.alertLevel, lang)}
												</span>
												{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
												{effectiveAreaId !== null ? (
													<span className="badge badge-neutral">
														{getAreaLabel(effectiveAreaId, lang, area?.name)}
													</span>
												) : null}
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
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={isBusy}
											onClick={() => void handleQuickActivate(task)}
										>
											{t.inbox.sendToActive}
										</button>
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={isBusy}
										/>
									</div>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Collapsible Lightweight Soft-Delete Recycle Bin */}
			<div className="panel" data-testid="inbox-recycle-bin">
				<div className="panel-header">
					<div>
						<button
							type="button"
							className="trash-toggle-btn"
							data-testid="inbox-recycle-bin-toggle"
							aria-expanded={trashOpen}
							onClick={() => setTrashOpen((prev) => !prev)}
						>
							<h3>{t.inbox.trashHeading(totalDeletedCount)}</h3>
							<span className="badge badge-neutral">
								{trashOpen ? t.inbox.trashToggleCollapse : t.inbox.trashToggleExpand}
							</span>
						</button>
						<p className="muted-text">{t.inbox.trashSubtitle}</p>
					</div>
					{totalDeletedCount > 0 ? (
						<div className="btn-row">
							<span className="badge badge-neutral">{t.inbox.trashTasksCount(deletedTasks.length)}</span>
							{deletedProjects.length > 0 ? (
								<span className="badge badge-neutral">
									{t.inbox.trashProjectsCount(deletedProjects.length)}
								</span>
							) : null}
							{deletedRules.length > 0 ? (
								<span className="badge badge-neutral">{t.inbox.trashRulesCount(deletedRules.length)}</span>
							) : null}
						</div>
					) : null}
				</div>

				{trashOpen ? (
					<div className="stack-md" data-testid="inbox-recycle-bin-body">
						{trashError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{trashError}
							</div>
						) : null}

						{totalDeletedCount === 0 ? (
							<p className="empty-state">{t.inbox.trashEmpty}</p>
						) : (
							<>
								{deletedTasks.length > 0 ? (
									<PaginatedList
										items={deletedTasks}
										emptyText={t.inbox.trashEmpty}
										getKey={(item) => item.id}
										renderItem={(task) => {
											const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
											const isBusy = busyIds.has(task.id);
											const showSupersede = successorConflictTaskId === task.id;
											return (
												<div className="task-card" data-testid={`trash-task-${task.id}`}>
													<div className="task-row">
														<div className="task-title-block">
															<div className="task-title-line">
																<span className="task-title">{task.title}</span>
																<span className="badge badge-neutral">
																	{t.inbox.trashPreviousStatus}: {t.taskStatus[task.lifecycle.status]}
																</span>
																{proj !== undefined && proj.deletedAt === null ? (
																	<span className="badge badge-neutral">{proj.title}</span>
																) : null}
															</div>
															<div className="task-meta-line">
																{task.deletedAt !== null ? (
																	<span>
																		{t.inbox.trashDeletedAt}:{" "}
																		{formatDateTime(task.deletedAt, DEFAULT_BEIJING_TZ, lang)}
																	</span>
																) : null}
															</div>
														</div>
														<div className="btn-row">
															<button
																type="button"
																className="btn btn-ghost btn-sm"
																data-testid={`recall-task-${task.id}`}
																disabled={isBusy || onRestoreTask === undefined}
																onClick={() => void handleRecall(task, false)}
															>
																{t.inbox.recallToInbox}
															</button>
															{showSupersede ? (
																<button
																	type="button"
																	className="btn btn-primary btn-sm"
																	data-testid={`recall-supersede-task-${task.id}`}
																	disabled={isBusy || onRestoreTask === undefined}
																	onClick={() => void handleRecall(task, true)}
																>
																	{t.inbox.recallSupersede}
																</button>
															) : null}
														</div>
													</div>
												</div>
											);
										}}
									/>
								) : null}

								{deletedProjects.length > 0 ? (
									<div className="stack-md divider-top">
										<span className="field-label">{t.inbox.trashDeletedProjectsLabel}</span>
										<div className="item-list">
											{deletedProjects.map((proj) => (
												<div key={proj.id} className="task-card" data-testid={`trash-project-${proj.id}`}>
													<div className="task-title-line">
														<span className="task-title">{proj.title}</span>
														<span className="badge badge-neutral">{t.projectStatus[proj.status]}</span>
														{proj.deletedAt !== null ? (
															<span className="muted-text">
																{t.inbox.trashDeletedAt}:{" "}
																{formatDateTime(proj.deletedAt, DEFAULT_BEIJING_TZ, lang)}
															</span>
														) : null}
													</div>
												</div>
											))}
										</div>
									</div>
								) : null}

								{deletedRules.length > 0 ? (
									<div className="stack-md divider-top">
										<span className="field-label">{t.inbox.trashDeletedRulesLabel}</span>
										<div className="item-list">
											{deletedRules.map((rule) => (
												<div key={rule.id} className="task-card" data-testid={`trash-rule-${rule.id}`}>
													<div className="task-title-line">
														<span className="task-title">{rule.title}</span>
														<span className="badge badge-neutral">{t.recurrenceStatus.inactive}</span>
														{rule.deletedAt !== null ? (
															<span className="muted-text">
																{t.inbox.trashDeletedAt}:{" "}
																{formatDateTime(rule.deletedAt, DEFAULT_BEIJING_TZ, lang)}
															</span>
														) : null}
													</div>
												</div>
											))}
										</div>
									</div>
								) : null}
							</>
						)}
					</div>
				) : null}
			</div>
		</section>
	);
}
