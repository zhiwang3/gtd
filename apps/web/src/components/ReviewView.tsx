import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import type {
	AlertLevel,
	Area,
	ClockContext,
	PlainDate,
	Priority,
	Project,
	ProjectId,
	ReviewWindow,
	SeriesEndAction,
	Task,
	TaskId,
} from "@gtd/domain";
import type { ResolveConflictPayload, TransitionTaskPayload } from "../api.js";
import { DEFAULT_BEIJING_TZ, getAreaLabel } from "../areas.js";
import {
	formatAlertLevelLabel,
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	formatUtcLocalized,
	useI18n,
} from "../i18n.js";
import type { WorkspaceTab } from "../keyboard.js";
import { parseTagsInput } from "../validation.js";
import { AlertColorBar, projectHasDate, taskHasDate } from "./AlertColorBar.js";
import { DatePicker } from "./DatePicker.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface ReviewViewProps {
	readonly review: ReviewWindow;
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly onSwitchTab: (tab: WorkspaceTab) => void;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddToToday: (task: Task) => Promise<void>;
	readonly onMoveToInactive: (task: Task) => Promise<void>;
	readonly onResetWaitingAging: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onResolveConflict: (originalTaskId: TaskId, payload: ResolveConflictPayload) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenProject: (projectId: ProjectId) => void;
}

interface MergeDraft {
	readonly conflictTaskId: TaskId;
	readonly originalTaskId: TaskId;
	readonly originalVersion: number;
	readonly title: string;
	readonly notes: string;
	readonly priority: Priority;
	readonly alertLevel: AlertLevel;
	readonly tagsRaw: string;
	readonly scheduled: PlainDate | "";
	readonly deferUntil: PlainDate | "";
	readonly commitToToday: boolean;
}

function makeCardKeyHandler(onActivate: () => void) {
	return (e: KeyboardEvent<HTMLDivElement>): void => {
		if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
			e.preventDefault();
			onActivate();
		}
	};
}

