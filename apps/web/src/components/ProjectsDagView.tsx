import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	isOpenLifecycleStatus,
	isTerminalLifecycleStatus,
	type Area,
	type ClockContext,
	type Project,
	type ProjectId,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type Task,
	type TaskId,
} from "@gtd/domain";
import { ApiError, type RestoreTaskPayload, type TransitionTaskPayload } from "../api.js";
import { DEFAULT_BEIJING_TZ, getAreaLabel } from "../areas.js";
import {
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	useI18n,
} from "../i18n.js";
import {
	compareBySortMode,
	loadBrowseSort,
	projectSortDeadlineMs,
	ruleSortDeadlineMs,
	saveBrowseSort,
	taskSortDeadlineMs,
	type BrowseSortBy,
} from "../sort.js";
import { AlertColorBar, projectHasDate, taskHasDate } from "./AlertColorBar.js";
import { AdaptiveMasterDetail } from "./adaptive/AdaptiveMasterDetail.js";
import { useViewportMode } from "../hooks/useViewportMode.js";
import { getPlatformLayoutConfig } from "../platform/layout-config.js";
import { CompleteCircleButton } from "./CompleteCircleButton.js";
import { ItemSubtitle } from "./ItemSubtitle.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton, RecurrenceStarButton } from "./PriorityStarButton.js";
import { RowOverflowMenu } from "./RowOverflowMenu.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

const EMPTY_UPSTREAMS: readonly Task[] = [];

type BrowseSubTab = "projects" | "tasks" | "recurrences" | "closed" | "trash";

type ClosedItem =
	| { readonly kind: "task"; readonly item: Task }
	| { readonly kind: "project"; readonly item: Project };

