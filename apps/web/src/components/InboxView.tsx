import { useMemo, useState } from "react";
import type {
	AlertLevel,
	Area,
	ClockContext,
	Project,
	Task,
	TaskId,
} from "@gtd/domain";
import type { TriageTaskPayload } from "../api.js";
import { getAreaLabel } from "../areas.js";
import {
	formatAlertLevelLabel,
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
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenQuickCapture: () => void;
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel = "Silent",
	onTriageTask,
	onTogglePriority,
	onOpenTask,
	onOpenQuickCapture,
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
					(needle === "" || tItem.title.toLowerCase().includes(needle)),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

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
		</section>
	);
}
