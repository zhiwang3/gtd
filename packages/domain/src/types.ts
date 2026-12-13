export type Result<T, E = DomainError> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
	return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
	return { ok: false, error };
}

export type DomainErrorCode =
	| "INVALID_INPUT"
	| "INVALID_ID"
	| "INVALID_DATE"
	| "INVALID_TIMESTAMP"
	| "INVALID_TIMEZONE"
	| "INVALID_TIME_HM"
	| "INVALID_TAG"
	| "NOT_FOUND"
	| "CONFLICT"
	| "ILLEGAL_TRANSITION"
	| "INVARIANT_VIOLATION"
	| "CYCLE_DETECTED"
	| "PROPOSAL_NOT_CONFIRMED"
	| "DISPOSITION_REQUIRED"
	| "SERIES_ACTION_REQUIRED"
	| "SUCCESSOR_CONFLICT";

export interface DomainError {
	readonly code: DomainErrorCode;
	readonly message: string;
	readonly field?: string | undefined;
	readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export type InvariantCode =
	| "INV-01"
	| "INV-02"
	| "INV-03"
	| "INV-04"
	| "INV-05"
	| "INV-06"
	| "INV-07"
	| "INV-08"
	| "INV-09"
	| "INV-10";

export interface InvariantViolation {
	readonly invariant: InvariantCode;
	readonly message: string;
	readonly entityId?: string | undefined;
}

export type InvariantCheckResult =
	| { readonly ok: true; readonly violations: readonly [] }
	| { readonly ok: false; readonly violations: readonly InvariantViolation[] };

export type TaskId = string & { readonly __brand: "TaskId" };
export type ProjectId = string & { readonly __brand: "ProjectId" };
export type AreaId = string & { readonly __brand: "AreaId" };
export type RecurrenceRuleId = string & { readonly __brand: "RecurrenceRuleId" };
export type TagSlug = string & { readonly __brand: "TagSlug" };
export type PlainDate = string & { readonly __brand: "PlainDate" };
export type IsoUtc = string & { readonly __brand: "IsoUtc" };
export type IanaTimeZone = string & { readonly __brand: "IanaTimeZone" };
export type LocalTimeHM = string & { readonly __brand: "LocalTimeHM" };

export const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const TAG_SLUG_RE = /^@?[a-z0-9][a-z0-9_-]{0,63}$/;
const PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_UTC_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;
const LOCAL_TIME_HM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const IANA_TZ_SHAPE_RE =
	/^(?:UTC|GMT|Etc\/[A-Za-z0-9_+-]+|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,2})$/;

const validatedTimeZones = new Set<string>();

function isValidEntityId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= 256 &&
		value.trim() === value &&
		!CONTROL_CHARS_RE.test(value)
	);
}

export function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
	switch (month) {
		case 1:
		case 3:
		case 5:
		case 7:
		case 8:
		case 10:
		case 12:
			return 31;
		case 4:
		case 6:
		case 9:
		case 11:
			return 30;
		case 2:
			return isLeapYear(year) ? 29 : 28;
		default:
			return 0;
	}
}

export function isTaskId(value: unknown): value is TaskId {
	return isValidEntityId(value);
}

export function parseTaskId(raw: unknown, field = "taskId"): Result<TaskId, DomainError> {
	if (!isTaskId(raw)) {
		return err({ code: "INVALID_ID", message: "TaskId must be a non-empty trimmed string.", field });
	}
	return ok(raw);
}
export const asTaskId = parseTaskId;

export function isProjectId(value: unknown): value is ProjectId {
	return isValidEntityId(value);
}

export function parseProjectId(raw: unknown, field = "projectId"): Result<ProjectId, DomainError> {
	if (!isProjectId(raw)) {
		return err({ code: "INVALID_ID", message: "ProjectId must be a non-empty trimmed string.", field });
	}
	return ok(raw);
}
export const asProjectId = parseProjectId;

export function isAreaId(value: unknown): value is AreaId {
	return isValidEntityId(value);
}

export function parseAreaId(raw: unknown, field = "areaId"): Result<AreaId, DomainError> {
	if (!isAreaId(raw)) {
		return err({ code: "INVALID_ID", message: "AreaId must be a non-empty trimmed string.", field });
	}
	return ok(raw);
}
export const asAreaId = parseAreaId;

export function isRecurrenceRuleId(value: unknown): value is RecurrenceRuleId {
	return isValidEntityId(value);
}

