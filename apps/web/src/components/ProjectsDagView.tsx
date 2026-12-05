import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type DropReason,
	type PlainDate,
	type Project,
	type ProjectId,
	type RecurrenceAnchorField,
	type RecurrenceMode,
	type RecurrenceUnit,
	type SeriesEndAction,
	type Task,
	type TaskDependency,
	type TaskId,
} from "@gtd/domain";
import type {
	CreateProjectPayload,
	CreateRecurrencePayload,
	TransitionTaskPayload,
} from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ, getAreaLabel } from "../areas.js";
import {
	formatAlertLevelLabel,
	formatDeadline,
	formatLocalDate,
	useI18n,
} from "../i18n.js";
import {
	createEmptyDeadlineDraft,
	parseDeadlineDraft,
	type DeadlineDraft,
} from "../validation.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DatePicker } from "./DatePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";
import { PriorityStarButton } from "./PriorityStarButton.js";

export interface ProjectsDagViewProps {
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly tasks: readonly Task[];
	readonly dependencies: readonly TaskDependency[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onCreateProjectTask: (projectId: ProjectId, title: string) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
	readonly onRemoveDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenProject: (projectId: ProjectId) => void;
}

export function ProjectsDagView({
	projects,
	areas,
	tasks,
	dependencies,
	clock,
	defaultAlertLevel = "Silent",
	onCreateProject,
	onCreateProjectTask,
	onCreateRecurrence,
	onTransitionTask,
	onAddDependency,
	onRemoveDependency,
	onTogglePriority,
	onOpenTask,
	onOpenProject,
}: ProjectsDagViewProps) {
	const { lang, t } = useI18n();

	// Create Project form
	const [projTitle, setProjTitle] = useState("");
	const [projNotes, setProjNotes] = useState("");
	const [projAreaId, setProjAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [projStatus, setProjStatus] = useState<"Active" | "OnHold">("Active");
	const [projInternalTarget, setProjInternalTarget] = useState<PlainDate | "">("");
	const [projDeadline, setProjDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ),
	);
	const [projError, setProjError] = useState<string | null>(null);
	const [projSubmitting, setProjSubmitting] = useState(false);

	// Selected project in Master-Detail workspace + inline task creation
	const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
	const [newTaskTitle, setNewTaskTitle] = useState("");
	const [newTaskError, setNewTaskError] = useState<string | null>(null);
	const [newTaskSubmitting, setNewTaskSubmitting] = useState(false);

	// Recurrence Series form
	const [recTitle, setRecTitle] = useState("");
	const [recMode, setRecMode] = useState<RecurrenceMode>("StrictCalendar");
	const [recAnchorField, setRecAnchorField] = useState<RecurrenceAnchorField>("scheduled");
	const [recAnchorDate, setRecAnchorDate] = useState<PlainDate | "">(clock.localDate);
	const [recEvery, setRecEvery] = useState("1");
	const [recUnit, setRecUnit] = useState<RecurrenceUnit>("week");
	const [recProjectId, setRecProjectId] = useState("");
	const [recAreaId, setRecAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [recAlertLevel, setRecAlertLevel] = useState<AlertLevel>(defaultAlertLevel);
	const [recError, setRecError] = useState<string | null>(null);
	const [recSubmitting, setRecSubmitting] = useState(false);

	// Dependency DAG builder
	const [upstreamId, setUpstreamId] = useState("");
	const [downstreamId, setDownstreamId] = useState("");
	const [dagError, setDagError] = useState<string | null>(null);
	const [dagSubmitting, setDagSubmitting] = useState(false);

	// Task Explorer filters & drop prompt
	const [taskProjectFilter, setTaskProjectFilter] = useState("__all__");
	const [taskSearch, setTaskSearch] = useState("");
	const [taskError, setTaskError] = useState<string | null>(null);
	const [dropTarget, setDropTarget] = useState<Task | null>(null);
	const [dropReason, setDropReason] = useState<DropReason>("cancelled");
	const [dropSeriesAction, setDropSeriesAction] = useState<SeriesEndAction>("advance_next");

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
	const areaById = useMemo(() => new Map(liveAreas.map((a) => [a.id, a])), [liveAreas]);
	const projectById = useMemo(() => new Map(liveProjects.map((p) => [p.id, p])), [liveProjects]);
	const taskById = useMemo(() => new Map(liveTasks.map((tItem) => [tItem.id, tItem])), [liveTasks]);

	const selectedProject = useMemo(() => {
		if (selectedProjectId !== null) {
			const match = projectById.get(selectedProjectId);
			if (match !== undefined) return match;
		}
		return liveProjects[0] ?? null;
	}, [selectedProjectId, projectById, liveProjects]);

	const selectedProjectTasks = useMemo(() => {
		if (selectedProject === null) return [] as readonly Task[];
		return liveTasks.filter((tItem) => tItem.projectId === selectedProject.id);
	}, [selectedProject, liveTasks]);

	const isSelectedProjectClosed =
		selectedProject !== null &&
		(selectedProject.status === "Completed" || selectedProject.status === "Dropped");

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

	const openProjectTasksForDag = useMemo(
		() =>
			liveTasks.filter((tItem) => {
				if (tItem.projectId === null) return true;
				const p = projectById.get(tItem.projectId);
				return p === undefined || (p.status !== "Completed" && p.status !== "Dropped");
			}),
		[liveTasks, projectById],
	);

	const filteredTasks = useMemo(() => {
		const needle = taskSearch.trim().toLowerCase();
		return liveTasks.filter((tItem) => {
			if (taskProjectFilter === "__standalone__" && tItem.projectId !== null) return false;
			if (
				taskProjectFilter !== "__all__" &&
				taskProjectFilter !== "__standalone__" &&
				tItem.projectId !== taskProjectFilter
			) {
				return false;
			}
			if (needle && !tItem.title.toLowerCase().includes(needle)) return false;
			return true;
		});
	}, [liveTasks, taskProjectFilter, taskSearch]);

	async function handleCreateProject(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (projTitle.trim().length === 0) {
			setProjError(t.projects.projectTitleError);
			return;
		}
		const dlRes = parseDeadlineDraft(projDeadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setProjError(dlRes.error);
			return;
		}

		setProjError(null);
		setProjSubmitting(true);
		try {
			await onCreateProject({
				title: projTitle.trim(),
				...(projNotes.trim().length > 0 ? { notes: projNotes.trim() } : {}),
				status: projStatus,
				areaId: projAreaId,
				internalTargetDate: projInternalTarget === "" ? null : projInternalTarget,
				hardDeadline: dlRes.value,
			});
			setProjTitle("");
			setProjNotes("");
			setProjAreaId(DEFAULT_AREA_ID);
			setProjInternalTarget("");
			setProjDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
		} catch (err) {
			setProjError(err instanceof Error ? err.message : "Failed to create project.");
		} finally {
			setProjSubmitting(false);
		}
	}

	async function handleCreateProjectTask(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (selectedProject === null || isSelectedProjectClosed) return;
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

	async function handleCreateRecurrence(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (recTitle.trim().length === 0) {
			setRecError(t.projects.seriesTitleError);
			return;
		}
		if (recAnchorDate === "") {
			setRecError(t.projects.anchorDateError);
			return;
		}
		if (!/^\d+$/.test(recEvery.trim()) || Number(recEvery.trim()) < 1) {
			setRecError(t.projects.everyError);
			return;
		}

		setRecError(null);
		setRecSubmitting(true);
		try {
			await onCreateRecurrence({
				title: recTitle.trim(),
				mode: recMode,
				anchorField: recAnchorField,
				anchorDate: recAnchorDate,
				every: Number(recEvery.trim()),
				unit: recUnit,
				projectId: recProjectId ? (recProjectId as ProjectId) : null,
				areaId: recProjectId ? null : recAreaId,
				alertLevel: recAlertLevel,
			});
			setRecTitle("");
			setRecAreaId(DEFAULT_AREA_ID);
		} catch (err) {
			setRecError(err instanceof Error ? err.message : "Failed to create recurrence series.");
		} finally {
			setRecSubmitting(false);
		}
	}

	async function handleAddDependency(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (!upstreamId || !downstreamId) {
			setDagError(t.projects.selectBothError);
			return;
		}
		setDagError(null);
		setDagSubmitting(true);
		try {
			await onAddDependency(upstreamId as TaskId, downstreamId as TaskId);
			setUpstreamId("");
			setDownstreamId("");
		} catch (err) {
			setDagError(err instanceof Error ? err.message : "Failed to add dependency.");
		} finally {
			setDagSubmitting(false);
		}
	}

	async function handleTaskTransition(task: Task, payload: TransitionTaskPayload): Promise<void> {
		setTaskError(null);
		try {
			await onTransitionTask(task.id, payload);
		} catch (err) {
			setTaskError(err instanceof Error ? err.message : "Task transition failed.");
		}
	}

	async function handleConfirmDrop(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (dropTarget === null) return;
		await handleTaskTransition(dropTarget, {
			targetStatus: "Dropped",
			expectedVersion: dropTarget.version,
			dropReason,
			...(dropTarget.recurrenceRuleId !== null ? { seriesAction: dropSeriesAction } : {}),
		});
		setDropTarget(null);
	}

	function isTaskProjectClosed(task: Task): boolean {
		if (task.projectId === null) return false;
		const p = projectById.get(task.projectId);
		return p !== undefined && (p.status === "Completed" || p.status === "Dropped");
	}

	return (
		<section className="stack-lg" data-testid="projects-view">
			<div className="two-col-grid">
				{/* Create Project */}
				<div className="panel">
					<h3>{t.projects.createProjectHeading}</h3>
					<form onSubmit={(e) => void handleCreateProject(e)} className="stack-md" data-testid="create-project-form">
						<div>
							<label htmlFor="proj-title" className="field-label">
								{t.projects.projectTitle}
							</label>
							<input
								id="proj-title"
								type="text"
								value={projTitle}
								onChange={(e) => setProjTitle(e.target.value)}
							/>
						</div>

						<div>
							<label htmlFor="proj-notes" className="field-label">
								{t.projects.projectNotes}
							</label>
							<textarea
								id="proj-notes"
								rows={2}
								placeholder={t.projects.projectNotesPlaceholder}
								value={projNotes}
								onChange={(e) => setProjNotes(e.target.value)}
							/>
						</div>

						<div>
							<span className="field-label">{t.projects.area}</span>
							<AreaRadioGroup
								name="proj-create-area"
								value={projAreaId}
								ariaLabel={t.projects.area}
								testIdPrefix="proj-create-area"
								onChange={(next) => {
									if (next !== "") setProjAreaId(next);
								}}
							/>
						</div>

						<div className="detail-grid">
							<div>
								<label htmlFor="proj-status" className="field-label">
									{t.projects.initialStatus}
								</label>
								<select
									id="proj-status"
									value={projStatus}
									onChange={(e) => setProjStatus(e.target.value as "Active" | "OnHold")}
								>
									<option value="Active">{t.projectStatus.Active}</option>
									<option value="OnHold">{t.projectStatus.OnHold}</option>
								</select>
							</div>
							<div>
								<label htmlFor="proj-target" className="field-label">
									{t.projects.internalTargetDate}
								</label>
								<DatePicker
									id="proj-target"
									value={projInternalTarget}
									referenceDate={clock.localDate}
									ariaLabel={t.projects.internalTargetDate}
									onChange={setProjInternalTarget}
								/>
							</div>
						</div>

						<DeadlineEditor
							idPrefix="proj-dl"
							value={projDeadline}
							referenceDate={clock.localDate}
							onChange={setProjDeadline}
						/>

						{projError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{projError}
							</div>
						) : null}

						<button type="submit" className="btn btn-primary" disabled={projSubmitting}>
							{projSubmitting ? t.projects.creating : t.projects.createProjectBtn}
						</button>
					</form>
				</div>

				{/* Create Recurrence Series */}
				<div className="panel">
					<h3>{t.projects.createRecurrenceHeading}</h3>
					<form onSubmit={(e) => void handleCreateRecurrence(e)} className="stack-md" data-testid="create-recurrence-form">
						<div>
							<label htmlFor="rec-title" className="field-label">
								{t.projects.seriesTitle}
							</label>
							<input
								id="rec-title"
								type="text"
								value={recTitle}
								onChange={(e) => setRecTitle(e.target.value)}
							/>
						</div>

						<div className="detail-grid">
							<div>
								<label htmlFor="rec-mode" className="field-label">
									{t.projects.mode}
								</label>
								<select
									id="rec-mode"
									value={recMode}
									onChange={(e) => setRecMode(e.target.value as RecurrenceMode)}
								>
									<option value="StrictCalendar">{t.recurrenceMode.StrictCalendar}</option>
									<option value="CatchUpCalendar">{t.recurrenceMode.CatchUpCalendar}</option>
									<option value="FromCompletion">{t.recurrenceMode.FromCompletion}</option>
								</select>
							</div>
							<div>
								<label htmlFor="rec-anchor-field" className="field-label">
									{t.projects.anchorField}
								</label>
								<select
									id="rec-anchor-field"
									value={recAnchorField}
									onChange={(e) => setRecAnchorField(e.target.value as RecurrenceAnchorField)}
								>
									<option value="scheduled">{t.recurrenceAnchorField.scheduled}</option>
									<option value="hardDeadline">{t.recurrenceAnchorField.hardDeadline}</option>
								</select>
							</div>
							<div>
								<label htmlFor="rec-anchor-date" className="field-label">
									{t.projects.anchorDate}
								</label>
								<DatePicker
									id="rec-anchor-date"
									value={recAnchorDate}
									referenceDate={clock.localDate}
									ariaLabel={t.projects.anchorDate}
									clearable={false}
									onChange={setRecAnchorDate}
								/>
							</div>
							<div>
								<label htmlFor="rec-every" className="field-label">
									{t.projects.everyUnit}
								</label>
								<div className="btn-row">
									<input
										id="rec-every"
										type="number"
										min={1}
										value={recEvery}
										onChange={(e) => setRecEvery(e.target.value)}
									/>
									<select
										aria-label={t.projects.unitAria}
										value={recUnit}
										onChange={(e) => setRecUnit(e.target.value as RecurrenceUnit)}
									>
										<option value="day">{t.recurrenceUnit.day}</option>
										<option value="week">{t.recurrenceUnit.week}</option>
										<option value="month">{t.recurrenceUnit.month}</option>
										<option value="year">{t.recurrenceUnit.year}</option>
									</select>
								</div>
							</div>
							<div>
								<label htmlFor="rec-project" className="field-label">
									{t.projects.project}
								</label>
								<select
									id="rec-project"
									value={recProjectId}
									onChange={(e) => {
										setRecProjectId(e.target.value);
										if (e.target.value) setRecAreaId(DEFAULT_AREA_ID);
									}}
								>
									<option value="">{t.common.none}</option>
									{liveProjects
										.filter((p) => p.status === "Active" || p.status === "OnHold")
										.map((p) => (
											<option key={p.id} value={p.id}>
												{p.title}
											</option>
										))}
								</select>
							</div>
							<div>
								<label htmlFor="rec-alert" className="field-label">
									{t.projects.alertLevel}
								</label>
								<select
									id="rec-alert"
									value={recAlertLevel}
									onChange={(e) => setRecAlertLevel(e.target.value as AlertLevel)}
								>
									<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
									<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
									<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
								</select>
							</div>
							<div className="span-2">
								<span className="field-label">{t.projects.area}</span>
								<AreaRadioGroup
									name="rec-create-area"
									value={
										recProjectId
											? (projectById.get(recProjectId as ProjectId)?.areaId ?? DEFAULT_AREA_ID)
											: recAreaId
									}
									disabled={recProjectId !== ""}
									ariaLabel={t.projects.area}
									testIdPrefix="rec-create-area"
									onChange={(next) => {
										if (next !== "") setRecAreaId(next);
									}}
								/>
							</div>
						</div>

						{recError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{recError}
							</div>
						) : null}

						<button type="submit" className="btn btn-primary" disabled={recSubmitting}>
							{recSubmitting ? t.projects.creating : t.projects.createRecurrenceBtn}
						</button>
					</form>
				</div>
			</div>

			{/* Projects Master-Detail Workspace */}
			<div className="project-master-detail">
				{/* Left: Clickable Projects List */}
				<div className="panel" data-testid="projects-list-panel">
					<div className="panel-header">
						<h3>{t.projects.projectsHeading(liveProjects.length)}</h3>
					</div>

					<PaginatedList
						items={liveProjects}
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
										setNewTaskError(null);
									}}
									onKeyDown={(e) => {
										if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
											e.preventDefault();
											setSelectedProjectId(proj.id);
											setNewTaskError(null);
										}
									}}
								>
									<div className="task-title-line">
										<span className="task-title">{proj.title}</span>
										<span className={`badge badge-proj-${proj.status.toLowerCase()}`}>
											{t.projectStatus[proj.status]}
										</span>
										{proj.areaId !== null ? (
											<span className="badge badge-neutral">
												{getAreaLabel(proj.areaId, lang, area?.name)}
											</span>
										) : null}
									</div>
									<div className="task-meta-line">
										<span className="mono">
											{t.common.versionPrefix}
											{proj.version}
										</span>
										{proj.internalTargetDate !== null ? (
											<span>
												{t.projects.targetLabel}: {formatLocalDate(proj.internalTargetDate, lang)}
											</span>
										) : null}
										{proj.hardDeadline !== null ? (
											<span>
												{t.projects.deadlineLabel}: {formatDeadline(proj.hardDeadline, clock, lang)}
											</span>
										) : null}
									</div>
								</div>
							);
						}}
					/>
				</div>

				{/* Right: Selected Project Detail + All Tasks + New Project Task */}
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
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{selectedProject.title}</span>
											<span className={`badge badge-proj-${selectedProject.status.toLowerCase()}`}>
												{t.projectStatus[selectedProject.status]}
											</span>
											{selectedProject.areaId !== null ? (
												<span className="badge badge-neutral">
													{getAreaLabel(
														selectedProject.areaId,
														lang,
														areaById.get(selectedProject.areaId)?.name,
													)}
												</span>
											) : null}
										</div>
										{selectedProject.notes ? (
											<p className="muted-text">{selectedProject.notes}</p>
										) : null}
										<div className="task-meta-line">
											{selectedProject.internalTargetDate !== null ? (
												<span>
													{t.projects.targetLabel}:{" "}
													{formatLocalDate(selectedProject.internalTargetDate, lang)}
												</span>
											) : null}
											{selectedProject.hardDeadline !== null ? (
												<span>
													{t.projects.deadlineLabel}:{" "}
													{formatDeadline(selectedProject.hardDeadline, clock, lang)}
												</span>
											) : null}
											<span className="muted-text">{t.projects.clickToEditProject}</span>
										</div>
									</div>
								</div>
							</div>

							{isSelectedProjectClosed ? (
								<div className="readonly-banner" role="status" data-testid="project-closed-notice">
									{t.projects.projectClosedNewTaskHint}
								</div>
							) : null}

							<form
								onSubmit={(e) => void handleCreateProjectTask(e)}
								className="btn-row"
								data-testid="project-new-task-form"
							>
								<input
									type="text"
									data-testid="project-new-task-input"
									placeholder={t.projects.newTaskPlaceholder}
									disabled={isSelectedProjectClosed || newTaskSubmitting}
									value={newTaskTitle}
									onChange={(e) => setNewTaskTitle(e.target.value)}
									style={{ flex: 1 }}
								/>
								<button
									type="submit"
									className="btn btn-primary btn-sm"
									data-testid="project-new-task-submit"
									disabled={isSelectedProjectClosed || newTaskSubmitting}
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
										const upstreams = upstreamsByTaskId.get(task.id) ?? [];
										const availability = computeAvailability(
											task,
											selectedProject,
											upstreams,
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
													<div className="task-title-block">
														<div className="task-title-line">
															<span className="task-title">{task.title}</span>
															<span className="badge badge-neutral">
																{t.taskStatus[task.lifecycle.status]}
															</span>
															{availability !== null ? (
																<span className={`badge badge-avail-${availability.toLowerCase()}`}>
																	{t.availability[availability]}
																</span>
															) : null}
															{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
																<span className="badge badge-info mono">
																	{t.projects.occBadge(task.occurrenceIndex)}
																</span>
															) : null}
														</div>
														<div className="task-meta-line">
															{task.scheduled !== null ? (
																<span>
																	{t.projects.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
																</span>
															) : null}
															{task.hardDeadline !== null ? (
																<span>
																	{t.projects.deadlineLabel}:{" "}
																	{formatDeadline(task.hardDeadline, clock, lang)}
																</span>
															) : null}
														</div>
													</div>
													<div className="btn-row" onClick={(e) => e.stopPropagation()}>
														<PriorityStarButton
															task={task}
															onTogglePriority={onTogglePriority}
															disabled={isSelectedProjectClosed}
														/>
													</div>
												</div>
											</div>
										);
									}}
								/>
							</div>
						</>
					)}
				</div>
			</div>

			{/* Task Dependency DAG Builder */}
			<div className="panel" data-testid="dag-section">
				<div className="panel-header">
					<div>
						<h3>{t.projects.dagHeading(dependencies.length)}</h3>
						<p className="muted-text">{t.projects.dagSubtitle}</p>
					</div>
				</div>

				<form onSubmit={(e) => void handleAddDependency(e)} className="batch-fields" data-testid="add-dependency-form">
					<div>
						<label htmlFor="dag-upstream" className="field-label">
							{t.projects.upstreamLabel}
						</label>
						<select
							id="dag-upstream"
							value={upstreamId}
							onChange={(e) => setUpstreamId(e.target.value)}
						>
							<option value="">{t.projects.selectUpstream}</option>
							{openProjectTasksForDag.slice(0, 200).map((tItem) => (
								<option key={tItem.id} value={tItem.id}>
									{tItem.title} ({t.taskStatus[tItem.lifecycle.status]})
								</option>
							))}
						</select>
					</div>
					<div>
						<label htmlFor="dag-downstream" className="field-label">
							{t.projects.downstreamLabel}
						</label>
						<select
							id="dag-downstream"
							value={downstreamId}
							onChange={(e) => setDownstreamId(e.target.value)}
						>
							<option value="">{t.projects.selectDownstream}</option>
							{openProjectTasksForDag.slice(0, 200).map((tItem) => (
								<option key={tItem.id} value={tItem.id}>
									{tItem.title} ({t.taskStatus[tItem.lifecycle.status]})
								</option>
							))}
						</select>
					</div>
					<div className="align-end">
						<button type="submit" className="btn btn-primary" disabled={dagSubmitting}>
							{dagSubmitting ? t.projects.adding : t.projects.addDependency}
						</button>
					</div>
				</form>

				{dagError !== null ? (
					<div className="alert-inline alert-danger" role="alert" data-testid="dag-error">
						{dagError}
					</div>
				) : null}

				<PaginatedList
					items={dependencies}
					emptyText={t.projects.dagEmpty}
					getKey={(d) => `${d.upstreamTaskId}->${d.downstreamTaskId}`}
					renderItem={(dep) => {
						const up = taskById.get(dep.upstreamTaskId);
						const down = taskById.get(dep.downstreamTaskId);
						const edgeClosed =
							(up !== undefined && isTaskProjectClosed(up)) ||
							(down !== undefined && isTaskProjectClosed(down));
						return (
							<div className="task-card">
								<div className="task-row">
									<div className="mono">
										<span>{up?.title ?? dep.upstreamTaskId}</span>{" "}
										<span className="badge badge-neutral">
											{up ? t.taskStatus[up.lifecycle.status] : "?"}
										</span>{" "}
										→{" "}
										<span>{down?.title ?? dep.downstreamTaskId}</span>{" "}
										<span className="badge badge-neutral">
											{down ? t.taskStatus[down.lifecycle.status] : "?"}
										</span>
									</div>
									<button
										type="button"
										className="btn btn-ghost btn-sm text-danger"
										disabled={edgeClosed}
										onClick={() =>
											void onRemoveDependency(dep.upstreamTaskId, dep.downstreamTaskId).catch((err) =>
												setDagError(err instanceof Error ? err.message : "Failed to remove edge."),
											)
										}
									>
										{t.projects.remove}
									</button>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Task Availability Explorer */}
			<div className="panel" data-testid="tasks-explorer-section">
				<div className="panel-header">
					<div>
						<h3>{t.projects.explorerHeading(filteredTasks.length)}</h3>
					</div>
					<div className="btn-row">
						<select
							aria-label={t.projects.filterProjectAria}
							value={taskProjectFilter}
							onChange={(e) => setTaskProjectFilter(e.target.value)}
						>
							<option value="__all__">{t.projects.allProjects}</option>
							<option value="__standalone__">{t.projects.standaloneTasks}</option>
							{liveProjects.map((p) => (
								<option key={p.id} value={p.id}>
									{p.title}
								</option>
							))}
						</select>
						<input
							type="search"
							aria-label={t.projects.filterTasksAria}
							placeholder={t.projects.filterTasksPlaceholder}
							value={taskSearch}
							onChange={(e) => setTaskSearch(e.target.value)}
							className="search-input"
						/>
					</div>
				</div>

				{taskError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{taskError}
					</div>
				) : null}

				{dropTarget !== null ? (
					<form onSubmit={(e) => void handleConfirmDrop(e)} className="batch-box">
						<strong>{t.projects.dropHeading(dropTarget.title)}</strong>
						<div className="batch-fields">
							<div>
								<label htmlFor="explorer-drop-reason" className="field-label">
									{t.projects.dropReason}
								</label>
								<select
									id="explorer-drop-reason"
									value={dropReason}
									onChange={(e) => setDropReason(e.target.value as DropReason)}
								>
									<option value="cancelled">{t.dropReason.cancelled}</option>
									<option value="handed_off">{t.dropReason.handed_off}</option>
									<option value="superseded">{t.dropReason.superseded}</option>
								</select>
							</div>
							{dropTarget.recurrenceRuleId !== null ? (
								<div>
									<label htmlFor="explorer-series-action" className="field-label">
										{t.projects.seriesAction}
									</label>
									<select
										id="explorer-series-action"
										value={dropSeriesAction}
										onChange={(e) => setDropSeriesAction(e.target.value as SeriesEndAction)}
									>
										<option value="advance_next">{t.seriesAction.advance_next}</option>
										<option value="end_series">{t.seriesAction.end_series}</option>
									</select>
								</div>
							) : null}
						</div>
						<div className="btn-row">
							<button type="submit" className="btn btn-primary btn-sm">
								{t.projects.confirmDrop}
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setDropTarget(null)}
							>
								{t.common.cancel}
							</button>
						</div>
					</form>
				) : null}

				<PaginatedList
					items={filteredTasks}
					emptyText={t.projects.explorerEmpty}
					getKey={(tItem) => tItem.id}
					renderItem={(task) => {
						const proj = task.projectId !== null ? (projectById.get(task.projectId) ?? null) : null;
						const parentClosed =
							proj !== null && (proj.status === "Completed" || proj.status === "Dropped");
						const upstreams = upstreamsByTaskId.get(task.id) ?? [];
						const availability = computeAvailability(task, proj, upstreams, clock.localDate);
						const isTerminal =
							task.lifecycle.status === "Done" ||
							task.lifecycle.status === "Skipped" ||
							task.lifecycle.status === "Dropped";

						return (
							<div
								className="task-card task-card-clickable"
								role="button"
								tabIndex={0}
								data-testid={`explorer-task-${task.id}`}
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
											<span className="badge badge-neutral">{t.taskStatus[task.lifecycle.status]}</span>
											{availability !== null ? (
												<span className={`badge badge-avail-${availability.toLowerCase()}`}>
													{t.availability[availability]}
												</span>
											) : null}
											{task.recurrenceRuleId !== null && task.occurrenceIndex !== null ? (
												<span className="badge badge-info mono">
													{t.projects.occBadge(task.occurrenceIndex)}
												</span>
											) : null}
											{proj !== null ? <span className="badge badge-neutral">{proj.title}</span> : null}
										</div>
										<div className="task-meta-line">
											<span className="mono">
												{t.common.idPrefix} {task.id}
											</span>
											<span className="mono">
												{t.common.versionPrefix}
												{task.version}
											</span>
											{task.scheduled !== null ? (
												<span>
													{t.projects.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row" onClick={(e) => e.stopPropagation()}>
										{availability === "Ready" && !parentClosed ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() =>
													void handleTaskTransition(task, {
														targetStatus: "InProgress",
														expectedVersion: task.version,
													})
												}
											>
												{t.projects.start}
											</button>
										) : null}
										{!parentClosed &&
										(task.lifecycle.status === "Active" ||
											task.lifecycle.status === "InProgress" ||
											task.lifecycle.status === "Waiting") ? (
											<button
												type="button"
												className="btn btn-primary btn-sm"
												onClick={() =>
													void handleTaskTransition(task, {
														targetStatus: "Done",
														expectedVersion: task.version,
													})
												}
											>
												{t.projects.done}
											</button>
										) : null}
										{!parentClosed &&
										task.recurrenceRuleId !== null &&
										(task.lifecycle.status === "Active" ||
											task.lifecycle.status === "InProgress" ||
											task.lifecycle.status === "Waiting") ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() =>
													void handleTaskTransition(task, {
														targetStatus: "Skipped",
														expectedVersion: task.version,
													})
												}
											>
												{t.projects.skip}
											</button>
										) : null}
										{isTerminal ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												disabled={parentClosed}
												onClick={() =>
													void handleTaskTransition(task, {
														targetStatus: "Active",
														expectedVersion: task.version,
														supersedeOpenSuccessor: task.recurrenceRuleId !== null,
													})
												}
											>
												{t.projects.reopen}
											</button>
										) : !parentClosed && task.lifecycle.status !== "Inbox" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm text-danger"
												onClick={() => {
													setDropReason("cancelled");
													setDropSeriesAction("advance_next");
													setDropTarget(task);
												}}
											>
												{t.projects.dropBtn}
											</button>
										) : null}
										<PriorityStarButton
											task={task}
											onTogglePriority={onTogglePriority}
											disabled={parentClosed}
											testId={`explorer-priority-star-${task.id}`}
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
