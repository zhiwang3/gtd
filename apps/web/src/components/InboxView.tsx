import { useEffect, useMemo, useState, type FormEvent } from "react";
import type {
	AlertLevel,
	Area,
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
	Task,
	TaskId,
} from "@gtd/domain";
import type {
	CaptureTaskPayload,
	CreateProjectPayload,
	CreateRecurrencePayload,
	TriageTaskPayload,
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
	parseOptionalPositiveIntField,
	type DeadlineDraft,
} from "../validation.js";
import { AlertColorBar, taskHasDate } from "./AlertColorBar.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { DatePicker } from "./DatePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";
import { PopupAlertDotToggle } from "./PopupAlertDotToggle.js";
import { DraftPriorityStarButton, PriorityStarButton } from "./PriorityStarButton.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

type CreationMode = "quick" | "project" | "recurrence";

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly onCaptureTask: (payload: CaptureTaskPayload) => Promise<void>;
	readonly onTriageTask: (taskId: TaskId, payload: TriageTaskPayload) => Promise<void>;
	readonly onCreateProject: (payload: CreateProjectPayload) => Promise<void>;
	readonly onCreateRecurrence: (payload: CreateRecurrencePayload) => Promise<RecurrenceRule | void>;
	readonly onUpdateRecurrence: (
		ruleId: RecurrenceRuleId,
		payload: UpdateRecurrencePayload,
	) => Promise<RecurrenceRule | void>;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly onOpenTask: (taskId: TaskId) => void;
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel = "Silent",
	onCaptureTask,
	onTriageTask,
	onCreateProject,
	onCreateRecurrence,
	onUpdateRecurrence,
	onTogglePriority,
	onOpenTask,
}: InboxViewProps) {
	const { lang, t } = useI18n();
	const [mode, setMode] = useState<CreationMode>("quick");

	// Task creation form
	const [inlineTitle, setInlineTitle] = useState("");
	const [inlineNotes, setInlineNotes] = useState("");
	const [inlineAreaId, setInlineAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [inlinePopupAlert, setInlinePopupAlert] = useState(defaultAlertLevel === "Critical");
	const [inlineScheduled, setInlineScheduled] = useState<PlainDate | "">("");
	const [inlineDeadline, setInlineDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ),
	);
	const [inlineWarningLeadDays, setInlineWarningLeadDays] = useState("");
	const [inlineError, setInlineError] = useState<string | null>(null);
	const [inlineSuccess, setInlineSuccess] = useState<string | null>(null);
	const [inlineSubmitting, setInlineSubmitting] = useState(false);

	// New Project form
	const [projTitle, setProjTitle] = useState("");
	const [projNotes, setProjNotes] = useState("");
	const [projAreaId, setProjAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [projStatus, setProjStatus] = useState<"Active" | "OnHold">("Active");
	const [projPopupAlert, setProjPopupAlert] = useState(defaultAlertLevel === "Critical");
	const [projDeadline, setProjDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ),
	);
	const [projWarningLeadDays, setProjWarningLeadDays] = useState("");
	const [projError, setProjError] = useState<string | null>(null);
	const [projSuccess, setProjSuccess] = useState<string | null>(null);
	const [projSubmitting, setProjSubmitting] = useState(false);

	// New Recurrence form
	const [recTitle, setRecTitle] = useState("");
	const [recNotes, setRecNotes] = useState("");
	const [recPriority, setRecPriority] = useState<Priority>("P2");
	const [recAnchorField, setRecAnchorField] = useState<RecurrenceAnchorField>("scheduled");
	const [recAnchorDate, setRecAnchorDate] = useState<PlainDate | "">(clock.localDate);
	const [recEvery, setRecEvery] = useState("1");
	const [recUnit, setRecUnit] = useState<RecurrenceUnit>("week");
	const [recProjectId, setRecProjectId] = useState("");
	const [recAreaId, setRecAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [recPopupAlert, setRecPopupAlert] = useState(defaultAlertLevel === "Critical");
	const [recActive, setRecActive] = useState(true);
	const [recError, setRecError] = useState<string | null>(null);
	const [recSuccess, setRecSuccess] = useState<string | null>(null);
	const [recSubmitting, setRecSubmitting] = useState(false);

	useEffect(() => {
		const isCritical = defaultAlertLevel === "Critical";
		setInlinePopupAlert(isCritical);
		setProjPopupAlert(isCritical);
		setRecPopupAlert(isCritical);
	}, [defaultAlertLevel]);

	const inlineHasDate = inlineScheduled !== "" || inlineDeadline.kind !== "none";
	const projHasDate = projDeadline.kind !== "none";

	// Unprocessed inbox list state
	const [search, setSearch] = useState("");
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());

	const liveProjects = useMemo(
		() => projects.filter((p) => p.deletedAt === null && p.conflictOf === null),
		[projects],
	);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);

	const selectedRecProject =
		recProjectId !== "" ? (projectById.get(recProjectId as ProjectId) ?? null) : null;

	const inboxTasks = useMemo(() => {
		const needle = search.trim().toLowerCase();
		return tasks
			.filter(
				(tItem) =>
					tItem.deletedAt === null &&
					tItem.conflictOf === null &&
					tItem.lifecycle.status === "Inbox" &&
					(needle === "" || tItem.title.toLowerCase().includes(needle)),
			)
			.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
	}, [tasks, search]);

	async function handleInlineQuickCreate(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmedTitle = inlineTitle.trim();
		if (trimmedTitle.length === 0) {
			setInlineError(t.quickCapture.titleRequired);
			setInlineSuccess(null);
			return;
		}
		const dlRes = parseDeadlineDraft(inlineDeadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setInlineError(dlRes.error);
			setInlineSuccess(null);
			return;
		}
		const leadRes =
			inlineDeadline.kind !== "none"
				? parseOptionalPositiveIntField(inlineWarningLeadDays, 0, t.inbox.warningLeadDays, {
						mustBeInt: t.settings.errors.mustBeInt,
						minValue: t.settings.errors.minValue,
					})
				: ({ ok: true, value: null } as const);
		if (!leadRes.ok) {
			setInlineError(leadRes.error);
			setInlineSuccess(null);
			return;
		}

		setInlineError(null);
		setInlineSuccess(null);
		setInlineSubmitting(true);
		try {
			await onCaptureTask({
				title: trimmedTitle,
				...(inlineNotes.trim().length > 0 ? { notes: inlineNotes.trim() } : {}),
				areaId: inlineAreaId,
				alertLevel: inlineHasDate ? (inlinePopupAlert ? "Critical" : "Nudge") : "Silent",
				...(inlineScheduled !== "" ? { scheduled: inlineScheduled } : {}),
				...(dlRes.value !== null ? { hardDeadline: dlRes.value } : {}),
				...(inlineDeadline.kind !== "none" && leadRes.value !== null
					? { warningLeadDays: leadRes.value }
					: {}),
			});
			setInlineTitle("");
			setInlineNotes("");
			setInlineAreaId(DEFAULT_AREA_ID);
			setInlinePopupAlert(defaultAlertLevel === "Critical");
			setInlineScheduled("");
			setInlineDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
			setInlineWarningLeadDays("");
			setInlineSuccess(t.inbox.inlineCreated);
		} catch (err) {
			setInlineError(err instanceof Error ? err.message : t.quickCapture.failed);
		} finally {
			setInlineSubmitting(false);
		}
	}

	async function handleCreateProject(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (projTitle.trim().length === 0) {
			setProjError(t.projects.projectTitleError);
			setProjSuccess(null);
			return;
		}
		const dlRes = parseDeadlineDraft(projDeadline, {
			dateRequired: t.deadline.dateRequiredError,
			instantRequired: t.deadline.instantRequiredError,
		});
		if (!dlRes.ok) {
			setProjError(dlRes.error);
			setProjSuccess(null);
			return;
		}
		const leadRes =
			projDeadline.kind !== "none"
				? parseOptionalPositiveIntField(projWarningLeadDays, 0, t.inbox.warningLeadDays, {
						mustBeInt: t.settings.errors.mustBeInt,
						minValue: t.settings.errors.minValue,
					})
				: ({ ok: true, value: null } as const);
		if (!leadRes.ok) {
			setProjError(leadRes.error);
			setProjSuccess(null);
			return;
		}

		setProjError(null);
		setProjSuccess(null);
		setProjSubmitting(true);
		try {
			await onCreateProject({
				title: projTitle.trim(),
				...(projNotes.trim().length > 0 ? { notes: projNotes.trim() } : {}),
				status: projStatus,
				areaId: projAreaId,
				alertLevel: projHasDate ? (projPopupAlert ? "Critical" : "Nudge") : "Silent",
				hardDeadline: dlRes.value,
				...(projDeadline.kind !== "none" && leadRes.value !== null
					? { warningLeadDays: leadRes.value }
					: {}),
			});
			setProjTitle("");
			setProjNotes("");
			setProjAreaId(DEFAULT_AREA_ID);
			setProjStatus("Active");
			setProjPopupAlert(defaultAlertLevel === "Critical");
			setProjDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
			setProjWarningLeadDays("");
			setProjSuccess(t.inbox.projectCreated);
		} catch (err) {
			setProjError(err instanceof Error ? err.message : "Failed to create project.");
		} finally {
			setProjSubmitting(false);
		}
	}

	async function handleCreateRecurrence(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (recTitle.trim().length === 0) {
			setRecError(t.projects.seriesTitleError);
			setRecSuccess(null);
			return;
		}
		if (recAnchorDate === "") {
			setRecError(t.projects.anchorDateError);
			setRecSuccess(null);
			return;
		}
		if (!/^\d+$/.test(recEvery.trim()) || Number(recEvery.trim()) < 1) {
			setRecError(t.projects.everyError);
			setRecSuccess(null);
			return;
		}

		setRecError(null);
		setRecSuccess(null);
		setRecSubmitting(true);
		try {
			const createdRule = await onCreateRecurrence({
				title: recTitle.trim(),
				...(recNotes.trim().length > 0 ? { notes: recNotes.trim() } : {}),
				mode: "StrictCalendar",
				anchorField: recAnchorField,
				anchorDate: recAnchorDate,
				every: Number(recEvery.trim()),
				unit: recUnit,
				priority: recPriority,
				projectId: recProjectId ? (recProjectId as ProjectId) : null,
				...(recProjectId
					? { areaId: null }
					: { areaId: recAreaId, alertLevel: recPopupAlert ? "Critical" : "Nudge" }),
			});
			if (!recActive && createdRule !== undefined) {
				await onUpdateRecurrence(createdRule.id, {
					active: false,
					expectedVersion: createdRule.version,
				});
			}
			setRecTitle("");
			setRecNotes("");
			setRecPriority("P2");
			setRecProjectId("");
			setRecAreaId(DEFAULT_AREA_ID);
			setRecPopupAlert(defaultAlertLevel === "Critical");
			setRecActive(true);
			setRecAnchorDate(clock.localDate);
			setRecAnchorField("scheduled");
			setRecEvery("1");
			setRecUnit("week");
			setRecSuccess(t.inbox.recurrenceCreated);
		} catch (err) {
			setRecError(err instanceof Error ? err.message : "Failed to create recurrence series.");
		} finally {
			setRecSubmitting(false);
		}
	}

	async function handleQuickActivate(task: Task): Promise<void> {
		setRowError(null);
		setBusyIds((prev) => new Set(prev).add(task.id));
		try {
			await onTriageTask(task.id, {
				expectedVersion: task.version,
				targetStatus: "Active",
			});
		} catch (err) {
			setRowError(err instanceof Error ? err.message : t.inbox.activateFailed);
		} finally {
			setBusyIds((prev) => {
				const next = new Set(prev);
				next.delete(task.id);
				return next;
			});
		}
	}

	return (
		<section className="stack-lg" data-testid="inbox-view">
			<div className="panel">
				<UiHint id="inbox.subtitle" i18nKey="inbox.subtitlePrefix" as="p" className="muted-text">
					{t.inbox.subtitlePrefix}{" "}
					<span className="mono">{formatAlertLevelLabel(defaultAlertLevel, lang)}</span>
				</UiHint>

				<div className="subtab-bar" role="tablist" aria-label={t.inbox.title}>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "quick"}
						data-testid="new-task-mode-quick"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeQuick" : undefined}
						className={`subtab ${mode === "quick" ? "subtab-active" : ""}`}
						onClick={() => setMode("quick")}
					>
						{t.inbox.modeQuick}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "project"}
						data-testid="new-task-mode-project"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeProject" : undefined}
						className={`subtab ${mode === "project" ? "subtab-active" : ""}`}
						onClick={() => setMode("project")}
					>
						{t.inbox.modeProject}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "recurrence"}
						data-testid="new-task-mode-recurrence"
						data-i18n-key={import.meta.env.DEV ? "inbox.modeRecurrence" : undefined}
						className={`subtab ${mode === "recurrence" ? "subtab-active" : ""}`}
						onClick={() => setMode("recurrence")}
					>
						{t.inbox.modeRecurrence}
					</button>
				</div>

				{mode === "quick" ? (
					<form
						onSubmit={(e) => void handleInlineQuickCreate(e)}
						className="stack-md"
						data-testid="inline-quick-create-form"
					>
						<div className="detail-grid">
							<div className="span-2">
								<label
									htmlFor="inline-qc-title"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "inbox.inlineTitleLabel" : undefined}
								>
									{t.inbox.inlineTitleLabel}
								</label>
								<input
									id="inline-qc-title"
									data-testid="inline-qc-title"
									type="text"
									placeholder={t.inbox.inlineTitlePlaceholder}
									value={inlineTitle}
									onChange={(e) => setInlineTitle(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label
									htmlFor="inline-qc-notes"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "inbox.notesLabel" : undefined}
								>
									{t.inbox.notesLabel}
								</label>
								<textarea
									id="inline-qc-notes"
									data-testid="inline-qc-notes"
									rows={2}
									placeholder={t.inbox.notesPlaceholder}
									value={inlineNotes}
									onChange={(e) => setInlineNotes(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<span
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "inbox.area" : undefined}
								>
									{t.inbox.area}
								</span>
								<AreaRadioGroup
									name="inline-qc-area"
									value={inlineAreaId}
									ariaLabel={t.inbox.area}
									testIdPrefix="inline-qc-area"
									onChange={(next) => {
										if (next !== "") setInlineAreaId(next);
									}}
								/>
							</div>

							<div>
								<label
									htmlFor="inline-qc-scheduled"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "inbox.scheduled" : undefined}
								>
									{t.inbox.scheduled}
								</label>
								<DatePicker
									id="inline-qc-scheduled"
									value={inlineScheduled}
									referenceDate={clock.localDate}
									ariaLabel={t.inbox.scheduled}
									onChange={setInlineScheduled}
								/>
							</div>

							<div>
								<DeadlineEditor
									idPrefix="inline-qc-dl"
									value={inlineDeadline}
									referenceDate={clock.localDate}
									onChange={setInlineDeadline}
								/>
							</div>

							{inlineDeadline.kind !== "none" ? (
								<div>
									<label
										htmlFor="inline-qc-lead"
										className="field-label"
										data-i18n-key={import.meta.env.DEV ? "inbox.warningLeadDays" : undefined}
									>
										{t.inbox.warningLeadDays}
									</label>
									<input
										id="inline-qc-lead"
										data-testid="inline-qc-lead"
										type="number"
										min={0}
										value={inlineWarningLeadDays}
										onChange={(e) => setInlineWarningLeadDays(e.target.value)}
									/>
								</div>
							) : null}

							{inlineHasDate ? (
								<div>
									<PopupAlertDotToggle
										id="inline-qc-alert"
										testId="inline-qc-alert"
										enabled={inlinePopupAlert}
										onChange={setInlinePopupAlert}
									/>
								</div>
							) : null}
						</div>

						{inlineError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{inlineError}
							</div>
						) : null}
						{inlineSuccess !== null ? (
							<div className="alert-inline alert-success" role="status">
								{inlineSuccess}
							</div>
						) : null}

						<div className="btn-row-end">
							<button
								type="submit"
								className="btn btn-primary"
								data-testid="inline-qc-submit"
								data-i18n-key={import.meta.env.DEV ? "sharedActions.create" : undefined}
								disabled={inlineSubmitting}
							>
								{inlineSubmitting ? t.inbox.inlineSubmitting : t.inbox.inlineSubmit}
							</button>
						</div>
					</form>
				) : null}

				{mode === "project" ? (
					<form
						onSubmit={(e) => void handleCreateProject(e)}
						className="stack-md"
						data-testid="create-project-form"
					>
						<div className="detail-grid">
							<div className="span-2">
								<label
									htmlFor="proj-title"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.projectTitle" : undefined}
								>
									{t.projects.projectTitle}
								</label>
								<input
									id="proj-title"
									data-testid="proj-create-title"
									type="text"
									value={projTitle}
									onChange={(e) => setProjTitle(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label
									htmlFor="proj-notes"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.projectNotes" : undefined}
								>
									{t.projects.projectNotes}
								</label>
								<textarea
									id="proj-notes"
									data-testid="proj-create-notes"
									rows={2}
									placeholder={t.projects.projectNotesPlaceholder}
									value={projNotes}
									onChange={(e) => setProjNotes(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<span
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.area" : undefined}
								>
									{t.projects.area}
								</span>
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
								<label
									htmlFor="proj-status"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.initialStatus" : undefined}
								>
									{t.projects.initialStatus}
								</label>
								<select
									id="proj-status"
									data-testid="proj-create-status"
									value={projStatus}
									onChange={(e) => setProjStatus(e.target.value as "Active" | "OnHold")}
								>
									<option value="Active">{t.projectStatus.Active}</option>
									<option value="OnHold">{t.projectStatus.OnHold}</option>
								</select>
							</div>

							<div>
								<DeadlineEditor
									idPrefix="proj-dl"
									value={projDeadline}
									referenceDate={clock.localDate}
									onChange={setProjDeadline}
								/>
							</div>

							{projDeadline.kind !== "none" ? (
								<>
									<div>
										<label htmlFor="proj-lead" className="field-label">
											{t.inbox.warningLeadDays}
										</label>
										<input
											id="proj-lead"
											data-testid="proj-create-lead"
											type="number"
											min={0}
											value={projWarningLeadDays}
											onChange={(e) => setProjWarningLeadDays(e.target.value)}
										/>
									</div>
									<div>
										<PopupAlertDotToggle
											id="proj-alert"
											testId="proj-create-alert"
											enabled={projPopupAlert}
											onChange={setProjPopupAlert}
										/>
									</div>
								</>
							) : null}
						</div>

						{projError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{projError}
							</div>
						) : null}
						{projSuccess !== null ? (
							<div className="alert-inline alert-success" role="status">
								{projSuccess}
							</div>
						) : null}

						<div className="btn-row-end">
							<button
								type="submit"
								className="btn btn-primary"
								data-testid="proj-create-submit"
								data-i18n-key={import.meta.env.DEV ? "sharedActions.create" : undefined}
								disabled={projSubmitting}
							>
								{projSubmitting ? t.projects.creating : t.projects.createProjectBtn}
							</button>
						</div>
					</form>
				) : null}

				{mode === "recurrence" ? (
					<form
						onSubmit={(e) => void handleCreateRecurrence(e)}
						className="stack-md"
						data-testid="create-recurrence-form"
					>
						<div className="detail-grid">
							<div className="span-2">
								<label
									htmlFor="rec-title"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.seriesTitle" : undefined}
								>
									{t.projects.seriesTitle}
								</label>
								<div className="btn-row">
									<input
										id="rec-title"
										data-testid="rec-create-title"
										type="text"
										value={recTitle}
										onChange={(e) => setRecTitle(e.target.value)}
									/>
									<DraftPriorityStarButton
										priority={recPriority}
										onToggle={setRecPriority}
										testId="rec-create-priority-star"
									/>
								</div>
							</div>

							<div className="span-2">
								<label
									htmlFor="rec-notes"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.seriesNotes" : undefined}
								>
									{t.projects.seriesNotes}
								</label>
								<textarea
									id="rec-notes"
									data-testid="rec-create-notes"
									rows={2}
									placeholder={t.projects.seriesNotesPlaceholder}
									value={recNotes}
									onChange={(e) => setRecNotes(e.target.value)}
								/>
							</div>

							<div className="span-2">
								<label
									htmlFor="rec-project"
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.project" : undefined}
								>
									{t.projects.project}
								</label>
								<select
									id="rec-project"
									data-testid="rec-create-project"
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

							<div className="span-2">
								<span
									className="field-label"
									data-i18n-key={import.meta.env.DEV ? "projects.area" : undefined}
								>
									{t.projects.area}
									{selectedRecProject !== null ? (
										<UiHint id="inbox.recurrenceAreaDerived" as="span" className="muted-text">
											{" "}
											({t.taskEditor.derivedFromProject(selectedRecProject.title)})
										</UiHint>
									) : null}
								</span>
								<AreaRadioGroup
									name="rec-create-area"
									value={
										selectedRecProject !== null
											? (selectedRecProject.areaId ?? DEFAULT_AREA_ID)
											: recAreaId
									}
									disabled={selectedRecProject !== null}
									ariaLabel={t.projects.area}
									testIdPrefix="rec-create-area"
									onChange={(next) => {
										if (next !== "") setRecAreaId(next);
									}}
								/>
							</div>

							<div>
								<label htmlFor="rec-active" className="field-label">
									{t.recurrenceEditor.activeLabel}
								</label>
								<select
									id="rec-active"
									data-testid="rec-create-active"
									value={recActive ? "true" : "false"}
									onChange={(e) => setRecActive(e.target.value === "true")}
								>
									<option value="true">{t.recurrenceStatus.active}</option>
									<option value="false">{t.recurrenceStatus.inactive}</option>
								</select>
							</div>

							<div>
								<PopupAlertDotToggle
									id="rec-alert"
									testId="rec-create-alert"
									enabled={
										selectedRecProject !== null
											? selectedRecProject.alertLevel === "Critical"
											: recPopupAlert
									}
									disabled={selectedRecProject !== null}
									inheritedHint={
										selectedRecProject !== null
											? t.taskEditor.derivedFromProject(selectedRecProject.title)
											: undefined
									}
									onChange={setRecPopupAlert}
								/>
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

							<div className="span-2">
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
						</div>

						{recError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{recError}
							</div>
						) : null}
						{recSuccess !== null ? (
							<div className="alert-inline alert-success" role="status">
								{recSuccess}
							</div>
						) : null}

						<div className="btn-row-end">
							<button
								type="submit"
								className="btn btn-primary"
								data-testid="rec-create-submit"
								data-i18n-key={import.meta.env.DEV ? "sharedActions.create" : undefined}
								disabled={recSubmitting}
							>
								{recSubmitting ? t.projects.creating : t.projects.createRecurrenceBtn}
							</button>
						</div>
					</form>
				) : null}
			</div>

			{mode === "quick" ? (
				<div className="panel" data-testid="inbox-tasks-section">
					<div className="panel-header">
						<h3>{t.inbox.inboxListHeading(inboxTasks.length)}</h3>
						<input
							type="search"
							aria-label={t.inbox.searchLabel}
							placeholder={t.inbox.searchPlaceholder}
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							className="search-input"
						/>
					</div>

					{rowError !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{rowError}
						</div>
					) : null}

					<PaginatedList
						items={inboxTasks}
						emptyText={t.inbox.emptyText}
						getKey={(tItem) => tItem.id}
						renderItem={(task) => {
							const proj = task.projectId !== null ? projectById.get(task.projectId) : undefined;
							const effectiveAreaId = task.projectId !== null ? (proj?.areaId ?? null) : task.areaId;
							const area = effectiveAreaId !== null ? areaById.get(effectiveAreaId) : undefined;
							const isBusy = busyIds.has(task.id);

							return (
								<div
									className="task-card task-card-clickable"
									role="button"
									tabIndex={0}
									data-testid={`inbox-item-${task.id}`}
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
											<div className="task-title-block">
												<div className="task-title-line">
													<AlertColorBar alertLevel={task.alertLevel} hasDate={taskHasDate(task)} />
													<span className="task-title">{task.title}</span>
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
												<div className="task-meta-line">
													<span className="mono">
														{t.common.versionPrefix}
														{task.version}
													</span>
													{task.scheduled !== null ? (
														<span>
															{t.inbox.scheduledLabel}: {formatLocalDate(task.scheduled, lang)}
														</span>
													) : null}
													{task.committedForDate !== null ? (
														<span>
															{t.inbox.committedLabel}: {formatLocalDate(task.committedForDate, lang)}
														</span>
													) : null}
													{task.hardDeadline !== null ? (
														<span>
															{t.inbox.dueLabel}: {formatDeadline(task.hardDeadline, clock, lang)}
														</span>
													) : null}
												</div>
											</div>
										</div>
										<div className="btn-row" onClick={(e) => e.stopPropagation()}>
											<button
												type="button"
												className="btn btn-primary btn-sm"
												data-i18n-key={import.meta.env.DEV ? "sharedActions.setActive" : undefined}
												disabled={isBusy}
												onClick={() => void handleQuickActivate(task)}
											>
												{t.inbox.sendToActive}
											</button>
											<PriorityStarButton
												task={task}
												onTogglePriority={onTogglePriority}
												disabled={isBusy}
											/>
										</div>
									</div>
								</div>
							);
						}}
					/>
				</div>
			) : null}
		</section>
	);
}