export function parseRecurrenceRuleId(
	raw: unknown,
	field = "recurrenceRuleId",
): Result<RecurrenceRuleId, DomainError> {
	if (!isRecurrenceRuleId(raw)) {
		return err({
			code: "INVALID_ID",
			message: "RecurrenceRuleId must be a non-empty trimmed string.",
			field,
		});
	}
	return ok(raw);
}
export const asRecurrenceRuleId = parseRecurrenceRuleId;

export function isTagSlug(value: unknown): value is TagSlug {
	return typeof value === "string" && TAG_SLUG_RE.test(value);
}

export function parseTagSlug(raw: unknown, field = "tag"): Result<TagSlug, DomainError> {
	if (!isTagSlug(raw)) {
		return err({
			code: "INVALID_TAG",
			message: "TagSlug must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.",
			field,
		});
	}
	return ok(raw);
}
export const asTagSlug = parseTagSlug;

export function isPlainDate(value: unknown): value is PlainDate {
	if (typeof value !== "string") {
		return false;
	}
	const match = PLAIN_DATE_RE.exec(value);
	if (match === null) {
		return false;
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12) {
		return false;
	}
	const maxDay = daysInMonth(year, month);
	return day >= 1 && day <= maxDay;
}

export function parsePlainDate(raw: unknown, field = "date"): Result<PlainDate, DomainError> {
	if (!isPlainDate(raw)) {
		return err({
			code: "INVALID_DATE",
			message: "PlainDate must be a valid calendar date in YYYY-MM-DD format.",
			field,
		});
	}
	return ok(raw);
}
export const asPlainDate = parsePlainDate;

export function isIsoUtc(value: unknown): value is IsoUtc {
	if (typeof value !== "string") {
		return false;
	}
	const match = ISO_UTC_RE.exec(value);
	if (match === null) {
		return false;
	}
	const datePart = match[1];
	const hour = Number(match[2]);
	const minute = Number(match[3]);
	const second = Number(match[4]);
	if (!isPlainDate(datePart)) {
		return false;
	}
	if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
		return false;
	}
	return Number.isFinite(Date.parse(value));
}

export function parseIsoUtc(raw: unknown, field = "utc"): Result<IsoUtc, DomainError> {
	if (!isIsoUtc(raw)) {
		return err({
			code: "INVALID_TIMESTAMP",
			message: "IsoUtc must be a valid ISO-8601 UTC timestamp ending in Z.",
			field,
		});
	}
	return ok(raw);
}
export const asIsoUtc = parseIsoUtc;

export function isIanaTimeZone(value: unknown): value is IanaTimeZone {
	if (typeof value !== "string") {
		return false;
	}
	if (validatedTimeZones.has(value)) {
		return true;
	}
	if (!IANA_TZ_SHAPE_RE.test(value)) {
		return false;
	}
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: value });
		validatedTimeZones.add(value);
		return true;
	} catch {
		return false;
	}
}

export function parseIanaTimeZone(raw: unknown, field = "tz"): Result<IanaTimeZone, DomainError> {
	if (!isIanaTimeZone(raw)) {
		return err({
			code: "INVALID_TIMEZONE",
			message: "IanaTimeZone must be a valid IANA time zone identifier.",
			field,
		});
	}
	return ok(raw);
}
export const asIanaTimeZone = parseIanaTimeZone;

export function isLocalTimeHM(value: unknown): value is LocalTimeHM {
	return typeof value === "string" && LOCAL_TIME_HM_RE.test(value);
}

export function parseLocalTimeHM(raw: unknown, field = "timeHM"): Result<LocalTimeHM, DomainError> {
	if (!isLocalTimeHM(raw)) {
		return err({
			code: "INVALID_TIME_HM",
			message: "LocalTimeHM must be in HH:MM format from 00:00 to 23:59.",
			field,
		});
	}
	return ok(raw);
}
export const asLocalTimeHM = parseLocalTimeHM;

function mustParseLocalTimeHM(raw: string): LocalTimeHM {
	const parsed = parseLocalTimeHM(raw);
	if (!parsed.ok) {
		throw new Error(parsed.error.message);
	}
	return parsed.value;
}

export type AnchoredDeadline =
	| { readonly kind: "date"; readonly date: PlainDate; readonly tz: IanaTimeZone }
	| { readonly kind: "instant"; readonly utc: IsoUtc; readonly originTz: IanaTimeZone };

export type DropReason = "cancelled" | "handed_off" | "superseded";