export function ReviewView({
	review,
	tasks,
	projects,
	areas,
	clock,
	onSwitchTab,
	onTransitionTask,
	onAddToToday,
	onMoveToInactive,
	onResetWaitingAging,
	onResolveConflict,
	onTogglePriority,
	onOpenTask,
	onOpenProject,
}: ReviewViewProps) {
	const { lang, t } = useI18n();
	const [mergeDraft, setMergeDraft] = useState<MergeDraft | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [inactiveExpanded, setInactiveExpanded] = useState(false);
	const [dropPromptTask, setDropPromptTask] = useState<Task | null>(null);
	const [dropSeriesAction, setDropSeriesAction] = useState<SeriesEndAction>("advance_next");
	const [expandedProjectId, setExpandedProjectId] = useState<ProjectId | null>(null);

	const taskById = useMemo(() => new Map(tasks.map((tItem) => [tItem.id, tItem])), [tasks]);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);
	const tasksByProjectId = useMemo(() => {
		const map = new Map<ProjectId, Task[]>();
		for (const tItem of tasks) {
			if (tItem.deletedAt !== null || tItem.conflictOf !== null || tItem.projectId === null) {
				continue;
			}
			let list = map.get(tItem.projectId);
			if (list === undefined) {
				list = [];
				map.set(tItem.projectId, list);
			}
			list.push(tItem);
		}
		return map;
	}, [tasks]);

	const hasConflicts = review.unresolvedConflicts.length > 0;
	const hasStalled = review.stalledProjects.length > 0;
	const hasExceptions = hasConflicts || hasStalled;
	const exceptionsCount = review.unresolvedConflicts.length + review.stalledProjects.length;
	const activePoolCount = review.activePoolTasks.length + review.activePoolProjects.length;
	const waitingPoolCount = review.waitingOnlyProjects.length + review.waitingPoolTasks.length;
	const inactiveTotal = review.inactivePoolTasks.length + review.inactivePoolProjects.length;

	async function runBusy(key: string, fn: () => Promise<void>): Promise<void> {
		setActionError(null);
		setBusyKey(key);
		try {
			await fn();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Review action failed.");
		} finally {
			setBusyKey(null);
		}
	}

	function triggerDropTask(task: Task): void {
		if (task.recurrenceRuleId !== null) {
			setDropSeriesAction("advance_next");
			setDropPromptTask(task);
			return;
		}
		void runBusy(`drop-${task.id}`, () =>
			onTransitionTask(task.id, {
				targetStatus: "Dropped",
				expectedVersion: task.version,
				dropReason: "cancelled",
			}),
		);
	}

	async function handleConfirmDropSeries(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (dropPromptTask === null) return;
		const target = dropPromptTask;
		await runBusy(`drop-${target.id}`, async () => {
			await onTransitionTask(target.id, {
				targetStatus: "Dropped",
				expectedVersion: target.version,
				dropReason: "cancelled",
				seriesAction: dropSeriesAction,
			});
			setDropPromptTask(null);
		});
	}

	function renderDropSeriesPrompt(taskId: TaskId) {
		if (dropPromptTask === null || dropPromptTask.id !== taskId) {
			return null;
		}
		const busy = busyKey === `drop-${taskId}`;
		return (
			<form
				onSubmit={(e) => void handleConfirmDropSeries(e)}
				onClick={(e) => e.stopPropagation()}
				className="inline-editor inline-prompt"
				data-testid={`review-drop-series-form-${taskId}`}
			>
				<UiHint
					id="review.dropSeriesPrompt"
					i18nKey="review.dropSeriesPrompt"
					as="span"
					className="muted-text"
				>
					{t.review.dropSeriesPrompt}
				</UiHint>
				<select
					aria-label={t.today.seriesActionAria}
					value={dropSeriesAction}
					onChange={(e) => setDropSeriesAction(e.target.value as SeriesEndAction)}
				>
					<option value="advance_next">{t.seriesAction.advance_next}</option>
					<option value="end_series">{t.seriesAction.end_series}</option>
				</select>
				<div className="btn-row">
					<button
						type="submit"
						className="btn btn-primary btn-sm"
						disabled={busy}
						data-testid={`review-drop-series-confirm-${taskId}`}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.confirm" : undefined}
					>
						{t.common.confirm}
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						disabled={busy}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
						onClick={() => setDropPromptTask(null)}
					>
						{t.common.cancel}
					</button>
				</div>
			</form>
		);
	}

	function openMergeForm(original: Task, conflict: Task): void {
		setMergeDraft({
			conflictTaskId: conflict.id,
			originalTaskId: original.id,
			originalVersion: original.version,
			title: conflict.title !== original.title ? conflict.title : original.title,
			notes: conflict.notes || original.notes,
			priority: conflict.priority,
			alertLevel: conflict.alertLevel,
			tagsRaw: [...new Set([...original.tags, ...conflict.tags])].join(", "),
			scheduled: conflict.scheduled ?? original.scheduled ?? "",
			deferUntil: conflict.deferUntil ?? original.deferUntil ?? "",
			commitToToday: (conflict.committedForDate ?? original.committedForDate) !== null,
		});
		setActionError(null);
	}

	async function handleMergeSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (mergeDraft === null) return;
		if (mergeDraft.title.trim().length === 0) {
			setActionError(t.review.mergedTitleError);
			return;
		}
		const tagsRes = parseTagsInput(mergeDraft.tagsRaw, t.quickCapture.invalidTag);
		if (!tagsRes.ok) {
			setActionError(tagsRes.error);
			return;
		}

		await runBusy(`conflict-${mergeDraft.conflictTaskId}`, async () => {
			await onResolveConflict(mergeDraft.originalTaskId, {
				conflictTaskId: mergeDraft.conflictTaskId,
				resolution: "merge",
				expectedOriginalVersion: mergeDraft.originalVersion,
				mergedFields: {
					title: mergeDraft.title.trim(),
					notes: mergeDraft.notes,
					priority: mergeDraft.priority,
					alertLevel: mergeDraft.alertLevel,
					tags: tagsRes.tags,
					scheduled: mergeDraft.scheduled === "" ? null : mergeDraft.scheduled,
					deferUntil: mergeDraft.deferUntil === "" ? null : mergeDraft.deferUntil,
					committedForDate: mergeDraft.commitToToday ? clock.localDate : null,
				},
			});
			setMergeDraft(null);
		});
	}

	function handleReviewProjectClick(projectId: ProjectId): void {
		if (expandedProjectId === projectId) {
			onOpenProject(projectId);
		} else {
			setExpandedProjectId(projectId);
		}
	}

	function renderExpandedProjectChildren(projectId: ProjectId) {
		if (expandedProjectId !== projectId) {
			return null;
		}
		const children = tasksByProjectId.get(projectId) ?? [];
		return (
			<div
				className="review-project-children"
				data-testid={`review-project-children-${projectId}`}
				onClick={(e) => e.stopPropagation()}
			>
				{children.length === 0 ? (
					<span className="muted-text">{t.review.projectNoChildren}</span>
				) : (
					children.map((child) => (
						<div
							key={child.id}
							className="review-child-task-row"
							role="button"
							tabIndex={0}
							data-testid={`review-project-child-${child.id}`}
							onClick={(e) => {
								e.stopPropagation();
								onOpenTask(child.id);
							}}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									e.stopPropagation();
									onOpenTask(child.id);
								}
							}}
						>
							<div className="task-title-line">
								<AlertColorBar alertLevel={child.alertLevel} hasDate={taskHasDate(child)} />
								<span className="task-title">{child.title}</span>
								<UiBadge
									category="status"
									i18nKey={`taskStatus.${child.lifecycle.status}`}
									className="badge badge-neutral"
								>
									{t.taskStatus[child.lifecycle.status]}
								</UiBadge>
							</div>
							<PriorityStarButton task={child} onTogglePriority={onTogglePriority} />
						</div>
					))
				)}
			</div>
		);
	}

	function renderTaskContextBadges(task: Task) {
		const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
		const effectiveAreaId = task.projectId !== null ? (proj?.areaId ?? null) : task.areaId;
		const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId) : undefined;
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

	return (
		<section className="stack-lg" data-testid="review-view">
			{/* Top Summary Header */}
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2 data-i18n-key={import.meta.env.DEV ? "review.title" : undefined}>
							{t.review.title}
						</h2>
						<UiHint id="review.reviewDate" as="p" className="muted-text">
							{t.review.reviewDateLine(formatLocalDate(review.localDate, lang))}
						</UiHint>
					</div>
					<div className="btn-row">
						<button
							type="button"
							className="badge-btn"
							data-testid="review-inbox-badge"
							data-i18n-key={import.meta.env.DEV ? "review.inboxCountBtn" : undefined}
							onClick={() => onSwitchTab("inbox")}
						>
							{t.review.inboxCountBtn} <strong className="mono">{review.inboxCount}</strong>
						</button>
					</div>
				</div>

				<div className="summary-grid mono">
					<div className="stat-box" data-testid="review-stat-exceptions">
						<span data-i18n-key={import.meta.env.DEV ? "review.stats.exceptions" : undefined}>
							{t.review.stats.exceptions}
						</span>
						<strong>{exceptionsCount}</strong>
					</div>
					<div className="stat-box" data-testid="review-stat-active-pool">
						<span data-i18n-key={import.meta.env.DEV ? "review.stats.activePool" : undefined}>
							{t.review.stats.activePool}
						</span>
						<strong>{activePoolCount}</strong>
					</div>
					<div className="stat-box" data-testid="review-stat-waiting-pool">
						<span data-i18n-key={import.meta.env.DEV ? "review.stats.waitingPool" : undefined}>
							{t.review.stats.waitingPool}
						</span>
						<strong>{waitingPoolCount}</strong>
					</div>
					<div className="stat-box" data-testid="review-stat-inactive-pool">
						<span data-i18n-key={import.meta.env.DEV ? "review.stats.inactivePool" : undefined}>
							{t.review.stats.inactivePool}
						</span>
						<strong>{inactiveTotal}</strong>
					</div>
				</div>

				{actionError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{actionError}
					</div>
				) : null}
			</div>

			{/* Section 1: Exceptions (only shown when non-empty) */}
			{hasExceptions ? (
				<div className="stack-md" data-testid="review-exceptions-section">
					<div className="review-section-header">
						<h3>{t.review.sections.exceptionsHeading(exceptionsCount)}</h3>
						<UiHint
							id="review.exceptionsSubtitle"
							i18nKey="review.sections.exceptionsSubtitle"
							as="p"
							className="muted-text"
						>
							{t.review.sections.exceptionsSubtitle}
						</UiHint>
					</div>

					{hasConflicts ? (
						<div className="panel panel-accent-danger" data-testid="review-conflicts-section">
							<div className="panel-header">
								<div>
									<h3>{t.review.conflictsHeading(review.unresolvedConflicts.length)}</h3>
									<UiHint
										id="review.conflictsSubtitle"
										i18nKey="review.conflictsSubtitle"
										as="p"
										className="muted-text"
									>
										{t.review.conflictsSubtitle}
									</UiHint>
								</div>
							</div>

							<PaginatedList
								items={review.unresolvedConflicts}
								initialLimit={25}
								emptyText={t.review.conflictsEmpty}
								getKey={(c) => c.id}
								renderItem={(conflict) => {
									const original =
										conflict.conflictOf !== null ? taskById.get(conflict.conflictOf) : undefined;
									const busy = busyKey === `conflict-${conflict.id}`;
									const isMerging = mergeDraft?.conflictTaskId === conflict.id;

									if (original === undefined) {
										return (
											<div className="task-card" data-testid={`conflict-item-${conflict.id}`}>
												<p className="text-danger">
													{t.review.missingOriginal(conflict.id, String(conflict.conflictOf ?? ""))}
												</p>
											</div>
										);
									}

									return (
										<div className="task-card conflict-card" data-testid={`conflict-item-${conflict.id}`}>
											<div className="panel-header">
												<div>
													<UiBadge
														category="conflict"
														i18nKey="review.conflictBadge"
														className="badge badge-danger"
													>
														{t.review.conflictBadge}
													</UiBadge>{" "}
													<strong className="mono">
														{t.review.conflictHeader(original.id, original.version, conflict.id)}
													</strong>
												</div>
												<div className="btn-row">
													<button
														type="button"
														className="btn btn-ghost btn-sm"
														data-i18n-key={import.meta.env.DEV ? "review.keepOriginal" : undefined}
														disabled={busy}
														onClick={() =>
															void runBusy(`conflict-${conflict.id}`, () =>
																onResolveConflict(original.id, {
																	conflictTaskId: conflict.id,
																	resolution: "keep_original",
																	expectedOriginalVersion: original.version,
																}),
															)
														}
													>
														{t.review.keepOriginal}
													</button>
													<button
														type="button"
														className="btn btn-ghost btn-sm"
														data-i18n-key={import.meta.env.DEV ? "review.overwriteOriginal" : undefined}
														disabled={busy}
														onClick={() =>
															void runBusy(`conflict-${conflict.id}`, () =>
																onResolveConflict(original.id, {
																	conflictTaskId: conflict.id,
																	resolution: "overwrite_original",
																	expectedOriginalVersion: original.version,
																}),
															)
														}
													>
														{t.review.overwriteOriginal}
													</button>
													<button
														type="button"
														className="btn btn-primary btn-sm"
														data-i18n-key={import.meta.env.DEV ? (isMerging ? "review.cancelMerge" : "review.merge") : undefined}
														disabled={busy}
														onClick={() =>
															isMerging ? setMergeDraft(null) : openMergeForm(original, conflict)
														}
													>
														{isMerging ? t.review.cancelMerge : t.review.merge}
													</button>
												</div>
											</div>

											<div className="conflict-diff-table-wrap">
												<table className="conflict-diff-table">
													<thead>
														<tr>
															<th>{t.review.colField}</th>
															<th>{t.review.colOriginal(original.version)}</th>
															<th>{t.review.colCopy}</th>
														</tr>
													</thead>
													<tbody>
														<tr className={original.title !== conflict.title ? "diff-row" : ""}>
															<td>{t.review.fieldTitle}</td>
															<td>{original.title}</td>
															<td>{conflict.title}</td>
														</tr>
														<tr
															className={
																original.lifecycle.status !== conflict.lifecycle.status ? "diff-row" : ""
															}
														>
															<td>{t.review.fieldStatus}</td>
															<td>{t.taskStatus[original.lifecycle.status]}</td>
															<td>{t.taskStatus[conflict.lifecycle.status]}</td>
														</tr>
														<tr className={original.alertLevel !== conflict.alertLevel ? "diff-row" : ""}>
															<td>{t.review.fieldAlertLevel}</td>
															<td>{formatAlertLevelLabel(original.alertLevel, lang)}</td>
															<td>{formatAlertLevelLabel(conflict.alertLevel, lang)}</td>
														</tr>
														<tr className={original.scheduled !== conflict.scheduled ? "diff-row" : ""}>
															<td>{t.review.fieldScheduled}</td>
															<td>
																{original.scheduled !== null ? formatLocalDate(original.scheduled, lang) : "—"}
															</td>
															<td>
																{conflict.scheduled !== null ? formatLocalDate(conflict.scheduled, lang) : "—"}
															</td>
														</tr>
														<tr
															className={
																original.committedForDate !== conflict.committedForDate ? "diff-row" : ""
															}
														>
															<td>{t.review.fieldCommitted}</td>
															<td>
																{original.committedForDate !== null
																	? formatLocalDate(original.committedForDate, lang)
																	: "—"}
															</td>
															<td>
																{conflict.committedForDate !== null
																	? formatLocalDate(conflict.committedForDate, lang)
																	: "—"}
															</td>
														</tr>
														<tr className={original.notes !== conflict.notes ? "diff-row" : ""}>
															<td>{t.review.fieldNotes}</td>
															<td>{original.notes || "—"}</td>
															<td>{conflict.notes || "—"}</td>
														</tr>
													</tbody>
												</table>
											</div>

											{isMerging && mergeDraft !== null ? (
												<form
													onSubmit={(e) => void handleMergeSubmit(e)}
													className="inline-editor detail-grid"
													data-testid={`conflict-merge-form-${conflict.id}`}
												>
													<div className="span-2">
														<label htmlFor={`merge-title-${conflict.id}`} className="field-label">
															{t.review.mergedTitle}
														</label>
														<div className="btn-row">
															<input
																id={`merge-title-${conflict.id}`}
																type="text"
																value={mergeDraft.title}
																onChange={(e) =>
																	setMergeDraft({ ...mergeDraft, title: e.target.value })
																}
															/>
															<button
																type="button"
																className="btn btn-ghost btn-sm"
																onClick={() => setMergeDraft({ ...mergeDraft, title: original.title })}
															>
																{t.review.useOriginal}
															</button>
															<button
																type="button"
																className="btn btn-ghost btn-sm"
																onClick={() => setMergeDraft({ ...mergeDraft, title: conflict.title })}
															>
																{t.review.useCopy}
															</button>
														</div>
													</div>

													<div className="span-2">
														<label htmlFor={`merge-notes-${conflict.id}`} className="field-label">
															{t.review.mergedNotes}
														</label>
														<textarea
															id={`merge-notes-${conflict.id}`}
															rows={2}
															value={mergeDraft.notes}
															onChange={(e) => setMergeDraft({ ...mergeDraft, notes: e.target.value })}
														/>
													</div>

													<div>
														<label htmlFor={`merge-alert-${conflict.id}`} className="field-label">
															{t.review.fieldAlertLevel}
														</label>
														<select
															id={`merge-alert-${conflict.id}`}
															value={mergeDraft.alertLevel}
															onChange={(e) =>
																setMergeDraft({
																	...mergeDraft,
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
														<span className="field-label">{t.review.fieldCommitted}</span>
														<button
															type="button"
															id={`merge-commit-${conflict.id}`}
															aria-pressed={mergeDraft.commitToToday}
															className={`btn btn-sm ${mergeDraft.commitToToday ? "btn-primary" : "btn-ghost"}`}
															onClick={() =>
																setMergeDraft({
																	...mergeDraft,
																	commitToToday: !mergeDraft.commitToToday,
																})
															}
														>
															{mergeDraft.commitToToday
																? t.todayToggle.removeFromToday
																: t.todayToggle.addToToday}
														</button>
													</div>

													<div>
														<label htmlFor={`merge-sched-${conflict.id}`} className="field-label">
															{t.review.fieldScheduled}
														</label>
														<DatePicker
															id={`merge-sched-${conflict.id}`}
															value={mergeDraft.scheduled}
															referenceDate={clock.localDate}
															ariaLabel={t.review.fieldScheduled}
															onChange={(nextSched) =>
																setMergeDraft({ ...mergeDraft, scheduled: nextSched })
															}
														/>
													</div>

													<div className="span-2 btn-row-end">
														<button
															type="button"
															className="btn btn-ghost btn-sm"
															onClick={() => setMergeDraft(null)}
														>
															{t.common.cancel}
														</button>
														<button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
															{t.review.confirmMerge}
														</button>
													</div>
												</form>
											) : null}
										</div>
									);
								}}
							/>
						</div>
					) : null}

					{hasStalled ? (
						<div className="panel" data-testid="review-stalled-projects-section">
							<div className="panel-header">
								<div>
									<h3>{t.review.stalledHeading(review.stalledProjects.length)}</h3>
									<UiHint
										id="review.stalledSubtitle"
										i18nKey="review.stalledSubtitle"
										as="p"
										className="muted-text"
									>
										{t.review.stalledSubtitle}
									</UiHint>
								</div>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									data-i18n-key={import.meta.env.DEV ? "review.openProjects" : undefined}
									onClick={() => onSwitchTab("projects")}
								>
									{t.review.openProjects}
								</button>
							</div>
							<PaginatedList
								items={review.stalledProjects}
								initialLimit={25}
								emptyText={t.review.stalledEmpty}
								getKey={(p) => p.id}
								renderItem={(proj) => {
									const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
									const isExpanded = expandedProjectId === proj.id;
									return (
										<div
											className={`task-card task-card-clickable ${isExpanded ? "review-project-expanded" : ""}`}
											role="button"
											tabIndex={0}
											aria-expanded={isExpanded}
											data-testid={`stalled-project-${proj.id}`}
											onClick={() => handleReviewProjectClick(proj.id)}
											onKeyDown={makeCardKeyHandler(() => handleReviewProjectClick(proj.id))}
										>
											<div className="task-title-line">
												<AlertColorBar
													alertLevel={proj.alertLevel}
													hasDate={projectHasDate(proj)}
												/>
												<span className="task-title">{proj.title}</span>
												<UiBadge
													category="warning"
													i18nKey="review.stalledBadge"
													className="badge badge-danger"
												>
													{t.review.stalledBadge}
												</UiBadge>
												{proj.areaId !== null ? (
													<UiBadge category="area" className="badge badge-neutral">
														{getAreaLabel(proj.areaId, lang, area?.name)}
													</UiBadge>
												) : null}
												{isExpanded ? (
													<UiHint
														id="review.clickAgainToEdit"
														i18nKey="review.clickAgainToEdit"
														as="span"
														className="badge badge-info"
														testId={`review-project-edit-hint-${proj.id}`}
													>
														{t.review.clickAgainToEdit}
													</UiHint>
												) : null}
											</div>
											{proj.hardDeadline !== null ? (
												<div className="task-meta-line">
													<span>
														{t.today.dueLabel}: {formatDeadline(proj.hardDeadline, clock, lang)}
													</span>
												</div>
											) : null}
											{renderExpandedProjectChildren(proj.id)}
										</div>
									);
								}}
							/>
						</div>
					) : null}
				</div>
			) : null}

			{/* Section 2: Active Pool */}
			<div className="stack-md" data-testid="review-active-pool-section">
				<div className="review-section-header">
					<h3>{t.review.sections.activePoolHeading(activePoolCount)}</h3>
					<UiHint
						id="review.activePoolSubtitle"
						i18nKey="review.sections.activePoolSubtitle"
						as="p"
						className="muted-text"
					>
						{t.review.sections.activePoolSubtitle}
					</UiHint>
				</div>

				<div className="panel" data-testid="review-active-tasks-list">
					<div className="panel-header">
						<h3>{t.review.activeTasksHeading(review.activePoolTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.activePoolTasks}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-active-tasks"
						emptyText={t.review.activeTasksEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => {
							const { task } = entry;
							const busy =
								busyKey === `today-${task.id}` ||
								busyKey === `inactive-${task.id}` ||
								busyKey === `drop-${task.id}`;
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`active-pool-task-${task.id}`}
									onClick={() => onOpenTask(task.id)}
									onKeyDown={makeCardKeyHandler(() => onOpenTask(task.id))}
								>
									<div className="task-row">
										<div className="task-title-block">
											<div className="task-title-line">
												<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
												<span className="task-title">{task.title}</span>
												{entry.isAging ? (
													<UiBadge
														category="aging"
														className="badge badge-warn"
														testId={`aging-badge-${task.id}`}
													>
														{t.review.agingBadge(entry.ageDays)}
													</UiBadge>
												) : null}
												{renderTaskContextBadges(task)}
											</div>
											{task.scheduled !== null || task.hardDeadline !== null ? (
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
											) : null}
										</div>
										<div className="btn-row" onClick={(e) => e.stopPropagation()}>
											<button
												type="button"
												className="btn btn-primary btn-sm"
												data-testid={`review-active-today-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
												disabled={busy}
												onClick={() =>
													void runBusy(`today-${task.id}`, () => onAddToToday(task))
												}
											>
												{t.todayToggle.addToToday}
											</button>
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`review-active-inactive-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.setInactive" : undefined}
												disabled={busy}
												onClick={() =>
													void runBusy(`inactive-${task.id}`, () => onMoveToInactive(task))
												}
											>
												{t.review.moveToInactive}
											</button>
											<button
												type="button"
												className="btn btn-ghost btn-sm text-danger"
												data-testid={`review-active-drop-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.abandon" : undefined}
												disabled={busy}
												onClick={() => triggerDropTask(task)}
											>
												{t.review.dropBtn}
											</button>
											<PriorityStarButton
												task={task}
												onTogglePriority={onTogglePriority}
												disabled={busy}
											/>
										</div>
									</div>
									{renderDropSeriesPrompt(task.id)}
								</div>
							);
						}}
					/>
				</div>

				<div className="panel" data-testid="review-active-projects-list">
					<div className="panel-header">
						<h3>{t.review.activeProjectsHeading(review.activePoolProjects.length)}</h3>
					</div>
					<PaginatedList
						items={review.activePoolProjects}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-active-projects"
						emptyText={t.review.activeProjectsEmpty}
						getKey={(entry) => entry.project.id}
						renderItem={(entry) => {
							const { project } = entry;
							const area = project.areaId !== null ? areaById.get(project.areaId) : undefined;
							const isExpanded = expandedProjectId === project.id;
							return (
								<div
									className={`task-card task-card-clickable ${isExpanded ? "review-project-expanded" : ""}`}
									role="button"
									tabIndex={0}
									aria-expanded={isExpanded}
									data-testid={`active-pool-project-${project.id}`}
									onClick={() => handleReviewProjectClick(project.id)}
									onKeyDown={makeCardKeyHandler(() => handleReviewProjectClick(project.id))}
								>
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={project.alertLevel}
											hasDate={projectHasDate(project)}
										/>
										<span className="task-title">{project.title}</span>
										{entry.isAging ? (
											<UiBadge
												category="aging"
												className="badge badge-warn"
												testId={`aging-project-badge-${project.id}`}
											>
												{t.review.agingBadge(entry.ageDays)}
											</UiBadge>
										) : null}
										{project.areaId !== null ? (
											<UiBadge category="area" className="badge badge-neutral">
												{getAreaLabel(project.areaId, lang, area?.name)}
											</UiBadge>
										) : null}
										{isExpanded ? (
											<UiHint
												id="review.clickAgainToEdit"
												i18nKey="review.clickAgainToEdit"
												as="span"
												className="badge badge-info"
												testId={`review-project-edit-hint-${project.id}`}
											>
												{t.review.clickAgainToEdit}
											</UiHint>
										) : null}
									</div>
									<div className="task-meta-line">
										<span>
											{t.review.latestActivity}:{" "}
											{formatUtcLocalized(entry.latestActivityAt, DEFAULT_BEIJING_TZ, lang)}
										</span>
										{project.hardDeadline !== null ? (
											<span>
												{t.today.dueLabel}: {formatDeadline(project.hardDeadline, clock, lang)}
											</span>
										) : null}
									</div>
									{renderExpandedProjectChildren(project.id)}
								</div>
							);
						}}
					/>
				</div>
			</div>

			{/* Section 3: Waiting Pool (Tasks before Projects) */}
			<div className="stack-md" data-testid="review-waiting-pool-section">
				<div className="review-section-header">
					<h3>{t.review.sections.waitingPoolHeading(waitingPoolCount)}</h3>
					<UiHint
						id="review.waitingPoolSubtitle"
						i18nKey="review.sections.waitingPoolSubtitle"
						as="p"
						className="muted-text"
					>
						{t.review.sections.waitingPoolSubtitle}
					</UiHint>
				</div>

				<div className="panel" data-testid="review-waiting-tasks-list">
					<div className="panel-header">
						<h3>{t.review.waitingTasksHeading(review.waitingPoolTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.waitingPoolTasks}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-waiting-tasks"
						emptyText={t.review.waitingTasksEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => {
							const { task } = entry;
							const busy =
								busyKey === `today-${task.id}` ||
								busyKey === `reset-${task.id}` ||
								busyKey === `inactive-${task.id}` ||
								busyKey === `drop-${task.id}`;
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`waiting-pool-task-${task.id}`}
									onClick={() => onOpenTask(task.id)}
									onKeyDown={makeCardKeyHandler(() => onOpenTask(task.id))}
								>
									<div className="task-row">
										<div className="task-title-block">
											<div className="task-title-line">
												<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
												<span className="task-title">{task.title}</span>
												{entry.isAging ? (
													<UiBadge
														category="aging"
														className="badge badge-warn"
														testId={`aging-waiting-badge-${task.id}`}
													>
														{t.review.agingBadge(entry.ageDays)}
													</UiBadge>
												) : null}
												{renderTaskContextBadges(task)}
											</div>
											{task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null ? (
												<div className="task-meta-line">
													<span>
														{t.today.followUpLabel}:{" "}
														{formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
													</span>
												</div>
											) : null}
										</div>
										<div className="btn-row" onClick={(e) => e.stopPropagation()}>
											<button
												type="button"
												className="btn btn-primary btn-sm"
												data-testid={`review-waiting-today-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
												disabled={busy}
												onClick={() =>
													void runBusy(`today-${task.id}`, () => onAddToToday(task))
												}
											>
												{t.todayToggle.addToToday}
											</button>
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`review-reset-aging-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.resetAging" : undefined}
												disabled={busy}
												onClick={() =>
													void runBusy(`reset-${task.id}`, () =>
														onResetWaitingAging(task.id, task.version),
													)
												}
											>
												{t.review.resetWaitingAging}
											</button>
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												data-testid={`review-waiting-inactive-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.setInactive" : undefined}
												disabled={busy}
												onClick={() =>
													void runBusy(`inactive-${task.id}`, () => onMoveToInactive(task))
												}
											>
												{t.review.moveToInactive}
											</button>
											<button
												type="button"
												className="btn btn-ghost btn-sm text-danger"
												data-testid={`review-waiting-drop-${task.id}`}
												data-i18n-key={import.meta.env.DEV ? "sharedActions.abandon" : undefined}
												disabled={busy}
												onClick={() => triggerDropTask(task)}
											>
												{t.review.dropBtn}
											</button>
											<PriorityStarButton
												task={task}
												onTogglePriority={onTogglePriority}
												disabled={busy}
											/>
										</div>
									</div>
									{renderDropSeriesPrompt(task.id)}
								</div>
							);
						}}
					/>
				</div>

				<div className="panel" data-testid="review-waiting-projects-section">
					<div className="panel-header">
						<div>
							<h3>{t.review.waitingProjectsHeading(review.waitingOnlyProjects.length)}</h3>
							<UiHint
								id="review.waitingProjectsSubtitle"
								i18nKey="review.waitingProjectsSubtitle"
								as="p"
								className="muted-text"
							>
								{t.review.waitingProjectsSubtitle}
							</UiHint>
						</div>
					</div>
					<PaginatedList
						items={review.waitingOnlyProjects}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-waiting-projects"
						emptyText={t.review.waitingProjectsEmpty}
						getKey={(entry) => entry.project.id}
						renderItem={(entry) => {
							const area =
								entry.project.areaId !== null ? areaById.get(entry.project.areaId) : undefined;
							const isExpanded = expandedProjectId === entry.project.id;
							return (
								<div
									className={`task-card task-card-clickable ${isExpanded ? "review-project-expanded" : ""}`}
									role="button"
									tabIndex={0}
									aria-expanded={isExpanded}
									data-testid={`waiting-project-${entry.project.id}`}
									onClick={() => handleReviewProjectClick(entry.project.id)}
									onKeyDown={makeCardKeyHandler(() => handleReviewProjectClick(entry.project.id))}
								>
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={entry.project.alertLevel}
											hasDate={projectHasDate(entry.project)}
										/>
										<span className="task-title">{entry.project.title}</span>
										<UiBadge category="status" className="badge badge-neutral">
											{t.review.waitingOnlyBadge(entry.waitingTasks.length)}
										</UiBadge>
										{entry.isAging ? (
											<UiBadge
												category="aging"
												className="badge badge-warn"
												testId={`aging-waiting-project-badge-${entry.project.id}`}
											>
												{t.review.agingBadge(entry.ageDays)}
											</UiBadge>
										) : null}
										{entry.project.areaId !== null ? (
											<UiBadge category="area" className="badge badge-neutral">
												{getAreaLabel(entry.project.areaId, lang, area?.name)}
											</UiBadge>
										) : null}
										{isExpanded ? (
											<UiHint
												id="review.clickAgainToEdit"
												i18nKey="review.clickAgainToEdit"
												as="span"
												className="badge badge-info"
												testId={`review-project-edit-hint-${entry.project.id}`}
											>
												{t.review.clickAgainToEdit}
											</UiHint>
										) : null}
									</div>
									<div className="task-meta-line">
										<span>
											{t.review.earliestFollowUp}:{" "}
											{entry.earliestFollowUpAt !== null
												? formatUtcLocalized(entry.earliestFollowUpAt, DEFAULT_BEIJING_TZ, lang)
												: t.review.noneSet}
										</span>
									</div>
									{renderExpandedProjectChildren(entry.project.id)}
								</div>
							);
						}}
					/>
				</div>
			</div>

			{/* Section 4: Inactive Pool (collapsed by default, tasks + projects only) */}
			<div className="panel" data-testid="review-inactive-pool-section">
				<div className="panel-header">
					<div>
						<button
							type="button"
							className="trash-toggle-btn"
							data-testid="review-inactive-toggle"
							aria-expanded={inactiveExpanded}
							onClick={() => setInactiveExpanded((prev) => !prev)}
						>
							<span>{inactiveExpanded ? "▾" : "▸"}</span>
							<h3>{t.review.sections.inactivePoolToggle(inactiveTotal)}</h3>
						</button>
						<UiHint
							id="review.inactivePoolSubtitle"
							i18nKey="review.sections.inactivePoolSubtitle"
							as="p"
							className="muted-text"
						>
							{t.review.sections.inactivePoolSubtitle}
						</UiHint>
					</div>
				</div>

				{inactiveExpanded ? (
					<div className="stack-lg divider-top" data-testid="review-inactive-expanded">
						{/* Inactive Tasks (no aging badges) */}
						<div className="stack-md" data-testid="review-inactive-tasks-list">
							<h4>{t.review.inactiveTasksHeading(review.inactivePoolTasks.length)}</h4>
							<PaginatedList
								items={review.inactivePoolTasks}
								mode="paged"
								pageSize={5}
								testIdPrefix="review-inactive-tasks"
								emptyText={t.review.inactiveTasksEmpty}
								getKey={(task) => task.id}
								renderItem={(task) => {
									const busy =
										busyKey === `today-${task.id}` ||
										busyKey === `act-${task.id}` ||
										busyKey === `drop-${task.id}`;
									return (
										<div
											className="task-card task-card-clickable"
											role="button"
											tabIndex={0}
											data-testid={`inactive-pool-task-${task.id}`}
											onClick={() => onOpenTask(task.id)}
											onKeyDown={makeCardKeyHandler(() => onOpenTask(task.id))}
										>
											<div className="task-row">
												<div className="task-title-block">
													<div className="task-title-line">
														<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
														<span className="task-title">{task.title}</span>
														<UiBadge
															category="status"
															i18nKey={`taskStatus.${task.lifecycle.status}`}
															className="badge badge-neutral"
														>
															{t.taskStatus[task.lifecycle.status]}
														</UiBadge>
														{renderTaskContextBadges(task)}
													</div>
												</div>
												<div className="btn-row" onClick={(e) => e.stopPropagation()}>
													<button
														type="button"
														className="btn btn-primary btn-sm"
														data-testid={`review-inactive-today-${task.id}`}
														data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
														disabled={busy}
														onClick={() =>
															void runBusy(`today-${task.id}`, () => onAddToToday(task))
														}
													>
														{t.todayToggle.addToToday}
													</button>
													<button
														type="button"
														className="btn btn-ghost btn-sm"
														data-testid={`review-inactive-activate-${task.id}`}
														data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
														disabled={busy}
														onClick={() =>
															void runBusy(`act-${task.id}`, () =>
																onTransitionTask(task.id, {
																	targetStatus: "Active",
																	expectedVersion: task.version,
																}),
															)
														}
													>
														{t.review.activateBtn}
													</button>
													<button
														type="button"
														className="btn btn-ghost btn-sm text-danger"
														data-testid={`review-inactive-drop-${task.id}`}
														data-i18n-key={import.meta.env.DEV ? "sharedActions.abandon" : undefined}
														disabled={busy}
														onClick={() => triggerDropTask(task)}
													>
														{t.review.dropBtn}
													</button>
													<PriorityStarButton
														task={task}
														onTogglePriority={onTogglePriority}
														disabled={busy}
													/>
												</div>
											</div>
											{renderDropSeriesPrompt(task.id)}
										</div>
									);
								}}
							/>
						</div>

						{/* Inactive Projects (no aging badges) */}
						<div className="stack-md" data-testid="review-inactive-projects-list">
							<h4>{t.review.inactiveProjectsHeading(review.inactivePoolProjects.length)}</h4>
							<PaginatedList
								items={review.inactivePoolProjects}
								mode="paged"
								pageSize={5}
								testIdPrefix="review-inactive-projects"
								emptyText={t.review.inactiveProjectsEmpty}
								getKey={(proj) => proj.id}
								renderItem={(proj) => {
									const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
									const isExpanded = expandedProjectId === proj.id;
									return (
										<div
											className={`task-card task-card-clickable ${isExpanded ? "review-project-expanded" : ""}`}
											role="button"
											tabIndex={0}
											aria-expanded={isExpanded}
											data-testid={`inactive-pool-project-${proj.id}`}
											onClick={() => handleReviewProjectClick(proj.id)}
											onKeyDown={makeCardKeyHandler(() => handleReviewProjectClick(proj.id))}
										>
											<div className="task-title-line">
												<AlertColorBar
													alertLevel={proj.alertLevel}
													hasDate={projectHasDate(proj)}
												/>
												<span className="task-title">{proj.title}</span>
												<UiBadge
													category="status"
													i18nKey={`projectStatus.${proj.status}`}
													className={`badge badge-proj-${proj.status.toLowerCase()}`}
												>
													{t.projectStatus[proj.status]}
												</UiBadge>
												{proj.areaId !== null ? (
													<UiBadge category="area" className="badge badge-neutral">
														{getAreaLabel(proj.areaId, lang, area?.name)}
													</UiBadge>
												) : null}
												{isExpanded ? (
													<UiHint
														id="review.clickAgainToEdit"
														i18nKey="review.clickAgainToEdit"
														as="span"
														className="badge badge-info"
														testId={`review-project-edit-hint-${proj.id}`}
													>
														{t.review.clickAgainToEdit}
													</UiHint>
												) : null}
											</div>
											{proj.hardDeadline !== null ? (
												<div className="task-meta-line">
													<span>
														{t.today.dueLabel}: {formatDeadline(proj.hardDeadline, clock, lang)}
													</span>
												</div>
											) : null}
											{renderExpandedProjectChildren(proj.id)}
										</div>
									);
								}}
							/>
						</div>
					</div>
				) : null}
			</div>
		</section>
	);
}
