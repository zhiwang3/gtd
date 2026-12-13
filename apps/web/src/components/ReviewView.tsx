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
import {
	compareBySortMode,
	computeAgeDays,
	loadReviewSort,
	projectSortDeadlineMs,
	saveReviewSort,
	taskSortDeadlineMs,
	type ReviewSortBy,
} from "../sort.js";
import { parseTagsInput } from "../validation.js";
import { AlertColorBar, projectHasDate, taskHasDate } from "./AlertColorBar.js";
import { CompleteCircleButton } from "./CompleteCircleButton.js";
import { DatePicker } from "./DatePicker.js";
import { ItemSubtitle } from "./ItemSubtitle.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { RowOverflowMenu } from "./RowOverflowMenu.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface ReviewViewProps {
	readonly review: ReviewWindow;
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly inProgressAgingDays?: number | undefined;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onCompleteTask?: ((task: Task) => Promise<void>) | undefined;
	readonly onCompleteProject?: ((project: Project) => Promise<void>) | undefined;
	readonly onAddToToday: (task: Task) => Promise<void>;
	readonly onMoveToInactive: (task: Task) => Promise<void>;
	readonly onSoftDeleteTask?: ((task: Task) => Promise<void>) | undefined;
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
	inProgressAgingDays = 7,
	onTransitionTask,
	onCompleteTask,
	onCompleteProject,
	onAddToToday,
	onMoveToInactive,
	onSoftDeleteTask,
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
	const [expandedProjectId, setExpandedProjectId] = useState<ProjectId | null>(null);
	const [sortBy, setSortBy] = useState<ReviewSortBy>(() => loadReviewSort());
	const locale = lang === "zh" ? "zh-Hans-CN" : "en";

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

	const sortedActivePoolTasks = useMemo(
		() =>
			review.activePoolTasks
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.task.id,
							title: a.task.title,
							createdAt: a.task.createdAt,
							deadlineMs: taskSortDeadlineMs(a.task),
							ageDays: a.ageDays,
							updatedAt: a.task.updatedAt,
						},
						{
							id: b.task.id,
							title: b.task.title,
							createdAt: b.task.createdAt,
							deadlineMs: taskSortDeadlineMs(b.task),
							ageDays: b.ageDays,
							updatedAt: b.task.updatedAt,
						},
						sortBy,
						locale,
					),
				),
		[review.activePoolTasks, sortBy, locale],
	);

	const sortedActivePoolProjects = useMemo(
		() =>
			review.activePoolProjects
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.project.id,
							title: a.project.title,
							createdAt: a.project.createdAt,
							deadlineMs: projectSortDeadlineMs(a.project),
							ageDays: a.ageDays,
							updatedAt: a.latestActivityAt,
						},
						{
							id: b.project.id,
							title: b.project.title,
							createdAt: b.project.createdAt,
							deadlineMs: projectSortDeadlineMs(b.project),
							ageDays: b.ageDays,
							updatedAt: b.latestActivityAt,
						},
						sortBy,
						locale,
					),
				),
		[review.activePoolProjects, sortBy, locale],
	);

	const sortedWaitingPoolTasks = useMemo(
		() =>
			review.waitingPoolTasks
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.task.id,
							title: a.task.title,
							createdAt: a.task.createdAt,
							deadlineMs: taskSortDeadlineMs(a.task),
							ageDays: a.ageDays,
							updatedAt: a.task.updatedAt,
						},
						{
							id: b.task.id,
							title: b.task.title,
							createdAt: b.task.createdAt,
							deadlineMs: taskSortDeadlineMs(b.task),
							ageDays: b.ageDays,
							updatedAt: b.task.updatedAt,
						},
						sortBy,
						locale,
					),
				),
		[review.waitingPoolTasks, sortBy, locale],
	);

	const sortedWaitingOnlyProjects = useMemo(
		() =>
			review.waitingOnlyProjects
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.project.id,
							title: a.project.title,
							createdAt: a.project.createdAt,
							deadlineMs:
								a.earliestFollowUpAt !== null
									? Date.parse(a.earliestFollowUpAt)
									: projectSortDeadlineMs(a.project),
							ageDays: a.ageDays,
							updatedAt: a.project.updatedAt,
						},
						{
							id: b.project.id,
							title: b.project.title,
							createdAt: b.project.createdAt,
							deadlineMs:
								b.earliestFollowUpAt !== null
									? Date.parse(b.earliestFollowUpAt)
									: projectSortDeadlineMs(b.project),
							ageDays: b.ageDays,
							updatedAt: b.project.updatedAt,
						},
						sortBy,
						locale,
					),
				),
		[review.waitingOnlyProjects, sortBy, locale],
	);

	const sortedInactivePoolTasks = useMemo(
		() =>
			review.inactivePoolTasks
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.id,
							title: a.title,
							createdAt: a.createdAt,
							deadlineMs: taskSortDeadlineMs(a),
							ageDays: computeAgeDays(a.updatedAt, clock.nowUtc),
							updatedAt: a.updatedAt,
						},
						{
							id: b.id,
							title: b.title,
							createdAt: b.createdAt,
							deadlineMs: taskSortDeadlineMs(b),
							ageDays: computeAgeDays(b.updatedAt, clock.nowUtc),
							updatedAt: b.updatedAt,
						},
						sortBy,
						locale,
					),
				),
		[review.inactivePoolTasks, sortBy, locale, clock.nowUtc],
	);

	const sortedInactivePoolProjects = useMemo(
		() =>
			review.inactivePoolProjects
				.slice()
				.sort((a, b) =>
					compareBySortMode(
						{
							id: a.id,
							title: a.title,
							createdAt: a.createdAt,
							deadlineMs: projectSortDeadlineMs(a),
							ageDays: computeAgeDays(a.updatedAt, clock.nowUtc),
							updatedAt: a.updatedAt,
						},
						{
							id: b.id,
							title: b.title,
							createdAt: b.createdAt,
							deadlineMs: projectSortDeadlineMs(b),
							ageDays: computeAgeDays(b.updatedAt, clock.nowUtc),
							updatedAt: b.updatedAt,
						},
						sortBy,
						locale,
					),
				),
		[review.inactivePoolProjects, sortBy, locale, clock.nowUtc],
	);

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

	function renderExpandedProjectChildren(projectId: ProjectId, isActiveProject = false) {
		if (expandedProjectId !== projectId) {
			return null;
		}
		const children = tasksByProjectId.get(projectId) ?? [];
		return (
			<div
				className="review-project-children"
				data-testid={`review-project-children-${projectId}`}
				onClick={children.length > 0 ? (e) => e.stopPropagation() : undefined}
			>
				{children.length === 0 ? (
					<span className="muted-text">{t.review.projectNoChildren}</span>
				) : (
					children.map((child) => {
						const childAgeDays = computeAgeDays(child.updatedAt, clock.nowUtc);
						const showChildAgingBadge =
							isActiveProject &&
							child.lifecycle.status === "Active" &&
							!taskHasDate(child) &&
							childAgeDays >= inProgressAgingDays;

						return (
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
									{showChildAgingBadge ? (
										<UiBadge
											category="aging"
											className="badge badge-warn"
											testId={`review-child-aged-${child.id}`}
										>
											{t.review.agingBadge(childAgeDays)}
										</UiBadge>
									) : null}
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
						);
					})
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
			{/* Top Toolbar */}
			<div className="panel">
				<UiHint id="review.reviewDate" as="p" className="muted-text">
					{t.review.reviewDateLine(formatLocalDate(review.localDate, lang))}
				</UiHint>

				<div className="review-toolbar">
					<select
						data-testid="review-sort-select"
						aria-label={t.review.sortLabel}
						className="browse-sort-select"
						value={sortBy}
						onChange={(e) => {
							const next = e.target.value as ReviewSortBy;
							setSortBy(next);
							saveReviewSort(next);
						}}
					>
						<option value="aging">{t.review.sortAging}</option>
						<option value="deadline">{t.review.sortDeadline}</option>
						<option value="createdAt">{t.review.sortCreatedAt}</option>
						<option value="name">{t.review.sortName}</option>
					</select>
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
											<div className="task-row">
												<div className="task-main">
													<AlertColorBar
														alertLevel={proj.alertLevel}
														hasDate={projectHasDate(proj)}
													/>
													{onCompleteProject !== undefined ? (
														<CompleteCircleButton
															testId={`review-complete-project-${proj.id}`}
															onComplete={() => onCompleteProject(proj)}
														/>
													) : null}
													<div className="task-title-block">
														<div className="task-title-line">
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
														<ItemSubtitle
															dateText={
																proj.hardDeadline !== null
																	? `${t.today.dueLabel}: ${formatDeadline(proj.hardDeadline, clock, lang)}`
																	: null
															}
															notes={proj.notes}
														/>
													</div>
												</div>
											</div>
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
						items={sortedActivePoolTasks}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-active-tasks"
						emptyText={t.review.activeTasksEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => {
							const { task } = entry;
							const busy =
								busyKey === `done-${task.id}` ||
								busyKey === `today-${task.id}` ||
								busyKey === `inactive-${task.id}`;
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
										<div className="task-main">
											<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
											<CompleteCircleButton
												testId={`review-active-done-${task.id}`}
												disabled={busy}
												onComplete={() =>
													runBusy(`done-${task.id}`, () =>
														onCompleteTask !== undefined
															? onCompleteTask(task)
															: onTransitionTask(task.id, {
																	targetStatus: "Done",
																	expectedVersion: task.version,
																}),
													)
												}
											/>
											<div className="task-title-block">
												<div className="task-title-line">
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
												<ItemSubtitle
													dateText={
														[
															task.scheduled !== null
																? `${t.today.scheduledLabel} ${formatLocalDate(task.scheduled, lang)}`
																: null,
															task.hardDeadline !== null
																? `${t.today.dueLabel} ${formatDeadline(task.hardDeadline, clock, lang)}`
																: null,
														]
															.filter(Boolean)
															.join(" · ") || null
													}
													notes={task.notes}
												/>
											</div>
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
											<PriorityStarButton
												task={task}
												onTogglePriority={onTogglePriority}
												disabled={busy}
											/>
											<RowOverflowMenu
												disabled={busy}
												testId={`review-active-more-${task.id}`}
												items={[
													{
														key: "inactive",
														label: t.review.moveToInactive,
														i18nKey: "sharedActions.setInactive",
														testId: `review-active-inactive-${task.id}`,
														onClick: () => runBusy(`inactive-${task.id}`, () => onMoveToInactive(task)),
													},
													{
														key: "abandon",
														label: t.review.dropBtn,
														i18nKey: "sharedActions.abandon",
														danger: true,
														testId: `review-active-abandon-${task.id}`,
														onClick: () =>
															runBusy(`drop-${task.id}`, () =>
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
																	testId: `review-active-delete-${task.id}`,
																	onClick: () => runBusy(`del-${task.id}`, () => onSoftDeleteTask(task)),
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

				<div className="panel" data-testid="review-active-projects-list">
					<div className="panel-header">
						<h3>{t.review.activeProjectsHeading(review.activePoolProjects.length)}</h3>
					</div>
					<PaginatedList
						items={sortedActivePoolProjects}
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
									<div className="task-row">
										<div className="task-main">
											<AlertColorBar
												alertLevel={project.alertLevel}
												hasDate={projectHasDate(project)}
											/>
											{onCompleteProject !== undefined ? (
												<CompleteCircleButton
													testId={`review-complete-project-${project.id}`}
													onComplete={() => onCompleteProject(project)}
												/>
											) : null}
											<div className="task-title-block">
												<div className="task-title-line">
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
												<ItemSubtitle
													dateText={[
														`${t.review.latestActivity}: ${formatUtcLocalized(entry.latestActivityAt, DEFAULT_BEIJING_TZ, lang)}`,
														project.hardDeadline !== null
															? `${t.today.dueLabel}: ${formatDeadline(project.hardDeadline, clock, lang)}`
															: null,
													]
														.filter(Boolean)
														.join(" · ")}
													notes={project.notes}
												/>
											</div>
										</div>
									</div>
									{renderExpandedProjectChildren(project.id, true)}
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
						items={sortedWaitingPoolTasks}
						mode="paged"
						pageSize={5}
						testIdPrefix="review-waiting-tasks"
						emptyText={t.review.waitingTasksEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => {
							const { task } = entry;
							const busy =
								busyKey === `done-${task.id}` || busyKey === `today-${task.id}`;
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
										<div className="task-main">
											<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
											<CompleteCircleButton
												testId={`review-waiting-done-${task.id}`}
												disabled={busy}
												onComplete={() =>
													runBusy(`done-${task.id}`, () =>
														onCompleteTask !== undefined
															? onCompleteTask(task)
															: onTransitionTask(task.id, {
																	targetStatus: "Done",
																	expectedVersion: task.version,
																}),
													)
												}
											/>
											<div className="task-title-block">
												<div className="task-title-line">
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
												<ItemSubtitle
													dateText={
														task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null
															? `${t.today.followUpLabel}: ${formatDateTime(task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}`
															: null
													}
													notes={task.notes}
												/>
											</div>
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
											<PriorityStarButton
												task={task}
												onTogglePriority={onTogglePriority}
												disabled={busy}
											/>
											<RowOverflowMenu
												disabled={busy}
												testId={`review-waiting-more-${task.id}`}
												items={[
													{
														key: "active",
														label: t.review.activateBtn,
														i18nKey: "sharedActions.setActive",
														testId: `review-waiting-activate-${task.id}`,
														onClick: () =>
															runBusy(`act-${task.id}`, () =>
																onTransitionTask(task.id, {
																	targetStatus: "Active",
																	expectedVersion: task.version,
																}),
															),
													},
													{
														key: "abandon",
														label: t.review.dropBtn,
														i18nKey: "sharedActions.abandon",
														danger: true,
														testId: `review-waiting-abandon-${task.id}`,
														onClick: () =>
															runBusy(`drop-${task.id}`, () =>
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
																	testId: `review-waiting-delete-${task.id}`,
																	onClick: () => runBusy(`del-${task.id}`, () => onSoftDeleteTask(task)),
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
						items={sortedWaitingOnlyProjects}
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
									<div className="task-row">
										<div className="task-main">
											<AlertColorBar
												alertLevel={entry.project.alertLevel}
												hasDate={projectHasDate(entry.project)}
											/>
											{onCompleteProject !== undefined ? (
												<CompleteCircleButton
													testId={`review-complete-project-${entry.project.id}`}
													onComplete={() => onCompleteProject(entry.project)}
												/>
											) : null}
											<div className="task-title-block">
												<div className="task-title-line">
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
											</div>
										</div>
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
								items={sortedInactivePoolTasks}
								mode="paged"
								pageSize={5}
								testIdPrefix="review-inactive-tasks"
								emptyText={t.review.inactiveTasksEmpty}
								getKey={(task) => task.id}
								renderItem={(task) => {
									const busy =
										busyKey === `today-${task.id}` || busyKey === `act-${task.id}`;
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
												<div className="task-main">
													<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
													<CompleteCircleButton
														testId={`review-inactive-done-${task.id}`}
														disabled={busy}
														onComplete={() =>
															runBusy(`done-${task.id}`, () =>
																onCompleteTask !== undefined
																	? onCompleteTask(task)
																	: onTransitionTask(task.id, {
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
																category="status"
																i18nKey={`taskStatus.${task.lifecycle.status}`}
																className="badge badge-neutral"
															>
																{t.taskStatus[task.lifecycle.status]}
															</UiBadge>
															{renderTaskContextBadges(task)}
														</div>
														<ItemSubtitle
															dateText={
																task.hardDeadline !== null
																	? `${t.today.dueLabel}: ${formatDeadline(task.hardDeadline, clock, lang)}`
																	: task.scheduled !== null
																		? `${t.today.scheduledLabel}: ${formatLocalDate(task.scheduled, lang)}`
																		: null
															}
															notes={task.notes}
														/>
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
													<PriorityStarButton
														task={task}
														onTogglePriority={onTogglePriority}
														disabled={busy}
													/>
													<RowOverflowMenu
														disabled={busy}
														testId={`review-inactive-more-${task.id}`}
														items={[
															{
																key: "activate",
																label: t.review.activateBtn,
																i18nKey: "sharedActions.setActive",
																testId: `review-inactive-activate-${task.id}`,
																onClick: () =>
																	runBusy(`act-${task.id}`, () =>
																		onTransitionTask(task.id, {
																			targetStatus: "Active",
																			expectedVersion: task.version,
																		}),
																	),
															},
															{
																key: "abandon",
																label: t.review.dropBtn,
																i18nKey: "sharedActions.abandon",
																danger: true,
																testId: `review-inactive-abandon-${task.id}`,
																onClick: () =>
																	runBusy(`drop-${task.id}`, () =>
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
																			testId: `review-inactive-delete-${task.id}`,
																			onClick: () => runBusy(`del-${task.id}`, () => onSoftDeleteTask(task)),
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

						{/* Inactive Projects (no aging badges) */}
						<div className="stack-md" data-testid="review-inactive-projects-list">
							<h4>{t.review.inactiveProjectsHeading(review.inactivePoolProjects.length)}</h4>
							<PaginatedList
								items={sortedInactivePoolProjects}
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
											<div className="task-row">
												<div className="task-main">
													<AlertColorBar
														alertLevel={proj.alertLevel}
														hasDate={projectHasDate(proj)}
													/>
													{onCompleteProject !== undefined ? (
														<CompleteCircleButton
															testId={`review-complete-project-${proj.id}`}
															onComplete={() => onCompleteProject(proj)}
														/>
													) : null}
													<div className="task-title-block">
														<div className="task-title-line">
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
														<ItemSubtitle
															dateText={
																proj.hardDeadline !== null
																	? `${t.today.dueLabel}: ${formatDeadline(proj.hardDeadline, clock, lang)}`
																	: null
															}
															notes={proj.notes}
														/>
													</div>
												</div>
											</div>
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