export type TaskLifecycle =
	| { readonly status: "Inbox" }
	| { readonly status: "Active" }
	| {
			readonly status: "InProgress";
			readonly stateEnteredAt: IsoUtc;
			readonly timeboxBaselineAt: IsoUtc;
	  }
	| {
			readonly status: "Waiting";
			readonly waitingOn: string;
			readonly waitingSince: IsoUtc;
			readonly followUpAt: IsoUtc | null;
	  }
	| {
			readonly status: "Someday";
			readonly parkedAt: IsoUtc;
			readonly lastReviewedAt: IsoUtc | null;
	  }
	| { readonly status: "Done"; readonly completedAt: IsoUtc }
	| { readonly status: "Skipped"; readonly skippedAt: IsoUtc }
	| { readonly status: "Dropped"; readonly droppedAt: IsoUtc; readonly dropReason: DropReason };

export type TaskStatus = TaskLifecycle["status"];
export type DerivedAvailability = "ProjectOnHold" | "DependencyBroken" | "Blocked" | "Deferred" | "Ready";
export type AlertTriggerKind =
	| "HardDeadline"
	| "WarningLead"
	| "WaitingFollowUp"
	| "ScheduledDue"
	| "TimeboxExceeded";
export type AlertLevel = "Silent" | "Nudge" | "Critical";
export type Priority = "P1" | "P2" | "P3";
export type ProjectStatus = "Active" | "OnHold" | "Completed" | "Dropped";
export type RecurrenceMode = "StrictCalendar" | "CatchUpCalendar" | "FromCompletion";
export type RecurrenceAnchorField = "scheduled" | "hardDeadline" | "deferUntil";
export type RecurrenceUnit = "day" | "week" | "month" | "year";
export type AlertDeliveryStatus = "pending" | "sent" | "failed";

export interface Area {
	readonly id: AreaId;
	readonly name: string;
	readonly description: string;
	readonly version: number;
	readonly conflictOf: AreaId | null;
	readonly deletedAt: IsoUtc | null;
	readonly createdAt: IsoUtc;
	readonly updatedAt: IsoUtc;
}

export interface Project {
	readonly id: ProjectId;
	readonly title: string;
	readonly notes: string;
	readonly status: ProjectStatus;
	readonly areaId: AreaId | null;
	readonly internalTargetDate: PlainDate | null;
	readonly hardDeadline: AnchoredDeadline | null;
	readonly warningLeadDays: number | null;
	readonly alertLevel: AlertLevel;
	readonly completedAt: IsoUtc | null;
	readonly droppedAt: IsoUtc | null;
	readonly version: number;
	readonly conflictOf: ProjectId | null;
	readonly deletedAt: IsoUtc | null;
	readonly createdAt: IsoUtc;
	readonly updatedAt: IsoUtc;
}

export type RecurrenceDeadlineSpec =
	| { readonly kind: "date"; readonly tz: IanaTimeZone }
	| { readonly kind: "instant"; readonly localTimeHMS: string; readonly originTz: IanaTimeZone };

export interface RecurrenceRelativeOffsets {
	readonly deferOffsetDays: number | null;
	readonly scheduledOffsetDays: number | null;
	readonly deadlineOffsetDays: number | null;
}

export interface RecurrenceRule {
	readonly id: RecurrenceRuleId;
	readonly title: string;
	readonly notes: string;
	readonly mode: RecurrenceMode;
	readonly anchorField: RecurrenceAnchorField;
	readonly anchorDate: PlainDate;
	readonly every: number;
	readonly unit: RecurrenceUnit;
	readonly relativeOffsets: RecurrenceRelativeOffsets;
	readonly deadlineSpec: RecurrenceDeadlineSpec | null;
	readonly anchorTz: IanaTimeZone | null;
	readonly projectId: ProjectId | null;
	readonly areaId: AreaId | null;
	readonly tags: readonly TagSlug[];
	readonly priority: Priority;
	readonly estimatedMinutes: number | null;
	readonly timeboxCapMinutes: number | null;
	readonly warningLeadDays: number | null;
	readonly alertLevel: AlertLevel;
	readonly lastOccurrenceIndex: number;
	readonly active: boolean;
	readonly version: number;
	readonly conflictOf: RecurrenceRuleId | null;
	readonly deletedAt: IsoUtc | null;
	readonly deletedByProjectId?: ProjectId | null | undefined;
	readonly createdAt: IsoUtc;
	readonly updatedAt: IsoUtc;
}

