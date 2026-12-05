import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
	isOpenLifecycleStatus,
	type AreaId,
	type ClockContext,
	type Project,
	type ProjectChildDisposition,
	type ProjectId,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type RecurrenceRule,
	type Task,
} from "@gtd/domain";
import type {
	SoftDeleteProjectPayload,
	TransitionProjectPayload,
	UpdateProjectPayload,
} from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ } from "../areas.js";
import { useI18n } from "../i18n.js";
import { deadlineToDraft, parseDeadlineDraft, type DeadlineDraft } from "../validation.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DeadlineEditor } from "./DeadlineEditor.js";

export interface ProjectEditorProps {
	readonly project: Project | null;
	readonly tasks: readonly Task[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly clock: ClockContext;
	readonly onClose: () => void;
	readonly onUpdateProject: (
		projectId: ProjectId,
		payload: UpdateProjectPayload,
	) => Promise<void>;
	readonly onTransitionProject: (
		projectId: ProjectId,
		payload: TransitionProjectPayload,
	) => Promise<void>;
	readonly onSoftDeleteProject: (
		projectId: ProjectId,
		payload?: SoftDeleteProjectPayload,
	) => Promise<void>;
}

interface PendingClosure {
	readonly targetStatus: "Completed" | "Dropped";
	readonly hasOpenChildren: boolean;
	readonly hasActiveRules: boolean;
}

export function ProjectEditor({
	project,
	tasks,
	recurrenceRules,
	clock,
	onClose,
	onUpdateProject,
	onTransitionProject,
	onSoftDeleteProject,
}: ProjectEditorProps) {
	const { t } = useI18n();

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [areaId, setAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [deadline, setDeadline] = useState<DeadlineDraft>(() =>
		deadlineToDraft(null, DEFAULT_BEIJING_TZ),
	);

	const [pendingClosure, setPendingClosure] = useState<PendingClosure | null>(null);
	const [childDisp, setChildDisp] = useState<ProjectChildDisposition>("complete_remaining");
	const [recDisp, setRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");

	const [confirmDelete, setConfirmDelete] = useState(false);
	const [delChildDisp, setDelChildDisp] = useState<ProjectChildDisposition>("drop_remaining");
	const [delRecDisp, setDelRecDisp] = useState<ProjectRecurrenceDisposition>("end_series");

	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedMessage, setSavedMessage] = useState<string | null>(null);

	const projectId = project?.id ?? null;
	const projectVersion = project?.version ?? 0;
	const projectStatus = project?.status ?? null;
	const prevProjectIdRef = useRef<ProjectId | null>(null);

	useEffect(() => {
		if (project === null) {
			return;
		}
		setTitle(project.title);
		setNotes(project.notes);
		setAreaId(project.areaId ?? DEFAULT_AREA_ID);
		setDeadline(deadlineToDraft(project.hardDeadline, DEFAULT_BEIJING_TZ));
		setPendingClosure(null);
		setConfirmDelete(false);
		setDelChildDisp("drop_remaining");
		setDelRecDisp("end_series");
		setError(null);
		if (prevProjectIdRef.current !== projectId) {
			setSavedMessage(null);
			prevProjectIdRef.current = projectId;
		}
	}, [projectId, projectVersion, projectStatus]);

	const openChildrenCount = useMemo(() => {
		if (project === null) return 0;
		return tasks.filter(
			(tItem) =>
				tItem.projectId === project.id &&
				tItem.deletedAt === null &&
				tItem.conflictOf === null &&
				isOpenLifecycleStatus(tItem.lifecycle.status),
		).length;
	}, [project, tasks]);

	const activeRulesCount = useMemo(() => {
		if (project === null) return 0;
		return recurrenceRules.filter(
			(r) =>
				r.projectId === project.id &&
				r.deletedAt === null &&
				r.conflictOf === null &&
				r.active,
		).length;
	}, [project, recurrenceRules]);

	if (project === null) {
		return null;
	}

	const isClosed =
		project.deletedAt !== null ||
		project.status === "Completed" ||
		project.status === "Dropped";

	async function handleSave(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (project === null || isClosed) return;
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.projectEditor.titleRequired);
			return;
		}
		const dlRes = parseDeadlineDraft(deadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setError(dlRes.error);
			return;
		}

		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			await onUpdateProject(project.id, {
				expectedVersion: project.version,
				title: trimmedTitle,
				notes,
				areaId,
				hardDeadline: dlRes.value,
			});
			setSavedMessage(t.projectEditor.savedNotice);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update project.");
		} finally {
			setBusy(false);
		}
	}

	async function initiateTransition(targetStatus: ProjectStatus): Promise<void> {
		if (project === null) return;
		setError(null);
		setSavedMessage(null);
		setConfirmDelete(false);

		if (targetStatus === "Completed" || targetStatus === "Dropped") {
			const hasOpenChildren = openChildrenCount > 0;
			const hasActiveRules = activeRulesCount > 0;
			if (hasOpenChildren || hasActiveRules) {
				setChildDisp(targetStatus === "Completed" ? "complete_remaining" : "drop_remaining");
				setRecDisp("end_series");
				setPendingClosure({ targetStatus, hasOpenChildren, hasActiveRules });
				return;
			}
		}

		setBusy(true);
		try {
			await onTransitionProject(project.id, {
				targetStatus,
				expectedVersion: project.version,
			});
			setPendingClosure(null);
			setSavedMessage(t.projectEditor.savedNotice);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Project transition failed.");
		} finally {
			setBusy(false);
		}
	}

	async function confirmClosure(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (project === null || pendingClosure === null) return;
		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			await onTransitionProject(project.id, {
				targetStatus: pendingClosure.targetStatus,
				expectedVersion: project.version,
				...(pendingClosure.hasOpenChildren ? { childDisposition: childDisp } : {}),
				...(pendingClosure.hasActiveRules ? { recurrenceDisposition: recDisp } : {}),
			});
			setPendingClosure(null);
			setSavedMessage(t.projectEditor.savedNotice);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to close project.");
		} finally {
			setBusy(false);
		}
	}

	async function handleDeleteProject(): Promise<void> {
		if (project === null) return;
		setError(null);
		setSavedMessage(null);
		setBusy(true);
		try {
			const needsDisposition =
				project.status !== "Completed" && project.status !== "Dropped";
			await onSoftDeleteProject(project.id, {
				expectedVersion: project.version,
				...(needsDisposition && openChildrenCount > 0 ? { childDisposition: delChildDisp } : {}),
				...(needsDisposition && activeRulesCount > 0 ? { recurrenceDisposition: delRecDisp } : {}),
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to delete project.");
		} finally {
			setBusy(false);
		}
	}

	const needsDeleteDisposition =
		!isClosed && (openChildrenCount > 0 || activeRulesCount > 0);

	return (
		<div className="modal-backdrop" role="presentation" onClick={onClose}>
			<div
				className="modal-card task-editor-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="project-editor-heading"
				data-testid="project-editor-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<div>
						<h2 id="project-editor-heading">{t.projectEditor.heading}</h2>
						<div className="task-meta-line mono">
							<span>
								{t.common.idPrefix} {project.id}
							</span>
							<span>
								{t.projectEditor.versionLabel} {t.common.versionPrefix}
								{project.version}
							</span>
						</div>
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						aria-label={t.projectEditor.closeAria}
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				<div className="task-summary-box">
					<div className="task-title-line">
						<span className={`badge badge-proj-${project.status.toLowerCase()}`}>
							{t.projectEditor.statusLabel}: {t.projectStatus[project.status]}
						</span>
					</div>
				</div>

				{isClosed ? (
					<div className="readonly-banner" role="status" data-testid="project-editor-readonly-notice">
						{t.projectEditor.readonlyNotice}
					</div>
				) : null}

				{error !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{error}
					</div>
				) : null}
				{savedMessage !== null ? (
					<div className="alert-inline alert-success" role="status">
						{savedMessage}
					</div>
				) : null}

				<form
					onSubmit={(e) => void handleSave(e)}
					className="detail-grid"
					data-testid="project-editor-form"
				>
					<div className="span-2">
						<label htmlFor="pe-title" className="field-label">
							{t.projectEditor.titleLabel}
						</label>
						<input
							id="pe-title"
							type="text"
							disabled={isClosed || busy}
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<label htmlFor="pe-notes" className="field-label">
							{t.projectEditor.notesLabel}
						</label>
						<textarea
							id="pe-notes"
							rows={2}
							disabled={isClosed || busy}
							value={notes}
							onChange={(e) => setNotes(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<span className="field-label">{t.projectEditor.areaLabel}</span>
						<AreaRadioGroup
							name="pe-area"
							value={areaId}
							disabled={isClosed || busy}
							ariaLabel={t.projectEditor.areaLabel}
							testIdPrefix="pe-area"
							onChange={(next) => {
								if (next !== "") setAreaId(next);
							}}
						/>
					</div>

					<div className="span-2">
						<DeadlineEditor
							idPrefix="pe-dl"
							value={deadline}
							referenceDate={clock.localDate}
							disabled={isClosed || busy}
							onChange={setDeadline}
						/>
					</div>

					<div className="span-2 btn-row-end">
						<button
							type="submit"
							className="btn btn-primary"
							disabled={isClosed || busy}
							data-testid="project-editor-save"
						>
							{busy ? t.projectEditor.saving : t.projectEditor.saveChanges}
						</button>
					</div>
				</form>

				{project.deletedAt === null ? (
					<>
						<div className="inline-editor stack-md" data-testid="project-editor-transitions">
							<h3>{t.projectEditor.transitionsHeading}</h3>
							<div className="btn-row">
								{project.status === "Completed" || project.status === "Dropped" ? (
									<button
										type="button"
										className="btn btn-primary btn-sm"
										disabled={busy}
										data-testid="project-editor-reopen"
										onClick={() => void initiateTransition("Active")}
									>
										{t.projectEditor.reopenProject}
									</button>
								) : (
									<>
										{project.status === "OnHold" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												disabled={busy}
												onClick={() => void initiateTransition("Active")}
											>
												{t.projectEditor.setActive}
											</button>
										) : null}
										{project.status === "Active" ? (
											<button
												type="button"
												className="btn btn-ghost btn-sm"
												disabled={busy}
												onClick={() => void initiateTransition("OnHold")}
											>
												{t.projectEditor.hold}
											</button>
										) : null}
										<button
											type="button"
											className="btn btn-primary btn-sm"
											disabled={busy}
											data-testid="project-editor-complete"
											onClick={() => void initiateTransition("Completed")}
										>
											{t.projectEditor.complete}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											disabled={busy}
											data-testid="project-editor-drop"
											onClick={() => void initiateTransition("Dropped")}
										>
											{t.projectEditor.drop}
										</button>
									</>
								)}
							</div>

							{pendingClosure !== null ? (
								<form
									onSubmit={(e) => void confirmClosure(e)}
									className="batch-box"
									data-testid="project-editor-closure-prompt"
								>
									<strong>
										{t.projectEditor.closingPrompt(
											project.title,
											t.projectStatus[pendingClosure.targetStatus],
										)}
									</strong>
									<div className="detail-grid">
										{pendingClosure.hasOpenChildren ? (
											<div>
												<label htmlFor="pe-child-disp" className="field-label">
													{t.projectEditor.childDisposition}
												</label>
												<select
													id="pe-child-disp"
													value={childDisp}
													onChange={(e) => setChildDisp(e.target.value as ProjectChildDisposition)}
												>
													<option value="complete_remaining">{t.childDisposition.complete_remaining}</option>
													<option value="drop_remaining">{t.childDisposition.drop_remaining}</option>
													<option value="detach">{t.childDisposition.detach}</option>
												</select>
											</div>
										) : null}
										{pendingClosure.hasActiveRules ? (
											<div>
												<label htmlFor="pe-rec-disp" className="field-label">
													{t.projectEditor.recurrenceDisposition}
												</label>
												<select
													id="pe-rec-disp"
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
										<button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
											{t.projectEditor.confirmClose(t.projectStatus[pendingClosure.targetStatus])}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											onClick={() => setPendingClosure(null)}
										>
											{t.common.cancel}
										</button>
									</div>
								</form>
							) : null}
						</div>

						{/* Soft Delete Project */}
						<div className="stack-md" data-testid="project-editor-delete-zone">
							{!confirmDelete ? (
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-ghost btn-sm text-danger"
										disabled={busy}
										data-testid="project-editor-delete"
										onClick={() => {
											setPendingClosure(null);
											setDelChildDisp("drop_remaining");
											setDelRecDisp("end_series");
											setConfirmDelete(true);
										}}
									>
										{t.projectEditor.deleteProject}
									</button>
								</div>
							) : (
								<div className="batch-box" data-testid="project-editor-delete-prompt">
									<strong className="text-danger">{t.projectEditor.confirmDeletePrompt}</strong>
									{needsDeleteDisposition ? (
										<div className="detail-grid">
											{openChildrenCount > 0 ? (
												<div>
													<label htmlFor="pe-del-child-disp" className="field-label">
														{t.projectEditor.childDisposition}
													</label>
													<select
														id="pe-del-child-disp"
														value={delChildDisp}
														onChange={(e) => setDelChildDisp(e.target.value as ProjectChildDisposition)}
													>
														<option value="complete_remaining">{t.childDisposition.complete_remaining}</option>
														<option value="drop_remaining">{t.childDisposition.drop_remaining}</option>
														<option value="detach">{t.childDisposition.detach}</option>
													</select>
												</div>
											) : null}
											{activeRulesCount > 0 ? (
												<div>
													<label htmlFor="pe-del-rec-disp" className="field-label">
														{t.projectEditor.recurrenceDisposition}
													</label>
													<select
														id="pe-del-rec-disp"
														value={delRecDisp}
														onChange={(e) => setDelRecDisp(e.target.value as ProjectRecurrenceDisposition)}
													>
														<option value="end_series">{t.recurrenceDisposition.end_series}</option>
														<option value="detach">{t.recurrenceDisposition.detach}</option>
													</select>
												</div>
											) : null}
										</div>
									) : null}
									<div className="btn-row">
										<button
											type="button"
											className="btn btn-ghost btn-sm text-danger"
											disabled={busy}
											data-testid="project-editor-confirm-delete"
											onClick={() => void handleDeleteProject()}
										>
											{t.projectEditor.confirmDelete}
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											disabled={busy}
											onClick={() => setConfirmDelete(false)}
										>
											{t.common.cancel}
										</button>
									</div>
								</div>
							)}
						</div>
					</>
				) : null}
			</div>
		</div>
	);
}
