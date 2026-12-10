import { useMemo, useState, type FormEvent } from "react";
import type {
	AreaId,
	ClockContext,
	PlainDate,
	Priority,
	Project,
	ProjectId,
	RecurrenceAnchorField,
	RecurrenceRule,
	RecurrenceRuleId,
	RecurrenceUnit,
} from "@gtd/domain";
import type { UpdateRecurrencePayload } from "../api.js";
import { DEFAULT_AREA_ID } from "../areas.js";
import { useI18n } from "../i18n.js";
import { AlertColorBar } from "./AlertColorBar.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DatePicker } from "./DatePicker.js";
import { PopupAlertDotToggle } from "./PopupAlertDotToggle.js";
import { DraftPriorityStarButton } from "./PriorityStarButton.js";
import { CANONICAL_RECURRENCE_STATUS_ORDER, StatusRadioGroup } from "./StatusRadioGroup.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

export interface RecurrenceEditorProps {
	readonly rule: RecurrenceRule | null;
	readonly projects: readonly Project[];
	readonly clock: ClockContext;
	readonly onClose: () => void;
	readonly onUpdateRecurrence: (
		ruleId: RecurrenceRuleId,
		payload: UpdateRecurrencePayload,
	) => Promise<void>;
	readonly onSoftDeleteRecurrence: (
		ruleId: RecurrenceRuleId,
		expectedVersion?: number,
	) => Promise<void>;
}

export function RecurrenceEditor(props: RecurrenceEditorProps) {
	if (props.rule === null) {
		return null;
	}
	return (
		<RecurrenceEditorContent
			key={`${props.rule.id}:${props.rule.version}:${String(props.rule.active)}`}
			{...props}
			rule={props.rule}
		/>
	);
}