export interface NextOccurrenceSpec {
	readonly ruleId: RecurrenceRuleId;
	readonly occurrenceIndex: number;
	readonly anchorField: RecurrenceAnchorField;
	readonly anchorDate: PlainDate;
	readonly deferUntil: PlainDate | null;
	readonly scheduled: PlainDate | null;
	readonly hardDeadline: AnchoredDeadline | null;
	readonly projectId: ProjectId | null;
	readonly areaId: AreaId | null;
	readonly title: string;
	readonly notes: string;
	readonly tags: readonly TagSlug[];
	readonly priority: Priority;
	readonly estimatedMinutes: number | null;
	readonly timeboxCapMinutes: number | null;
	readonly warningLeadDays: number | null;
	readonly alertLevel: AlertLevel;
}

export interface Task {
	readonly id: TaskId;
	readonly title: string;
	readonly notes: string;
	readonly lifecycle: TaskLifecycle;
	readonly projectId: ProjectId | null;
	readonly areaId: AreaId | null;
	readonly tags: readonly TagSlug[];
	readonly priority: Priority;
	readonly estimatedMinutes: number | null;
	readonly timeboxCapMinutes: number | null;
	readonly deferUntil: PlainDate | null;
	readonly scheduled: PlainDate | null;
	readonly committedForDate: PlainDate | null;
	readonly hardDeadline: AnchoredDeadline | null;
	readonly warningLeadDays: number | null;
	readonly alertLevel: AlertLevel;
	readonly alertEpoch: number;
	readonly firstStartedAt: IsoUtc | null;
	readonly recurrenceRuleId: RecurrenceRuleId | null;
	readonly occurrenceIndex: number | null;
	readonly waitingProjectHoldPaused: boolean;
	readonly version: number;
	readonly conflictOf: TaskId | null;
	readonly deletedAt: IsoUtc | null;
	readonly deletedByProjectId?: ProjectId | null | undefined;
	readonly createdAt: IsoUtc;
	readonly updatedAt: IsoUtc;
}

export interface TaskDependency {
	readonly upstreamTaskId: TaskId;
	readonly downstreamTaskId: TaskId;
}

export interface UserSettings {
	readonly singletonId: 1;
	readonly activeAreaId: AreaId | null;
	readonly vacationMode: boolean;
	readonly todayWipCap: number;
	readonly lookaheadHorizonDays: number;
	readonly inProgressAgingDays: number;
	readonly waitingAgingDays: number;
	readonly somedayReviewDays: number;
	readonly nudgeWindowStart: LocalTimeHM;
	readonly nudgeWindowEnd: LocalTimeHM;
	readonly defaultAlertLevel: AlertLevel;
	readonly alertTickIntervalMs: number;
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
	singletonId: 1,
	activeAreaId: null,
	vacationMode: false,
	todayWipCap: 5,
	lookaheadHorizonDays: 14,
	inProgressAgingDays: 7,
	waitingAgingDays: 7,
	somedayReviewDays: 14,
	nudgeWindowStart: mustParseLocalTimeHM("09:00"),
	nudgeWindowEnd: mustParseLocalTimeHM("21:00"),
	defaultAlertLevel: "Silent",
	alertTickIntervalMs: 15000,
};

export interface AlertState {
	readonly taskId: TaskId;
	readonly triggerKind: AlertTriggerKind;
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly ackedAt: IsoUtc | null;
	readonly snoozedUntil: IsoUtc | null;
	readonly snoozeCount: number;
}

export interface AlertDelivery {
	readonly taskId: TaskId;
	readonly triggerKind: AlertTriggerKind;
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly snoozeCount: number;
	readonly escalationStep: number;
	readonly deliveryStatus: AlertDeliveryStatus;
	readonly attemptCount: number;
	readonly sentAt: IsoUtc | null;
	readonly lastError: string | null;
}

export interface AlertDispatch {
	readonly taskId: TaskId;
	readonly taskTitle: string;
	readonly triggerKind: AlertTriggerKind;
	readonly level: "Nudge" | "Critical";
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly snoozeCount: number;
	readonly escalationStep: number;
	readonly coalescedSteps: readonly number[];
	readonly triggeredAtUtc: IsoUtc;
	readonly nextStepDueAtUtc: IsoUtc | null;
	readonly piercesSuppression: boolean;
}

export interface ClockContext {
	readonly nowUtc: IsoUtc;
	readonly tz: IanaTimeZone;
	readonly localDate: PlainDate;
	readonly localTimeHM: LocalTimeHM;
}

