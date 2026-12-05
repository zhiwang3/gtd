import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	isOpenLifecycleStatus,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type DropReason,
	type PlainDate,
	type Priority,
	type Project,
	type ProjectChildDisposition,
	type ProjectId,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type RecurrenceAnchorField,
	type RecurrenceMode,
	type RecurrenceRule,
	type RecurrenceUnit,
	type SeriesEndAction,
	type Task,
	type TaskDependency,
	type TaskId,
} from "@gtd/domain";
import type {
	CreateProjectPayload,
	CreateRecurrencePayload,
	TransitionProjectPayload,
	TransitionTaskPayload,
	UpdateProjectPayload,
} from "../api.js";
import {
	formatAlertLevelLabel,
	formatDeadline,
	formatLocalDate,
	formatPriorityLabel,
	useI18n,
} from "../i18n.js";
import {
	createEmptyDeadlineDraft,
	deadlineToDraft,
	parseDeadlineDraft,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DatePicker } from "./DatePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";

export interface ProjectsDagViewProps {
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly tasks: readonly Task[];
	readonly dependencies: readonly TaskDependency[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onUpdateProject: (
		projectId: ProjectId,
		payload: UpdateProjectPayload,
	) => Promise<void>;
	readonly onTransitionProject: (
		projectId: ProjectId,
		payload: TransitionProjectPayload,
	) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
	readonly onRemoveDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

interface PendingProjectClosure {
	readonly project: Project;
	readonly targetStatus: "Completed" | "Dropped";
	readonly hasOpenChildren: boolean;
	readonly hasActiveRules: boolean;
}

interface ProjectEditDraft {
	readonly projectId: ProjectId;
	readonly version: number;
	readonly title: string;
	readonly notes: string;
	readonly areaId: string;
	readonly internalTargetDate: PlainDate | "";
	readonly deadline: DeadlineDraft;
}

export function ProjectsDagView({
	projects,
	areas,
	tasks,
	dependencies,
	recurrenceRules,
	clock,
	defaultAlertLevel = "Silent",
	onCreateProject,
	onUpdateProject,
	onTransitionProject,
	onCreateRecurrence,
	onTransitionTask,
	onAddDependency,
	onRemoveDependency,
	onOpenTask,
}: ProjectsDagViewProps) {
	const { lang, t } = useI18n();

	// Create Project form
	const [projTitle, setProjTitle] = useState("");
	const [projNotes, setProjNotes] = useState("");
	const [projAreaId, setProjAreaId] = useState("");
	const [projStatus, setProjStatus] = useState<"Active" | "OnHold">("Active");
	const [projInternalTarget, setProjInternalTarget] = useState<PlainDate | "">("");
	const [projDeadline, setProjDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(clock.tz),
	);
	const [projError, setProjError] = useState<string | null>(null);
	const [projSubmitting, setProjSubmitting] = useState(false);

	// Edit Project inline state
	const [editingProject, setEditingProject] = useState<ProjectEditDraft | null>(null);
	const [editProjError, setEditProjError] = useState<string | null>(null);
	const [editProjSaving, setEditProjSaving] = useState(false);

	// Project closure prompt
	const [closurePrompt, setClosurePrompt] = useState<PendingProjectClosure | null>(null);
	const [childDisp, setChildDisp] = useState<ProjectChildDisposition>("complete_remaining");
	const [recDisp, setRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");
	const [projActionError, setProjActionError] = useState<string | null>(null);

	// Recurrence Series form
	const [recTitle, setRecTitle] = useState("");
	const [recMode, setRecMode] = useState<RecurrenceMode>("StrictCalendar");
	const [recAnchorField, setRecAnchorField] = useState<RecurrenceAnchorField>("scheduled");
	const [recAnchorDate, setRecAnchorDate] = useState<PlainDate | "">(clock.localDate);
	const [recEvery, setRecEvery] = useState("1");
	const [recUnit, setRecUnit] = useState<RecurrenceUnit>("week");
	const [recProjectId, setRecProjectId] = useState("");
	const [recAreaId, setRecAreaId] = useState("");
	const [recTagsRaw, setRecTagsRaw] = useState("");
	const [recPriority, setRecPriority] = useState<Priority>("P2");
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
				areaId: projAreaId ? (projAreaId as AreaId) : null,
				internalTargetDate: projInternalTarget === "" ? null : projInternalTarget,
				hardDeadline: dlRes.value,
			});
			setProjTitle("");
			setProjNotes("");
			setProjInternalTarget("");
			setProjDeadline(createEmptyDeadlineDraft(clock.tz));
		} catch (err) {
			setProjError(err instanceof Error ? err.message : "Failed to create project.");
		} finally {
			setProjSubmitting(false);
		}
	}

	function openProjectEditor(proj: Project): void {
		if (editingProject?.projectId === proj.id) {
			setEditingProject(null);
			setEditProjError(null);
			return;
		}
		setEditingProject({
			projectId: proj.id,
			version: proj.version,
			title: proj.title,
			notes: proj.notes,
			areaId: proj.areaId ?? "",
			internalTargetDate: proj.internalTargetDate ?? "",
			deadline: deadlineToDraft(proj.hardDeadline, clock.tz),
		});
		setEditProjError(null);
	}

	async function handleSaveProjectEdit(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (editingProject === null) return;
		if (editingProject.title.trim().length === 0) {
			setEditProjError(t.projects.projectTitleError);
			return;
		}
		const dlRes = parseDeadlineDraft(editingProject.deadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setEditProjError(dlRes.error);
			return;
		}

		setEditProjError(null);
		setEditProjSaving(true);
		try {
			await onUpdateProject(editingProject.projectId, {
				expectedVersion: editingProject.version,
				title: editingProject.title.trim(),
				notes: editingProject.notes,
				areaId: editingProject.areaId ? (editingProject.areaId as AreaId) : null,
				internalTargetDate:
					editingProject.internalTargetDate === "" ? null : editingProject.internalTargetDate,
				hardDeadline: dlRes.value,
			});
			setEditingProject(null);
		} catch (err) {
			setEditProjError(err instanceof Error ? err.message : "Failed to update project.");
		} finally {
			setEditProjSaving(false);
		}
	}

	async function initiateProjectTransition(project: Project, targetStatus: ProjectStatus): Promise<void> {
		setProjActionError(null);
		if (targetStatus === "Completed" || targetStatus === "Dropped") {
			const hasOpenChildren = liveTasks.some(
				(tItem) => tItem.projectId === project.id && isOpenLifecycleStatus(tItem.lifecycle.status),
			);
			const hasActiveRules = recurrenceRules.some(
				(r) =>
					r.deletedAt === null &&
					r.conflictOf === null &&
					r.active &&
					r.projectId === project.id,
			);
			if (hasOpenChildren || hasActiveRules) {
				setChildDisp(targetStatus === "Completed" ? "complete_remaining" : "drop_remaining");
				setRecDisp("end_series");
				setClosurePrompt({ project, targetStatus, hasOpenChildren, hasActiveRules });
				return;
			}
		}

		try {
			await onTransitionProject(project.id, {
				targetStatus,
				expectedVersion: project.version,
			});
		} catch (err) {
			setProjActionError(err instanceof Error ? err.message : "Project transition failed.");
		}
	}

	async function confirmClosure(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (closurePrompt === null) return;
		setProjActionError(null);
		try {
			await onTransitionProject(closurePrompt.project.id, {
				targetStatus: closurePrompt.targetStatus,
				expectedVersion: closurePrompt.project.version,
				...(closurePrompt.hasOpenChildren ? { childDisposition: childDisp } : {}),
				...(closurePrompt.hasActiveRules ? { recurrenceDisposition: recDisp } : {}),
			});
			setClosurePrompt(null);
		} catch (err) {
			setProjActionError(err instanceof Error ? err.message : "Failed to close project.");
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
		const tagsRes = parseTagsInput(recTagsRaw, t.quickCapture.invalidTag);
		if (!tagsRes.ok) {
			setRecError(tagsRes.error);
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
				areaId: recProjectId ? null : recAreaId ? (recAreaId as AreaId) : null,
				tags: tagsRes.tags,
				priority: recPriority,
				alertLevel: recAlertLevel,
			});
			setRecTitle("");
			setRecTagsRaw("");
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

						<div className="detail-grid">
							<div>
								<label htmlFor="proj-area" className="field-label">
									{t.projects.area}
								</label>
								<select
									id="proj-area"
									value={projAreaId}
									onChange={(e) => setProjAreaId(e.target.value)}
								>
									<option value="">{t.common.none}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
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
									<option value="deferUntil">{t.recurrenceAnchorField.deferUntil}</option>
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
										if (e.target.value) setRecAreaId("");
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
								<label htmlFor="rec-area" className="field-label">
									{t.projects.area}
								</label>
								<select
									id="rec-area"
									value={recAreaId}
									disabled={recProjectId !== ""}
									onChange={(e) => setRecAreaId(e.target.value)}
								>
									<option value="">{t.common.none}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>
							<div>
								<label htmlFor="rec-priority" className="field-label">
									{t.projects.priority}
								</label>
								<select
									id="rec-priority"
									value={recPriority}
									onChange={(e) => setRecPriority(e.target.value as Priority)}
								>
									<option value="P1">{formatPriorityLabel("P1", lang)}</option>
									<option value="P2">{formatPriorityLabel("P2", lang)}</option>
									<option value="P3">{formatPriorityLabel("P3", lang)}</option>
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
						</div>

						<div>
							<label htmlFor="rec-tags" className="field-label">
								{t.projects.tags}
							</label>
							<input
								id="rec-tags"
								type="text"
								placeholder={t.projects.tagsPlaceholder}
								value={recTagsRaw}
								onChange={(e) => setRecTagsRaw(e.target.value)}
							/>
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

			{/* Projects List */}
			<div className="panel">
				<div className="panel-header">
					<h3>{t.projects.projectsHeading(liveProjects.length)}</h3>
				</div>

				{projActionError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{projActionError}
					</div>
				) : null}

				{closurePrompt !== null ? (
					<form onSubmit={(e) => void confirmClosure(e)} className="batch-box" data-testid="project-closure-prompt">
						<strong>
							{t.projects.closingPrefix(
								closurePrompt.project.title,
								t.projectStatus[closurePrompt.targetStatus],
							)}
						</strong>
						<div className="detail-grid">
							{closurePrompt.hasOpenChildren ? (
								<div>
									<label htmlFor="closure-child-disp" className="field-label">
										{t.projects.childDisposition}
									</label>
									<select
										id="closure-child-disp"
										value={childDisp}
										onChange={(e) => setChildDisp(e.target.value as ProjectChildDisposition)}
									>
										<option value="complete_remaining">{t.childDisposition.complete_remaining}</option>
										<option value="drop_remaining">{t.childDisposition.drop_remaining}</option>
										<option value="detach">{t.childDisposition.detach}</option>
									</select>
								</div>
							) : null}
							{closurePrompt.hasActiveRules ? (
								<div>
									<label htmlFor="closure-rec-disp" className="field-label">
										{t.projects.recurrenceDisposition}
									</label>
									<select
										id="closure-rec-disp"
										value={recDisp}
										onChange={(e) => setRecDisp(e.target.value as ProjectRecurrenceDisposition)}
									>
										<option value="end_series">{t.recurrenceDisposition.end_series}</option>
										<option value="detach">{t.recurrenceDisposition.detach}</option>
									</select>
								</div>
							) : null}
						</div>
						<div className="btn-row">
							<button type="submit" className="btn btn-primary btn-sm">
								{t.projects.confirmClose(t.projectStatus[closurePrompt.targetStatus])}
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setClosurePrompt(null)}
							>
								{t.common.cancel}
							</button>
						</div>
					</form>
				) : null}

				<PaginatedList
					items={liveProjects}
					emptyText={t.projects.projectsEmpty}
					getKey={(p) => p.id}
					renderItem={(proj) => {
						const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
						const isEditingProj = editingProject?.projectId === proj.id;
						return (
							<div className="task-card" data-testid={`project-card-${proj.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<button
												type="button"
												className="task-title-btn"
												onClick={() => openProjectEditor(proj)}
											>
												{proj.title}
											</button>
											<span className={`badge badge-proj-${proj.status.toLowerCase()}`}>
												{t.projectStatus[proj.status]}
											</span>
											{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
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
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`edit-project-${proj.id}`}
											onClick={() => openProjectEditor(proj)}
										>
											{isEditingProj ? t.common.close : t.projects.editProject}
										</button>
										{proj.status !== "Active" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => void initiateProjectTransition(proj, "Active")}
											>
												{t.projects.setActive}
											</button>
										) : null}
										{proj.status === "Active" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => void initiateProjectTransition(proj, "OnHold")}
											>
												{t.projects.hold}
											</button>
										) : null}
										{proj.status === "Active" || proj.status === "OnHold" ? (
											<>
												<button
													type="button"
													className="btn btn-primary btn-sm"
													onClick={() => void initiateProjectTransition(proj, "Completed")}
												>
													{t.projects.complete}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm text-danger"
													onClick={() => void initiateProjectTransition(proj, "Dropped")}
												>
													{t.projects.drop}
												</button>
											</>
										) : null}
									</div>
								</div>

								{isEditingProj && editingProject !== null ? (
									<form
										onSubmit={(e) => void handleSaveProjectEdit(e)}
										className="inline-editor detail-grid"
										data-testid={`project-editor-${proj.id}`}
									>
										<div className="span-2">
											<label htmlFor={`edit-proj-title-${proj.id}`} className="field-label">
												{t.projects.projectTitle}
											</label>
											<input
												id={`edit-proj-title-${proj.id}`}
												type="text"
												value={editingProject.title}
												onChange={(e) =>
													setEditingProject({ ...editingProject, title: e.target.value })
												}
											/>
										</div>

										<div className="span-2">
											<label htmlFor={`edit-proj-notes-${proj.id}`} className="field-label">
												{t.projects.projectNotes}
											</label>
											<textarea
												id={`edit-proj-notes-${proj.id}`}
												rows={2}
												value={editingProject.notes}
												onChange={(e) =>
													setEditingProject({ ...editingProject, notes: e.target.value })
												}
											/>
										</div>

										<div>
											<label htmlFor={`edit-proj-area-${proj.id}`} className="field-label">
												{t.projects.area}
											</label>
											<select
												id={`edit-proj-area-${proj.id}`}
												value={editingProject.areaId}
												onChange={(e) =>
													setEditingProject({ ...editingProject, areaId: e.target.value })
												}
											>
												<option value="">{t.common.none}</option>
												{liveAreas.map((a) => (
													<option key={a.id} value={a.id}>
														{a.name}
													</option>
												))}
											</select>
										</div>

										<div>
											<label htmlFor={`edit-proj-target-${proj.id}`} className="field-label">
												{t.projects.internalTargetDate}
											</label>
											<DatePicker
												id={`edit-proj-target-${proj.id}`}
												value={editingProject.internalTargetDate}
												referenceDate={clock.localDate}
												ariaLabel={t.projects.internalTargetDate}
												onChange={(nextTarget) =>
													setEditingProject({ ...editingProject, internalTargetDate: nextTarget })
												}
											/>
										</div>

										<div className="span-2">
											<DeadlineEditor
												idPrefix={`edit-proj-dl-${proj.id}`}
												value={editingProject.deadline}
												referenceDate={clock.localDate}
												onChange={(nextDl) =>
													setEditingProject({ ...editingProject, deadline: nextDl })
												}
											/>
										</div>

										{editProjError !== null ? (
											<div className="span-2 alert-inline alert-danger" role="alert">
												{editProjError}
											</div>
										) : null}

										<div className="span-2 btn-row-end">
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => setEditingProject(null)}
											>
												{t.common.cancel}
											</button>
											<button type="submit" className="btn btn-primary btn-sm" disabled={editProjSaving}>
												{editProjSaving ? t.common.saving : t.projects.saveProject}
											</button>
										</div>
									</form>
								) : null}
							</div>
						);
					}}
				/>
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
							{liveTasks.slice(0, 200).map((tItem) => (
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
							{liveTasks.slice(0, 200).map((tItem) => (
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
						const upstreams = upstreamsByTaskId.get(task.id) ?? [];
						const availability = computeAvailability(task, proj, upstreams, clock.localDate);
						const isTerminal =
							task.lifecycle.status === "Done" ||
							task.lifecycle.status === "Skipped" ||
							task.lifecycle.status === "Dropped";

						return (
							<div className="task-card" data-testid={`explorer-task-${task.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<button
												type="button"
												className="task-title-btn"
												onClick={() => onOpenTask(task.id)}
											>
												{task.title}
											</button>
											<span className="badge badge-neutral">{t.taskStatus[task.lifecycle.status]}</span>
											{availability !== null ? (
												<span className={`badge badge-avail-${availability.toLowerCase()}`}>
													{t.availability[availability]}
												</span>
											) : null}
											<span className={`badge badge-priority-${task.priority.toLowerCase()}`}>
												{formatPriorityLabel(task.priority, lang)}
											</span>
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
											{task.deferUntil !== null ? (
												<span>
													{t.projects.deferLabel}: {formatLocalDate(task.deferUntil, lang)}
												</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`edit-task-${task.id}`}
											onClick={() => onOpenTask(task.id)}
										>
											{t.taskEditor.editBtn}
										</button>
										{availability === "Ready" ? (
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
										{task.lifecycle.status === "Active" ||
										task.lifecycle.status === "InProgress" ||
										task.lifecycle.status === "Waiting" ? (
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
										{task.recurrenceRuleId !== null &&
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
										) : task.lifecycle.status !== "Inbox" ? (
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
