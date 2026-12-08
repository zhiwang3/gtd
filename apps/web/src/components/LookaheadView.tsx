import { useMemo, useState } from "react";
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
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly onAddToToday: (
		taskId: TaskId,
		expectedVersion: number,
		activateIfWaiting?: boolean,
	) => Promise<void>;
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
	tasks,
	projects,
	clock,
	onAddToToday,
	onTransitionTask,
	onTogglePriority,
	onOpenTask,
	onOpenProject,
}: LookaheadViewProps) {
	const { lang, t } = useI18n();
	const [expandedProjectId, setExpandedProjectId] = useState<ProjectId | null>(null);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

	const tasksByProjectId = useMemo(() => {
		const map = new Map<ProjectId, Task[]>();
		for (const task of tasks) {
			if (
				task.deletedAt !== null ||
				task.conflictOf !== null ||
				task.projectId === null ||
				task.lifecycle.status === "Done" ||
				task.lifecycle.status === "Skipped" ||
				task.lifecycle.status === "Dropped"
			) {
				continue;
			}
			const list = map.get(task.projectId) ?? [];
			list.push(task);
			map.set(task.projectId, list);
		}
		return map;
	}, [tasks]);

	function handleProjectBufferClick(projectId: ProjectId): void {
		if (expandedProjectId === projectId) {
			onOpenProject(projectId);
		} else {
			setExpandedProjectId(projectId);
		}
	}

	function renderLookaheadTaskActions(task: Task) {
		const isWaiting = task.lifecycle.status === "Waiting";
		return (
			<div className="btn-row" onClick={(e) => e.stopPropagation()}>
				<button
					type="button"
					className="btn btn-primary btn-sm"
					data-testid={`lookahead-add-today-${task.id}`}
					data-i18n-key={import.meta.env.DEV ? "sharedActions.addToToday" : undefined}
					onClick={() => void onAddToToday(task.id, task.version, isWaiting)}
				>
					{t.todayToggle.addToToday}
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-sm"
					data-testid={`lookahead-done-${task.id}`}
					data-i18n-key={import.meta.env.DEV ? "sharedActions.complete" : undefined}
					onClick={() =>
						void onTransitionTask(task.id, {
							targetStatus: "Done",
							expectedVersion: task.version,
						})
					}
				>
					{t.lookahead.done}
				</button>
				<PriorityStarButton task={task} onTogglePriority={onTogglePriority} />
			</div>
		);
	}

	return (
		<section className="stack-lg" data-testid="lookahead-view">
			<div className="panel">
				<UiHint id="lookahead.windowSummary" as="p" className="muted-text">
					{t.lookahead.windowSummary(
						formatLocalDate(lookahead.localDate, lang),
						formatLocalDate(lookahead.horizonEndDate, lang),
					)}
				</UiHint>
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
						const isExpanded = expandedProjectId === buffer.projectId;
						const children = isExpanded ? (tasksByProjectId.get(buffer.projectId) ?? []) : [];

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								aria-expanded={isExpanded}
								data-testid={`project-buffer-${buffer.projectId}`}
								onClick={() => handleProjectBufferClick(buffer.projectId)}
								onKeyDown={(e) => {
									if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
										e.preventDefault();
										handleProjectBufferClick(buffer.projectId);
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
											<span
												className="task-title"
												data-testid={`buffer-title-${buffer.projectId}`}
												onClick={(e) => {
													e.stopPropagation();
													onOpenProject(buffer.projectId);
												}}
											>
												{proj?.title ?? buffer.projectId}
											</span>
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
											{isExpanded ? (
												<span className="muted-text">({t.review.clickAgainToEdit})</span>
											) : null}
										</div>
										<div className="task-meta-line">
											<span>
												{t.lookahead.hardDeadlineAnchorLabel}{" "}
												{formatLocalDate(buffer.anchorDeadlineDate, lang)}
											</span>
										</div>
									</div>
								</div>
								{isExpanded ? (
									<div
										className="review-project-children"
										data-testid={`lookahead-project-children-${buffer.projectId}`}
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
													data-testid={`lookahead-project-child-${child.id}`}
													onClick={(e) => {
														e.stopPropagation();
														onOpenTask(child.id);
													}}
													onKeyDown={(e) => {
														if (
															e.target === e.currentTarget &&
															(e.key === "Enter" || e.key === " ")
														) {
															e.preventDefault();
															e.stopPropagation();
															onOpenTask(child.id);
														}
													}}
												>
													<div className="task-title-line">
														<AlertColorBar
															alertLevel={child.alertLevel}
															hasDate={taskHasDate(child)}
														/>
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
								) : null}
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
								{renderLookaheadTaskActions(item.task)}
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
								{renderLookaheadTaskActions(item.task)}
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
								{renderLookaheadTaskActions(item.task)}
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
								{renderLookaheadTaskActions(item.task)}
							</div>
						</div>
					)}
				/>
			</div>
		</section>
	);
}
