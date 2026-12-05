import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type PlainDate,
	type Project,
	type ProjectId,
	type RecurrenceAnchorField,
	type RecurrenceMode,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type RecurrenceUnit,
	type SeriesEndAction,
	type Task,
	type TaskId,
} from "@gtd/domain";
import type {
	CreateProjectPayload,
	CreateRecurrencePayload,
	TransitionTaskPayload,
	UpdateRecurrencePayload,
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

const EMPTY_UPSTREAMS: readonly Task[] = [];

export interface ProjectsDagViewProps {
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly tasks: readonly Task[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onCreateProjectTask: (projectId: ProjectId, title: string) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<void>;
	readonly onUpdateRecurrence: (
		ruleId: RecurrenceRuleId,
		payload: UpdateRecurrencePayload,
	) => Promise<void>;
	readonly onSoftDeleteRecurrence: (
		ruleId: RecurrenceRuleId,
		expectedVersion?: number,
	) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
	readonly onOpenProject: (projectId: ProjectId) => void;
}

export function ProjectsDagView({
	projects,
	areas,
	tasks,
	recurrenceRules,
	clock,
	defaultAlertLevel = "Silent",
	onCreateProject,
	onCreateProjectTask,
	onCreateRecurrence,
	onUpdateRecurrence,
	onSoftDeleteRecurrence,
	onTransitionTask,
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

	// Recurrence Rules management state
	const [recListError, setRecListError] = useState<string | null>(null);
	const [busyRuleId, setBusyRuleId] = useState<RecurrenceRuleId | null>(null);
	const [confirmDeleteRuleId, setConfirmDeleteRuleId] = useState<RecurrenceRuleId | null>(null);

	// Task Explorer filters & drop prompt
	const [taskProjectFilter, setTaskProjectFilter] = useState("__all__");
	const [taskSearch, setTaskSearch] = useState("");
	const [taskError, setTaskError] = useState<string | null>(null);
	const [dropTarget, setDropTarget] = useState<Task | null>(null);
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
	const liveRules = useMemo(
		() => recurrenceRules.filter((r) => r.deletedAt === null && r.conflictOf === null),
		[recurrenceRules],
	);
	const areaById = useMemo(() => new Map(liveAreas.map((a) => [a.id, a])), [liveAreas]);
	const projectById = useMemo(() => new Map(liveProjects.map((p) => [p.id, p])), [liveProjects]);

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
				hardDeadline: dlRes.value,
			});
			setProjTitle("");
			setProjNotes("");
			setProjAreaId(DEFAULT_AREA_ID);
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

	async function handleToggleRuleActive(rule: RecurrenceRule): Promise<void> {
		setRecListError(null);
		setBusyRuleId(rule.id);
		try {
			await onUpdateRecurrence(rule.id, {
				expectedVersion: rule.version,
				active: !rule.active,
			});
		} catch (err) {
			setRecListError(err instanceof Error ? err.message : "Failed to update recurrence rule.");
		} finally {
			setBusyRuleId(null);
		}
	}

	async function handleDeleteRule(rule: RecurrenceRule): Promise<void> {
		setRecListError(null);
		setBusyRuleId(rule.id);
		try {
			await onSoftDeleteRecurrence(rule.id, rule.version);
			setConfirmDeleteRuleId(null);
		} catch (err) {
			setRecListError(err instanceof Error ? err.message : "Failed to delete recurrence rule.");
		} finally {
			setBusyRuleId(null);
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
			dropReason: "cancelled",
			...(dropTarget.recurrenceRuleId !== null ? { seriesAction: dropSeriesAction } : {}),
		});
		setDropTarget(null);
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

			{/* Recurrence Rules Management */}
			<div className="panel" data-testid="recurrence-rules-section">
				<div className="panel-header">
					<h3>{t.projects.recurrenceRulesHeading(liveRules.length)}</h3>
				</div>

				{recListError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{recListError}
					</div>
				) : null}

				<PaginatedList
					items={liveRules}
					emptyText={t.projects.recurrenceRulesEmpty}
					getKey={(r) => r.id}
					renderItem={(rule) => {
						const proj = rule.projectId !== null ? projectById.get(rule.projectId) : undefined;
						const effectiveAreaId = rule.projectId !== null ? (proj?.areaId ?? null) : rule.areaId;
						const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId) : undefined;
						const busy = busyRuleId === rule.id;
						const confirmingDelete = confirmDeleteRuleId === rule.id;

						return (
							<div className="task-card" data-testid={`recurrence-rule-${rule.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{rule.title}</span>
											<span
												className={`badge ${rule.active ? "badge-avail-ready" : "badge-neutral"}`}
												data-testid={`rule-status-${rule.id}`}
											>
												{rule.active ? t.recurrenceStatus.active : t.recurrenceStatus.inactive}
											</span>
											<span className="badge badge-info">{t.recurrenceMode[rule.mode]}</span>
											<span className="badge badge-neutral mono">
												{t.projects.occurrenceCount(rule.lastOccurrenceIndex)}
											</span>
											{proj !== undefined ? <span className="badge badge-neutral">{proj.title}</span> : null}
											{effectiveAreaId !== null ? (
												<span className="badge badge-neutral">
													{getAreaLabel(effectiveAreaId, lang, area?.name)}
												</span>
											) : null}
										</div>
										<div className="task-meta-line">
											<span>
												{t.projects.everyInterval(rule.every, t.recurrenceUnit[rule.unit])}
											</span>
											<span>
												{t.recurrenceAnchorField[rule.anchorField]}:{" "}
												{formatLocalDate(rule.anchorDate, lang)}
											</span>
											<span className={`badge badge-alert-${rule.alertLevel.toLowerCase()}`}>
												{formatAlertLevelLabel(rule.alertLevel, lang)}
											</span>
										</div>
									</div>

									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`toggle-rule-${rule.id}`}
											disabled={busy}
											onClick={() => void handleToggleRuleActive(rule)}
										>
											{rule.active ? t.projects.setRuleInactive : t.projects.setRuleActive}
										</button>
										{!confirmingDelete ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm text-danger"
												data-testid={`delete-rule-${rule.id}`}
												disabled={busy}
												onClick={() => {
													setRecListError(null);
													setConfirmDeleteRuleId(rule.id);
												}}
											>
												{t.projects.deleteRule}
											</button>
										) : (
											<>
												<span className="muted-text text-danger">
													{t.projects.confirmDeleteRulePrompt}
												</span>
												<button
													type="button"
													className="btn btn-ghost btn-sm text-danger"
													data-testid={`confirm-delete-rule-${rule.id}`}
													disabled={busy}
													onClick={() => void handleDeleteRule(rule)}
												>
													{t.projects.confirmDeleteRule}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													disabled={busy}
													onClick={() => setConfirmDeleteRuleId(null)}
												>
													{t.common.cancel}
												</button>
											</>
										)}
									</div>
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
						const availability = computeAvailability(task, proj, EMPTY_UPSTREAMS, clock.localDate);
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
										{!parentClosed && task.lifecycle.status === "Waiting" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() =>
													void handleTaskTransition(task, {
														targetStatus: "Active",
														expectedVersion: task.version,
													})
												}
											>
												{t.projects.setTaskActive}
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
													if (task.recurrenceRuleId !== null) {
														setDropSeriesAction("advance_next");
														setDropTarget(task);
													} else {
														void handleTaskTransition(task, {
															targetStatus: "Dropped",
															expectedVersion: task.version,
															dropReason: "cancelled",
														});
													}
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