export interface DomainSnapshot {
	readonly areas: readonly Area[];
	readonly projects: readonly Project[];
	readonly recurrenceRules: readonly RecurrenceRule[];
	readonly tasks: readonly Task[];
	readonly dependencies: readonly TaskDependency[];
	readonly settings: UserSettings;
}

export type DomainEntityType =
	| "task"
	| "project"
	| "area"
	| "recurrence_rule"
	| "dependency"
	| "settings"
	| "alert"
	| "proposal"
	| "system";

export interface DomainEventDraft {
	readonly entityType: DomainEntityType;
	readonly entityId: string;
	readonly eventType: string;
	readonly payload: Readonly<Record<string, unknown>>;
	readonly occurredAt: IsoUtc;
}

export interface MutationBundle {
	readonly snapshot: DomainSnapshot;
	readonly events: readonly DomainEventDraft[];
	readonly changedTasks: readonly Task[];
	readonly changedProjects: readonly Project[];
	readonly changedAreas: readonly Area[];
	readonly changedRecurrenceRules: readonly RecurrenceRule[];
	readonly addedDependencies: readonly TaskDependency[];
	readonly removedDependencies: readonly TaskDependency[];
	readonly hardDeletedTaskIds?: readonly TaskId[] | undefined;
	readonly hardDeletedProjectIds?: readonly ProjectId[] | undefined;
	readonly hardDeletedRecurrenceRuleIds?: readonly RecurrenceRuleId[] | undefined;
	readonly settingsChanged: boolean;
}

export interface ProjectBuffer {
	readonly projectId: ProjectId;
	readonly anchorTz: IanaTimeZone;
	readonly anchorDeadlineDate: PlainDate;
	readonly referenceDateInAnchorTz: PlainDate;
	readonly breachUtc: IsoUtc;
	readonly plannedBufferDays: number | null;
	readonly remainingBufferDays: number;
	readonly remainingMs: number;
	readonly isOverdue: boolean;
	readonly isBufferConsumed: boolean;
}

export type SeriesEndAction = "advance_next" | "end_series";
export type ProjectChildDisposition = "complete_remaining" | "drop_remaining" | "detach";
export type ProjectRecurrenceDisposition = "end_series" | "detach";

