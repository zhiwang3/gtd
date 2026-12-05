import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
	AlertLevel,
	Area,
	AreaId,
	IanaTimeZone,
	PlainDate,
	Priority,
	Project,
	ProjectId,
} from "@gtd/domain";
import type { CaptureTaskPayload } from "../api.js";
import { formatAlertLevelLabel, formatPriorityLabel, useI18n } from "../i18n.js";
import {
	createEmptyDeadlineDraft,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DatePicker, getBrowserLocalToday } from "./DatePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";

export interface QuickCaptureModalProps {
	readonly open: boolean;
	readonly defaultTz: IanaTimeZone;
	readonly todayDate?: PlainDate | undefined;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly onClose: () => void;
	readonly onSubmit: (payload: CaptureTaskPayload) => Promise<void>;
}

export function QuickCaptureModal({
	open,
	defaultTz,
	todayDate,
	defaultAlertLevel = "Silent",
	projects,
	areas,
	onClose,
	onSubmit,
}: QuickCaptureModalProps) {
	const { lang, t } = useI18n();
	const effectiveToday = todayDate ?? getBrowserLocalToday();
	const titleInputRef = useRef<HTMLInputElement | null>(null);
	const [title, setTitle] = useState("");
	const [showDetails, setShowDetails] = useState(false);
	const [notes, setNotes] = useState("");
	const [priority, setPriority] = useState<Priority>("P2");
	const [alertLevel, setAlertLevel] = useState<AlertLevel>(defaultAlertLevel);
	const [projectId, setProjectId] = useState("");
	const [areaId, setAreaId] = useState("");
	const [tagsRaw, setTagsRaw] = useState("");
	const [scheduled, setScheduled] = useState<PlainDate | "">("");
	const [deferUntil, setDeferUntil] = useState<PlainDate | "">("");
	const [commitToToday, setCommitToToday] = useState(false);
	const [warningLeadDays, setWarningLeadDays] = useState("");
	const [deadline, setDeadline] = useState<DeadlineDraft>(() => createEmptyDeadlineDraft(defaultTz));
	const [error, setError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	useLayoutEffect(() => {
		if (!open) {
			return;
		}
		setTitle("");
		setNotes("");
		setPriority("P2");
		setAlertLevel(defaultAlertLevel);
		setProjectId("");
		setAreaId("");
		setTagsRaw("");
		setScheduled("");
		setDeferUntil("");
		setCommitToToday(false);
		setWarningLeadDays("");
		setDeadline(createEmptyDeadlineDraft(defaultTz));
		setShowDetails(false);
		setError(null);
		setSubmitting(false);

		titleInputRef.current?.focus();
	}, [open, defaultAlertLevel, defaultTz]);

	if (!open) {
		return null;
	}

	const openProjects = projects.filter(
		(p) =>
			p.deletedAt === null &&
			p.conflictOf === null &&
			(p.status === "Active" || p.status === "OnHold"),
	);
	const liveAreas = areas.filter((a) => a.deletedAt === null && a.conflictOf === null);

	async function handleSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.quickCapture.titleRequired);
			titleInputRef.current?.focus();
			return;
		}

		const tagsRes = parseTagsInput(tagsRaw, t.quickCapture.invalidTag);
		if (!tagsRes.ok) {
			setError(tagsRes.error);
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
		const leadRes = parseOptionalPositiveIntField(warningLeadDays, 0, t.quickCapture.warningLeadDays, {
			mustBeInt: t.settings.errors.mustBeInt,
			minValue: t.settings.errors.minValue,
		});
		if (!leadRes.ok) {
			setError(leadRes.error);
			return;
		}

		setError(null);
		setSubmitting(true);
		try {
			const payload: CaptureTaskPayload = {
				title: trimmedTitle,
				...(notes.trim().length > 0 ? { notes: notes.trim() } : {}),
				...(projectId ? { projectId: projectId as ProjectId, areaId: null } : {}),
				...(!projectId && areaId ? { areaId: areaId as AreaId } : {}),
				...(tagsRes.tags.length > 0 ? { tags: tagsRes.tags } : {}),
				...(showDetails ? { priority, alertLevel } : {}),
				...(scheduled !== "" ? { scheduled } : {}),
				...(deferUntil !== "" ? { deferUntil } : {}),
				...(commitToToday ? { committedForDate: effectiveToday } : {}),
				...(dlRes.value !== null ? { hardDeadline: dlRes.value } : {}),
				...(leadRes.value !== null ? { warningLeadDays: leadRes.value } : {}),
			};
			await onSubmit(payload);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : t.quickCapture.failed);
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<div className="modal-backdrop" role="presentation" onClick={onClose}>
			<div
				className="modal-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="quick-capture-heading"
				data-testid="quick-capture-modal"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="modal-header">
					<div>
						<h2 id="quick-capture-heading">{t.quickCapture.heading}</h2>
						<p className="muted-text">{t.quickCapture.subtitle}</p>
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						onClick={onClose}
						aria-label={t.quickCapture.closeAria}
					>
						Esc
					</button>
				</div>

				<form onSubmit={(e) => void handleSubmit(e)} className="stack-md">
					<div>
						<label htmlFor="qc-title" className="field-label">
							{t.quickCapture.titleLabel}
						</label>
						<input
							ref={titleInputRef}
							id="qc-title"
							data-testid="quick-capture-title"
							type="text"
							autoFocus
							placeholder={t.quickCapture.titlePlaceholder}
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="btn-row-between">
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							data-testid="qc-toggle-details"
							onClick={() => setShowDetails((prev) => !prev)}
						>
							{showDetails ? t.quickCapture.hideDetails : t.quickCapture.showDetails}
						</button>
						<div className="btn-row">
							<button type="button" className="btn btn-ghost" onClick={onClose}>
								{t.common.cancel}
							</button>
							<button type="submit" className="btn btn-primary" disabled={submitting}>
								{submitting ? t.quickCapture.submitting : t.quickCapture.submit}
							</button>
						</div>
					</div>

					{error !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{error}
						</div>
					) : null}

					{showDetails ? (
						<div className="detail-grid">
							<div className="span-2">
								<label htmlFor="qc-notes" className="field-label">
									{t.quickCapture.notes}
								</label>
								<textarea
									id="qc-notes"
									rows={2}
									value={notes}
									onChange={(e) => setNotes(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-priority" className="field-label">
									{t.quickCapture.priority}
								</label>
								<select
									id="qc-priority"
									value={priority}
									onChange={(e) => setPriority(e.target.value as Priority)}
								>
									<option value="P1">{formatPriorityLabel("P1", lang)}</option>
									<option value="P2">{formatPriorityLabel("P2", lang)}</option>
									<option value="P3">{formatPriorityLabel("P3", lang)}</option>
								</select>
							</div>

							<div>
								<label htmlFor="qc-alert" className="field-label">
									{t.quickCapture.alertLevel}
								</label>
								<select
									id="qc-alert"
									value={alertLevel}
									onChange={(e) => setAlertLevel(e.target.value as AlertLevel)}
								>
									<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
									<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
									<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
								</select>
							</div>

							<div>
								<label htmlFor="qc-project" className="field-label">
									{t.quickCapture.project}
								</label>
								<select
									id="qc-project"
									value={projectId}
									onChange={(e) => {
										setProjectId(e.target.value);
										if (e.target.value) {
											setAreaId("");
										}
									}}
								>
									<option value="">{t.quickCapture.projectStandalone}</option>
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="qc-area" className="field-label">
									{t.quickCapture.area} {projectId ? t.quickCapture.areaFromProject : ""}
								</label>
								<select
									id="qc-area"
									value={areaId}
									disabled={projectId !== ""}
									onChange={(e) => setAreaId(e.target.value)}
								>
									<option value="">{t.common.none}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div className="span-2">
								<label htmlFor="qc-tags" className="field-label">
									{t.quickCapture.tags}
								</label>
								<input
									id="qc-tags"
									type="text"
									placeholder={t.quickCapture.tagsPlaceholder}
									value={tagsRaw}
									onChange={(e) => setTagsRaw(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-scheduled" className="field-label">
									{t.quickCapture.scheduled}
								</label>
								<DatePicker
									id="qc-scheduled"
									value={scheduled}
									referenceDate={effectiveToday}
									ariaLabel={t.quickCapture.scheduled}
									onChange={setScheduled}
								/>
							</div>

							<div>
								<label htmlFor="qc-defer" className="field-label">
									{t.quickCapture.deferUntil}
								</label>
								<DatePicker
									id="qc-defer"
									value={deferUntil}
									referenceDate={effectiveToday}
									ariaLabel={t.quickCapture.deferUntil}
									onChange={setDeferUntil}
								/>
							</div>

							<div>
								<span className="field-label">{t.quickCapture.todayLabel}</span>
								<button
									type="button"
									id="qc-today-toggle"
									data-testid="qc-today-toggle"
									aria-pressed={commitToToday}
									className={`btn btn-sm ${commitToToday ? "btn-primary" : "btn-ghost"}`}
									onClick={() => setCommitToToday((prev) => !prev)}
								>
									{commitToToday ? t.todayToggle.removeFromToday : t.todayToggle.addToToday}
								</button>
							</div>

							<div>
								<label htmlFor="qc-lead" className="field-label">
									{t.quickCapture.warningLeadDays}
								</label>
								<input
									id="qc-lead"
									type="number"
									min={0}
									value={warningLeadDays}
									onChange={(e) => setWarningLeadDays(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<DeadlineEditor
									idPrefix="qc-dl"
									value={deadline}
									referenceDate={effectiveToday}
									onChange={setDeadline}
								/>
							</div>
						</div>
					) : null}
				</form>
			</div>
		</div>
	);
}
