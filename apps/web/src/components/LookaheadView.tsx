import { useMemo } from "react";
import {
	formatDeadlineSummary,
	formatProjectBufferSummary,
	type ClockContext,
	type LookaheadWindow,
	type PlainDate,
	type Project,
	type ProjectBuffer,
	type TaskId,
} from "@gtd/domain";
import type { TransitionTaskPayload } from "../api.js";
import { formatUtcInTz } from "../validation.js";
import { PaginatedList } from "./PaginatedList.js";

export interface LookaheadViewProps {
	readonly lookahead: LookaheadWindow;
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly onCommitForToday: (
		taskId: TaskId,
		expectedVersion: number,
		committedForDate: PlainDate,
	) => Promise<void>;
	readonly onTransitionTask: (
		taskId: TaskId,
		payload: Pick<TransitionTaskPayload, "targetStatus" | "expectedVersion">,
	) => Promise<void>;
}

export function LookaheadView({
	lookahead,
	projects,
	clock,
	onCommitForToday,
	onTransitionTask,
}: LookaheadViewProps) {
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

	return (
		<section className="stack-lg" data-testid="lookahead-view">
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2>Lookahead Horizon</h2>
						<p className="muted-text mono">
							Window: {lookahead.localDate} → {lookahead.horizonEndDate} ({clock.tz})
						</p>
					</div>
				</div>
			</div>

			{/* Project Buffers */}
			<div className="panel" data-testid="lookahead-buffers-section">
				<div className="panel-header">
					<h3>Project Buffers ({lookahead.projectBuffers.length})</h3>
				</div>
				<PaginatedList
					items={lookahead.projectBuffers}
					emptyText="No active or on-hold projects with anchored hard deadlines."
					getKey={(b) => b.projectId}
					renderItem={(buffer: ProjectBuffer) => {
						const proj = projectById.get(buffer.projectId);
						const planned = buffer.plannedBufferDays ?? 0;
						const pct =
							planned > 0
								? Math.max(0, Math.min(100, Math.round((buffer.remainingBufferDays / planned) * 100)))
								: buffer.isOverdue
									? 0
									: 100;

						return (
							<div className="task-card" data-testid={`project-buffer-${buffer.projectId}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{proj?.title ?? buffer.projectId}</span>
											{buffer.isOverdue ? (
												<span className="badge badge-danger">Overdue</span>
											) : buffer.isBufferConsumed ? (
												<span className="badge badge-warn">Buffer Consumed</span>
											) : (
												<span className="badge badge-avail-ready">Healthy Buffer</span>
											)}
											<span className="badge badge-neutral mono">{buffer.anchorTz}</span>
										</div>
										<div className="task-meta-line mono">
											<span>{formatProjectBufferSummary(buffer)}</span>
											<span>Target vs Anchor: {proj?.internalTargetDate ?? "—"} / {buffer.anchorDeadlineDate}</span>
										</div>
									</div>
									<div className="buffer-gauge">
										<div className="wip-bar-track">
											<div
												className={`wip-bar-fill ${
													buffer.isOverdue || buffer.isBufferConsumed ? "wip-bar-exceeded" : ""
												}`}
												style={{ width: `${pct}%` }}
											/>
										</div>
										<span className="mono">{buffer.remainingBufferDays}d rem</span>
									</div>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Warning Lead */}
			<div className="panel" data-testid="lookahead-warnings-section">
				<div className="panel-header">
					<h3>Warning Lead Window ({lookahead.warningLeadItems.length})</h3>
				</div>
				<PaginatedList
					items={lookahead.warningLeadItems}
					emptyText="No tasks inside warning lead horizon."
					getKey={(w) => w.task.id}
					renderItem={(item) => (
						<div className="task-card">
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{item.task.title}</span>
										{item.isActiveNow ? (
											<span className="badge badge-warn">Warning Active</span>
										) : (
											<span className="badge badge-neutral">Upcoming Lead</span>
										)}
										<span className={`badge badge-alert-${item.task.alertLevel.toLowerCase()}`}>
											{item.task.alertLevel}
										</span>
									</div>
									<div className="task-meta-line mono">
										<span>Warn start: {formatUtcInTz(item.warningStartUtc, clock.tz)}</span>
										<span>Breach: {formatUtcInTz(item.breachUtc, clock.tz)}</span>
									</div>
								</div>
							</div>
						</div>
					)}
				/>
			</div>

			{/* Hard Deadlines */}
			<div className="panel" data-testid="lookahead-deadlines-section">
				<div className="panel-header">
					<h3>Hard Deadlines ({lookahead.hardDeadlineItems.length})</h3>
				</div>
				<PaginatedList
					items={lookahead.hardDeadlineItems}
					emptyText="No hard deadlines inside lookahead horizon."
					getKey={(d) => d.task.id}
					renderItem={(item) => (
						<div className="task-card">
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{item.task.title}</span>
										{item.isOverdue ? <span className="badge badge-danger">Overdue</span> : null}
										<span className={`badge badge-alert-${item.task.alertLevel.toLowerCase()}`}>
											{item.task.alertLevel}
										</span>
									</div>
									<div className="task-meta-line mono">
										<span>Anchor: {item.anchorDate}</span>
										{item.task.hardDeadline !== null ? (
											<span>{formatDeadlineSummary(item.task.hardDeadline, clock)}</span>
										) : null}
									</div>
								</div>
							</div>
						</div>
					)}
				/>
			</div>

			{/* Scheduled */}
			<div className="panel" data-testid="lookahead-scheduled-section">
				<div className="panel-header">
					<h3>Scheduled ({lookahead.scheduledItems.length})</h3>
				</div>
				<PaginatedList
					items={lookahead.scheduledItems}
					emptyText="No scheduled tasks inside horizon."
					getKey={(s) => s.task.id}
					renderItem={(item) => (
						<div className="task-card">
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{item.task.title}</span>
										{item.isPastDue ? <span className="badge badge-warn">Past Scheduled</span> : null}
										<span className="badge badge-neutral">{item.task.lifecycle.status}</span>
									</div>
									<div className="task-meta-line mono">
										<span>Scheduled: {item.scheduled}</span>
									</div>
								</div>
								{item.task.lifecycle.status === "Active" ? (
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() =>
											void onCommitForToday(item.task.id, item.task.version, lookahead.localDate)
										}
									>
										Commit for Today
									</button>
								) : null}
							</div>
						</div>
					)}
				/>
			</div>

			{/* Waiting Follow-Ups */}
			<div className="panel" data-testid="lookahead-followups-section">
				<div className="panel-header">
					<h3>Waiting Follow-Ups ({lookahead.waitingFollowUpItems.length})</h3>
				</div>
				<PaginatedList
					items={lookahead.waitingFollowUpItems}
					emptyText="No Waiting follow-ups due within horizon."
					getKey={(f) => f.task.id}
					renderItem={(item) => (
						<div className="task-card">
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<span className="task-title">{item.task.title}</span>
										{item.isDueNow ? <span className="badge badge-warn">Follow-Up Due</span> : null}
									</div>
									<div className="task-meta-line mono">
										<span>
											Waiting on: {item.task.lifecycle.status === "Waiting" ? item.task.lifecycle.waitingOn : "—"}
										</span>
										<span>Follow-up: {formatUtcInTz(item.followUpAt, clock.tz)}</span>
									</div>
								</div>
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() =>
											void onTransitionTask(item.task.id, {
												targetStatus: "Active",
												expectedVersion: item.task.version,
											})
										}
									>
										Move to Active
									</button>
									<button
										type="button"
										className="btn btn-primary btn-sm"
										onClick={() =>
											void onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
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
		</section>
	);
}