export interface TaskEditableFields {
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly projectId?: ProjectId | null | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly tags?: readonly TagSlug[] | undefined;
	readonly priority?: Priority | undefined;
	readonly estimatedMinutes?: number | null | undefined;
	readonly timeboxCapMinutes?: number | null | undefined;
	readonly deferUntil?: PlainDate | null | undefined;
	readonly scheduled?: PlainDate | null | undefined;
	readonly committedForDate?: PlainDate | null | undefined;
	readonly hardDeadline?: AnchoredDeadline | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export type OverdueTriageAction =
	| {
			readonly kind: "reschedule";
			readonly committedForDate?: PlainDate | null | undefined;
			readonly scheduled?: PlainDate | null | undefined;
			readonly deferUntil?: PlainDate | null | undefined;
			readonly hardDeadline?: AnchoredDeadline | null | undefined;
			readonly followUpAt?: IsoUtc | null | undefined;
			readonly activateIfWaiting?: boolean | undefined;
	  }
	| { readonly kind: "defer"; readonly deferUntil: PlainDate }
	| { readonly kind: "wait"; readonly waitingOn: string; readonly followUpAt?: IsoUtc | null | undefined }
	| { readonly kind: "someday" }
	| { readonly kind: "done"; readonly nextOccurrenceTaskId?: TaskId | undefined }
	| { readonly kind: "skip"; readonly nextOccurrenceTaskId?: TaskId | undefined }
	| {
			readonly kind: "drop";
			readonly dropReason: DropReason;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly nextOccurrenceTaskId?: TaskId | undefined;
	  };

export interface OverdueTriageItem {
	readonly taskId: TaskId;
	readonly action: OverdueTriageAction;
}

export type TaskConflictResolution = "keep_original" | "overwrite_original" | "merge";

export interface TaskMergePatch extends TaskEditableFields {
	readonly lifecycle?: TaskLifecycle | undefined;
}

export interface ConflictIncomingPayload extends TaskEditableFields {
	readonly lifecycle?: TaskLifecycle | undefined;
	readonly waitingProjectHoldPaused?: boolean | undefined;
}

export type TaskCommand =
	| ({
			readonly kind: "CaptureTask";
			readonly id: TaskId;
			readonly title: string;
			readonly recurrenceRuleId?: RecurrenceRuleId | null | undefined;
			readonly occurrenceIndex?: number | null | undefined;
	  } & Omit<TaskEditableFields, "title">)
	| ({
			readonly kind: "UpdateTask";
			readonly taskId: TaskId;
			readonly waitingOn?: string | undefined;
			readonly followUpAt?: IsoUtc | null | undefined;
			readonly resetWaitingSince?: boolean | undefined;
	  } & TaskEditableFields)
	| {
			readonly kind: "TransitionTask";
			readonly taskId: TaskId;
			readonly targetStatus: TaskStatus;
			readonly waitingOn?: string | undefined;
			readonly followUpAt?: IsoUtc | null | undefined;
			readonly dropReason?: DropReason | undefined;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly supersedeOpenSuccessor?: boolean | undefined;
			readonly nextOccurrenceTaskId?: TaskId | undefined;
	  }
	| {
			readonly kind: "ExtendTimebox";
			readonly taskId: TaskId;
			readonly newTimeboxCapMinutes?: number | null | undefined;
	  }
	| {
			readonly kind: "CommitForToday";
			readonly taskId: TaskId;
			readonly committedForDate?: PlainDate | null | undefined;
	  }
	| {
			readonly kind: "BatchOverdueTriage";
			readonly items: readonly OverdueTriageItem[];
	  }
	| {
			readonly kind: "AddDependency";
			readonly upstreamTaskId: TaskId;
			readonly downstreamTaskId: TaskId;
	  }
	| {
			readonly kind: "RemoveDependency";
			readonly upstreamTaskId: TaskId;
			readonly downstreamTaskId: TaskId;
	  }
	| {
			readonly kind: "ReviewSomedayTask";
			readonly taskId: TaskId;
	  }
	| {
			readonly kind: "SoftDeleteTask";
			readonly taskId: TaskId;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly nextOccurrenceTaskId?: TaskId | undefined;
	  }
	| {
			readonly kind: "RestoreTask";
			readonly taskId: TaskId;
			readonly supersedeOpenSuccessor?: boolean | undefined;
			readonly restoreToInbox?: boolean | undefined;
	  }
	| {
			readonly kind: "HardDeleteTask";
			readonly taskId: TaskId;
	  }
	| {
			readonly kind: "RecordTaskConflict";
			readonly originalTaskId: TaskId;
			readonly conflictTaskId: TaskId;
			readonly incoming: ConflictIncomingPayload;
	  }
	| {
			readonly kind: "ResolveConflict";
			readonly originalTaskId: TaskId;
			readonly conflictTaskId: TaskId;
			readonly resolution: TaskConflictResolution;
			readonly mergedFields?: TaskMergePatch | undefined;
	  };

export type ProjectCommand =
	| {
			readonly kind: "CreateProject";
			readonly id: ProjectId;
			readonly title: string;
			readonly notes?: string | undefined;
			readonly status?: "Active" | "OnHold" | undefined;
			readonly areaId?: AreaId | null | undefined;
			readonly internalTargetDate?: PlainDate | null | undefined;
			readonly hardDeadline?: AnchoredDeadline | null | undefined;
			readonly warningLeadDays?: number | null | undefined;
			readonly alertLevel?: AlertLevel | undefined;
	  }
	| {
			readonly kind: "UpdateProject";
			readonly projectId: ProjectId;
			readonly title?: string | undefined;
			readonly notes?: string | undefined;
			readonly areaId?: AreaId | null | undefined;
			readonly internalTargetDate?: PlainDate | null | undefined;
			readonly hardDeadline?: AnchoredDeadline | null | undefined;
			readonly warningLeadDays?: number | null | undefined;
			readonly alertLevel?: AlertLevel | undefined;
	  }
	| {
			readonly kind: "TransitionProject";
			readonly projectId: ProjectId;
			readonly targetStatus: ProjectStatus;
			readonly childDisposition?: ProjectChildDisposition | undefined;
			readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
	  }
	| {
			readonly kind: "SoftDeleteProject";
			readonly projectId: ProjectId;
			readonly childDisposition?: ProjectChildDisposition | undefined;
			readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
	  }
	| {
			readonly kind: "RestoreProject";
			readonly projectId: ProjectId;
	  }
	| {
			readonly kind: "HardDeleteProject";
			readonly projectId: ProjectId;
	  };

export type AreaCommand =
	| {
			readonly kind: "CreateArea";
			readonly id: AreaId;
			readonly name: string;
			readonly description?: string | undefined;
	  }
	| {
			readonly kind: "UpdateArea";
			readonly areaId: AreaId;
			readonly name?: string | undefined;
			readonly description?: string | undefined;
	  }
	| {
			readonly kind: "SoftDeleteArea";
			readonly areaId: AreaId;
	  };

export type SettingsCommand = {
	readonly kind: "UpdateSettings";
	readonly activeAreaId?: AreaId | null | undefined;
	readonly vacationMode?: boolean | undefined;
	readonly todayWipCap?: number | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly inProgressAgingDays?: number | undefined;
	readonly waitingAgingDays?: number | undefined;
	readonly somedayReviewDays?: number | undefined;
	readonly nudgeWindowStart?: LocalTimeHM | undefined;
	readonly nudgeWindowEnd?: LocalTimeHM | undefined;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly alertTickIntervalMs?: number | undefined;
};

export type RecurrenceCommand =
	| {
			readonly kind: "CreateRecurrenceSeries";
			readonly ruleId: RecurrenceRuleId;
			readonly firstTaskId: TaskId;
			readonly title: string;
			readonly notes?: string | undefined;
			readonly mode: RecurrenceMode;
			readonly anchorField: RecurrenceAnchorField;
			readonly anchorDate: PlainDate;
			readonly every: number;
			readonly unit: RecurrenceUnit;
			readonly relativeOffsets?: Partial<RecurrenceRelativeOffsets> | undefined;
			readonly deadlineSpec?: RecurrenceDeadlineSpec | null | undefined;
			readonly anchorTz?: IanaTimeZone | null | undefined;
			readonly projectId?: ProjectId | null | undefined;
			readonly areaId?: AreaId | null | undefined;
			readonly tags?: readonly TagSlug[] | undefined;
			readonly priority?: Priority | undefined;
			readonly estimatedMinutes?: number | null | undefined;
			readonly timeboxCapMinutes?: number | null | undefined;
			readonly warningLeadDays?: number | null | undefined;
			readonly alertLevel?: AlertLevel | undefined;
			readonly deferUntil?: PlainDate | null | undefined;
			readonly scheduled?: PlainDate | null | undefined;
			readonly hardDeadline?: AnchoredDeadline | null | undefined;
	  }
	| {
			readonly kind: "UpdateRecurrenceRule";
			readonly ruleId: RecurrenceRuleId;
			readonly title?: string | undefined;
			readonly notes?: string | undefined;
			readonly mode?: RecurrenceMode | undefined;
			readonly anchorField?: RecurrenceAnchorField | undefined;
			readonly anchorDate?: PlainDate | undefined;
			readonly every?: number | undefined;
			readonly unit?: RecurrenceUnit | undefined;
			readonly projectId?: ProjectId | null | undefined;
			readonly areaId?: AreaId | null | undefined;
			readonly priority?: Priority | undefined;
			readonly alertLevel?: AlertLevel | undefined;
			readonly active?: boolean | undefined;
	  }
	| {
			readonly kind: "SoftDeleteRecurrenceRule";
			readonly ruleId: RecurrenceRuleId;
	  }
	| {
			readonly kind: "RestoreRecurrenceRule";
			readonly ruleId: RecurrenceRuleId;
	  }
	| {
			readonly kind: "HardDeleteRecurrenceRule";
			readonly ruleId: RecurrenceRuleId;
	  };

export type ProposalCommand =
	| { readonly target: "task"; readonly command: TaskCommand }
	| { readonly target: "project"; readonly command: ProjectCommand }
	| { readonly target: "area"; readonly command: AreaCommand }
	| { readonly target: "settings"; readonly command: SettingsCommand }
	| { readonly target: "recurrence"; readonly command: RecurrenceCommand };

export interface CommandProposal {
	readonly id: string;
	readonly proposedBy: "ai" | "automation";
	readonly summary: string;
	readonly proposedAt: IsoUtc;
	readonly command: ProposalCommand;
	readonly status: "pending" | "confirmed" | "rejected";
}

export interface ProposalApproval {
	readonly confirmedByUser: boolean;
	readonly confirmedAt: IsoUtc;
}

export interface ConfirmedProposalResult {
	readonly proposal: CommandProposal;
	readonly bundle: MutationBundle;
}

export interface TodayWindowItem {
	readonly task: Task;
	readonly availability: DerivedAvailability | null;
	readonly effectiveAreaId: AreaId | null;
	readonly matchesActiveArea: boolean;
	readonly isAdvanceCommitment: boolean;
}

export interface TodayScheduledSuggestion {
	readonly task: Task;
	readonly effectiveAreaId: AreaId | null;
	readonly matchesActiveArea: boolean;
	readonly isPastDue: boolean;
	readonly dueKind?: "scheduled" | "hardDeadline" | "waitingFollowUp" | undefined;
}

export interface TodayOverdueItem {
	readonly task: Task;
	readonly committedForDate: PlainDate;
	readonly daysOverdue: number;
	readonly availability: DerivedAvailability | null;
	readonly effectiveAreaId: AreaId | null;
	readonly overdueKind?: "scheduled" | "hardDeadline" | "waitingFollowUp" | undefined;
}

export interface TodayWindow {
	readonly localDate: PlainDate;
	readonly activeAreaId: AreaId | null;
	readonly items: readonly TodayWindowItem[];
	readonly scheduledDueItems: readonly TodayScheduledSuggestion[];
	readonly overdueTriageItems: readonly TodayOverdueItem[];
	readonly wipCount: number;
	readonly wipCap: number;
	readonly wipExceeded: boolean;
}

export interface LookaheadDeadlineItem {
	readonly task: Task;
	readonly breachUtc: IsoUtc;
	readonly anchorDate: PlainDate;
	readonly isOverdue: boolean;
}

export interface LookaheadWarningItem {
	readonly task: Task;
	readonly warningStartUtc: IsoUtc;
	readonly breachUtc: IsoUtc;
	readonly isActiveNow: boolean;
}

export interface LookaheadScheduledItem {
	readonly task: Task;
	readonly scheduled: PlainDate;
	readonly isPastDue: boolean;
}

export interface LookaheadFollowUpItem {
	readonly task: Task;
	readonly followUpAt: IsoUtc;
	readonly isDueNow: boolean;
}

export interface LookaheadWindow {
	readonly localDate: PlainDate;
	readonly horizonEndDate: PlainDate;
	readonly warningLeadItems: readonly LookaheadWarningItem[];
	readonly scheduledItems: readonly LookaheadScheduledItem[];
	readonly hardDeadlineItems: readonly LookaheadDeadlineItem[];
	readonly waitingFollowUpItems: readonly LookaheadFollowUpItem[];
	readonly projectBuffers: readonly ProjectBuffer[];
}

export interface WaitingOnlyProjectEntry {
	readonly project: Project;
	readonly waitingTasks: readonly Task[];
	readonly earliestFollowUpAt: IsoUtc | null;
	readonly ageDays: number;
	readonly thresholdDays: number;
	readonly isAging: boolean;
}

export interface ReviewActiveTaskEntry {
	readonly task: Task;
	readonly ageDays: number;
	readonly thresholdDays: number;
	readonly isAging: boolean;
}

export interface ReviewActiveProjectEntry {
	readonly project: Project;
	readonly latestActivityAt: IsoUtc;
	readonly ageDays: number;
	readonly thresholdDays: number;
	readonly isAging: boolean;
}

export interface ReviewWaitingTaskEntry {
	readonly task: Task;
	readonly ageDays: number;
	readonly thresholdDays: number;
	readonly isAging: boolean;
}

export interface AgingTaskEntry {
	readonly task: Task;
	readonly ageDays: number;
	readonly thresholdDays: number;
}

export interface ReviewWindow {
	readonly localDate: PlainDate;
	readonly stalledProjects: readonly Project[];
	readonly waitingOnlyProjects: readonly WaitingOnlyProjectEntry[];
	readonly dependencyBrokenTasks: readonly Task[];
	readonly blockedBySomedayTasks: readonly Task[];
	readonly agingInProgressTasks: readonly AgingTaskEntry[];
	readonly agingWaitingTasks: readonly AgingTaskEntry[];
	readonly dueSomedayTasks: readonly AgingTaskEntry[];
	readonly unresolvedConflicts: readonly Task[];
	readonly inboxCount: number;
	readonly activePoolTasks: readonly ReviewActiveTaskEntry[];
	readonly activePoolProjects: readonly ReviewActiveProjectEntry[];
	readonly waitingPoolTasks: readonly ReviewWaitingTaskEntry[];
	readonly inactivePoolTasks: readonly Task[];
	readonly inactivePoolProjects: readonly Project[];
	readonly inactivePoolRecurrences: readonly RecurrenceRule[];
}
