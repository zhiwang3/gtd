import { useMemo, useState, type FormEvent } from "react";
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
	TaskDependency,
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
import { DatePicker } from "./DatePicker.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";

export interface ReviewViewProps {
	readonly review: ReviewWindow;
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly dependencies: readonly TaskDependency[];
	readonly clock: ClockContext;
	readonly onSwitchTab: (tab: WorkspaceTab) => void;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onReviewSomeday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onResolveConflict: (originalTaskId: TaskId, payload: ResolveConflictPayload) => Promise<void>;
	readonly onRemoveDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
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

export function ReviewView({
	review,
	tasks,
	projects,
	areas,
	dependencies,
	clock,
	onSwitchTab,
	onTransitionTask,
	onReviewSomeday,
	onResolveConflict,
	onRemoveDependency,
	onTogglePriority,
	onOpenTask,
	onOpenProject,
}: ReviewViewProps) {
	const { lang, t } = useI18n();
	const [mergeDraft, setMergeDraft] = useState<MergeDraft | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyKey, setBusyKey] = useState<string | null>(null);

	const taskById = useMemo(() => new Map(tasks.map((tItem) => [tItem.id, tItem])), [tasks]);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);

	const upstreamsByTaskId = useMemo(() => {
		const map = new Map<TaskId, Task[]>();
		for (const dep of dependencies) {
			const up = taskById.get(dep.upstreamTaskId);
			if (up === undefined) continue;
			let list = map.get(dep.downstreamTaskId);
			if (list === undefined) {
				list = [];
				map.set(dep.downstreamTaskId, list);
			}
			list.push(up);
		}
		return map;
	}, [dependencies, taskById]);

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

	return (
		<section className="stack-lg" data-testid="review-view">
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2>{t.review.title}</h2>
						<p className="muted-text">
							{t.review.reviewDateLine(formatLocalDate(review.localDate, lang))}
						</p>
					</div>
					<div className="btn-row">
						<button
							type="button"
							className="badge-btn"
							data-testid="review-inbox-badge"
							onClick={() => onSwitchTab("inbox")}
						>
							{t.review.inboxCountBtn} <strong className="mono">{review.inboxCount}</strong>
						</button>
					</div>
				</div>

				<div className="summary-grid mono">
					<div className="stat-box">
						<span>{t.review.stats.conflicts}</span>
						<strong>{review.unresolvedConflicts.length}</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.stalledProjects}</span>
						<strong>{review.stalledProjects.length}</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.waitingProjects}</span>
						<strong>{review.waitingOnlyProjects.length}</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.dependencyBroken}</span>
						<strong>{review.dependencyBrokenTasks.length}</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.blockedBySomeday}</span>
						<strong>{review.blockedBySomedayTasks.length}</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.aging}</span>
						<strong>
							{review.agingInProgressTasks.length} / {review.agingWaitingTasks.length}
						</strong>
					</div>
					<div className="stat-box">
						<span>{t.review.stats.dueSomeday}</span>
						<strong>{review.dueSomedayTasks.length}</strong>
					</div>
				</div>

				{actionError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{actionError}
					</div>
				) : null}
			</div>

			{/* Unresolved Conflicts */}
			<div
				className={`panel ${review.unresolvedConflicts.length > 0 ? "panel-accent-danger" : ""}`}
				data-testid="review-conflicts-section"
			>
				<div className="panel-header">
					<div>
						<h3>{t.review.conflictsHeading(review.unresolvedConflicts.length)}</h3>
						<p className="muted-text">{t.review.conflictsSubtitle}</p>
					</div>
				</div>

				<PaginatedList
					items={review.unresolvedConflicts}
					emptyText={t.review.conflictsEmpty}
					getKey={(c) => c.id}
					renderItem={(conflict) => {
						const original = conflict.conflictOf !== null ? taskById.get(conflict.conflictOf) : undefined;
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
										<span className="badge badge-danger">{t.review.conflictBadge}</span>{" "}
										<strong className="mono">
											{t.review.conflictHeader(original.id, original.version, conflict.id)}
										</strong>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm"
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

			{/* Stalled Projects vs WaitingOnly Projects */}
			<div className="two-col-grid">
				<div className="panel" data-testid="review-stalled-projects-section">
					<div className="panel-header">
						<div>
							<h3>{t.review.stalledHeading(review.stalledProjects.length)}</h3>
							<p className="muted-text">{t.review.stalledSubtitle}</p>
						</div>
						<button type="button" className="btn btn-ghost btn-sm" onClick={() => onSwitchTab("projects")}>
							{t.review.openProjects}
						</button>
					</div>
					<PaginatedList
						items={review.stalledProjects}
						emptyText={t.review.stalledEmpty}
						getKey={(p) => p.id}
						renderItem={(proj) => {
							const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`stalled-project-${proj.id}`}
									onClick={() => onOpenProject(proj.id)}
									onKeyDown={(e) => {
										if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
											e.preventDefault();
											onOpenProject(proj.id);
										}
									}}
								>
									<div className="task-title-line">
										<span className="task-title">{proj.title}</span>
										<span className="badge badge-danger">{t.review.stalledBadge}</span>
										{proj.areaId !== null ? (
											<span className="badge badge-neutral">
												{getAreaLabel(proj.areaId, lang, area?.name)}
											</span>
										) : null}
									</div>
									{proj.hardDeadline !== null ? (
										<div className="task-meta-line">
											<span>
												{t.today.dueLabel}: {formatDeadline(proj.hardDeadline, clock, lang)}
											</span>
										</div>
									) : null}
								</div>
							);
						}}
					/>
				</div>

				<div className="panel" data-testid="review-waiting-projects-section">
					<div className="panel-header">
						<div>
							<h3>{t.review.waitingProjectsHeading(review.waitingOnlyProjects.length)}</h3>
							<p className="muted-text">{t.review.waitingProjectsSubtitle}</p>
						</div>
					</div>
					<PaginatedList
						items={review.waitingOnlyProjects}
						emptyText={t.review.waitingProjectsEmpty}
						getKey={(entry) => entry.project.id}
						renderItem={(entry) => (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`waiting-project-${entry.project.id}`}
								onClick={() => onOpenProject(entry.project.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenProject(entry.project.id);
									}
								}}
							>
								<div className="task-title-line">
									<span className="task-title">{entry.project.title}</span>
									<span className="badge badge-warn">
										{t.review.waitingOnlyBadge(entry.waitingTasks.length)}
									</span>
								</div>
								<div className="task-meta-line">
									<span>
										{t.review.earliestFollowUp}:{" "}
										{entry.earliestFollowUpAt !== null
											? formatUtcLocalized(entry.earliestFollowUpAt, DEFAULT_BEIJING_TZ, lang)
											: t.review.noneSet}
									</span>
								</div>
								<ul className="compact-list" onClick={(e) => e.stopPropagation()}>
									{entry.waitingTasks.map((wt) => (
										<li key={wt.id}>
											<button
												type="button"
												className="task-title-btn"
												onClick={(e) => {
													e.stopPropagation();
													onOpenTask(wt.id);
												}}
											>
												{wt.title}
												{wt.lifecycle.status === "Waiting" && wt.lifecycle.followUpAt !== null
													? ` · ${formatDateTime(wt.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}`
													: ""}
											</button>
										</li>
									))}
								</ul>
							</div>
						)}
					/>
				</div>
			</div>

			{/* DependencyBroken & BlockedBySomeday */}
			<div className="two-col-grid">
				<div className="panel" data-testid="review-dependency-broken-section">
					<div className="panel-header">
						<h3>{t.review.brokenHeading(review.dependencyBrokenTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.dependencyBrokenTasks}
						emptyText={t.review.brokenEmpty}
						getKey={(tItem) => tItem.id}
						renderItem={(task) => {
							const upstreams = upstreamsByTaskId.get(task.id) ?? [];
							const brokenUpstreams = upstreams.filter(
								(u) =>
									u.deletedAt !== null ||
									u.lifecycle.status === "Dropped" ||
									u.lifecycle.status === "Skipped",
							);
							const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`broken-task-${task.id}`}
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
												<span className="task-title">{task.title}</span>
												<span className="badge badge-danger">{t.availability.DependencyBroken}</span>
												{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
											</div>
											<div className="task-meta-line">
												{brokenUpstreams.map((up) => (
													<span key={up.id}>
														{t.review.upstreamStatus(
															up.title,
															up.deletedAt !== null
																? t.review.deletedStatus
																: t.taskStatus[up.lifecycle.status],
														)}
													</span>
												))}
											</div>
										</div>
										<div className="btn-row" onClick={(e) => e.stopPropagation()}>
											{brokenUpstreams.map((up) => (
												<button
													key={up.id}
													type="button"
													className="btn btn-ghost btn-sm"
													onClick={() =>
														void runBusy(`unlink-${up.id}-${task.id}`, () =>
															onRemoveDependency(up.id, task.id),
														)
													}
												>
													{t.review.unlink(up.title)}
												</button>
											))}
											<button
												type="button"
												className="btn btn-ghost btn-sm text-danger"
												onClick={() =>
													void runBusy(`drop-${task.id}`, () =>
														onTransitionTask(task.id, {
															targetStatus: "Dropped",
															expectedVersion: task.version,
															dropReason: "cancelled",
														}),
													)
												}
											>
												{t.review.dropBtn}
											</button>
											<PriorityStarButton task={task} onTogglePriority={onTogglePriority} />
										</div>
									</div>
								</div>
							);
						}}
					/>
				</div>

				<div className="panel" data-testid="review-blocked-someday-section">
					<div className="panel-header">
						<h3>{t.review.blockedSomedayHeading(review.blockedBySomedayTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.blockedBySomedayTasks}
						emptyText={t.review.blockedSomedayEmpty}
						getKey={(tItem) => tItem.id}
						renderItem={(task) => {
							const somedayUps = (upstreamsByTaskId.get(task.id) ?? []).filter(
								(u) => u.deletedAt === null && u.lifecycle.status === "Someday",
							);
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`blocked-someday-${task.id}`}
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
												<span className="task-title">{task.title}</span>
												<span className="badge badge-warn">{t.review.stats.blockedBySomeday}</span>
											</div>
											<div className="task-meta-line">
												{somedayUps.map((u) => (
													<span key={u.id}>{t.review.parkedUpstream(u.title)}</span>
												))}
											</div>
										</div>
										<div className="btn-row" onClick={(e) => e.stopPropagation()}>
											{somedayUps.map((up) => (
												<button
													key={up.id}
													type="button"
													className="btn btn-primary btn-sm"
													onClick={() =>
														void runBusy(`act-${up.id}`, () =>
															onTransitionTask(up.id, {
																targetStatus: "Active",
																expectedVersion: up.version,
															}),
														)
													}
												>
													{t.review.activate(up.title)}
												</button>
											))}
											<PriorityStarButton task={task} onTogglePriority={onTogglePriority} />
										</div>
									</div>
								</div>
							);
						}}
					/>
				</div>
			</div>

			{/* Aging InProgress & Aging Waiting */}
			<div className="two-col-grid">
				<div className="panel" data-testid="review-aging-inprogress-section">
					<div className="panel-header">
						<h3>{t.review.agingInProgressHeading(review.agingInProgressTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.agingInProgressTasks}
						emptyText={t.review.agingInProgressEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								onClick={() => onOpenTask(entry.task.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenTask(entry.task.id);
									}
								}}
							>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{entry.task.title}</span>
											<span className="badge badge-warn">
												{t.review.ageWithLimit(entry.ageDays, entry.thresholdDays)}
											</span>
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											onClick={() =>
												void runBusy(`pause-${entry.task.id}`, () =>
													onTransitionTask(entry.task.id, {
														targetStatus: "Active",
														expectedVersion: entry.task.version,
													}),
												)
											}
										>
											{t.review.pause}
										</button>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											onClick={() =>
												void runBusy(`done-${entry.task.id}`, () =>
													onTransitionTask(entry.task.id, {
														targetStatus: "Done",
														expectedVersion: entry.task.version,
													}),
												)
											}
										>
											{t.review.done}
										</button>
										<PriorityStarButton task={entry.task} onTogglePriority={onTogglePriority} />
									</div>
								</div>
							</div>
						)}
					/>
				</div>

				<div className="panel" data-testid="review-aging-waiting-section">
					<div className="panel-header">
						<h3>{t.review.agingWaitingHeading(review.agingWaitingTasks.length)}</h3>
					</div>
					<PaginatedList
						items={review.agingWaitingTasks}
						emptyText={t.review.agingWaitingEmpty}
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								onClick={() => onOpenTask(entry.task.id)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenTask(entry.task.id);
									}
								}}
							>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{entry.task.title}</span>
											<span className="badge badge-warn">
												{t.review.ageWithLimit(entry.ageDays, entry.thresholdDays)}
											</span>
										</div>
										{entry.task.lifecycle.status === "Waiting" &&
										entry.task.lifecycle.followUpAt !== null ? (
											<div className="task-meta-line">
												<span>
													{t.today.followUpLabel}:{" "}
													{formatDateTime(entry.task.lifecycle.followUpAt, DEFAULT_BEIJING_TZ, lang)}
												</span>
											</div>
										) : null}
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											onClick={() =>
												void runBusy(`act-${entry.task.id}`, () =>
													onTransitionTask(entry.task.id, {
														targetStatus: "Active",
														expectedVersion: entry.task.version,
													}),
												)
											}
										>
											{t.review.activateBtn}
										</button>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											onClick={() =>
												void runBusy(`done-${entry.task.id}`, () =>
													onTransitionTask(entry.task.id, {
														targetStatus: "Done",
														expectedVersion: entry.task.version,
													}),
												)
											}
										>
											{t.review.done}
										</button>
										<PriorityStarButton task={entry.task} onTogglePriority={onTogglePriority} />
									</div>
								</div>
							</div>
						)}
					/>
				</div>
			</div>

			{/* Due Someday */}
			<div className="panel" data-testid="review-due-someday-section">
				<div className="panel-header">
					<h3>{t.review.dueSomedayHeading(review.dueSomedayTasks.length)}</h3>
				</div>
				<PaginatedList
					items={review.dueSomedayTasks}
					emptyText={t.review.dueSomedayEmpty}
					getKey={(entry) => entry.task.id}
					renderItem={(entry) => (
						<div
							className="task-card task-card-clickable"
							role="button"
							tabIndex={0}
							data-testid={`due-someday-${entry.task.id}`}
							onClick={() => onOpenTask(entry.task.id)}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									onOpenTask(entry.task.id);
								}
							}}
						>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{entry.task.title}</span>
										<span className="badge badge-neutral">
											{t.review.somedayAge(entry.ageDays, entry.thresholdDays)}
										</span>
									</div>
								</div>
								<div className="btn-row" onClick={(e) => e.stopPropagation()}>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() =>
											void runBusy(`rev-${entry.task.id}`, () =>
												onReviewSomeday(entry.task.id, entry.task.version),
											)
										}
									>
										{t.review.markReviewed}
									</button>
									<button
										type="button"
										className="btn btn-primary btn-sm"
										onClick={() =>
											void runBusy(`act-${entry.task.id}`, () =>
												onTransitionTask(entry.task.id, {
													targetStatus: "Active",
													expectedVersion: entry.task.version,
												}),
											)
										}
									>
										{t.review.activateBtn}
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm text-danger"
										onClick={() =>
											void runBusy(`drop-${entry.task.id}`, () =>
												onTransitionTask(entry.task.id, {
													targetStatus: "Dropped",
													expectedVersion: entry.task.version,
													dropReason: "cancelled",
												}),
											)
										}
									>
										{t.review.dropBtn}
									</button>
									<PriorityStarButton task={entry.task} onTogglePriority={onTogglePriority} />
								</div>
							</div>
						</div>
					)}
				/>
			</div>
		</section>
	);
}
