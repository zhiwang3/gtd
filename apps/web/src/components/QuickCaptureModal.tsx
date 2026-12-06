import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { AlertLevel, AreaId, PlainDate } from "@gtd/domain";
import type { CaptureTaskPayload } from "../api.js";
import { DEFAULT_AREA_ID, DEFAULT_BEIJING_TZ } from "../areas.js";
import { formatAlertLevelLabel, useI18n } from "../i18n.js";
import {
	createEmptyDeadlineDraft,
	parseDeadlineDraft,
	parseOptionalPositiveIntField,
	type DeadlineDraft,
} from "../validation.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DatePicker, getBrowserLocalToday } from "./DatePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";

export interface QuickCaptureModalProps {
	readonly open: boolean;
	readonly todayDate?: PlainDate | undefined;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onClose: () => void;
	readonly onSubmit: (payload: CaptureTaskPayload) => Promise<void>;
}

export function QuickCaptureModal({
	open,
	todayDate,
	defaultAlertLevel = "Silent",
	onClose,
	onSubmit,
}: QuickCaptureModalProps) {
	const { lang, t } = useI18n();
	const effectiveToday = todayDate ?? getBrowserLocalToday();
	const titleInputRef = useRef<HTMLInputElement | null>(null);
	const [title, setTitle] = useState("");
	const [showDetails, setShowDetails] = useState(false);
	const [notes, setNotes] = useState("");
	const [alertLevel, setAlertLevel] = useState<AlertLevel>(defaultAlertLevel);
	const [areaId, setAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [scheduled, setScheduled] = useState<PlainDate | "">("");
	const [warningLeadDays, setWarningLeadDays] = useState("");
	const [deadline, setDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ),
	);
	const [error, setError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	useLayoutEffect(() => {
		if (!open) {
			return;
		}
		setTitle("");
		setNotes("");
		setAlertLevel(defaultAlertLevel);
		setAreaId(DEFAULT_AREA_ID);
		setScheduled("");
		setWarningLeadDays("");
		setDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
		setShowDetails(false);
		setError(null);
		setSubmitting(false);

		titleInputRef.current?.focus();
	}, [open, defaultAlertLevel]);

	if (!open) {
		return null;
	}

	async function handleSubmit(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) {
			setError(t.quickCapture.titleRequired);
			titleInputRef.current?.focus();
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
		const leadRes =
			deadline.kind !== "none"
				? parseOptionalPositiveIntField(warningLeadDays, 0, t.quickCapture.warningLeadDays, {
						mustBeInt: t.settings.errors.mustBeInt,
						minValue: t.settings.errors.minValue,
					})
				: ({ ok: true, value: null } as const);
		if (!leadRes.ok) {
			setError(leadRes.error);
			return;
		}

		setError(null);
		setSubmitting(true);
		try {
			const payload: CaptureTaskPayload = {
				title: trimmedTitle,
				areaId,
				...(notes.trim().length > 0 ? { notes: notes.trim() } : {}),
				...(showDetails ? { alertLevel } : {}),
				...(scheduled !== "" ? { scheduled } : {}),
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

							<div className="span-2">
								<span className="field-label">{t.quickCapture.area}</span>
								<AreaRadioGroup
									name="qc-area"
									value={areaId}
									ariaLabel={t.quickCapture.area}
									testIdPrefix="qc-area"
									onChange={(next) => {
										if (next !== "") setAreaId(next);
									}}
								/>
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

							{deadline.kind !== "none" ? (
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
							) : null}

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
