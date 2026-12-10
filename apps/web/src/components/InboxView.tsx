import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
	addCalendarDays,
	deadlineBreachUtc,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
	type AlertLevel,
	type AnchoredDeadline,
	type Area,
	type AreaId,
	type ClockContext,
	type IsoUtc,
	type PlainDate,
	type Project,
	type ProjectId,
	type RecurrenceAnchorField,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type RecurrenceUnit,
	type Task,
	type TaskId,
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
	type Translations,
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
import { DateTimePicker } from "./DateTimePicker.js";
import { DeadlineEditor } from "./DeadlineEditor.js";
import { PaginatedList } from "./PaginatedList.js";
import { PopupAlertDotToggle } from "./PopupAlertDotToggle.js";
import { PriorityStarButton } from "./PriorityStarButton.js";
import {
	CANONICAL_CREATE_PROJECT_STATUS_ORDER,
	CANONICAL_CREATE_TASK_STATUS_ORDER,
	CANONICAL_RECURRENCE_STATUS_ORDER,
	StatusRadioGroup,
} from "./StatusRadioGroup.js";
import { UiBadge } from "./UiBadge.js";
import { UiHint } from "./UiHint.js";

type CreationMode = "quick" | "project" | "recurrence";
export type CreateTaskTargetStatus = "Inbox" | "Active" | "Waiting" | "Someday";

export interface CaptureClarifiedTaskPayload {
	readonly capture: CaptureTaskPayload;
	readonly targetStatus: CreateTaskTargetStatus;
	readonly followUpAt?: IsoUtc | null | undefined;
}

