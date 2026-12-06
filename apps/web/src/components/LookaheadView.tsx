import { useMemo } from "react";
import type {
	ClockContext,
	LookaheadWindow,
	Project,
	ProjectBuffer,
	ProjectId,
	Task,
	TaskId,
} from "@gtd/domain";
import type { TransitionTaskPayload } from "../api.js";
import { DEFAULT_BEIJING_TZ } from "../areas.js";
import {
	formatDeadline,
	formatLocalDate,
	formatProjectBuffer,
	formatUtcLocalized,
	useI18n,
} from "../i18n.js";
import { AlertColorBar, projectHasDate, taskHasDate } from "./AlertColorBar.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface LookaheadViewProps {
	readonly lookahead: LookaheadWindow;
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly onAddToToday: (taskId: TaskId, expectedVersion: number) => Promise<void>;
	readonly onTransitionTask: (
		taskId: TaskId,
		payload: Pick<TransitionTaskPayload, "targetStatus" | "expectedVersion">,
	) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenProject: (projectId: ProjectId) => void;
}

export function LookaheadView({
	lookahead,
	projects,
	clock,
	onAddToToday,
	onTransitionTask,
	onTogglePriority,
	onOpenTask,
	onOpenProject,
}: LookaheadViewProps) {
	const { lang, t } = useI18n();
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

	return (
		<section className="stack-lg" data-testid="lookahead-view">
			<div className="panel">
				<div className="panel-header">
					<div>
						<h2 data-i18n-key={import.meta.env.DEV ? "lookahead.title" : undefined}>
							{t.lookahead.title}
						</h2>
						<UiHint id="lookahead.windowSummary" as="p" className="muted-text">
							{t.lookahead.windowSummary(
								formatLocalDate(lookahead.localDate, lang),
								formatLocalDate(lookahead.horizonEndDate, lang),
							)}
						</UiHint>
					</div>
				</div>
			</div>

			{/* Project Buffers */}
			<div className="panel" data-testid="lookahead-buffers-section">
				<div className="panel-header">
					<h3>{t.lookahead.buffersHeading(lookahead.projectBuffers.length)}</h3>
				</div>
				<PaginatedList
					items={lookahead.projectBuffers}
					emptyText={t.lookahead.buffersEmpty}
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
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`project-buffer-${buffer.projectId}`}
								onClick={() => onOpenProject(buffer.projectId)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										onOpenProject(buffer.projectId);
									}
								}}
							>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<AlertColorBar
												alertLevel={proj?.alertLevel ?? "Silent"}
												hasDate={proj !== undefined ? projectHasDate(proj) : true}
											/>
											<span className="task-title">{proj?.title ?? buffer.projectId}</span>
											{buffer.isOverdue ? (
												<UiBadge category="buffer" i18nKey="lookahead.overdue" className="badge badge-danger">
													{t.lookahead.overdue}
												</UiBadge>
											) : buffer.isBufferConsumed ? (
												<UiBadge category="buffer" i18nKey="lookahead.bufferConsumed" className="badge badge-warn">
													{t.lookahead.bufferConsumed}
												</UiBadge>
											) : (
												<UiBadge category="buffer" i18nKey="lookahead.healthyBuffer" className="badge badge-avail-ready">
													{t.lookahead.healthyBuffer}
												</UiBadge>
											)}
										</div>
										<div className="task-meta-line">
											<span>{formatProjectBuffer(buffer, lang)}</span>
											<span>
												{t.lookahead.hardDeadlineAnchorLabel}{" "}
												{formatLocalDate(buffer.anchorDeadlineDate, lang)}
											</span>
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
										<span className="mono">
											{t.lookahead.daysRemainingShort(buffer.remainingBufferDays)}
										</span>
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
					<h3>{t.lookahead.warningsHeading(lookahead.warningLeadItems.length)}</h3>
				</div>
				<PaginatedList
					items={lookahead.warningLeadItems}
					emptyText={t.lookahead.warningsEmpty}
					getKey={(w) => w.task.id}
					renderItem={(item) => (
						<div
							className="task-card task-card-clickable"
							role="button"
							tabIndex={0}
							onClick={() => onOpenTask(item.task.id)}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									onOpenTask(item.task.id);
								}
							}}
						>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={item.task.alertLevel}
											hasDate={taskHasDate(item.task)}
										/>
										<span className="task-title">{item.task.title}</span>
										{item.isActiveNow ? (
											<UiBadge category="warning" i18nKey="lookahead.warningActive" className="badge badge-warn">
												{t.lookahead.warningActive}
											</UiBadge>
										) : (
											<UiBadge category="warning" i18nKey="lookahead.upcomingLead" className="badge badge-neutral">
												{t.lookahead.upcomingLead}
											</UiBadge>
										)}
									</div>
									<div className="task-meta-line">
										<span>
											{t.lookahead.warnStart}: {formatUtcLocalized(item.warningStartUtc, DEFAULT_BEIJING_TZ, lang)}
										</span>
										<span>
											{t.lookahead.breachAt}: {formatUtcLocalized(item.breachUtc, DEFAULT_BEIJING_TZ, lang)}
										</span>
									</div>
								</div>
								<div className="btn-row" onClick={(e) => e.stopPropagation()}>
									<PriorityStarButton task={item.task} onTogglePriority={onTogglePriority} />
								</div>
							</div>
						</div>
					)}
				/>
			</div>

			{/* Hard Deadlines */}
			<div className="panel" data-testid="lookahead-deadlines-section">
				<div className="panel-header">
					<h3>{t.lookahead.deadlinesHeading(lookahead.hardDeadlineItems.length)}</h3>
				</div>
				<PaginatedList
					items={lookahead.hardDeadlineItems}
					emptyText={t.lookahead.deadlinesEmpty}
					getKey={(d) => d.task.id}
					renderItem={(item) => (
						<div
							className="task-card task-card-clickable"
							role="button"
							tabIndex={0}
							onClick={() => onOpenTask(item.task.id)}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									onOpenTask(item.task.id);
								}
							}}
						>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={item.task.alertLevel}
											hasDate={taskHasDate(item.task)}
										/>
										<span className="task-title">{item.task.title}</span>
										{item.isOverdue ? (
											<UiBadge category="overdueKind" i18nKey="lookahead.overdue" className="badge badge-danger">
												{t.lookahead.overdue}
											</UiBadge>
										) : null}
									</div>
									<div className="task-meta-line">
										<span>
											{t.lookahead.anchorDate}: {formatLocalDate(item.anchorDate, lang)}
										</span>
										{item.task.hardDeadline !== null ? (
											<span>{formatDeadline(item.task.hardDeadline, clock, lang)}</span>
										) : null}
									</div>
								</div>
								<div className="btn-row" onClick={(e) => e.stopPropagation()}>
									<PriorityStarButton task={item.task} onTogglePriority={onTogglePriority} />
								</div>
							</div>
						</div>
					)}
				/>
			</div>

			{/* Scheduled */}
			<div className="panel" data-testid="lookahead-scheduled-section">
				<div className="panel-header">
					<h3>{t.lookahead.scheduledHeading(lookahead.scheduledItems.length)}</h3>
				</div>
				<PaginatedList
					items={lookahead.scheduledItems}
					emptyText={t.lookahead.scheduledEmpty}
					getKey={(s) => s.task.id}
					renderItem={(item) => (
						<div
							className="task-card task-card-clickable"
							role="button"
							tabIndex={0}
							onClick={() => onOpenTask(item.task.id)}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									onOpenTask(item.task.id);
								}
							}}
						>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={item.task.alertLevel}
											hasDate={taskHasDate(item.task)}
										/>
										<span className="task-title">{item.task.title}</span>
										{item.isPastDue ? (
											<UiBadge category="overdueKind" i18nKey="today.pastScheduled" className="badge badge-warn">
												{t.today.pastScheduled}
											</UiBadge>
										) : null}
										<UiBadge
											category="status"
											i18nKey={`taskStatus.${item.task.lifecycle.status}`}
											className="badge badge-neutral"
										>
											{t.taskStatus[item.task.lifecycle.status]}
										</UiBadge>
									</div>
									<div className="task-meta-line">
										<span>
											{t.lookahead.scheduledLabel}: {formatLocalDate(item.scheduled, lang)}
										</span>
									</div>
								</div>
								<div className="btn-row" onClick={(e) => e.stopPropagation()}>
									{item.task.lifecycle.status === "Active" ? (
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
											onClick={() => void onAddToToday(item.task.id, item.task.version)}
										>
											{t.todayToggle.addToToday}
										</button>
									) : null}
									<PriorityStarButton task={item.task} onTogglePriority={onTogglePriority} />
								</div>
							</div>
						</div>
					)}
				/>
			</div>

			{/* Waiting Follow-Ups */}
			<div className="panel" data-testid="lookahead-followups-section">
				<div className="panel-header">
					<h3>{t.lookahead.followUpsHeading(lookahead.waitingFollowUpItems.length)}</h3>
				</div>
				<PaginatedList
					items={lookahead.waitingFollowUpItems}
					emptyText={t.lookahead.followUpsEmpty}
					getKey={(f) => f.task.id}
					renderItem={(item) => (
						<div
							className="task-card task-card-clickable"
							role="button"
							tabIndex={0}
							onClick={() => onOpenTask(item.task.id)}
							onKeyDown={(e) => {
								if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
									e.preventDefault();
									onOpenTask(item.task.id);
								}
							}}
						>
							<div className="task-row">
								<div className="task-title-block">
									<div className="task-title-line">
										<AlertColorBar
											alertLevel={item.task.alertLevel}
											hasDate={taskHasDate(item.task)}
										/>
										<span className="task-title">{item.task.title}</span>
										{item.isDueNow ? (
											<UiBadge category="dueKind" i18nKey="lookahead.followUpDue" className="badge badge-warn">
												{t.lookahead.followUpDue}
											</UiBadge>
										) : null}
									</div>
									<div className="task-meta-line">
										<span>
											{t.lookahead.followUpAt}: {formatUtcLocalized(item.followUpAt, DEFAULT_BEIJING_TZ, lang)}
										</span>
									</div>
								</div>
								<div className="btn-row" onClick={(e) => e.stopPropagation()}>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
										onClick={() =>
											void onTransitionTask(item.task.id, {
												targetStatus: "Active",
												expectedVersion: item.task.version,
											})
										}
									>
										{t.lookahead.moveToActive}
									</button>
									<button
										type="button"
										className="btn btn-primary btn-sm"
										data-i18n-key={import.meta.env.DEV ? "sharedActions.complete" : undefined}
										onClick={() =>
											void onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
										}
									>
										{t.lookahead.done}
									</button>
									<PriorityStarButton task={item.task} onTogglePriority={onTogglePriority} />
								</div>
							</div>
						</div>
					)}
				/>
			</div>
		</section>
	);
}
