import { useMemo, useState, type FormEvent } from "react";
import {
	computeAvailability,
	formatAvailabilityLabel,
	formatDeadlineSummary,
	isOpenLifecycleStatus,
	parsePlainDate,
	type AlertLevel,
	type Area,
	type AreaId,
	type ClockContext,
	type DropReason,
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
} from "../api.js";
import {
	createEmptyDeadlineDraft,
	parseDeadlineDraft,
	parseOptionalPlainDateField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";

export interface ProjectsDagViewProps {
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly tasks: readonly Task[];
	readonly dependencies: readonly TaskDependency[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel: AlertLevel;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onTransitionProject: (
		projectId: ProjectId,
		payload: TransitionProjectPayload,
	) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<void>;
	readonly onTransitionTask: (taskId: TaskId, payload: TransitionTaskPayload) => Promise<void>;
	readonly onAddDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
	readonly onRemoveDependency: (upstreamTaskId: TaskId, downstreamTaskId: TaskId) => Promise<void>;
}

interface PendingProjectClosure {
	readonly project: Project;
	readonly targetStatus: "Completed" | "Dropped";
	readonly hasOpenChildren: boolean;
	readonly hasActiveRules: boolean;
}

export function ProjectsDagView({
	projects,
	areas,
	tasks,
	dependencies,
	recurrenceRules,
	clock,
	defaultAlertLevel,
	onCreateProject,
	onTransitionProject,
	onCreateRecurrence,
	onTransitionTask,
	onAddDependency,
	onRemoveDependency,
}: ProjectsDagViewProps) {
	// Create Project form
	const [projTitle, setProjTitle] = useState("");
	const [projAreaId, setProjAreaId] = useState("");
	const [projStatus, setProjStatus] = useState<"Active" | "OnHold">("Active");
	const [projInternalTarget, setProjInternalTarget] = useState("");
	const [projDeadline, setProjDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(clock.tz),
	);
	const [projError, setProjError] = useState<string | null>(null);
	const [projSubmitting, setProjSubmitting] = useState(false);

	// Project closure prompt
	const [closurePrompt, setClosurePrompt] = useState<PendingProjectClosure | null>(null);
	const [childDisp, setChildDisp] = useState<ProjectChildDisposition>("complete_remaining");
	const [recDisp, setRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");
	const [projActionError, setProjActionError] = useState<string | null>(null);

	// Recurrence Series form
	const [recTitle, setRecTitle] = useState("");
	const [recMode, setRecMode] = useState<RecurrenceMode>("StrictCalendar");
	const [recAnchorField, setRecAnchorField] = useState<RecurrenceAnchorField>("scheduled");
	const [recAnchorDate, setRecAnchorDate] = useState<string>(clock.localDate);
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
		() => tasks.filter((t) => t.deletedAt === null && t.conflictOf === null),
		[tasks],
	);
	const areaById = useMemo(() => new Map(liveAreas.map((a) => [a.id, a])), [liveAreas]);
	const projectById = useMemo(() => new Map(liveProjects.map((p) => [p.id, p])), [liveProjects]);
	const taskById = useMemo(() => new Map(liveTasks.map((t) => [t.id, t])), [liveTasks]);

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
		return liveTasks.filter((t) => {
			if (taskProjectFilter === "__standalone__" && t.projectId !== null) return false;
			if (
				taskProjectFilter !== "__all__" &&
				taskProjectFilter !== "__standalone__" &&
				t.projectId !== taskProjectFilter
			) {
				return false;
			}
			if (needle && !t.title.toLowerCase().includes(needle)) return false;
			return true;
		});
	}, [liveTasks, taskProjectFilter, taskSearch]);

	async function handleCreateProject(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (projTitle.trim().length === 0) {
			setProjError("Project title cannot be empty.");
			return;
		}
		const targetRes = parseOptionalPlainDateField(projInternalTarget, "Internal target date");
		if (!targetRes.ok) {
			setProjError(targetRes.error);
			return;
		}
		const dlRes = parseDeadlineDraft(projDeadline);
		if (!dlRes.ok) {
			setProjError(dlRes.error);
			return;
		}

		setProjError(null);
		setProjSubmitting(true);
		try {
			await onCreateProject({
				title: projTitle.trim(),
				status: projStatus,
				areaId: projAreaId ? (projAreaId as AreaId) : null,
				internalTargetDate: targetRes.value,
				hardDeadline: dlRes.value,
			});
			setProjTitle("");
			setProjInternalTarget("");
			setProjDeadline(createEmptyDeadlineDraft(clock.tz));
		} catch (err) {
			setProjError(err instanceof Error ? err.message : "Failed to create project.");
		} finally {
			setProjSubmitting(false);
		}
	}

	async function initiateProjectTransition(project: Project, targetStatus: ProjectStatus): Promise<void> {
		setProjActionError(null);
		if (targetStatus === "Completed" || targetStatus === "Dropped") {
			const hasOpenChildren = liveTasks.some(
				(t) => t.projectId === project.id && isOpenLifecycleStatus(t.lifecycle.status),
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
			setRecError("Recurrence title is required.");
			return;
		}
		const anchorRes = parsePlainDate(recAnchorDate.trim(), "anchorDate");
		if (!anchorRes.ok) {
			setRecError("Anchor date must be YYYY-MM-DD.");
			return;
		}
		if (!/^\d+$/.test(recEvery.trim()) || Number(recEvery.trim()) < 1) {
			setRecError("Interval 'every' must be an integer >= 1.");
			return;
		}
		const tagsRes = parseTagsInput(recTagsRaw);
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
				anchorDate: anchorRes.value,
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
			setDagError("Select both an upstream and downstream task.");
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
					<h3>Create Project</h3>
					<form onSubmit={(e) => void handleCreateProject(e)} className="stack-md" data-testid="create-project-form">
						<div>
							<label htmlFor="proj-title" className="field-label">
								Project title
							</label>
							<input
								id="proj-title"
								type="text"
								value={projTitle}
								onChange={(e) => setProjTitle(e.target.value)}
							/>
						</div>

						<div className="detail-grid">
							<div>
								<label htmlFor="proj-area" className="field-label">
									Area
								</label>
								<select
									id="proj-area"
									value={projAreaId}
									onChange={(e) => setProjAreaId(e.target.value)}
								>
									<option value="">None</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>
							<div>
								<label htmlFor="proj-status" className="field-label">
									Initial status
								</label>
								<select
									id="proj-status"
									value={projStatus}
									onChange={(e) => setProjStatus(e.target.value as "Active" | "OnHold")}
								>
									<option value="Active">Active</option>
									<option value="OnHold">OnHold</option>
								</select>
							</div>
							<div>
								<label htmlFor="proj-target" className="field-label">
									Internal target date
								</label>
								<input
									id="proj-target"
									type="date"
									value={projInternalTarget}
									onChange={(e) => setProjInternalTarget(e.target.value)}
								/>
							</div>
						</div>

						<DeadlineEditor idPrefix="proj-dl" value={projDeadline} onChange={setProjDeadline} />

						{projError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{projError}
							</div>
						) : null}

						<button type="submit" className="btn btn-primary" disabled={projSubmitting}>
							{projSubmitting ? "Creating..." : "Create Project"}
						</button>
					</form>
				</div>

				{/* Create Recurrence Series */}
				<div className="panel">
					<h3>Create Recurrence Series</h3>
					<form onSubmit={(e) => void handleCreateRecurrence(e)} className="stack-md" data-testid="create-recurrence-form">
						<div>
							<label htmlFor="rec-title" className="field-label">
								Series title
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
									Mode
								</label>
								<select
									id="rec-mode"
									value={recMode}
									onChange={(e) => setRecMode(e.target.value as RecurrenceMode)}
								>
									<option value="StrictCalendar">StrictCalendar (+)</option>
									<option value="CatchUpCalendar">CatchUpCalendar (++)</option>
									<option value="FromCompletion">FromCompletion (.+)</option>
								</select>
							</div>
							<div>
								<label htmlFor="rec-anchor-field" className="field-label">
									Anchor field
								</label>
								<select
									id="rec-anchor-field"
									value={recAnchorField}
									onChange={(e) => setRecAnchorField(e.target.value as RecurrenceAnchorField)}
								>
									<option value="scheduled">scheduled</option>
									<option value="hardDeadline">hardDeadline</option>
									<option value="deferUntil">deferUntil</option>
								</select>
							</div>
							<div>
								<label htmlFor="rec-anchor-date" className="field-label">
									Anchor date
								</label>
								<input
									id="rec-anchor-date"
									type="date"
									value={recAnchorDate}
									onChange={(e) => setRecAnchorDate(e.target.value)}
								/>
							</div>
							<div>
								<label htmlFor="rec-every" className="field-label">
									Every / Unit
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
										aria-label="Recurrence unit"
										value={recUnit}
										onChange={(e) => setRecUnit(e.target.value as RecurrenceUnit)}
									>
										<option value="day">day</option>
										<option value="week">week</option>
										<option value="month">month</option>
										<option value="year">year</option>
									</select>
								</div>
							</div>
							<div>
								<label htmlFor="rec-project" className="field-label">
									Project
								</label>
								<select
									id="rec-project"
									value={recProjectId}
									onChange={(e) => {
										setRecProjectId(e.target.value);
										if (e.target.value) setRecAreaId("");
									}}
								>
									<option value="">None</option>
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
									Area
								</label>
								<select
									id="rec-area"
									value={recAreaId}
									disabled={recProjectId !== ""}
									onChange={(e) => setRecAreaId(e.target.value)}
								>
									<option value="">None</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>
							<div>
								<label htmlFor="rec-priority" className="field-label">
									Priority
								</label>
								<select
									id="rec-priority"
									value={recPriority}
									onChange={(e) => setRecPriority(e.target.value as Priority)}
								>
									<option value="P1">P1</option>
									<option value="P2">P2</option>
									<option value="P3">P3</option>
								</select>
							</div>
							<div>
								<label htmlFor="rec-alert" className="field-label">
									Alert Level
								</label>
								<select
									id="rec-alert"
									value={recAlertLevel}
									onChange={(e) => setRecAlertLevel(e.target.value as AlertLevel)}
								>
									<option value="Silent">Silent</option>
									<option value="Nudge">Nudge</option>
									<option value="Critical">Critical</option>
								</select>
							</div>
						</div>

						<div>
							<label htmlFor="rec-tags" className="field-label">
								Tags
							</label>
							<input
								id="rec-tags"
								type="text"
								placeholder="@5min, routine"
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
							{recSubmitting ? "Creating..." : "Create Recurrence Series"}
						</button>
					</form>
				</div>
			</div>

			{/* Projects List */}
			<div className="panel">
				<div className="panel-header">
					<h3>Projects ({liveProjects.length})</h3>
				</div>

				{projActionError !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{projActionError}
					</div>
				) : null}

				{closurePrompt !== null ? (
					<form onSubmit={(e) => void confirmClosure(e)} className="batch-box" data-testid="project-closure-prompt">
						<strong>
							Closing "{closurePrompt.project.title}" → {closurePrompt.targetStatus}
						</strong>
						<div className="detail-grid">
							{closurePrompt.hasOpenChildren ? (
								<div>
									<label htmlFor="closure-child-disp" className="field-label">
										Child Task Disposition
									</label>
									<select
										id="closure-child-disp"
										value={childDisp}
										onChange={(e) => setChildDisp(e.target.value as ProjectChildDisposition)}
									>
										<option value="complete_remaining">complete_remaining</option>
										<option value="drop_remaining">drop_remaining</option>
										<option value="detach">detach</option>
									</select>
								</div>
							) : null}
							{closurePrompt.hasActiveRules ? (
								<div>
									<label htmlFor="closure-rec-disp" className="field-label">
										Recurrence Rule Disposition
									</label>
									<select
										id="closure-rec-disp"
										value={recDisp}
										onChange={(e) => setRecDisp(e.target.value as ProjectRecurrenceDisposition)}
									>
										<option value="end_series">end_series</option>
										<option value="detach">detach</option>
									</select>
								</div>
							) : null}
						</div>
						<div className="btn-row">
							<button type="submit" className="btn btn-primary btn-sm">
								Confirm {closurePrompt.targetStatus}
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setClosurePrompt(null)}
							>
								Cancel
							</button>
						</div>
					</form>
				) : null}

				<PaginatedList
					items={liveProjects}
					emptyText="No projects created yet."
					getKey={(p) => p.id}
					renderItem={(proj) => {
						const area = proj.areaId !== null ? areaById.get(proj.areaId) : undefined;
						return (
							<div className="task-card" data-testid={`project-card-${proj.id}`}>
								<div className="task-row">
									<div className="task-title-block">
										<div className="task-title-line">
											<span className="task-title">{proj.title}</span>
											<span className={`badge badge-proj-${proj.status.toLowerCase()}`}>
												{proj.status}
											</span>
											{area !== undefined ? <span className="badge badge-neutral">{area.name}</span> : null}
										</div>
										<div className="task-meta-line mono">
											<span>v{proj.version}</span>
											{proj.internalTargetDate !== null ? (
												<span>Target: {proj.internalTargetDate}</span>
											) : null}
											{proj.hardDeadline !== null ? (
												<span>Deadline: {formatDeadlineSummary(proj.hardDeadline, clock)}</span>
											) : null}
										</div>
									</div>
									<div className="btn-row">
										{proj.status !== "Active" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => void initiateProjectTransition(proj, "Active")}
											>
												Set Active
											</button>
										) : null}
										{proj.status === "Active" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												onClick={() => void initiateProjectTransition(proj, "OnHold")}
											>
												Hold
											</button>
										) : null}
										{proj.status === "Active" || proj.status === "OnHold" ? (
											<>
												<button
													type="button"
													className="btn btn-primary btn-sm"
													onClick={() => void initiateProjectTransition(proj, "Completed")}
												>
													Complete
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm text-danger"
													onClick={() => void initiateProjectTransition(proj, "Dropped")}
												>
													Drop
												</button>
											</>
										) : null}
									</div>
								</div>
							</div>
						);
					}}
				/>
			</div>

			{/* Task Dependency DAG Builder */}
			<div className="panel" data-testid="dag-section">
				<div className="panel-header">
					<div>
						<h3>Dependency DAG ({dependencies.length} edges)</h3>
						<p className="muted-text">
							Upstream task must reach Done before downstream becomes Ready (INV-05 cycle detection).
						</p>
					</div>
				</div>

				<form onSubmit={(e) => void handleAddDependency(e)} className="batch-fields" data-testid="add-dependency-form">
					<div>
						<label htmlFor="dag-upstream" className="field-label">
							Upstream Task (prerequisite)
						</label>
						<select
							id="dag-upstream"
							value={upstreamId}
							onChange={(e) => setUpstreamId(e.target.value)}
						>
							<option value="">Select upstream...</option>
							{liveTasks.slice(0, 200).map((t) => (
								<option key={t.id} value={t.id}>
									{t.title} ({t.lifecycle.status})
								</option>
							))}
						</select>
					</div>
					<div>
						<label htmlFor="dag-downstream" className="field-label">
							Downstream Task (blocked)
						</label>
						<select
							id="dag-downstream"
							value={downstreamId}
							onChange={(e) => setDownstreamId(e.target.value)}
						>
							<option value="">Select downstream...</option>
							{liveTasks.slice(0, 200).map((t) => (
								<option key={t.id} value={t.id}>
									{t.title} ({t.lifecycle.status})
								</option>
							))}
						</select>
					</div>
					<div className="align-end">
						<button type="submit" className="btn btn-primary" disabled={dagSubmitting}>
							{dagSubmitting ? "Adding..." : "Add Dependency"}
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
					emptyText="No dependency edges defined."
					getKey={(d) => `${d.upstreamTaskId}->${d.downstreamTaskId}`}
					renderItem={(dep) => {
						const up = taskById.get(dep.upstreamTaskId);
						const down = taskById.get(dep.downstreamTaskId);
						return (
							<div className="task-card">
								<div className="task-row">
									<div className="mono">
										<span>{up?.title ?? dep.upstreamTaskId}</span>{" "}
										<span className="badge badge-neutral">{up?.lifecycle.status ?? "?"}</span>{" "}
										→{" "}
										<span>{down?.title ?? dep.downstreamTaskId}</span>{" "}
										<span className="badge badge-neutral">{down?.lifecycle.status ?? "?"}</span>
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
										Remove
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
						<h3>All Tasks & Derived Availability ({filteredTasks.length})</h3>
					</div>
					<div className="btn-row">
						<select
							aria-label="Filter tasks by project"
							value={taskProjectFilter}
							onChange={(e) => setTaskProjectFilter(e.target.value)}
						>
							<option value="__all__">All Projects</option>
							<option value="__standalone__">Standalone Tasks</option>
							{liveProjects.map((p) => (
								<option key={p.id} value={p.id}>
									{p.title}
								</option>
							))}
						</select>
						<input
							type="search"
							aria-label="Search all tasks"
							placeholder="Filter tasks..."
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
						<strong>Drop "{dropTarget.title}"</strong>
						<div className="batch-fields">
							<div>
								<label htmlFor="explorer-drop-reason" className="field-label">
									Drop Reason
								</label>
								<select
									id="explorer-drop-reason"
									value={dropReason}
									onChange={(e) => setDropReason(e.target.value as DropReason)}
								>
									<option value="cancelled">cancelled</option>
									<option value="handed_off">handed_off</option>
									<option value="superseded">superseded</option>
								</select>
							</div>
							{dropTarget.recurrenceRuleId !== null ? (
								<div>
									<label htmlFor="explorer-series-action" className="field-label">
										Series Action
									</label>
									<select
										id="explorer-series-action"
										value={dropSeriesAction}
										onChange={(e) => setDropSeriesAction(e.target.value as SeriesEndAction)}
									>
										<option value="advance_next">advance_next</option>
										<option value="end_series">end_series</option>
									</select>
								</div>
							) : null}
						</div>
						<div className="btn-row">
							<button type="submit" className="btn btn-primary btn-sm">
								Confirm Drop
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setDropTarget(null)}
							>
								Cancel
							</button>
						</div>
					</form>
				) : null}

				<PaginatedList
					items={filteredTasks}
					emptyText="No tasks match current filter."
					getKey={(t) => t.id}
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
											<span className="task-title">{task.title}</span>
											<span className="badge badge-neutral">{task.lifecycle.status}</span>
											{availability !== null ? (
												<span className={`badge badge-avail-${availability.toLowerCase()}`}>
													{formatAvailabilityLabel(availability)}
												</span>
											) : null}
											{task.recurrenceRuleId !== null ? (
												<span className="badge badge-info mono">
													occ #{task.occurrenceIndex}
												</span>
											) : null}
											{proj !== null ? <span className="badge badge-neutral">{proj.title}</span> : null}
										</div>
										<div className="task-meta-line mono">
											<span>id:{task.id}</span>
											<span>v{task.version}</span>
											{task.scheduled !== null ? <span>sched:{task.scheduled}</span> : null}
											{task.deferUntil !== null ? <span>defer:{task.deferUntil}</span> : null}
										</div>
									</div>
									<div className="btn-row">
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
												Start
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
												Done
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
												Skip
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
												Reopen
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
												Drop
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