export interface InboxViewProps {
	readonly tasks: readonly Task[];
	readonly projects: readonly Project[];
	readonly areas: readonly Area[];
	readonly clock: ClockContext;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly onCaptureTask: (payload: CaptureTaskPayload) => Promise<void>;
	readonly onCaptureClarifiedTask?: ((payload: CaptureClarifiedTaskPayload) => Promise<void>) | undefined;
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

function resolveTaskDestinationLabel(
	params: {
		readonly targetStatus: CreateTaskTargetStatus;
		readonly parentProject: Project | null;
		readonly scheduled: PlainDate | "";
		readonly hardDeadline: AnchoredDeadline | null;
		readonly warningLeadDays: number | null;
		readonly followUpAt: IsoUtc | "";
	},
	clock: ClockContext,
	lookaheadHorizonDays: number,
	inboxT: Translations["inbox"],
): string {
	const { targetStatus, parentProject, scheduled, hardDeadline, warningLeadDays, followUpAt } = params;
	if (targetStatus === "Inbox") {
		return inboxT.destInbox;
	}
	if (targetStatus === "Someday") {
		return inboxT.destReviewInactive;
	}

	const nowMs = Date.parse(clock.nowUtc);
	const todayLocal = clock.localDate;
	const horizonEndDate = addCalendarDays(todayLocal, lookaheadHorizonDays);
	const horizonEndMs = Date.parse(resolveLocalDateTimeInTz(horizonEndDate, "23:59:59", clock.tz));
	const parentOnHold = parentProject?.status === "OnHold";

	if (targetStatus === "Waiting") {
		if (!parentOnHold && followUpAt !== "") {
			const followUpMs = Date.parse(followUpAt);
			const followUpLocalDate = utcToLocalDateTimeInTz(followUpAt, clock.tz).date;
			if (followUpLocalDate < todayLocal || followUpMs < nowMs) {
				return inboxT.destTodayOverdue;
			}
			if (followUpLocalDate === todayLocal) {
				return inboxT.destTodayDue;
			}
			if (followUpMs <= horizonEndMs) {
				return inboxT.destLookaheadFollowUps;
			}
		}
		if (hardDeadline !== null) {
			const breachUtc = deadlineBreachUtc(hardDeadline);
			const breachMs = Date.parse(breachUtc);
			const effDate =
				hardDeadline.kind === "date"
					? hardDeadline.date
					: utcToLocalDateTimeInTz(breachUtc, clock.tz).date;
			if ((hardDeadline.kind === "date" && hardDeadline.date < todayLocal) || breachMs < nowMs) {
				return inboxT.destTodayOverdue;
			}
			if (effDate === todayLocal) {
				return inboxT.destTodayDue;
			}
		}
		return parentOnHold ? inboxT.destReviewInactive : inboxT.destReviewWaiting;
	}

	// Active
	if (hardDeadline !== null) {
		const breachUtc = deadlineBreachUtc(hardDeadline);
		const breachMs = Date.parse(breachUtc);
		const effDate =
			hardDeadline.kind === "date"
				? hardDeadline.date
				: utcToLocalDateTimeInTz(breachUtc, clock.tz).date;
		if ((hardDeadline.kind === "date" && hardDeadline.date < todayLocal) || breachMs < nowMs) {
			return inboxT.destTodayOverdue;
		}
		if (effDate === todayLocal) {
			return inboxT.destTodayDue;
		}
	}

	if (scheduled !== "") {
		if (scheduled < todayLocal) {
			return inboxT.destTodayOverdue;
		}
		if (scheduled === todayLocal && !parentOnHold) {
			return inboxT.destTodayDue;
		}
	}

	if (hardDeadline !== null) {
		const breachUtc = deadlineBreachUtc(hardDeadline);
		const breachMs = Date.parse(breachUtc);
		const effDate =
			hardDeadline.kind === "date"
				? hardDeadline.date
				: utcToLocalDateTimeInTz(breachUtc, clock.tz).date;
		const leadMs = Math.max(0, warningLeadDays ?? 0) * 86_400_000;
		if (effDate > todayLocal && (breachMs <= horizonEndMs || breachMs - leadMs <= horizonEndMs)) {
			return inboxT.destLookahead;
		}
	}

	if (scheduled !== "" && scheduled > todayLocal && scheduled <= horizonEndDate) {
		return inboxT.destLookahead;
	}

	return parentOnHold ? inboxT.destReviewInactive : inboxT.destReviewActive;
}

export function InboxView({
	tasks,
	projects,
	areas,
	clock,
	defaultAlertLevel = "Silent",
	lookaheadHorizonDays = 7,
	onCaptureTask,
	onCaptureClarifiedTask,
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
	const [taskExpanded, setTaskExpanded] = useState(false);
	const [inlineTitle, setInlineTitle] = useState("");
	const [inlineNotes, setInlineNotes] = useState("");
	const [inlineProjectId, setInlineProjectId] = useState("");
	const [inlineStatus, setInlineStatus] = useState<CreateTaskTargetStatus>("Active");
	const [inlineAreaId, setInlineAreaId] = useState<AreaId>(DEFAULT_AREA_ID);
	const [inlinePopupAlert, setInlinePopupAlert] = useState(defaultAlertLevel === "Critical");
	const [inlineScheduled, setInlineScheduled] = useState<PlainDate | "">("");
	const [inlineDeadline, setInlineDeadline] = useState<DeadlineDraft>(() =>
		createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ),
	);
	const [inlineWarningLeadDays, setInlineWarningLeadDays] = useState("");
	const [inlineFollowUpAt, setInlineFollowUpAt] = useState<IsoUtc | "">("");
	const [inlineError, setInlineError] = useState<string | null>(null);
	const [inlineSuccess, setInlineSuccess] = useState<string | null>(null);
	const [inlineSubmitting, setInlineSubmitting] = useState(false);

	// New Project form
	const [projExpanded, setProjExpanded] = useState(false);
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

	const inlineShowScheduling = inlineStatus === "Active" || inlineStatus === "Someday";
	const inlineShowWaiting = inlineStatus === "Waiting";
	const inlineHasDate =
		(inlineShowScheduling && (inlineScheduled !== "" || inlineDeadline.kind !== "none")) ||
		(inlineShowWaiting && inlineFollowUpAt !== "");
	const projHasDate = projDeadline.kind !== "none";

	// Unprocessed inbox list state
	const [search, setSearch] = useState("");
	const [rowError, setRowError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<TaskId>>(() => new Set());

	const liveProjects = useMemo(
		() => projects.filter((p) => p.deletedAt === null && p.conflictOf === null),
		[projects],
	);
	const openProjects = useMemo(
		() => liveProjects.filter((p) => p.status === "Active" || p.status === "OnHold"),
		[liveProjects],
	);
	const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
	const areaById = useMemo(() => new Map(areas.map((a) => [a.id, a])), [areas]);

	const selectedInlineProject =
		inlineProjectId !== "" ? (projectById.get(inlineProjectId as ProjectId) ?? null) : null;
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

		if (!taskExpanded) {
			setInlineError(null);
			setInlineSuccess(null);
			setInlineSubmitting(true);
			try {
				await onCaptureTask({
					title: trimmedTitle,
					areaId: DEFAULT_AREA_ID,
					alertLevel: "Silent",
				});
				setInlineTitle("");
				setInlineSuccess(t.inbox.createdAndRouted(t.inbox.destInbox));
			} catch (err) {
				setInlineError(err instanceof Error ? err.message : t.quickCapture.failed);
			} finally {
				setInlineSubmitting(false);
			}
			return;
		}

		const dlRes = inlineShowScheduling
			? parseDeadlineDraft(inlineDeadline, {
					dateRequired: t.deadline.dateRequiredError,
					instantRequired: t.deadline.instantRequiredError,
				})
			: ({ ok: true, value: null } as const);
		if (!dlRes.ok) {
			setInlineError(dlRes.error);
			setInlineSuccess(null);
			return;
		}
		const leadRes =
			inlineShowScheduling && inlineDeadline.kind !== "none"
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

		const isProjBound = selectedInlineProject !== null;
		const capturePayload: CaptureTaskPayload = {
			title: trimmedTitle,
			...(inlineNotes.trim().length > 0 ? { notes: inlineNotes.trim() } : {}),
			...(isProjBound ? { projectId: selectedInlineProject.id } : { areaId: inlineAreaId }),
			...(!isProjBound
				? { alertLevel: inlineHasDate ? (inlinePopupAlert ? "Critical" : "Nudge") : "Silent" }
				: {}),
			...(inlineShowScheduling && inlineScheduled !== "" ? { scheduled: inlineScheduled } : {}),
			...(inlineShowScheduling && dlRes.value !== null ? { hardDeadline: dlRes.value } : {}),
			...(inlineShowScheduling && inlineDeadline.kind !== "none" && leadRes.value !== null
				? { warningLeadDays: leadRes.value }
				: {}),
		};

		setInlineError(null);
		setInlineSuccess(null);
		setInlineSubmitting(true);
		try {
			if (onCaptureClarifiedTask !== undefined) {
				await onCaptureClarifiedTask({
					capture: capturePayload,
					targetStatus: inlineStatus,
					...(inlineShowWaiting ? { followUpAt: inlineFollowUpAt === "" ? null : inlineFollowUpAt } : {}),
				});
			} else {
				await onCaptureTask(capturePayload);
			}
			const destLabel = resolveTaskDestinationLabel(
				{
					targetStatus: inlineStatus,
					parentProject: selectedInlineProject,
					scheduled: inlineShowScheduling ? inlineScheduled : "",
					hardDeadline: inlineShowScheduling ? dlRes.value : null,
					warningLeadDays: leadRes.value,
					followUpAt: inlineShowWaiting ? inlineFollowUpAt : "",
				},
				clock,
				lookaheadHorizonDays,
				t.inbox,
			);
			setInlineTitle("");
			setInlineNotes("");
			setInlineProjectId("");
			setInlineStatus("Active");
			setInlineAreaId(DEFAULT_AREA_ID);
			setInlinePopupAlert(defaultAlertLevel === "Critical");
			setInlineScheduled("");
			setInlineDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
			setInlineWarningLeadDays("");
			setInlineFollowUpAt("");
			setInlineSuccess(t.inbox.createdAndRouted(destLabel));
		} catch (err) {
			setInlineError(err instanceof Error ? err.message : t.quickCapture.failed);
		} finally {
			setInlineSubmitting(false);
		}
	}

	async function handleCreateProject(e: FormEvent): Promise<void> {
		e.preventDefault();
		const trimmedTitle = projTitle.trim();
		if (trimmedTitle.length === 0) {
			setProjError(t.projects.projectTitleError);
			setProjSuccess(null);
			return;
		}

		if (!projExpanded) {
			setProjError(null);
			setProjSuccess(null);
			setProjSubmitting(true);
			try {
				await onCreateProject({
					title: trimmedTitle,
					status: "Active",
					areaId: DEFAULT_AREA_ID,
					alertLevel: "Silent",
					hardDeadline: null,
				});
				setProjTitle("");
				setProjSuccess(t.inbox.createdAndRouted(t.inbox.destBrowseProjects));
			} catch (err) {
				setProjError(err instanceof Error ? err.message : "Failed to create project.");
			} finally {
				setProjSubmitting(false);
			}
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
				title: trimmedTitle,
				...(projNotes.trim().length > 0 ? { notes: projNotes.trim() } : {}),
				status: projStatus,
				areaId: projAreaId,
				alertLevel: projHasDate ? (projPopupAlert ? "Critical" : "Nudge") : "Silent",
				hardDeadline: dlRes.value,
				...(projDeadline.kind !== "none" && leadRes.value !== null
					? { warningLeadDays: leadRes.value }
					: {}),
			});
			const projDest =
				projStatus === "OnHold"
					? t.inbox.destReviewInactive
					: dlRes.value !== null
						? t.inbox.destLookaheadBuffers
						: t.inbox.destBrowseProjects;
			setProjTitle("");
			setProjNotes("");
			setProjAreaId(DEFAULT_AREA_ID);
			setProjStatus("Active");
			setProjPopupAlert(defaultAlertLevel === "Critical");
			setProjDeadline(createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ));
			setProjWarningLeadDays("");
			setProjSuccess(t.inbox.createdAndRouted(projDest));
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
			const recDest = !recActive ? t.inbox.destReviewInactive : t.inbox.destBrowseRecurrences;
			setRecTitle("");
			setRecNotes("");
			setRecProjectId("");
			setRecAreaId(DEFAULT_AREA_ID);
			setRecPopupAlert(defaultAlertLevel === "Critical");
			setRecActive(true);
			setRecAnchorDate(clock.localDate);
			setRecAnchorField("scheduled");
			setRecEvery("1");
			setRecUnit("week");
			setRecSuccess(t.inbox.createdAndRouted(recDest));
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
						<div className="quick-create-row">
							<input
								id="inline-qc-title"
								data-testid="inline-qc-title"
								className="quick-create-input"
								type="text"
								aria-label={t.inbox.inlineTitleLabel}
								placeholder={t.inbox.inlineTitlePlaceholder}
								value={inlineTitle}
								onChange={(e) => setInlineTitle(e.target.value)}
							/>
							<button
								type="button"
								className={`btn btn-ghost quick-create-expand-btn ${taskExpanded ? "quick-create-expand-btn-open" : ""}`}
								data-testid="inline-qc-expand-toggle"
								aria-expanded={taskExpanded}
								aria-label={taskExpanded ? t.inbox.collapseDetailsAria : t.inbox.expandDetailsAria}
								title={taskExpanded ? t.inbox.collapseDetailsAria : t.inbox.expandDetailsAria}
								onClick={() => setTaskExpanded((prev) => !prev)}
							>
								{taskExpanded ? "▴" : "▾"}
							</button>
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

