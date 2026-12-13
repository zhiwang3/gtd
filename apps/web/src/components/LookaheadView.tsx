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
import { CompleteCircleButton } from "./CompleteCircleButton.js";
import { ItemSubtitle } from "./ItemSubtitle.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import { RowOverflowMenu } from "./RowOverflowMenu.js";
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
	readonly onMoveToInactive?: ((task: Task) => Promise<void>) | undefined;
	readonly onTransitionTask: (
		taskId: TaskId,
		payload: TransitionTaskPayload,
	) => Promise<void>;
	readonly onSoftDeleteTask?: ((task: Task) => Promise<void>) | undefined;
	readonly onCompleteProject?: ((project: Project) => Promise<void>) | undefined;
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
	onMoveToInactive,
	onTransitionTask,
	onSoftDeleteTask,
	onCompleteProject,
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
				<PriorityStarButton task={task} onTogglePriority={onTogglePriority} />
				<RowOverflowMenu
					testId={`lookahead-more-${task.id}`}
					items={[
						...(onMoveToInactive !== undefined
							? [
									{
										key: "inactive",
										label: t.review.moveToInactive,
										i18nKey: "sharedActions.setInactive",
										testId: `lookahead-inactive-${task.id}`,
										onClick: () => onMoveToInactive(task),
									},
								]
							: []),
						{
							key: "abandon",
							label: t.today.drop,
							i18nKey: "sharedActions.abandon",
							danger: true,
							testId: `lookahead-abandon-${task.id}`,
							onClick: () =>
								onTransitionTask(task.id, {
									targetStatus: "Dropped",
									dropReason: "cancelled",
									expectedVersion: task.version,
								}),
						},
						...(onSoftDeleteTask !== undefined
							? [
									{
										key: "delete",
										label: t.common.delete,
										i18nKey: "sharedActions.delete",
										danger: true,
										testId: `lookahead-delete-${task.id}`,
										onClick: () => onSoftDeleteTask(task),
									},
								]
							: []),
					]}
				/>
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
									<div className="task-main">
										<AlertColorBar
											alertLevel={proj?.alertLevel ?? "Silent"}
											hasDate={proj !== undefined ? projectHasDate(proj) : true}
										/>
										{proj !== undefined && onCompleteProject !== undefined ? (
											<CompleteCircleButton
												testId={`lookahead-complete-project-${buffer.projectId}`}
												onComplete={() => onCompleteProject(proj)}
											/>
										) : null}
										<div className="task-title-block">
											<div className="task-title-line">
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
											<ItemSubtitle
												dateText={`${t.lookahead.hardDeadlineAnchorLabel} ${formatLocalDate(buffer.anchorDeadlineDate, lang)}`}
												notes={proj?.notes}
												testId={`buffer-subtitle-${buffer.projectId}`}
											/>
										</div>
									</div>
								</div>
								{isExpanded ? (
									<div
										className="review-project-children"
										data-testid={`lookahead-project-children-${buffer.projectId}`}
										onClick={children.length > 0 ? (e) => e.stopPropagation() : undefined}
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
								<div className="task-main">
									<AlertColorBar
										alertLevel={item.task.alertLevel}
										hasDate={taskHasDate(item.task)}
									/>
									<CompleteCircleButton
										testId={`lookahead-done-${item.task.id}`}
										onComplete={() =>
											onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
										}
									/>
									<div className="task-title-block">
										<div className="task-title-line">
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
										<ItemSubtitle
											dateText={`${t.lookahead.warnStart}: ${formatUtcLocalized(item.warningStartUtc, DEFAULT_BEIJING_TZ, lang)} · ${t.lookahead.breachAt}: ${formatUtcLocalized(item.breachUtc, DEFAULT_BEIJING_TZ, lang)}`}
											notes={item.task.notes}
										/>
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
								<div className="task-main">
									<AlertColorBar
										alertLevel={item.task.alertLevel}
										hasDate={taskHasDate(item.task)}
									/>
									<CompleteCircleButton
										testId={`lookahead-done-${item.task.id}`}
										onComplete={() =>
											onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
										}
									/>
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{item.task.title}</span>
											{item.isOverdue ? (
												<UiBadge category="overdueKind" i18nKey="lookahead.overdue" className="badge badge-danger">
													{t.lookahead.overdue}
												</UiBadge>
											) : null}
										</div>
										<ItemSubtitle
											dateText={
												item.task.hardDeadline !== null
													? `${t.lookahead.anchorDate}: ${formatDeadline(item.task.hardDeadline, clock, lang)}`
													: `${t.lookahead.anchorDate}: ${formatLocalDate(item.anchorDate, lang)}`
											}
											dateOverdue={item.isOverdue}
											notes={item.task.notes}
										/>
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
								<div className="task-main">
									<AlertColorBar
										alertLevel={item.task.alertLevel}
										hasDate={taskHasDate(item.task)}
									/>
									<CompleteCircleButton
										testId={`lookahead-done-${item.task.id}`}
										onComplete={() =>
											onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
										}
									/>
									<div className="task-title-block">
										<div className="task-title-line">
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
										<ItemSubtitle
											dateText={`${t.lookahead.scheduledLabel}: ${formatLocalDate(item.scheduled, lang)}`}
											dateOverdue={item.isPastDue}
											notes={item.task.notes}
										/>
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
								<div className="task-main">
									<AlertColorBar
										alertLevel={item.task.alertLevel}
										hasDate={taskHasDate(item.task)}
									/>
									<CompleteCircleButton
										testId={`lookahead-done-${item.task.id}`}
										onComplete={() =>
											onTransitionTask(item.task.id, {
												targetStatus: "Done",
												expectedVersion: item.task.version,
											})
										}
									/>
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{item.task.title}</span>
											{item.isDueNow ? (
												<UiBadge category="dueKind" i18nKey="lookahead.followUpDue" className="badge badge-warn">
													{t.lookahead.followUpDue}
												</UiBadge>
											) : null}
										</div>
										<ItemSubtitle
											dateText={`${t.lookahead.followUpAt}: ${formatUtcLocalized(item.followUpAt, DEFAULT_BEIJING_TZ, lang)}`}
											notes={item.task.notes}
										/>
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
