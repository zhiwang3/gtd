import { useMemo, useState, type FormEvent } from "react";
import {
	formatDeadlineSummary,
	type AlertLevel,
	type Area,
	type ClockContext,
	type Priority,
	type Project,
	type ReviewWindow,
	type Task,
	type TaskDependency,
	type TaskId,
} from "@gtd/domain";
import type { ResolveConflictPayload, TransitionTaskPayload } from "../api.js";
import type { WorkspaceTab } from "../keyboard.js";
import { formatUtcInTz, parseOptionalPlainDateField, parseTagsInput } from "../validation.js";
import { PaginatedList } from "./PaginatedList.js";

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
	readonly scheduled: string;
	readonly deferUntil: string;
	readonly committedForDate: string;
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
}: ReviewViewProps) {
	const [mergeDraft, setMergeDraft] = useState<MergeDraft | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyKey, setBusyKey] = useState<string | null>(null);

	const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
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
			committedForDate: conflict.committedForDate ?? original.committedForDate ?? "",
		});
		setActionError(null);
	}

	async function handleMergeSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (mergeDraft === null) return;
		if (mergeDraft.title.trim().length === 0) {
			setActionError("Merged title cannot be empty.");
			return;
		}
		const tagsRes = parseTagsInput(mergeDraft.tagsRaw);
		if (!tagsRes.ok) {
			setActionError(tagsRes.error);
			return;
		}
		const schedRes = parseOptionalPlainDateField(mergeDraft.scheduled, "Merged scheduled");
		if (!schedRes.ok) {
			setActionError(schedRes.error);
			return;
		}
		const deferRes = parseOptionalPlainDateField(mergeDraft.deferUntil, "Merged deferUntil");
		if (!deferRes.ok) {
			setActionError(deferRes.error);
			return;
		}
		const commitRes = parseOptionalPlainDateField(
			mergeDraft.committedForDate,
			"Merged committedForDate",
		);
		if (!commitRes.ok) {
			setActionError(commitRes.error);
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
					scheduled: schedRes.value,
					deferUntil: deferRes.value,
					committedForDate: commitRes.value,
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
						<h2>Periodic Review</h2>
						<p className="muted-text mono">Review date {review.localDate} · {clock.tz}</p>
					</div>
					<div className="btn-row">
						<button
							type="button"
							className="badge-btn"
							data-testid="review-inbox-badge"
							onClick={() => onSwitchTab("inbox")}
						>
							Inbox Count: <strong className="mono">{review.inboxCount}</strong>
						</button>
					</div>
				</div>

				<div className="summary-grid mono">
					<div className="stat-box">
						<span>Unresolved Conflicts</span>
						<strong>{review.unresolvedConflicts.length}</strong>
					</div>
					<div className="stat-box">
						<span>Stalled Projects</span>
						<strong>{review.stalledProjects.length}</strong>
					</div>
					<div className="stat-box">
						<span>WaitingOnly Projects</span>
						<strong>{review.waitingOnlyProjects.length}</strong>
					</div>
					<div className="stat-box">
						<span>DependencyBroken</span>
						<strong>{review.dependencyBrokenTasks.length}</strong>
					</div>
					<div className="stat-box">
						<span>BlockedBySomeday</span>
						<strong>{review.blockedBySomedayTasks.length}</strong>
					</div>
					<div className="stat-box">
						<span>Aging InProgress / Waiting</span>
						<strong>
							{review.agingInProgressTasks.length} / {review.agingWaitingTasks.length}
						</strong>
					</div>
					<div className="stat-box">
						<span>Due Someday</span>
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
						<h3>Unresolved Conflicts ({review.unresolvedConflicts.length})</h3>
						<p className="muted-text">
							Concurrent edits preserved as conflict copies (INV-10). Compare fields and resolve explicitly.
						</p>
					</div>
				</div>

				<PaginatedList
					items={review.unresolvedConflicts}
					emptyText="No unresolved conflicts."
					getKey={(c) => c.id}
					renderItem={(conflict) => {
						const original = conflict.conflictOf !== null ? taskById.get(conflict.conflictOf) : undefined;
						const busy = busyKey === `conflict-${conflict.id}`;
						const isMerging = mergeDraft?.conflictTaskId === conflict.id;

						if (original === undefined) {
							return (
								<div className="task-card" data-testid={`conflict-item-${conflict.id}`}>
									<p className="text-danger">
										Conflict copy {conflict.id} references missing original {conflict.conflictOf}.
									</p>
								</div>
							);
						}

						return (
							<div className="task-card conflict-card" data-testid={`conflict-item-${conflict.id}`}>
								<div className="panel-header">
									<div>
										<span className="badge badge-danger">Version Conflict</span>{" "}
										<strong className="mono">
											Original {original.id} (v{original.version}) vs Copy {conflict.id}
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
											Keep Original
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
											Overwrite Original
										</button>
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={busy}
											onClick={() =>
												isMerging ? setMergeDraft(null) : openMergeForm(original, conflict)
											}
										>
											{isMerging ? "Cancel Merge" : "Merge"}
										</button>
									</div>
								</div>

								<div className="conflict-diff-table-wrap">
									<table className="conflict-diff-table">
										<thead>
											<tr>
												<th>Field</th>
												<th>Original (v{original.version})</th>
												<th>Conflict Copy</th>
											</tr>
										</thead>
										<tbody>
											<tr className={original.title !== conflict.title ? "diff-row" : ""}>
												<td>Title</td>
												<td>{original.title}</td>
												<td>{conflict.title}</td>
											</tr>
											<tr
												className={
													original.lifecycle.status !== conflict.lifecycle.status ? "diff-row" : ""
												}
											>
												<td>Status</td>
												<td className="mono">{original.lifecycle.status}</td>
												<td className="mono">{conflict.lifecycle.status}</td>
											</tr>
											<tr className={original.priority !== conflict.priority ? "diff-row" : ""}>
												<td>Priority</td>
												<td className="mono">{original.priority}</td>
												<td className="mono">{conflict.priority}</td>
											</tr>
											<tr className={original.alertLevel !== conflict.alertLevel ? "diff-row" : ""}>
												<td>Alert Level</td>
												<td className="mono">{original.alertLevel}</td>
												<td className="mono">{conflict.alertLevel}</td>
											</tr>
											<tr
												className={
													original.tags.join(",") !== conflict.tags.join(",") ? "diff-row" : ""
												}
											>
												<td>Tags</td>
												<td className="mono">{original.tags.join(", ") || "—"}</td>
												<td className="mono">{conflict.tags.join(", ") || "—"}</td>
											</tr>
											<tr className={original.scheduled !== conflict.scheduled ? "diff-row" : ""}>
												<td>Scheduled</td>
												<td className="mono">{original.scheduled ?? "—"}</td>
												<td className="mono">{conflict.scheduled ?? "—"}</td>
											</tr>
											<tr
												className={
													original.committedForDate !== conflict.committedForDate ? "diff-row" : ""
												}
											>
												<td>Committed Date</td>
												<td className="mono">{original.committedForDate ?? "—"}</td>
												<td className="mono">{conflict.committedForDate ?? "—"}</td>
											</tr>
											<tr className={original.notes !== conflict.notes ? "diff-row" : ""}>
												<td>Notes</td>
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
												Merged Title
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
													Use Original
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													onClick={() => setMergeDraft({ ...mergeDraft, title: conflict.title })}
												>
													Use Copy
												</button>
											</div>
										</div>

										<div className="span-2">
											<label htmlFor={`merge-notes-${conflict.id}`} className="field-label">
												Merged Notes
											</label>
											<textarea
												id={`merge-notes-${conflict.id}`}
												rows={2}
												value={mergeDraft.notes}
												onChange={(e) => setMergeDraft({ ...mergeDraft, notes: e.target.value })}
											/>
										</div>

										<div>
											<label htmlFor={`merge-priority-${conflict.id}`} className="field-label">
												Priority
											</label>
											<select
												id={`merge-priority-${conflict.id}`}
												value={mergeDraft.priority}
												onChange={(e) =>
													setMergeDraft({ ...mergeDraft, priority: e.target.value as Priority })
												}
											>
												<option value="P1">P1</option>
												<option value="P2">P2</option>
												<option value="P3">P3</option>
											</select>
										</div>

										<div>
											<label htmlFor={`merge-alert-${conflict.id}`} className="field-label">
												Alert Level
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
												<option value="Silent">Silent</option>
												<option value="Nudge">Nudge</option>
												<option value="Critical">Critical</option>
											</select>
										</div>

										<div>
											<label htmlFor={`merge-tags-${conflict.id}`} className="field-label">
												Merged Tags
											</label>
											<input
												id={`merge-tags-${conflict.id}`}
												type="text"
												value={mergeDraft.tagsRaw}
												onChange={(e) => setMergeDraft({ ...mergeDraft, tagsRaw: e.target.value })}
											/>
										</div>

										<div>
											<label htmlFor={`merge-commit-${conflict.id}`} className="field-label">
												Committed Date
											</label>
											<input
												id={`merge-commit-${conflict.id}`}
												type="date"
												value={mergeDraft.committedForDate}
												onChange={(e) =>
													setMergeDraft({ ...mergeDraft, committedForDate: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`merge-sched-${conflict.id}`} className="field-label">
												Scheduled
											</label>
											<input
												id={`merge-sched-${conflict.id}`}
												type="date"
												value={mergeDraft.scheduled}
												onChange={(e) =>
													setMergeDraft({ ...mergeDraft, scheduled: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`merge-defer-${conflict.id}`} className="field-label">
												Defer Until
											</label>
											<input
												id={`merge-defer-${conflict.id}`}
												type="date"
												value={mergeDraft.deferUntil}
												onChange={(e) =>
													setMergeDraft({ ...mergeDraft, deferUntil: e.target.value })
												}
											/>
										</div>

										<div className="span-2 btn-row-end">
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => setMergeDraft(null)}
											>
												Cancel
											</button>
											<button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
												Confirm Merge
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
							<h3>Stalled Projects ({review.stalledProjects.length})</h3>
							<p className="muted-text">Active projects with zero InProgress, Ready, or Waiting actions.</p>
						</div>
						<button type="button" className="btn btn-ghost btn-sm" onClick={() => onSwitchTab("projects")}>
							Open Projects
						</button>
					</div>
					<PaginatedList
						items={review.stalledProjects}
						emptyText="No stalled active projects."
						getKey={(p) => p.id}
						renderItem={(proj) => {
							const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
							return (
								<div className="task-card" data-testid={`stalled-project-${proj.id}`}>
									<div className="task-title-line">
										<span className="task-title">{proj.title}</span>
										<span className="badge badge-danger">Stalled</span>
										{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
									</div>
									{proj.hardDeadline !== null ? (
										<div className="task-meta-line mono">
											<span>Due: {formatDeadlineSummary(proj.hardDeadline, clock)}</span>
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
							<h3>WaitingOnly Projects ({review.waitingOnlyProjects.length})</h3>
							<p className="muted-text">Active projects blocked solely on delegated/external Waiting items.</p>
						</div>
					</div>
					<PaginatedList
						items={review.waitingOnlyProjects}
						emptyText="No WaitingOnly projects."
						getKey={(entry) => entry.project.id}
						renderItem={(entry) => (
							<div className="task-card" data-testid={`waiting-project-${entry.project.id}`}>
								<div className="task-title-line">
									<span className="task-title">{entry.project.title}</span>
									<span className="badge badge-warn">Waiting Only ({entry.waitingTasks.length})</span>
								</div>
								<div className="task-meta-line mono">
									<span>
										Earliest follow-up:{" "}
										{entry.earliestFollowUpAt !== null
											? formatUtcInTz(entry.earliestFollowUpAt, clock.tz)
											: "None set"}
									</span>
								</div>
								<ul className="compact-list">
									{entry.waitingTasks.map((wt) => (
										<li key={wt.id}>
											{wt.title} — waiting on{" "}
											<strong>
												{wt.lifecycle.status === "Waiting" ? wt.lifecycle.waitingOn : "—"}
											</strong>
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
						<h3>DependencyBroken ({review.dependencyBrokenTasks.length})</h3>
					</div>
					<PaginatedList
						items={review.dependencyBrokenTasks}
						emptyText="No DependencyBroken tasks."
						getKey={(t) => t.id}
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
								<div className="task-card" data-testid={`broken-task-${task.id}`}>
									<div className="task-row">
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<span className="badge badge-danger">DependencyBroken</span>
												{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
											</div>
											<div className="task-meta-line mono">
												{brokenUpstreams.map((up) => (
													<span key={up.id}>
														Upstream "{up.title}" ({up.deletedAt !== null ? "Deleted" : up.lifecycle.status})
													</span>
												))}
											</div>
										</div>
										<div className="btn-row">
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
													Unlink {up.title}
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
												Drop
											</button>
										</div>
									</div>
								</div>
							);
						}}
					/>
				</div>

				<div className="panel" data-testid="review-blocked-someday-section">
					<div className="panel-header">
						<h3>BlockedBySomeday ({review.blockedBySomedayTasks.length})</h3>
					</div>
					<PaginatedList
						items={review.blockedBySomedayTasks}
						emptyText="No tasks blocked by a Someday upstream."
						getKey={(t) => t.id}
						renderItem={(task) => {
							const somedayUps = (upstreamsByTaskId.get(task.id) ?? []).filter(
								(u) => u.deletedAt === null && u.lifecycle.status === "Someday",
							);
							return (
								<div className="task-card" data-testid={`blocked-someday-${task.id}`}>
									<div className="task-row">
										<div className="task-title-block">
											<div className="task-title-line">
												<span className="task-title">{task.title}</span>
												<span className="badge badge-warn">BlockedBySomeday</span>
											</div>
											<div className="task-meta-line mono">
												{somedayUps.map((u) => (
													<span key={u.id}>Parked upstream: {u.title}</span>
												))}
											</div>
										</div>
										<div className="btn-row">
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
													Activate "{up.title}"
												</button>
											))}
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
						<h3>Aging InProgress ({review.agingInProgressTasks.length})</h3>
					</div>
					<PaginatedList
						items={review.agingInProgressTasks}
						emptyText="No aging InProgress tasks."
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => (
							<div className="task-card">
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{entry.task.title}</span>
											<span className="badge badge-warn mono">
												{entry.ageDays}d (limit {entry.thresholdDays}d)
											</span>
										</div>
									</div>
									<div className="btn-row">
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
											Pause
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
											Done
										</button>
									</div>
								</div>
							</div>
						)}
					/>
				</div>

				<div className="panel" data-testid="review-aging-waiting-section">
					<div className="panel-header">
						<h3>Aging Waiting ({review.agingWaitingTasks.length})</h3>
					</div>
					<PaginatedList
						items={review.agingWaitingTasks}
						emptyText="No aging Waiting tasks."
						getKey={(entry) => entry.task.id}
						renderItem={(entry) => (
							<div className="task-card">
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{entry.task.title}</span>
											<span className="badge badge-warn mono">
												{entry.ageDays}d (limit {entry.thresholdDays}d)
											</span>
										</div>
										<div className="task-meta-line mono">
											<span>
												Waiting on:{" "}
												{entry.task.lifecycle.status === "Waiting"
													? entry.task.lifecycle.waitingOn
													: "—"}
											</span>
										</div>
									</div>
									<div className="btn-row">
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
											Activate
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
											Done
										</button>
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
					<h3>Due Someday Review ({review.dueSomedayTasks.length})</h3>
				</div>
				<PaginatedList
					items={review.dueSomedayTasks}
					emptyText="No Someday tasks due for periodic review."
					getKey={(entry) => entry.task.id}
					renderItem={(entry) => (
						<div className="task-card" data-testid={`due-someday-${entry.task.id}`}>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{entry.task.title}</span>
										<span className="badge badge-neutral mono">
											{entry.ageDays}d since parked/reviewed (threshold {entry.thresholdDays}d)
										</span>
									</div>
								</div>
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() =>
											void runBusy(`rev-${entry.task.id}`, () =>
												onReviewSomeday(entry.task.id, entry.task.version),
											)
										}
									>
										Mark Reviewed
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
										Activate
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
										Drop
									</button>
								</div>
							</div>
						</div>
					)}
				/>
			</div>
		</section>
	);
}