						{taskExpanded ? (
							<div className="detail-grid quick-create-details" data-testid="inline-qc-details">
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
									<label
										htmlFor="inline-qc-project"
										className="field-label"
										data-i18n-key={import.meta.env.DEV ? "inbox.project" : undefined}
									>
										{t.taskEditor.projectLabel}
									</label>
									<select
										id="inline-qc-project"
										data-testid="inline-qc-project"
										value={inlineProjectId}
										onChange={(e) => setInlineProjectId(e.target.value)}
									>
										<option value="">{t.common.none}</option>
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
										data-i18n-key={import.meta.env.DEV ? "inbox.area" : undefined}
									>
										{t.inbox.area}
										{selectedInlineProject !== null ? (
											<UiHint id="inbox.taskAreaDerived" as="span" className="muted-text">
												{" "}
												({t.taskEditor.derivedFromProject(selectedInlineProject.title)})
											</UiHint>
										) : null}
									</span>
									<AreaRadioGroup
										name="inline-qc-area"
										value={
											selectedInlineProject !== null
												? (selectedInlineProject.areaId ?? DEFAULT_AREA_ID)
												: inlineAreaId
										}
										disabled={selectedInlineProject !== null}
										ariaLabel={t.inbox.area}
										testIdPrefix="inline-qc-area"
										onChange={(next) => {
											if (next !== "") setInlineAreaId(next);
										}}
									/>
								</div>

								<div className="span-2">
									<span
										className="field-label"
										data-i18n-key={import.meta.env.DEV ? "inbox.statusLabel" : undefined}
									>
										{t.inbox.statusLabel}
									</span>
									<StatusRadioGroup
										name="inline-qc-status"
										value={inlineStatus}
										options={CANONICAL_CREATE_TASK_STATUS_ORDER.map((st) => ({
											value: st,
											label: t.taskStatus[st],
										}))}
										ariaLabel={t.inbox.statusLabel}
										testId="inline-qc-status"
										testIdPrefix="inline-qc-status"
										onChange={setInlineStatus}
									/>
								</div>

								{inlineShowScheduling ? (
									<>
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
									</>
								) : null}

								{inlineShowWaiting ? (
									<div className="span-2">
										<label htmlFor="inline-qc-follow-up" className="field-label">
											{t.inbox.followUpAt}
										</label>
										<DateTimePicker
											id="inline-qc-follow-up"
											value={inlineFollowUpAt}
											tz={DEFAULT_BEIJING_TZ}
											referenceDate={clock.localDate}
											ariaLabel={t.inbox.followUpAt}
											onChange={setInlineFollowUpAt}
										/>
									</div>
								) : null}

								{inlineHasDate ? (
									<div>
										<PopupAlertDotToggle
											id="inline-qc-alert"
											testId="inline-qc-alert"
											enabled={
												selectedInlineProject !== null
													? selectedInlineProject.alertLevel === "Critical"
													: inlinePopupAlert
											}
											disabled={selectedInlineProject !== null}
											inheritedHint={
												selectedInlineProject !== null
													? t.taskEditor.derivedFromProject(selectedInlineProject.title)
													: undefined
											}
											onChange={setInlinePopupAlert}
										/>
									</div>
								) : null}
							</div>
						) : null}