export interface ProjectsDagViewProps {
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly tasks: readonly Task[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly onCreateProjectTask: (projectId: ProjectId, title: string) => Promise<void>;
	readonly onCompleteTask?: ((task: Task) => Promise<void>) | undefined;
	readonly onCompleteProject?: ((project: Project) => Promise<void>) | undefined;
	readonly onAddToToday?: ((task: Task) => Promise<void>) | undefined;
	readonly onMoveToInactive?: ((task: Task) => Promise<void>) | undefined;
	readonly onTransitionTask?: ((taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>) | undefined;
	readonly onSoftDeleteTask?: ((task: Task) => Promise<void>) | undefined;
	readonly onRestoreTask?: ((taskId: TaskId, payload: RestoreTaskPayload) => Promise<void>) | undefined;
	readonly onRestoreProject?: ((projectId: ProjectId, expectedVersion?: number) => Promise<void>) | undefined;
	readonly onRestoreRecurrence?: ((ruleId: RecurrenceRuleId, expectedVersion?: number) => Promise<void>) | undefined;
	readonly onHardDeleteTask?: ((taskId: TaskId, expectedVersion?: number) => Promise<void>) | undefined;
	readonly onHardDeleteProject?: ((projectId: ProjectId, expectedVersion?: number) => Promise<void>) | undefined;
	readonly onHardDeleteRecurrence?: ((ruleId: RecurrenceRuleId, expectedVersion?: number) => Promise<void>) | undefined;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onToggleRecurrencePriority?: ((rule: RecurrenceRule) => Promise<void>) | undefined;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenProject: (projectId: ProjectId) => void;
	readonly onOpenRecurrence: (ruleId: RecurrenceRuleId) => void;
}

export function ProjectsDagView({
	projects,
	areas,
	tasks,
	recurrenceRules,
	clock,
	onCreateProjectTask,
	onCompleteTask,
	onCompleteProject,
	onAddToToday,
	onMoveToInactive,
	onTransitionTask,
	onSoftDeleteTask,
	onRestoreTask,
	onRestoreProject,
	onRestoreRecurrence,
	onHardDeleteTask,
	onHardDeleteProject,
	onHardDeleteRecurrence,
	onTogglePriority,
	onToggleRecurrencePriority,
	onOpenTask,
	onOpenProject,
	onOpenRecurrence,
}: ProjectsDagViewProps) {
	const { lang, t } = useI18n();
	const viewportMode = useViewportMode();
	const masterDetailMode = getPlatformLayoutConfig(viewportMode).masterDetailMode;

	const [subTab, setSubTab] = useState<BrowseSubTab>("projects");
	const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [starredOnly, setStarredOnly] = useState(false);
	const [sortBy, setSortBy] = useState<BrowseSortBy>(() => loadBrowseSort());

	// Selected project in Projects master-detail + inline task creation
	const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
	const [newTaskTitle, setNewTaskTitle] = useState("");
	const [newTaskError, setNewTaskError] = useState<string | null>(null);
	const [newTaskSubmitting, setNewTaskSubmitting] = useState(false);

	// Trash state
	const [trashError, setTrashError] = useState<string | null>(null);
	const [busyTrashIds, setBusyTrashIds] = useState<ReadonlySet<string>>(() => new Set());
	const [successorConflictTaskId, setSuccessorConflictTaskId] = useState<TaskId | null>(null);
	const [confirmHardDeleteKey, setConfirmHardDeleteKey] = useState<string | null>(null);

	const liveAreas = useMemo(
		() => areas.filter((a) => a.deletedAt === null && a.conflictOf === null),
		[areas],
	);
	const liveProjects = useMemo(
		() => projects.filter((p) => p.deletedAt === null && p.conflictOf === null),
		[projects],
	);
	const liveTasks = useMemo(
		() => tasks.filter((tItem) => tItem.deletedAt === null && tItem.conflictOf === null),
		[tasks],
	);
	const liveRules = useMemo(
		() => recurrenceRules.filter((r) => r.deletedAt === null && r.conflictOf === null),
		[recurrenceRules],
	);

	const areaById = useMemo(() => new Map(liveAreas.map((a) => [a.id, a])), [liveAreas]);
	const projectById = useMemo(() => new Map(liveProjects.map((p) => [p.id, p])), [liveProjects]);
	const allProjectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

	const needle = search.trim().toLowerCase();
	const locale = lang === "zh" ? "zh-Hans-CN" : "en";

	function matchesSearch(title: string, notes: string, effectiveAreaId: string | null): boolean {
		if (needle === "") return true;
		if (title.toLowerCase().includes(needle)) return true;
		if (notes.toLowerCase().includes(needle)) return true;
		if (effectiveAreaId !== null) {
			const area = areaById.get(effectiveAreaId as Area["id"]);
			const areaLabel = getAreaLabel(effectiveAreaId, lang, area?.name).toLowerCase();
			if (areaLabel.includes(needle)) return true;
			if (area?.name && area.name.toLowerCase().includes(needle)) return true;
		}
		return false;
	}

	function compareSortMeta(
		a: { readonly id: string; readonly title: string; readonly createdAt: string; readonly deadlineMs: number },
		b: { readonly id: string; readonly title: string; readonly createdAt: string; readonly deadlineMs: number },
	): number {
		return compareBySortMode(a, b, sortBy, locale);
	}

	const projectsWithStarredTasks = useMemo(() => {
		if (!starredOnly) return null;
		const set = new Set<ProjectId>();
		for (const tItem of liveTasks) {
			if (tItem.projectId !== null && tItem.priority === "P1" && isOpenLifecycleStatus(tItem.lifecycle.status)) {
				set.add(tItem.projectId);
			}
		}
		return set;
	}, [liveTasks, starredOnly]);

	// 1. Projects sub-tab: ALL non-deleted non-closed projects (Active / OnHold)
	const openProjects = useMemo(
		() =>
			liveProjects
				.filter(
					(p) =>
						(p.status === "Active" || p.status === "OnHold") &&
						(!starredOnly || (projectsWithStarredTasks?.has(p.id) ?? false)) &&
						matchesSearch(p.title, p.notes, p.areaId),
				)
				.sort((a, b) =>
					compareSortMeta(
						{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: projectSortDeadlineMs(a) },
						{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: projectSortDeadlineMs(b) },
					),
				),
		[liveProjects, starredOnly, projectsWithStarredTasks, needle, sortBy, lang, areaById],
	);

	const selectedProject = useMemo(() => {
		if (selectedProjectId !== null) {
			const match = openProjects.find((p) => p.id === selectedProjectId);
			if (match !== undefined) return match;
		}
		return openProjects[0] ?? null;
	}, [selectedProjectId, openProjects]);

	const selectedProjectTasks = useMemo(() => {
		if (selectedProject === null) return [] as readonly Task[];
		return liveTasks
			.filter(
				(tItem) =>
					tItem.projectId === selectedProject.id && (!starredOnly || tItem.priority === "P1"),
			)
			.slice()
			.sort((a, b) =>
				compareSortMeta(
					{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: taskSortDeadlineMs(a) },
					{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: taskSortDeadlineMs(b) },
				),
			);
	}, [selectedProject, liveTasks, starredOnly, sortBy, lang]);

	// 2. Tasks sub-tab: ALL non-deleted open standalone tasks
	const openStandaloneTasks = useMemo(
		() =>
			liveTasks
				.filter(
					(tItem) =>
						tItem.projectId === null &&
						isOpenLifecycleStatus(tItem.lifecycle.status) &&
						(!starredOnly || tItem.priority === "P1") &&
						matchesSearch(tItem.title, tItem.notes, tItem.areaId),
				)
				.sort((a, b) =>
					compareSortMeta(
						{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: taskSortDeadlineMs(a) },
						{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: taskSortDeadlineMs(b) },
					),
				),
		[liveTasks, starredOnly, needle, sortBy, lang, areaById],
	);

	// 3. Recurrences sub-tab: ALL non-deleted recurrence rules (active and inactive)
	const filteredRules = useMemo(
		() =>
			liveRules
				.filter((rule) => {
					if (starredOnly && rule.priority !== "P1") return false;
					const proj = rule.projectId !== null ? projectById.get(rule.projectId) : undefined;
					const effectiveAreaId = rule.projectId !== null ? (proj?.areaId ?? null) : rule.areaId;
					return matchesSearch(rule.title, rule.notes, effectiveAreaId);
				})
				.sort((a, b) =>
					compareSortMeta(
						{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: ruleSortDeadlineMs(a) },
						{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: ruleSortDeadlineMs(b) },
					),
				),
		[liveRules, projectById, starredOnly, needle, sortBy, lang, areaById],
	);

	// 4. Closed sub-tab: Done/Dropped standalone non-recurring tasks & Completed/Dropped projects
	const closedItems = useMemo(() => {
		const out: ClosedItem[] = [];
		for (const tItem of liveTasks) {
			if (!isTerminalLifecycleStatus(tItem.lifecycle.status)) continue;
			if (tItem.projectId !== null || tItem.recurrenceRuleId !== null) continue;
			if (starredOnly && tItem.priority !== "P1") continue;
			if (matchesSearch(tItem.title, tItem.notes, tItem.areaId)) {
				out.push({ kind: "task", item: tItem });
			}
		}
		if (!starredOnly) {
			for (const proj of liveProjects) {
				if (proj.status !== "Completed" && proj.status !== "Dropped") continue;
				if (matchesSearch(proj.title, proj.notes, proj.areaId)) {
					out.push({ kind: "project", item: proj });
				}
			}
		}
		const entryMeta = (entry: ClosedItem) => {
			if (entry.kind === "task") {
				return {
					id: entry.item.id,
					title: entry.item.title,
					createdAt: entry.item.createdAt,
					deadlineMs: taskSortDeadlineMs(entry.item),
				};
			}
			return {
				id: entry.item.id,
				title: entry.item.title,
				createdAt: entry.item.createdAt,
				deadlineMs: projectSortDeadlineMs(entry.item),
			};
		};
		out.sort((a, b) => compareSortMeta(entryMeta(a), entryMeta(b)));
		return out;
	}, [liveTasks, liveProjects, starredOnly, needle, sortBy, lang, areaById]);

	// 5. Trash sub-tab: Soft-deleted standalone/active-project-child tasks, projects, and standalone rules
	const deletedTasks = useMemo(
		() =>
			tasks
				.filter((tItem) => {
					if (tItem.deletedAt === null || tItem.conflictOf !== null) return false;
					if (tItem.recurrenceRuleId !== null) return false;
					const proj = tItem.projectId !== null ? allProjectById.get(tItem.projectId) : undefined;
					if (tItem.projectId !== null && (proj === undefined || proj.deletedAt !== null)) {
						return false;
					}
					if (starredOnly && tItem.priority !== "P1") return false;
					const effectiveAreaId = tItem.projectId !== null ? (proj?.areaId ?? null) : tItem.areaId;
					return matchesSearch(tItem.title, tItem.notes, effectiveAreaId);
				})
				.sort((a, b) =>
					sortBy === "createdAt"
						? (b.deletedAt ?? "").localeCompare(a.deletedAt ?? "") ||
							compareSortMeta(
								{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: taskSortDeadlineMs(a) },
								{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: taskSortDeadlineMs(b) },
							)
						: compareSortMeta(
								{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: taskSortDeadlineMs(a) },
								{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: taskSortDeadlineMs(b) },
							),
				),
		[tasks, allProjectById, starredOnly, needle, sortBy, lang, areaById],
	);

	const deletedProjects = useMemo(
		() =>
			starredOnly
				? []
				: projects
						.filter(
							(p) =>
								p.deletedAt !== null &&
								p.conflictOf === null &&
								matchesSearch(p.title, p.notes, p.areaId),
						)
						.sort((a, b) =>
							sortBy === "createdAt"
								? (b.deletedAt ?? "").localeCompare(a.deletedAt ?? "") ||
									compareSortMeta(
										{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: projectSortDeadlineMs(a) },
										{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: projectSortDeadlineMs(b) },
									)
								: compareSortMeta(
										{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: projectSortDeadlineMs(a) },
										{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: projectSortDeadlineMs(b) },
									),
						),
		[projects, starredOnly, needle, sortBy, lang, areaById],
	);

	const deletedRules = useMemo(
		() =>
			recurrenceRules
				.filter((r) => {
					if (r.deletedAt === null || r.conflictOf !== null) return false;
					const proj = r.projectId !== null ? allProjectById.get(r.projectId) : undefined;
					if (r.projectId !== null && (proj === undefined || proj.deletedAt !== null)) {
						return false;
					}
					if (starredOnly && r.priority !== "P1") return false;
					const effectiveAreaId = r.projectId !== null ? (proj?.areaId ?? null) : r.areaId;
					return matchesSearch(r.title, r.notes, effectiveAreaId);
				})
				.sort((a, b) =>
					sortBy === "createdAt"
						? (b.deletedAt ?? "").localeCompare(a.deletedAt ?? "") ||
							compareSortMeta(
								{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: ruleSortDeadlineMs(a) },
								{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: ruleSortDeadlineMs(b) },
							)
						: compareSortMeta(
								{ id: a.id, title: a.title, createdAt: a.createdAt, deadlineMs: ruleSortDeadlineMs(a) },
								{ id: b.id, title: b.title, createdAt: b.createdAt, deadlineMs: ruleSortDeadlineMs(b) },
							),
				),
		[recurrenceRules, allProjectById, starredOnly, needle, sortBy, lang, areaById],
	);

	const totalDeletedCount = deletedTasks.length + deletedProjects.length + deletedRules.length;

	function buildTaskDateText(task: Task): string | null {
		const parts: string[] = [];
		if (task.scheduled !== null) {
			parts.push(`${t.projects.scheduledLabel}: ${formatLocalDate(task.scheduled, lang)}`);
		}
		if (task.hardDeadline !== null) {
			parts.push(`${t.projects.deadlineLabel}: ${formatDeadline(task.hardDeadline, clock, lang)}`);
		}
		return parts.length > 0 ? parts.join(" · ") : null;
	}

	function renderBrowseTaskRowActions(task: Task) {
		const isOpen = isOpenLifecycleStatus(task.lifecycle.status);
		return (
			<div className="btn-row" onClick={(e) => e.stopPropagation()}>
				<PriorityStarButton task={task} onTogglePriority={onTogglePriority} />
				{isOpen ? (
					<RowOverflowMenu
						testId={`browse-more-${task.id}`}
						items={[
							...(onAddToToday !== undefined
								? [
										{
											key: "today",
											label: t.todayToggle.addToToday,
											i18nKey: "sharedActions.addToToday",
											testId: `browse-add-today-${task.id}`,
											onClick: () => onAddToToday(task),
										},
									]
								: []),
							...(onMoveToInactive !== undefined && task.lifecycle.status !== "Someday"
								? [
										{
											key: "inactive",
											label: t.review.moveToInactive,
											i18nKey: "sharedActions.setInactive",
											testId: `browse-inactive-${task.id}`,
											onClick: () => onMoveToInactive(task),
										},
									]
								: []),
							...(onTransitionTask !== undefined
								? [
										{
											key: "abandon",
											label: t.today.drop,
											i18nKey: "sharedActions.abandon",
											danger: true,
											testId: `browse-abandon-${task.id}`,
											onClick: () =>
												onTransitionTask(task.id, {
													targetStatus: "Dropped",
													dropReason: "cancelled",
													expectedVersion: task.version,
												}),
										},
									]
								: []),
							...(onSoftDeleteTask !== undefined
								? [
										{
											key: "delete",
											label: t.common.delete,
											i18nKey: "sharedActions.delete",
											danger: true,
											testId: `browse-delete-${task.id}`,
											onClick: () => onSoftDeleteTask(task),
										},
									]
								: []),
						]}
					/>
				) : null}
			</div>
		);
	}

	async function handleCreateProjectTask(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (selectedProject === null) return;
		const trimmed = newTaskTitle.trim();
		if (trimmed.length === 0) {
			setNewTaskError(t.projects.newTaskTitleError);
			return;
		}
		setNewTaskError(null);
		setNewTaskSubmitting(true);
		try {
			await onCreateProjectTask(selectedProject.id, trimmed);
			setNewTaskTitle("");
		} catch (err) {
			setNewTaskError(err instanceof Error ? err.message : "Failed to add task.");
		} finally {
			setNewTaskSubmitting(false);
		}
	}

	async function handleRecall(task: Task, supersedeOpenSuccessor = false): Promise<void> {
		if (onRestoreTask === undefined) return;
		setTrashError(null);
		setSuccessorConflictTaskId(null);
		setBusyTrashIds((prev) => new Set(prev).add(task.id));
		try {
			await onRestoreTask(task.id, {
				expectedVersion: task.version,
				...(supersedeOpenSuccessor ? { supersedeOpenSuccessor: true } : {}),
			});
		} catch (err) {
			if (err instanceof ApiError && err.code === "SUCCESSOR_CONFLICT") {
				setSuccessorConflictTaskId(task.id);
				setTrashError(t.projects.recallSuccessorHint);
			} else {
				setTrashError(err instanceof Error ? err.message : t.projects.recallFailed);
			}
		} finally {
			setBusyTrashIds((prev) => {
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		}
	}

	async function handleRestoreProject(proj: Project): Promise<void> {
		if (onRestoreProject === undefined) return;
		setTrashError(null);
		setBusyTrashIds((prev) => new Set(prev).add(proj.id));
		try {
			await onRestoreProject(proj.id, proj.version);
		} catch (err) {
			setTrashError(err instanceof Error ? err.message : t.projects.restoreProjectFailed);
		} finally {
			setBusyTrashIds((prev) => {
				const next = new Set(prev);
				next.delete(proj.id);
				return next;
			});
		}
	}

	async function handleRestoreRule(rule: RecurrenceRule): Promise<void> {
		if (onRestoreRecurrence === undefined) return;
		setTrashError(null);
		setBusyTrashIds((prev) => new Set(prev).add(rule.id));
		try {
			await onRestoreRecurrence(rule.id, rule.version);
		} catch (err) {
			setTrashError(err instanceof Error ? err.message : t.projects.restoreRuleFailed);
		} finally {
			setBusyTrashIds((prev) => {
				const next = new Set(prev);
				next.delete(rule.id);
				return next;
			});
		}
	}

	async function handleHardDeleteItem(
		key: string,
		id: string,
		action: () => Promise<void>,
	): Promise<void> {
		setTrashError(null);
		setConfirmHardDeleteKey(null);
		setBusyTrashIds((prev) => new Set(prev).add(id));
		try {
			await action();
		} catch (err) {
			setTrashError(err instanceof Error ? err.message : t.projects.hardDeleteFailed);
		} finally {
			setBusyTrashIds((prev) => {
				const next = new Set(prev);
				next.delete(id);
				return next;
			});
		}
	}

	return (
		<section className="stack-lg" data-testid="projects-view">
			{/* Top Browse Toolbar & 5 Sub-tabs */}
			<div className="panel">
				<div className="browse-toolbar">
					<input
						type="search"
						data-testid="browse-search-input"
						aria-label={t.projects.searchAria}
						placeholder={t.projects.searchPlaceholder}
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						className="search-input"
					/>
					<button
						type="button"
						data-testid="browse-starred-only-toggle"
						aria-pressed={starredOnly}
						className={`chip ${starredOnly ? "chip-active" : ""}`}
						onClick={() => setStarredOnly((prev) => !prev)}
					>
						{t.projects.starredOnly}
					</button>
					<select
						data-testid="browse-sort-select"
						aria-label={t.projects.sortLabel}
						className="browse-sort-select"
						value={sortBy}
						onChange={(e) => {
							const next = e.target.value as BrowseSortBy;
							setSortBy(next);
							saveBrowseSort(next);
						}}
					>
						<option value="createdAt">{t.projects.sortCreatedAt}</option>
						<option value="deadline">{t.projects.sortDeadline}</option>
						<option value="name">{t.projects.sortName}</option>
					</select>
				</div>

				<div className="subtab-bar" role="tablist" aria-label={t.projects.browseTitle}>
					<button
						type="button"
						role="tab"
						aria-selected={subTab === "projects"}
						data-testid="browse-subtab-projects"
						className={`subtab ${subTab === "projects" ? "subtab-active" : ""}`}
						onClick={() => {
							setSubTab("projects");
							setMobileDetailOpen(false);
						}}
					>
						{t.projects.subtabProjects(openProjects.length)}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={subTab === "tasks"}
						data-testid="browse-subtab-tasks"
						className={`subtab ${subTab === "tasks" ? "subtab-active" : ""}`}
						onClick={() => {
							setSubTab("tasks");
							setMobileDetailOpen(false);
						}}
					>
						{t.projects.subtabTasks(openStandaloneTasks.length)}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={subTab === "recurrences"}
						data-testid="browse-subtab-recurrences"
						className={`subtab ${subTab === "recurrences" ? "subtab-active" : ""}`}
						onClick={() => {
							setSubTab("recurrences");
							setMobileDetailOpen(false);
						}}
					>
						{t.projects.subtabRecurrences(filteredRules.length)}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={subTab === "closed"}
						data-testid="browse-subtab-closed"
						className={`subtab ${subTab === "closed" ? "subtab-active" : ""}`}
						onClick={() => {
							setSubTab("closed");
							setMobileDetailOpen(false);
						}}
					>
						{t.projects.subtabClosed(closedItems.length)}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={subTab === "trash"}
						data-testid="browse-subtab-trash"
						className={`subtab ${subTab === "trash" ? "subtab-active" : ""}`}
						onClick={() => {
							setSubTab("trash");
							setMobileDetailOpen(false);
						}}
					>
						{t.projects.subtabTrash(totalDeletedCount)}
					</button>
				</div>
			</div>

			{/* 1. Projects Master-Detail Sub-tab */}
			{subTab === "projects" ? (
				<AdaptiveMasterDetail
					mode={masterDetailMode}
					hasSelection={selectedProject !== null}
					showDetailOnMobile={mobileDetailOpen}
					onBackToList={() => setMobileDetailOpen(false)}
					backLabel={t.projects.backToProjects}
					listContent={
					<div className="panel" data-testid="projects-list-panel">
						<PaginatedList
							items={openProjects}
							emptyText={t.projects.projectsEmpty}
							getKey={(p) => p.id}
							renderItem={(proj) => {
								const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
								const isSelected = selectedProject?.id === proj.id;
								return (
									<div
										className={`task-card task-card-clickable ${isSelected ? "project-card-selected" : ""}`}
										role="button"
										tabIndex={0}
										data-testid={`project-card-${proj.id}`}
										onClick={() => {
											setSelectedProjectId(proj.id);
											setMobileDetailOpen(true);
											setNewTaskError(null);
										}}
										onKeyDown={(e) => {
											if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
												e.preventDefault();
												setSelectedProjectId(proj.id);
												setMobileDetailOpen(true);
												setNewTaskError(null);
											}
										}}
									>
										<div className="task-row">
											<div className="task-main">
												<AlertColorBar alertLevel={proj.alertLevel} hasDate={projectHasDate(proj)} />
												{onCompleteProject !== undefined ? (
													<CompleteCircleButton
														testId={`browse-complete-project-${proj.id}`}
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
													</div>
													<ItemSubtitle dateText={null} notes={proj.notes} />
												</div>
											</div>
										</div>
									</div>
								);
							}}
						/>
					</div>
					}
					detailContent={
					<div className="panel" data-testid="project-detail-panel">
						{selectedProject === null ? (
							<p className="empty-state">{t.projects.selectProjectHint}</p>
						) : (
							<>
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`open-project-editor-${selectedProject.id}`}
									onClick={() => onOpenProject(selectedProject.id)}
									onKeyDown={(e) => {
										if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
											e.preventDefault();
											onOpenProject(selectedProject.id);
										}
									}}
								>
									<div className="task-row">
										<div className="task-main">
											<AlertColorBar
												alertLevel={selectedProject.alertLevel}
												hasDate={projectHasDate(selectedProject)}
											/>
											{onCompleteProject !== undefined ? (
												<CompleteCircleButton
													testId={`browse-detail-complete-project-${selectedProject.id}`}
													onComplete={() => onCompleteProject(selectedProject)}
												/>
											) : null}
											<div className="task-title-block">
												<div className="task-title-line">
													<span className="task-title">{selectedProject.title}</span>
													<UiBadge
														category="status"
														i18nKey={`projectStatus.${selectedProject.status}`}
														className={`badge badge-proj-${selectedProject.status.toLowerCase()}`}
													>
														{t.projectStatus[selectedProject.status]}
													</UiBadge>
													{selectedProject.areaId !== null ? (
														<UiBadge category="area" className="badge badge-neutral">
															{getAreaLabel(
																selectedProject.areaId,
																lang,
																areaById.get(selectedProject.areaId)?.name,
															)}
														</UiBadge>
													) : null}
												</div>
												{selectedProject.notes ? (
													<p className="muted-text project-notes-scroll">{selectedProject.notes}</p>
												) : null}
											</div>
										</div>
									</div>
								</div>

								<form
									onSubmit={(e) => void handleCreateProjectTask(e)}
									className="btn-row"
									data-testid="project-new-task-form"
								>
									<input
										type="text"
										data-testid="project-new-task-input"
										placeholder={t.projects.newTaskPlaceholder}
										disabled={newTaskSubmitting}
										value={newTaskTitle}
										onChange={(e) => setNewTaskTitle(e.target.value)}
										style={{ flex: 1 }}
									/>
									<button
										type="submit"
										className="btn btn-primary btn-sm"
										data-testid="project-new-task-submit"
										data-i18n-key={import.meta.env.DEV ? "projects.newTaskAddBtn" : undefined}
										disabled={newTaskSubmitting}
									>
										{newTaskSubmitting ? t.projects.newTaskAdding : t.projects.newTaskAddBtn}
									</button>
								</form>

								{newTaskError !== null ? (
									<div className="alert-inline alert-danger" role="alert">
										{newTaskError}
									</div>
								) : null}

								<div className="panel-header">
									<h3>{t.projects.projectTasksHeading(selectedProjectTasks.length)}</h3>
								</div>

								<div data-testid="project-tasks-list">
									<PaginatedList
										items={selectedProjectTasks}
										emptyText={t.projects.projectTasksEmpty}
										getKey={(tItem) => tItem.id}
										renderItem={(task) => {
											const availability = computeAvailability(
												task,
												selectedProject,
												EMPTY_UPSTREAMS,
												clock.localDate,
											);
											return (
												<div
													className="task-card task-card-clickable"
													role="button"
													tabIndex={0}
													data-testid={`project-task-${task.id}`}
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
															<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
															{(isOpenLifecycleStatus(task.lifecycle.status) ||
																task.lifecycle.status === "Done") &&
															onCompleteTask !== undefined ? (
																<CompleteCircleButton
																	completed={task.lifecycle.status === "Done"}
																	testId={`proj-child-done-${task.id}`}
																	onComplete={() => onCompleteTask(task)}
																/>
															) : null}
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
																	{availability !== null && availability !== "Ready" ? (
																		<UiBadge
																			category="status"
																			i18nKey={`availability.${availability}`}
																			className={`badge badge-avail-${availability.toLowerCase()}`}
																		>
																			{t.availability[availability]}
																		</UiBadge>
																	) : null}
																	{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
																		<UiBadge category="recurring" className="badge badge-info mono">
																			{t.projects.occBadge(task.occurrenceIndex)}
																		</UiBadge>
																	) : null}
																</div>
																<ItemSubtitle dateText={buildTaskDateText(task)} notes={task.notes} />
															</div>
														</div>
														{renderBrowseTaskRowActions(task)}
													</div>
												</div>
											);
										}}
									/>
								</div>
							</>
						)}
					</div>
					}
				/>
			) : null}

			{/* 2. Standalone Open Tasks Sub-tab */}
			{subTab === "tasks" ? (
				<div className="panel" data-testid="browse-tasks-panel">
					<PaginatedList
						items={openStandaloneTasks}
						emptyText={t.projects.standaloneTasksEmpty}
						getKey={(tItem) => tItem.id}
						renderItem={(task) => {
							const area = task.areaId !== null ? areaById.get(task.areaId) : undefined;
							const availability = computeAvailability(task, null, EMPTY_UPSTREAMS, clock.localDate);
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`browse-task-${task.id}`}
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
											<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
											{onCompleteTask !== undefined ? (
												<CompleteCircleButton
													testId={`browse-done-${task.id}`}
													onComplete={() => onCompleteTask(task)}
												/>
											) : null}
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
													{availability !== null && availability !== "Ready" ? (
														<UiBadge
															category="status"
															i18nKey={`availability.${availability}`}
															className={`badge badge-avail-${availability.toLowerCase()}`}
														>
															{t.availability[availability]}
														</UiBadge>
													) : null}
													{task.areaId !== null ? (
														<UiBadge category="area" className="badge badge-neutral">
															{getAreaLabel(task.areaId, lang, area?.name)}
														</UiBadge>
													) : null}
													{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
														<UiBadge category="recurring" className="badge badge-info mono">
															{t.projects.occBadge(task.occurrenceIndex)}
														</UiBadge>
													) : null}
												</div>
												<ItemSubtitle dateText={buildTaskDateText(task)} notes={task.notes} />
											</div>
										</div>
										{renderBrowseTaskRowActions(task)}
									</div>
								</div>
							);
						}}
					/>
				</div>
			) : null}