function RecurrenceEditorContent({
	rule,
	projects,
	clock,
	onClose,
	onUpdateRecurrence,
	onSoftDeleteRecurrence,
}: Omit<RecurrenceEditorProps, "rule"> & { readonly rule: RecurrenceRule }) {
	const { lang, t } = useI18n();

	const boundProj =
		rule.projectId !== null ? (projects.find((p) => p.id === rule.projectId) ?? null) : null;

	const [title, setTitle] = useState(rule.title);
	const [notes, setNotes] = useState(rule.notes);
	const [projectId, setProjectId] = useState<string>(rule.projectId ?? "");
	const [areaId, setAreaId] = useState<AreaId>(rule.areaId ?? boundProj?.areaId ?? DEFAULT_AREA_ID);
	const [anchorField, setAnchorField] = useState<RecurrenceAnchorField>(rule.anchorField);
	const [anchorDate, setAnchorDate] = useState<PlainDate | "">(rule.anchorDate);
	const [every, setEvery] = useState(String(rule.every));
	const [unit, setUnit] = useState<RecurrenceUnit>(rule.unit);
	const [popupAlert, setPopupAlert] = useState(rule.alertLevel === "Critical");
	const [priority, setPriority] = useState<Priority>(rule.priority);
	const [active, setActive] = useState(rule.active);

	const [confirmDelete, setConfirmDelete] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const openProjects = useMemo(
		() =>
			projects.filter(
				(p) =>
					p.deletedAt === null &&
					p.conflictOf === null &&
					(p.status === "Active" || p.status === "OnHold"),
			),
		[projects],
	);

	const selectedProject =
		projectId !== "" ? (projects.find((p) => p.id === projectId) ?? null) : null;
	const isProjectBound = projectId !== "";
	const isDeleted = rule.deletedAt !== null;
	const isBoundClosedProject =
		selectedProject !== null &&
		(selectedProject.deletedAt !== null ||
			selectedProject.status === "Completed" ||
			selectedProject.status === "Dropped");
	const displayedAreaId: AreaId = isProjectBound
		? (selectedProject?.areaId ?? DEFAULT_AREA_ID)
		: areaId;
	const displayedPopupAlert = isProjectBound
		? selectedProject?.alertLevel === "Critical"
		: popupAlert;

	async function handleSave(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (rule === null || isDeleted) return;

		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.recurrenceEditor.titleRequired);
			return;
		}
		if (anchorDate === "") {
			setError(t.recurrenceEditor.anchorDateError);
			return;
		}
		if (!/^\d+$/.test(every.trim()) || Number(every.trim()) < 1) {
			setError(t.recurrenceEditor.everyError);
			return;
		}

		const nextProjectId = projectId !== "" ? (projectId as ProjectId) : null;
		const projectChanged = nextProjectId !== rule.projectId;

		setError(null);
		setBusy(true);
		try {
			await onUpdateRecurrence(rule.id, {
				expectedVersion: rule.version,
				title: trimmedTitle,
				notes,
				mode: rule.mode,
				anchorField,
				anchorDate,
				every: Number(every.trim()),
				unit,
				priority,
				...(projectChanged ? { projectId: nextProjectId } : {}),
				...(!isProjectBound ? { areaId, alertLevel: popupAlert ? "Critical" : "Nudge" } : {}),
				active,
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update recurrence rule.");
		} finally {
			setBusy(false);
		}
	}

	async function handleDelete(): Promise<void> {
		if (rule === null || isDeleted) return;
		setError(null);
		setBusy(true);
		try {
			await onSoftDeleteRecurrence(rule.id, rule.version);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to delete recurrence rule.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="modal-backdrop" role="presentation" onClick={onClose}>
			<div
				className="modal-card task-editor-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="recurrence-editor-heading"
				data-testid="recurrence-editor-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<div className="task-title-line">
						<h2
							id="recurrence-editor-heading"
							data-i18n-key={import.meta.env.DEV ? "recurrenceEditor.heading" : undefined}
						>
							{t.recurrenceEditor.heading}
						</h2>
						<UiBadge
							category="entityType"
							i18nKey="recurrenceEditor.entityBadge"
							className="badge badge-neutral"
							testId="recurrence-editor-entity-badge"
						>
							{t.recurrenceEditor.entityBadge}
						</UiBadge>
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						aria-label={t.recurrenceEditor.closeAria}
						data-i18n-key={import.meta.env.DEV ? "sharedActions.close" : undefined}
						onClick={onClose}
					>
						{t.common.close}
					</button>
				</div>

				<div className="task-summary-box">
						<div className="task-row">
							<div className="task-title-line">
								<AlertColorBar alertLevel={rule.alertLevel} hasDate={true} />
								<UiBadge
									category="status"
									className={`badge ${rule.active ? "badge-avail-ready" : "badge-neutral"}`}
								>
									{t.recurrenceEditor.statusLabel}:{" "}
									{rule.active ? t.recurrenceStatus.active : t.recurrenceStatus.inactive}
								</UiBadge>
								<UiBadge category="recurring" className="badge badge-neutral mono">
									{t.projects.occurrenceCount(rule.lastOccurrenceIndex)}
								</UiBadge>
								{selectedProject !== null ? (
									<UiBadge category="project" className="badge badge-neutral">
										{selectedProject.title}
									</UiBadge>
								) : null}
							</div>
							<DraftPriorityStarButton
								priority={priority}
								onToggle={setPriority}
								disabled={isDeleted || busy}
								testId="recurrence-editor-priority-star"
							/>
						</div>
				</div>

				{isBoundClosedProject ? (
					<UiHint
						id="recurrenceEditor.closedProjectHint"
						i18nKey="recurrenceEditor.closedProjectHint"
						as="div"
						className="readonly-banner"
						testId="recurrence-editor-closed-project-hint"
					>
						{t.recurrenceEditor.closedProjectHint}
					</UiHint>
				) : null}

				{error !== null ? (
					<div className="alert-inline alert-danger" role="alert">
						{error}
					</div>
				) : null}

				<form
					onSubmit={(e) => void handleSave(e)}
					className="detail-grid"
					data-testid="recurrence-editor-form"
				>
					<div className="span-2">
						<label
							htmlFor="re-title"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "recurrenceEditor.titleLabel" : undefined}
						>
							{t.recurrenceEditor.titleLabel}
						</label>
						<input
							id="re-title"
							type="text"
							disabled={isDeleted || busy}
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<label
							htmlFor="re-notes"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "recurrenceEditor.notesLabel" : undefined}
						>
							{t.recurrenceEditor.notesLabel}
						</label>
						<textarea
							id="re-notes"
							rows={2}
							disabled={isDeleted || busy}
							value={notes}
							onChange={(e) => setNotes(e.target.value)}
						/>
					</div>

					<div className="span-2">
						<label
							htmlFor="re-project"
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "recurrenceEditor.projectLabel" : undefined}
						>
							{t.recurrenceEditor.projectLabel}
						</label>
						<select
							id="re-project"
							data-testid="recurrence-editor-project"
							disabled={isDeleted || busy}
							value={projectId}
							onChange={(e) => setProjectId(e.target.value)}
						>
							<option value="">{t.common.none}</option>
							{selectedProject !== null &&
							!openProjects.some((p) => p.id === selectedProject.id) ? (
								<option value={selectedProject.id} disabled>
									{selectedProject.title} ({t.projectStatus[selectedProject.status]})
								</option>
							) : null}
							{openProjects.map((p) => (
								<option key={p.id} value={p.id}>
									{p.title}
								</option>
							))}
						</select>
					</div>

					<div className="span-2">
						<span
							className="field-label"
							data-i18n-key={import.meta.env.DEV ? "recurrenceEditor.areaLabel" : undefined}
						>
							{t.recurrenceEditor.areaLabel}
							{selectedProject !== null ? (
								<UiHint id="recurrenceEditor.areaDerived" as="span" className="muted-text">
									{" "}
									({t.taskEditor.derivedFromProject(selectedProject.title)})
								</UiHint>
							) : null}
						</span>
						<AreaRadioGroup
							name="re-area"
							value={displayedAreaId}
							disabled={isDeleted || busy || isProjectBound}
							ariaLabel={t.recurrenceEditor.areaLabel}
							testIdPrefix="re-area"
							onChange={(next) => {
								if (next !== "") setAreaId(next);
							}}
						/>
					</div>

					<div className="span-2">
						<span className="field-label">{t.recurrenceEditor.activeLabel}</span>
						<StatusRadioGroup
							name="re-active"
							value={active ? "true" : "false"}
							options={CANONICAL_RECURRENCE_STATUS_ORDER.map((val) => ({
								value: val,
								label: val === "true" ? t.recurrenceStatus.active : t.recurrenceStatus.inactive,
								disabled: val === "true" && isBoundClosedProject,
							}))}
							disabled={isDeleted || busy}
							ariaLabel={t.recurrenceEditor.activeLabel}
							testId="recurrence-editor-active"
							testIdPrefix="recurrence-editor-active"
							onChange={(next) => setActive(next === "true")}
						/>
					</div>

					<div>
						<label htmlFor="re-anchor-date" className="field-label">
							{t.recurrenceEditor.anchorDateLabel}
						</label>
						<DatePicker
							id="re-anchor-date"
							value={anchorDate}
							referenceDate={clock.localDate}
							ariaLabel={t.recurrenceEditor.anchorDateLabel}
							disabled={isDeleted || busy}
							clearable={false}
							onChange={setAnchorDate}
						/>
					</div>

					<div>
						<label htmlFor="re-anchor-field" className="field-label">
							{t.recurrenceEditor.anchorFieldLabel}
						</label>
						<select
							id="re-anchor-field"
							disabled={isDeleted || busy}
							value={anchorField}
							onChange={(e) => setAnchorField(e.target.value as RecurrenceAnchorField)}
						>
							<option value="scheduled">{t.recurrenceAnchorField.scheduled}</option>
							<option value="hardDeadline">{t.recurrenceAnchorField.hardDeadline}</option>
							{rule.anchorField === "deferUntil" ? (
								<option value="deferUntil">{t.recurrenceAnchorField.deferUntil}</option>
							) : null}
						</select>
					</div>

					<div>
						<label htmlFor="re-every" className="field-label">
							{t.recurrenceEditor.everyLabel}
						</label>
						<div className="interval-row">
							<input
								id="re-every"
								type="number"
								min={1}
								disabled={isDeleted || busy}
								value={every}
								onChange={(e) => setEvery(e.target.value)}
							/>
							<select
								id="re-unit"
								aria-label={t.recurrenceEditor.unitLabel}
								disabled={isDeleted || busy}
								value={unit}
								onChange={(e) => setUnit(e.target.value as RecurrenceUnit)}
							>
								<option value="day">{t.recurrenceUnit.day}</option>
								<option value="week">{t.recurrenceUnit.week}</option>
								<option value="month">{t.recurrenceUnit.month}</option>
								<option value="year">{t.recurrenceUnit.year}</option>
							</select>
						</div>
					</div>

					<div>
						<PopupAlertDotToggle
							id="re-alert"
							testId="recurrence-editor-alert"
							enabled={displayedPopupAlert}
							disabled={isDeleted || busy || isProjectBound}
							inheritedHint={
								selectedProject !== null
									? t.taskEditor.derivedFromProject(selectedProject.title)
									: undefined
							}
							onChange={setPopupAlert}
						/>
					</div>

					<div className="span-2 editor-footer-actions divider-top">
						{!isDeleted ? (
							<div className="btn-row" data-testid="recurrence-editor-delete-zone">
								{!confirmDelete ? (
									<button
										type="button"
										className="btn btn-ghost text-danger"
										disabled={busy}
										data-testid="recurrence-editor-delete"
										data-i18n-key={import.meta.env.DEV ? "sharedActions.delete" : undefined}
										onClick={() => setConfirmDelete(true)}
									>
										{t.recurrenceEditor.deleteRule}
									</button>
								) : (
									<>
										<button
											type="button"
											className="btn btn-ghost text-danger"
											disabled={busy}
											data-testid="recurrence-editor-confirm-delete"
											data-i18n-key={import.meta.env.DEV ? "sharedActions.confirm" : undefined}
											onClick={() => void handleDelete()}
										>
											{t.common.confirm}
										</button>
										<button
											type="button"
											className="btn btn-ghost"
											disabled={busy}
											data-i18n-key={import.meta.env.DEV ? "sharedActions.cancel" : undefined}
											onClick={() => setConfirmDelete(false)}
										>
											{t.common.cancel}
										</button>
									</>
								)}
							</div>
						) : (
							<div />
						)}
						<button
							type="submit"
							className="btn btn-primary"
							disabled={isDeleted || busy}
							data-testid="recurrence-editor-save"
							data-i18n-key={import.meta.env.DEV ? "sharedActions.save" : undefined}
						>
							{busy ? t.recurrenceEditor.saving : t.recurrenceEditor.saveChanges}
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}