						{inlineError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{inlineError}
							</div>
						) : null}
						{inlineSuccess !== null ? (
							<div
								className="alert-inline alert-success"
								role="status"
								data-testid="inline-qc-success"
							>
								{inlineSuccess}
							</div>
						) : null}
					</form>
				) : null}

				{mode === "project" ? (
					<form
						onSubmit={(e) => void handleCreateProject(e)}
						className="stack-md"
						data-testid="create-project-form"
					>
						<div className="quick-create-row">
							<input
								id="proj-title"
								data-testid="proj-create-title"
								className="quick-create-input"
								type="text"
								aria-label={t.projects.projectTitle}
								placeholder={t.inbox.projectTitlePlaceholder}
								value={projTitle}
								onChange={(e) => setProjTitle(e.target.value)}
							/>
							<button
								type="button"
								className={`btn btn-ghost quick-create-expand-btn ${projExpanded ? "quick-create-expand-btn-open" : ""}`}
								data-testid="proj-create-expand-toggle"
								aria-expanded={projExpanded}
								aria-label={projExpanded ? t.inbox.collapseDetailsAria : t.inbox.expandDetailsAria}
								title={projExpanded ? t.inbox.collapseDetailsAria : t.inbox.expandDetailsAria}
								onClick={() => setProjExpanded((prev) => !prev)}
							>
								{projExpanded ? "▴" : "▾"}
							</button>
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

						{projExpanded ? (
							<div className="detail-grid quick-create-details" data-testid="proj-create-details">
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

								<div className="span-2">
									<span
										className="field-label"
										data-i18n-key={import.meta.env.DEV ? "projects.initialStatus" : undefined}
									>
										{t.projects.initialStatus}
									</span>
									<StatusRadioGroup
										name="proj-create-status"
										value={projStatus}
										options={CANONICAL_CREATE_PROJECT_STATUS_ORDER.map((st) => ({
											value: st,
											label: t.projectStatus[st],
										}))}
										ariaLabel={t.projects.initialStatus}
										testId="proj-create-status"
										testIdPrefix="proj-create-status"
										onChange={setProjStatus}
									/>
								</div>

								<div className="span-2">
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
						) : null}

						{projError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{projError}
							</div>
						) : null}
						{projSuccess !== null ? (
							<div
								className="alert-inline alert-success"
								role="status"
								data-testid="proj-create-success"
							>
								{projSuccess}
							</div>
						) : null}
					</form>
				) : null}

				{mode === "recurrence" ? (
					<form
						onSubmit={(e) => void handleCreateRecurrence(e)}
						className="stack-md"
						data-testid="create-recurrence-form"
					>
						<div className="quick-create-row">
							<input
								id="rec-title"
								data-testid="rec-create-title"
								className="quick-create-input"
								type="text"
								aria-label={t.projects.seriesTitle}
								placeholder={t.inbox.recurrenceTitlePlaceholder}
								value={recTitle}
								onChange={(e) => setRecTitle(e.target.value)}
							/>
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

						<div className="detail-grid quick-create-details">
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

							<div className="span-2">
								<span className="field-label">{t.recurrenceEditor.activeLabel}</span>
								<StatusRadioGroup
									name="rec-create-active"
									value={recActive ? "true" : "false"}
									options={CANONICAL_RECURRENCE_STATUS_ORDER.map((val) => ({
										value: val,
										label: val === "true" ? t.recurrenceStatus.active : t.recurrenceStatus.inactive,
									}))}
									ariaLabel={t.recurrenceEditor.activeLabel}
									testId="rec-create-active"
									testIdPrefix="rec-create-active"
									onChange={(next) => setRecActive(next === "true")}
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

							<div>
								<label htmlFor="rec-every" className="field-label">
									{t.projects.everyUnit}
								</label>
								<div className="interval-row">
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
						</div>

						{recError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{recError}
							</div>
						) : null}
						{recSuccess !== null ? (
							<div
								className="alert-inline alert-success"
								role="status"
								data-testid="rec-create-success"
							>
								{recSuccess}
							</div>
						) : null}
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