			{/* 3. Recurrence Rules Sub-tab */}
			{subTab === "recurrences" ? (
				<div className="panel" data-testid="browse-recurrences-panel">
					<PaginatedList
						items={filteredRules}
						emptyText={t.projects.recurrenceRulesEmpty}
						getKey={(r) => r.id}
						renderItem={(rule) => {
							const proj = rule.projectId !== null ? projectById.get(rule.projectId) : undefined;
							const effectiveAreaId = rule.projectId !== null ? (proj?.areaId ?? null) : rule.areaId;
							const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId) : undefined;

							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`recurrence-rule-${rule.id}`}
									onClick={() => onOpenRecurrence(rule.id)}
									onKeyDown={(e) => {
										if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
											e.preventDefault();
											onOpenRecurrence(rule.id);
										}
									}}
								>
									<div className="task-row">
										<div className="task-title-block">
											<div className="task-title-line">
												<AlertColorBar alertLevel={rule.alertLevel} hasDate={true} />
												<span className="task-title">{rule.title}</span>
												<UiBadge
													category="status"
													i18nKey={rule.active ? "recurrenceStatus.active" : "recurrenceStatus.inactive"}
													className={`badge ${rule.active ? "badge-avail-ready" : "badge-neutral"}`}
													testId={`rule-status-${rule.id}`}
												>
													{rule.active ? t.recurrenceStatus.active : t.recurrenceStatus.inactive}
												</UiBadge>
												<UiBadge category="recurring" className="badge badge-neutral mono">
													{t.projects.occurrenceCount(rule.lastOccurrenceIndex)}
												</UiBadge>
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
											</div>
											<ItemSubtitle
												dateText={`${t.projects.everyInterval(rule.every, t.recurrenceUnit[rule.unit])} · ${t.recurrenceAnchorField[rule.anchorField]}: ${formatLocalDate(rule.anchorDate, lang)}`}
												notes={rule.notes}
											/>
										</div>
										{onToggleRecurrencePriority !== undefined ? (
											<div className="btn-row" onClick={(e) => e.stopPropagation()}>
												<RecurrenceStarButton
													rule={rule}
													onTogglePriority={onToggleRecurrencePriority}
												/>
											</div>
										) : null}
									</div>
								</div>
							);
						}}
					/>
				</div>
			) : null}

			{/* 4. Closed Items Sub-tab */}
			{subTab === "closed" ? (
				<div className="panel" data-testid="browse-closed-panel">
					<PaginatedList
						items={closedItems}
						emptyText={t.projects.closedEmpty}
						getKey={(entry) => `${entry.kind}-${entry.item.id}`}
						renderItem={(entry) => {
							if (entry.kind === "task") {
								const task = entry.item;
								const area = task.areaId !== null ? areaById.get(task.areaId) : undefined;
								const isAbandoned =
									task.lifecycle.status === "Dropped" || task.lifecycle.status === "Skipped";

								return (
									<div
										className="task-card task-card-clickable"
										role="button"
										tabIndex={0}
										data-testid={`closed-task-${task.id}`}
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
												<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
												<div className="task-title-block">
													<div className="task-title-line">
														<span className="task-title">{task.title}</span>
														<UiBadge
															category="entityType"
															i18nKey="projects.typeTask"
															className="badge badge-info"
														>
															{t.projects.typeTask}
														</UiBadge>
														{isAbandoned ? (
															<span
																className="badge badge-danger"
																data-testid={`closed-abandoned-badge-${task.id}`}
															>
																{t.projects.abandonedBadge}
															</span>
														) : null}
														{task.areaId !== null ? (
															<UiBadge category="area" className="badge badge-neutral">
																{getAreaLabel(task.areaId, lang, area?.name)}
															</UiBadge>
														) : null}
													</div>
													<ItemSubtitle dateText={buildTaskDateText(task)} notes={task.notes} />
												</div>
											</div>
										</div>
									</div>
								);
							}

							const proj = entry.item;
							const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
							const isAbandoned = proj.status === "Dropped";
							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`closed-project-${proj.id}`}
									onClick={() => onOpenProject(proj.id)}
									onKeyDown={(e) => {
										if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
											e.preventDefault();
											onOpenProject(proj.id);
										}
									}}
								>
									<div className="task-row">
										<div className="task-main">
											<AlertColorBar alertLevel={proj.alertLevel} hasDate={projectHasDate(proj)} />
											<div className="task-title-block">
												<div className="task-title-line">
													<span className="task-title">{proj.title}</span>
													<UiBadge
														category="entityType"
														i18nKey="projects.typeProject"
														className="badge badge-info"
													>
														{t.projects.typeProject}
													</UiBadge>
													{isAbandoned ? (
														<span
															className="badge badge-danger"
															data-testid={`closed-abandoned-badge-${proj.id}`}
														>
															{t.projects.abandonedBadge}
														</span>
													) : null}
													{proj.areaId !== null ? (
														<UiBadge category="area" className="badge badge-neutral">
															{getAreaLabel(proj.areaId, lang, area?.name)}
														</UiBadge>
													) : null}
												</div>
												<ItemSubtitle dateText={null} notes={proj.notes} />
											</div>
										</div>
									</div>
								</div>
							);
						}}
					/>
				</div>
			) : null}

			{/* 5. Trash Sub-tab */}
			{subTab === "trash" ? (
				<div className="panel" data-testid="browse-trash-panel">
					{t.projects.trashSubtitle || totalDeletedCount > 0 ? (
						<div className="panel-header">
							<div>
								<UiHint
									id="projects.trashSubtitle"
									i18nKey="projects.trashSubtitle"
									as="p"
									className="muted-text"
								>
									{t.projects.trashSubtitle}
								</UiHint>
							</div>
							{totalDeletedCount > 0 ? (
								<div className="btn-row">
									<UiBadge category="count" className="badge badge-neutral">
										{t.projects.trashTasksCount(deletedTasks.length)}
									</UiBadge>
									{deletedProjects.length > 0 ? (
										<UiBadge category="count" className="badge badge-neutral">
											{t.projects.trashProjectsCount(deletedProjects.length)}
										</UiBadge>
									) : null}
									{deletedRules.length > 0 ? (
										<UiBadge category="count" className="badge badge-neutral">
											{t.projects.trashRulesCount(deletedRules.length)}
										</UiBadge>
									) : null}
								</div>
							) : null}
						</div>
					) : null}

					{trashError !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{trashError}
						</div>
					) : null}

					{totalDeletedCount === 0 ? (
						<p className="empty-state">{t.projects.trashEmpty}</p>
					) : (
						<div className="stack-md">
							{deletedTasks.length > 0 ? (
								<PaginatedList
									items={deletedTasks}
									emptyText={t.projects.trashEmpty}
									getKey={(item) => item.id}
									renderItem={(task) => {
										const proj =
											task.projectId !== null ? allProjectById.get(task.projectId) : undefined;
										const isBusy = busyTrashIds.has(task.id);
										const showSupersede = successorConflictTaskId === task.id;
										return (
											<div className="task-card" data-testid={`trash-task-${task.id}`}>
												<div className="task-row">
													<div className="task-title-block">
														<div className="task-title-line">
															<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
															<span className="task-title">{task.title}</span>
															<UiBadge category="status" className="badge badge-neutral">
																{t.projects.trashPreviousStatus}:{" "}
																{t.taskStatus[task.lifecycle.status]}
															</UiBadge>
															{proj !== undefined && proj.deletedAt === null ? (
																<UiBadge category="project" className="badge badge-neutral">
																	{proj.title}
																</UiBadge>
															) : null}
														</div>
														<div className="task-meta-line">
															{task.deletedAt !== null ? (
																<span>
																	{t.projects.trashDeletedAt}:{" "}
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
															data-i18n-key={import.meta.env.DEV ? "sharedActions.recallToInbox" : undefined}
															disabled={isBusy || onRestoreTask === undefined}
															onClick={() => void handleRecall(task, false)}
														>
															{t.projects.recallToNewTask}
														</button>
														{showSupersede ? (
															<button
																type="button"
																className="btn btn-primary btn-sm"
																data-testid={`recall-supersede-task-${task.id}`}
																data-i18n-key={import.meta.env.DEV ? "projects.recallSupersede" : undefined}
																disabled={isBusy || onRestoreTask === undefined}
																onClick={() => void handleRecall(task, true)}
															>
																{t.projects.recallSupersede}
															</button>
														) : null}
														{onHardDeleteTask !== undefined ? (
															confirmHardDeleteKey === `task-${task.id}` ? (
																<>
																	<button
																		type="button"
																		className="btn btn-danger btn-sm"
																		data-testid={`confirm-hard-delete-task-${task.id}`}
																		disabled={isBusy}
																		onClick={() =>
																			void handleHardDeleteItem(`task-${task.id}`, task.id, () =>
																				onHardDeleteTask(task.id, task.version),
																			)
																		}
																	>
																		{t.projects.confirmHardDeleteBtn}
																	</button>
																	<button
																		type="button"
																		className="btn btn-ghost btn-sm"
																		data-testid={`cancel-hard-delete-task-${task.id}`}
																		disabled={isBusy}
																		onClick={() => setConfirmHardDeleteKey(null)}
																	>
																		{t.common.cancel}
																	</button>
																</>
															) : (
																<button
																	type="button"
																	className="btn btn-danger btn-sm"
																	data-testid={`hard-delete-task-${task.id}`}
																	disabled={isBusy}
																	onClick={() => setConfirmHardDeleteKey(`task-${task.id}`)}
																>
																	{t.projects.hardDeleteBtn}
																</button>
															)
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
									<span className="field-label">{t.projects.trashDeletedProjectsLabel}</span>
									<div className="item-list">
										{deletedProjects.map((proj) => {
											const isBusy = busyTrashIds.has(proj.id);
											return (
												<div
													key={proj.id}
													className="task-card"
													data-testid={`trash-project-${proj.id}`}
												>
													<div className="task-row">
														<div className="task-title-block">
															<div className="task-title-line">
																<AlertColorBar
																	alertLevel={proj.alertLevel}
																	hasDate={projectHasDate(proj)}
																/>
																<span className="task-title">{proj.title}</span>
																<UiBadge
																	category="status"
																	i18nKey={`projectStatus.${proj.status}`}
																	className="badge badge-neutral"
																>
																	{t.projectStatus[proj.status]}
																</UiBadge>
															</div>
															{proj.deletedAt !== null ? (
																<div className="task-meta-line">
																	<span>
																		{t.projects.trashDeletedAt}:{" "}
																		{formatDateTime(proj.deletedAt, DEFAULT_BEIJING_TZ, lang)}
																	</span>
																</div>
															) : null}
														</div>
														<div className="btn-row">
															<button
																type="button"
																className="btn btn-ghost btn-sm"
																data-testid={`restore-project-${proj.id}`}
																data-i18n-key={import.meta.env.DEV ? "sharedActions.restore" : undefined}
																disabled={isBusy || onRestoreProject === undefined}
																onClick={() => void handleRestoreProject(proj)}
															>
																{t.projects.restoreBtn}
															</button>
															{onHardDeleteProject !== undefined ? (
																confirmHardDeleteKey === `project-${proj.id}` ? (
																	<>
																		<button
																			type="button"
																			className="btn btn-danger btn-sm"
																			data-testid={`confirm-hard-delete-project-${proj.id}`}
																			disabled={isBusy}
																			onClick={() =>
																				void handleHardDeleteItem(`project-${proj.id}`, proj.id, () =>
																					onHardDeleteProject(proj.id, proj.version),
																				)
																			}
																		>
																			{t.projects.confirmHardDeleteBtn}
																		</button>
																		<button
																			type="button"
																			className="btn btn-ghost btn-sm"
																			data-testid={`cancel-hard-delete-project-${proj.id}`}
																			disabled={isBusy}
																			onClick={() => setConfirmHardDeleteKey(null)}
																		>
																			{t.common.cancel}
																		</button>
																	</>
																) : (
																	<button
																		type="button"
																		className="btn btn-danger btn-sm"
																		data-testid={`hard-delete-project-${proj.id}`}
																		disabled={isBusy}
																		onClick={() => setConfirmHardDeleteKey(`project-${proj.id}`)}
																	>
																		{t.projects.hardDeleteBtn}
																	</button>
																)
															) : null}
														</div>
													</div>
												</div>
											);
										})}
									</div>
								</div>
							) : null}

							{deletedRules.length > 0 ? (
								<div className="stack-md divider-top">
									<span className="field-label">{t.projects.trashDeletedRulesLabel}</span>
									<div className="item-list">
										{deletedRules.map((rule) => {
											const isBusy = busyTrashIds.has(rule.id);
											return (
												<div key={rule.id} className="task-card" data-testid={`trash-rule-${rule.id}`}>
													<div className="task-row">
														<div className="task-title-block">
															<div className="task-title-line">
																<AlertColorBar alertLevel={rule.alertLevel} hasDate={true} />
																<span className="task-title">{rule.title}</span>
																<UiBadge
																	category="status"
																	i18nKey="recurrenceStatus.inactive"
																	className="badge badge-neutral"
																>
																	{t.recurrenceStatus.inactive}
																</UiBadge>
															</div>
															{rule.deletedAt !== null ? (
																<div className="task-meta-line">
																	<span>
																		{t.projects.trashDeletedAt}:{" "}
																		{formatDateTime(rule.deletedAt, DEFAULT_BEIJING_TZ, lang)}
																	</span>
																</div>
															) : null}
														</div>
														<div className="btn-row">
															<button
																type="button"
																className="btn btn-ghost btn-sm"
																data-testid={`restore-rule-${rule.id}`}
																data-i18n-key={import.meta.env.DEV ? "sharedActions.restore" : undefined}
																disabled={isBusy || onRestoreRecurrence === undefined}
																onClick={() => void handleRestoreRule(rule)}
															>
																{t.projects.restoreBtn}
															</button>
															{onHardDeleteRecurrence !== undefined ? (
																confirmHardDeleteKey === `rule-${rule.id}` ? (
																	<>
																		<button
																			type="button"
																			className="btn btn-danger btn-sm"
																			data-testid={`confirm-hard-delete-rule-${rule.id}`}
																			disabled={isBusy}
																			onClick={() =>
																				void handleHardDeleteItem(`rule-${rule.id}`, rule.id, () =>
																					onHardDeleteRecurrence(rule.id, rule.version),
																				)
																			}
																		>
																			{t.projects.confirmHardDeleteBtn}
																		</button>
																		<button
																			type="button"
																			className="btn btn-ghost btn-sm"
																			data-testid={`cancel-hard-delete-rule-${rule.id}`}
																			disabled={isBusy}
																			onClick={() => setConfirmHardDeleteKey(null)}
																		>
																			{t.common.cancel}
																		</button>
																	</>
																) : (
																	<button
																		type="button"
																		className="btn btn-danger btn-sm"
																		data-testid={`hard-delete-rule-${rule.id}`}
																		disabled={isBusy}
																		onClick={() => setConfirmHardDeleteKey(`rule-${rule.id}`)}
																	>
																		{t.projects.hardDeleteBtn}
																	</button>
																)
															) : null}
														</div>
													</div>
												</div>
											);
										})}
									</div>
								</div>
							) : null}
						</div>
					)}
				</div>
			) : null}
		</section>
	);
}
