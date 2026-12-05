import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { AlertLevel, Area, AreaId, IanaTimeZone, Priority, Project, ProjectId } from "@gtd/domain";
import type { CaptureTaskPayload } from "../api.js";
import {
	createEmptyDeadlineDraft,
	parseDeadlineDraft,
	parseOptionalPlainDateField,
	parseOptionalPositiveIntField,
	parseTagsInput,
	type DeadlineDraft,
} from "../validation.js";
import { DeadlineEditor } from "./DeadlineEditor.js";

export interface QuickCaptureModalProps {
	readonly open: boolean;
	readonly defaultTz: IanaTimeZone;
	readonly defaultAlertLevel: AlertLevel;
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly onClose: () => void;
	readonly onSubmit: (payload: CaptureTaskPayload) => Promise<void>;
}

export function QuickCaptureModal({
	open,
	defaultTz,
	defaultAlertLevel,
	projects,
	areas,
	onClose,
	onSubmit,
}: QuickCaptureModalProps) {
	const titleInputRef = useRef<HTMLInputElement | null>(null);
	const [title, setTitle] = useState("");
	const [showDetails, setShowDetails] = useState(false);
	const [notes, setNotes] = useState("");
	const [priority, setPriority] = useState<Priority>("P2");
	const [alertLevel, setAlertLevel] = useState<AlertLevel>(defaultAlertLevel);
	const [projectId, setProjectId] = useState("");
	const [areaId, setAreaId] = useState("");
	const [tagsRaw, setTagsRaw] = useState("");
	const [scheduled, setScheduled] = useState("");
	const [deferUntil, setDeferUntil] = useState("");
	const [committedForDate, setCommittedForDate] = useState("");
	const [warningLeadDays, setWarningLeadDays] = useState("");
	const [estimatedMinutes, setEstimatedMinutes] = useState("");
	const [timeboxCapMinutes, setTimeboxCapMinutes] = useState("");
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
		setCommittedForDate("");
		setWarningLeadDays("");
		setEstimatedMinutes("");
		setTimeboxCapMinutes("");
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
		(p) => p.deletedAt === null && p.conflictOf === null && (p.status === "Active" || p.status === "OnHold"),
	);
	const liveAreas = areas.filter((a) => a.deletedAt === null && a.conflictOf === null);

	async function handleSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError("Title is required.");
			titleInputRef.current?.focus();
			return;
		}

		const tagsRes = parseTagsInput(tagsRaw);
		if (!tagsRes.ok) {
			setError(tagsRes.error);
			return;
		}
		const schedRes = parseOptionalPlainDateField(scheduled, "Scheduled");
		if (!schedRes.ok) {
			setError(schedRes.error);
			return;
		}
		const deferRes = parseOptionalPlainDateField(deferUntil, "Defer until");
		if (!deferRes.ok) {
			setError(deferRes.error);
			return;
		}
		const commitRes = parseOptionalPlainDateField(committedForDate, "Committed for date");
		if (!commitRes.ok) {
			setError(commitRes.error);
			return;
		}
		const dlRes = parseDeadlineDraft(deadline);
		if (!dlRes.ok) {
			setError(dlRes.error);
			return;
		}
		const leadRes = parseOptionalPositiveIntField(warningLeadDays, 0, "Warning lead days");
		if (!leadRes.ok) {
			setError(leadRes.error);
			return;
		}
		const estRes = parseOptionalPositiveIntField(estimatedMinutes, 0, "Estimated minutes");
		if (!estRes.ok) {
			setError(estRes.error);
			return;
		}
		const capRes = parseOptionalPositiveIntField(timeboxCapMinutes, 1, "Timebox cap minutes");
		if (!capRes.ok) {
			setError(capRes.error);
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
				...(schedRes.value !== null ? { scheduled: schedRes.value } : {}),
				...(deferRes.value !== null ? { deferUntil: deferRes.value } : {}),
				...(commitRes.value !== null ? { committedForDate: commitRes.value } : {}),
				...(dlRes.value !== null ? { hardDeadline: dlRes.value } : {}),
				...(leadRes.value !== null ? { warningLeadDays: leadRes.value } : {}),
				...(estRes.value !== null ? { estimatedMinutes: estRes.value } : {}),
				...(capRes.value !== null ? { timeboxCapMinutes: capRes.value } : {}),
			};
			await onSubmit(payload);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to capture task.");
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
						<h2 id="quick-capture-heading">5-Second Quick Capture</h2>
						<p className="muted-text">Zero required structural fields. Press Enter to save to Inbox, Esc to cancel.</p>
					</div>
					<button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close Quick Capture">
						Esc
					</button>
				</div>

				<form onSubmit={(e) => void handleSubmit(e)} className="stack-md">
					<div>
						<label htmlFor="qc-title" className="field-label">
							Task title
						</label>
						<input
							ref={titleInputRef}
							id="qc-title"
							data-testid="quick-capture-title"
							type="text"
							autoFocus
							placeholder="Capture thought, interruption, or next action..."
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="btn-row-between">
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							onClick={() => setShowDetails((prev) => !prev)}
						>
							{showDetails ? "Hide optional metadata" : "Add optional metadata"}
						</button>
						<div className="btn-row">
							<button type="button" className="btn btn-ghost" onClick={onClose}>
								Cancel
							</button>
							<button type="submit" className="btn btn-primary" disabled={submitting}>
								{submitting ? "Saving..." : "Capture to Inbox"}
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
									Notes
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
									Priority
								</label>
								<select
									id="qc-priority"
									value={priority}
									onChange={(e) => setPriority(e.target.value as Priority)}
								>
									<option value="P1">P1</option>
									<option value="P2">P2</option>
									<option value="P3">P3</option>
								</select>
							</div>

							<div>
								<label htmlFor="qc-alert" className="field-label">
									Alert Level
								</label>
								<select
									id="qc-alert"
									value={alertLevel}
									onChange={(e) => setAlertLevel(e.target.value as AlertLevel)}
								>
									<option value="Silent">Silent</option>
									<option value="Nudge">Nudge</option>
									<option value="Critical">Critical</option>
								</select>
							</div>

							<div>
								<label htmlFor="qc-project" className="field-label">
									Project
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
									<option value="">None (Standalone)</option>
									{openProjects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.title}
										</option>
									))}
								</select>
							</div>

							<div>
								<label htmlFor="qc-area" className="field-label">
									Area {projectId ? "(derived from Project)" : ""}
								</label>
								<select
									id="qc-area"
									value={areaId}
									disabled={projectId !== ""}
									onChange={(e) => setAreaId(e.target.value)}
								>
									<option value="">None</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div className="span-2">
								<label htmlFor="qc-tags" className="field-label">
									Tags (comma or space separated, e.g. @5min office)
								</label>
								<input
									id="qc-tags"
									type="text"
									placeholder="@5min, office"
									value={tagsRaw}
									onChange={(e) => setTagsRaw(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-scheduled" className="field-label">
									Scheduled
								</label>
								<input
									id="qc-scheduled"
									type="date"
									value={scheduled}
									onChange={(e) => setScheduled(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-defer" className="field-label">
									Defer until
								</label>
								<input
									id="qc-defer"
									type="date"
									value={deferUntil}
									onChange={(e) => setDeferUntil(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-commit" className="field-label">
									Commit for date
								</label>
								<input
									id="qc-commit"
									type="date"
									value={committedForDate}
									onChange={(e) => setCommittedForDate(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-lead" className="field-label">
									Warning lead days
								</label>
								<input
									id="qc-lead"
									type="number"
									min={0}
									value={warningLeadDays}
									onChange={(e) => setWarningLeadDays(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-est" className="field-label">
									Estimated minutes
								</label>
								<input
									id="qc-est"
									type="number"
									min={0}
									value={estimatedMinutes}
									onChange={(e) => setEstimatedMinutes(e.target.value)}
								/>
							</div>

							<div>
								<label htmlFor="qc-cap" className="field-label">
									Timebox cap (min)
								</label>
								<input
									id="qc-cap"
									type="number"
									min={1}
									value={timeboxCapMinutes}
									onChange={(e) => setTimeboxCapMinutes(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<DeadlineEditor idPrefix="qc-dl" value={deadline} onChange={setDeadline} />
							</div>
						</div>
					) : null}
				</form>
			</div>
		</div>
	);
}
