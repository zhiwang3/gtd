import type {
	AnchoredDeadlineInput,
	AppImportJsonlOptions,
	BatchOverdueTriageInput,
	CaptureInboxTaskInput,
	CommitForTodayInput,
	ConfirmProposalInput,
	CreateAreaInput,
	CreateProjectInput,
	CreateRecurrenceSeriesInput,
	DependencyMutationInput,
	ExtendTimeboxInput,
	HardDeleteProjectInput,
	HardDeleteRecurrenceRuleInput,
	HardDeleteTaskInput,
	OverdueTriageActionInput,
	OverdueTriageItemInput,
	RecurrenceDeadlineSpecInput,
	ResolveTaskConflictInput,
	RestoreProjectInput,
	RestoreRecurrenceRuleInput,
	RestoreTaskInput,
	ReviewSomedayTaskInput,
	SoftDeleteAreaInput,
	SoftDeleteProjectInput,
	SoftDeleteRecurrenceRuleInput,
	SoftDeleteTaskInput,
	TaskFieldsInput,
	TaskMergePatchInput,
	TransitionProjectInput,
	TransitionTaskInput,
	TriageTaskInput,
	UpdateAreaInput,
	UpdateProjectInput,
	UpdateRecurrenceRuleInput,
	UpdateSettingsInput,
	UpdateTaskInput,
} from "@gtd/app";
import {
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parseLocalTimeHM,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTagSlug,
	parseTaskId,
	type AlertLevel,
	type AlertTriggerKind,
	type AnchoredDeadline,
	type AreaCommand,
	type CommandProposal,
	type DomainEntityType,
	type DropReason,
	type IsoUtc,
	type OverdueTriageAction,
	type OverdueTriageItem,
	type Priority,
	type ProjectChildDisposition,
	type ProjectCommand,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type ProposalCommand,
	type RecurrenceAnchorField,
	type RecurrenceCommand,
	type RecurrenceDeadlineSpec,
	type RecurrenceMode,
	type RecurrenceRelativeOffsets,
	type RecurrenceUnit,
	type SeriesEndAction,
	type SettingsCommand,
	type TagSlug,
	type TaskCommand,
	type TaskConflictResolution,
	type TaskEditableFields,
	type TaskLifecycle,
	type TaskMergePatch,
	type TaskStatus,
} from "@gtd/domain";
import type { ListDomainEventsOptions } from "@gtd/storage";
import type { AckAlertInput, SnoozeAlertInput } from "./alert-engine.js";

export type JsonObject = Record<string, unknown>;

export class HttpBoundaryError extends Error {
	readonly statusCode: number;
	readonly code: string;
	readonly field?: string | undefined;
	readonly details?: Readonly<Record<string, unknown>> | undefined;

	constructor(
		statusCode: number,
		code: string,
		message: string,
		field?: string | undefined,
		details?: Readonly<Record<string, unknown>> | undefined,
	) {
		super(message);
		this.name = "HttpBoundaryError";
		this.statusCode = statusCode;
		this.code = code;
		if (field !== undefined) {
			this.field = field;
		}
		if (details !== undefined) {
			this.details = details;
		}
	}
}

const TASK_STATUSES: readonly TaskStatus[] = [
	"Inbox",
	"Active",
	"InProgress",
	"Waiting",
	"Someday",
	"Done",
	"Skipped",
	"Dropped",
];
const PROJECT_STATUSES: readonly ProjectStatus[] = ["Active", "OnHold", "Completed", "Dropped"];
const PRIORITIES: readonly Priority[] = ["P1", "P2", "P3"];
const ALERT_LEVELS: readonly AlertLevel[] = ["Silent", "Nudge", "Critical"];
const DROP_REASONS: readonly DropReason[] = ["cancelled", "handed_off", "superseded"];
const SERIES_END_ACTIONS: readonly SeriesEndAction[] = ["advance_next", "end_series"];
const PROJECT_CHILD_DISPOSITIONS: readonly ProjectChildDisposition[] = [
	"complete_remaining",
	"drop_remaining",
	"detach",
];
const PROJECT_RECURRENCE_DISPOSITIONS: readonly ProjectRecurrenceDisposition[] = [
	"end_series",
	"detach",
];
const CONFLICT_RESOLUTIONS: readonly TaskConflictResolution[] = [
	"keep_original",
	"overwrite_original",
	"merge",
];
const RECURRENCE_MODES: readonly RecurrenceMode[] = [
	"StrictCalendar",
	"CatchUpCalendar",
	"FromCompletion",
];
const RECURRENCE_ANCHOR_FIELDS: readonly RecurrenceAnchorField[] = [
	"scheduled",
	"hardDeadline",
	"deferUntil",
];
const RECURRENCE_UNITS: readonly RecurrenceUnit[] = ["day", "week", "month", "year"];
const ENTITY_TYPES: readonly DomainEntityType[] = [
	"task",
	"project",
	"area",
	"recurrence_rule",
	"dependency",
	"settings",
	"alert",
	"proposal",
	"system",
];
const ALERT_TRIGGER_KINDS: readonly AlertTriggerKind[] = [
	"HardDeadline",
	"WarningLead",
	"WaitingFollowUp",
	"ScheduledDue",
	"TimeboxExceeded",
];

function badInput(field: string, message: string): never {
	throw new HttpBoundaryError(400, "INVALID_INPUT", message, field);
}

export function isPlainObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function expectPlainObject(value: unknown, field = "body"): JsonObject {
	if (!isPlainObject(value)) {
		throw new HttpBoundaryError(400, "INVALID_BODY", `${field} must be a JSON object.`, field);
	}
	return value;
}

function expectRequiredString(obj: JsonObject, key: string, prefix = ""): string {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (typeof val !== "string") {
		badInput(field, `${field} must be a string.`);
	}
	return val;
}

function expectOptionalString(obj: JsonObject, key: string, prefix = ""): string | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (typeof val !== "string") {
		badInput(field, `${field} must be a string.`);
	}
	return val;
}

function expectOptionalNullableString(
	obj: JsonObject,
	key: string,
	prefix = "",
): string | null | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (val === null) {
		return null;
	}
	if (typeof val !== "string") {
		badInput(field, `${field} must be a string or null.`);
	}
	return val;
}

function expectOptionalBoolean(obj: JsonObject, key: string, prefix = ""): boolean | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (typeof val !== "boolean") {
		badInput(field, `${field} must be a boolean.`);
	}
	return val;
}

function expectRequiredBoolean(obj: JsonObject, key: string, prefix = ""): boolean {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (typeof val !== "boolean") {
		badInput(field, `${field} must be a boolean.`);
	}
	return val;
}

function expectRequiredNumber(obj: JsonObject, key: string, prefix = ""): number {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (typeof val !== "number" || !Number.isFinite(val)) {
		badInput(field, `${field} must be a finite number.`);
	}
	return val;
}

function expectOptionalNumber(obj: JsonObject, key: string, prefix = ""): number | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (typeof val !== "number" || !Number.isFinite(val)) {
		badInput(field, `${field} must be a finite number.`);
	}
	return val;
}

function expectOptionalNullableNumber(
	obj: JsonObject,
	key: string,
	prefix = "",
): number | null | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (val === null) {
		return null;
	}
	if (typeof val !== "number" || !Number.isFinite(val)) {
		badInput(field, `${field} must be a finite number or null.`);
	}
	return val;
}

function expectRequiredEnum<const T extends readonly string[]>(
	obj: JsonObject,
	key: string,
	allowed: T,
	prefix = "",
): T[number] {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (typeof val === "string" && allowed.includes(val)) {
		return val as T[number];
	}
	badInput(field, `${field} must be one of [${allowed.join(", ")}].`);
}

function expectOptionalEnum<const T extends readonly string[]>(
	obj: JsonObject,
	key: string,
	allowed: T,
	prefix = "",
): T[number] | undefined {
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	return expectRequiredEnum(obj, key, allowed, prefix);
}

function expectOptionalStringArray(
	obj: JsonObject,
	key: string,
	prefix = "",
): readonly string[] | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (!Array.isArray(val)) {
		badInput(field, `${field} must be an array of strings.`);
	}
	for (let i = 0; i < val.length; i += 1) {
		if (typeof val[i] !== "string") {
			badInput(`${field}[${i}]`, `${field}[${i}] must be a string.`);
		}
	}
	return val as readonly string[];
}

function expectOptionalAnchoredDeadlineInput(
	obj: JsonObject,
	key: string,
	prefix = "",
): AnchoredDeadlineInput | null | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const val = obj[key];
	if (val === undefined) {
		return undefined;
	}
	if (val === null) {
		return null;
	}
	const dl = expectPlainObject(val, field);
	const kind = expectRequiredEnum(dl, "kind", ["date", "instant"] as const, field);
	if (kind === "date") {
		return {
			kind: "date",
			date: expectOptionalString(dl, "date", field),
			tz: expectOptionalString(dl, "tz", field),
		};
	}
	return {
		kind: "instant",
		utc: expectOptionalString(dl, "utc", field),
		originTz: expectOptionalString(dl, "originTz", field),
	};
}

function parseTaskFieldsBody(obj: JsonObject, prefix = ""): TaskFieldsInput {
	return {
		title: expectOptionalString(obj, "title", prefix),
		notes: expectOptionalString(obj, "notes", prefix),
		projectId: expectOptionalNullableString(obj, "projectId", prefix),
		areaId: expectOptionalNullableString(obj, "areaId", prefix),
		tags: expectOptionalStringArray(obj, "tags", prefix),
		priority: expectOptionalEnum(obj, "priority", PRIORITIES, prefix),
		estimatedMinutes: expectOptionalNullableNumber(obj, "estimatedMinutes", prefix),
		timeboxCapMinutes: expectOptionalNullableNumber(obj, "timeboxCapMinutes", prefix),
		deferUntil: expectOptionalNullableString(obj, "deferUntil", prefix),
		scheduled: expectOptionalNullableString(obj, "scheduled", prefix),
		committedForDate: expectOptionalNullableString(obj, "committedForDate", prefix),
		hardDeadline: expectOptionalAnchoredDeadlineInput(obj, "hardDeadline", prefix),
		warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays", prefix),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS, prefix),
	};
}

function parseTaskLifecycleBody(raw: unknown, field: string): TaskLifecycle {
	const obj = expectPlainObject(raw, field);
	const status = expectRequiredEnum(obj, "status", TASK_STATUSES, field);
	switch (status) {
		case "Inbox":
			return { status: "Inbox" };
		case "Active":
			return { status: "Active" };
		case "InProgress":
			return {
				status: "InProgress",
				stateEnteredAt: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "stateEnteredAt", field), `${field}.stateEnteredAt`),
				),
				timeboxBaselineAt: expectDomain(
					parseIsoUtc(
						expectRequiredString(obj, "timeboxBaselineAt", field),
						`${field}.timeboxBaselineAt`,
					),
				),
			};
		case "Waiting": {
			const rawFollowUp = expectOptionalNullableString(obj, "followUpAt", field);
			return {
				status: "Waiting",
				waitingOn: expectRequiredString(obj, "waitingOn", field),
				waitingSince: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "waitingSince", field), `${field}.waitingSince`),
				),
				followUpAt:
					rawFollowUp === undefined || rawFollowUp === null
						? null
						: expectDomain(parseIsoUtc(rawFollowUp, `${field}.followUpAt`)),
			};
		}
		case "Someday": {
			const rawReviewed = expectOptionalNullableString(obj, "lastReviewedAt", field);
			return {
				status: "Someday",
				parkedAt: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "parkedAt", field), `${field}.parkedAt`),
				),
				lastReviewedAt:
					rawReviewed === undefined || rawReviewed === null
						? null
						: expectDomain(parseIsoUtc(rawReviewed, `${field}.lastReviewedAt`)),
			};
		}
		case "Done":
			return {
				status: "Done",
				completedAt: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "completedAt", field), `${field}.completedAt`),
				),
			};
		case "Skipped":
			return {
				status: "Skipped",
				skippedAt: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "skippedAt", field), `${field}.skippedAt`),
				),
			};
		case "Dropped":
			return {
				status: "Dropped",
				droppedAt: expectDomain(
					parseIsoUtc(expectRequiredString(obj, "droppedAt", field), `${field}.droppedAt`),
				),
				dropReason: expectRequiredEnum(obj, "dropReason", DROP_REASONS, field),
			};
	}
}

function expectDomain<T>(
	res:
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly field?: string | undefined } },
): T {
	if (!res.ok) {
		throw new HttpBoundaryError(400, res.error.code, res.error.message, res.error.field);
	}
	return res.value;
}

export function parseListEventsQuery(searchParams: URLSearchParams): ListDomainEventsOptions {
	let afterSeq: number | undefined;
	const rawAfterSeq = searchParams.get("afterSeq");
	if (rawAfterSeq !== null && rawAfterSeq !== "") {
		if (!/^\d+$/.test(rawAfterSeq)) {
			badInput("afterSeq", "afterSeq must be a non-negative integer.");
		}
		afterSeq = Number(rawAfterSeq);
	}

	let entityType: DomainEntityType | undefined;
	const rawEntityType = searchParams.get("entityType");
	if (rawEntityType !== null && rawEntityType !== "") {
		if (!(ENTITY_TYPES as readonly string[]).includes(rawEntityType)) {
			badInput("entityType", `entityType must be one of [${ENTITY_TYPES.join(", ")}].`);
		}
		entityType = rawEntityType as DomainEntityType;
	}

	const rawEntityId = searchParams.get("entityId");
	const entityId = rawEntityId !== null && rawEntityId !== "" ? rawEntityId : undefined;

	let limit: number | undefined;
	const rawLimit = searchParams.get("limit");
	if (rawLimit !== null && rawLimit !== "") {
		if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
			badInput("limit", "limit must be a positive integer.");
		}
		limit = Number(rawLimit);
	}

	return { afterSeq, entityType, entityId, limit };
}

export function parseCaptureTaskBody(obj: JsonObject): CaptureInboxTaskInput {
	return {
		...parseTaskFieldsBody(obj),
		id: expectOptionalString(obj, "id"),
		title: expectRequiredString(obj, "title"),
		recurrenceRuleId: expectOptionalNullableString(obj, "recurrenceRuleId"),
		occurrenceIndex: expectOptionalNullableNumber(obj, "occurrenceIndex"),
	};
}

export function parseUpdateTaskBody(taskId: string, obj: JsonObject): UpdateTaskInput {
	return {
		taskId,
		...parseTaskFieldsBody(obj),
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		waitingOn: expectOptionalString(obj, "waitingOn"),
		followUpAt: expectOptionalNullableString(obj, "followUpAt"),
		resetWaitingSince: expectOptionalBoolean(obj, "resetWaitingSince"),
	};
}

export function parseTransitionTaskBody(taskId: string, obj: JsonObject): TransitionTaskInput {
	return {
		taskId,
		targetStatus: expectRequiredEnum(obj, "targetStatus", TASK_STATUSES),
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		waitingOn: expectOptionalString(obj, "waitingOn"),
		followUpAt: expectOptionalNullableString(obj, "followUpAt"),
		dropReason: expectOptionalEnum(obj, "dropReason", DROP_REASONS),
		seriesAction: expectOptionalEnum(obj, "seriesAction", SERIES_END_ACTIONS),
		supersedeOpenSuccessor: expectOptionalBoolean(obj, "supersedeOpenSuccessor"),
		nextOccurrenceTaskId: expectOptionalString(obj, "nextOccurrenceTaskId"),
	};
}

export function parseTriageTaskBody(taskId: string, obj: JsonObject): TriageTaskInput {
	return {
		taskId,
		...parseTaskFieldsBody(obj),
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		targetStatus: expectOptionalEnum(obj, "targetStatus", TASK_STATUSES),
		waitingOn: expectOptionalString(obj, "waitingOn"),
		followUpAt: expectOptionalNullableString(obj, "followUpAt"),
		dropReason: expectOptionalEnum(obj, "dropReason", DROP_REASONS),
		seriesAction: expectOptionalEnum(obj, "seriesAction", SERIES_END_ACTIONS),
		supersedeOpenSuccessor: expectOptionalBoolean(obj, "supersedeOpenSuccessor"),
		nextOccurrenceTaskId: expectOptionalString(obj, "nextOccurrenceTaskId"),
	};
}

export function parseExtendTimeboxBody(taskId: string, obj: JsonObject): ExtendTimeboxInput {
	return {
		taskId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		newTimeboxCapMinutes: expectOptionalNullableNumber(obj, "newTimeboxCapMinutes"),
	};
}

export function parseCommitForTodayBody(taskId: string, obj: JsonObject): CommitForTodayInput {
	return {
		taskId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		committedForDate: expectOptionalNullableString(obj, "committedForDate"),
	};
}

export function parseReviewSomedayBody(taskId: string, obj: JsonObject): ReviewSomedayTaskInput {
	return {
		taskId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
	};
}

export function parseSoftDeleteTaskInput(
	taskId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): SoftDeleteTaskInput {
	if (bodyWasEmpty) {
		const rawExpected = query.get("expectedVersion");
		let expectedVersion: number | undefined;
		if (rawExpected !== null && rawExpected !== "") {
			if (!/^\d+$/.test(rawExpected)) {
				badInput("expectedVersion", "expectedVersion must be a positive integer.");
			}
			expectedVersion = Number(rawExpected);
		}
		const rawSeries = query.get("seriesAction");
		let seriesAction: SeriesEndAction | undefined;
		if (rawSeries !== null && rawSeries !== "") {
			if (!(SERIES_END_ACTIONS as readonly string[]).includes(rawSeries)) {
				badInput("seriesAction", `seriesAction must be one of [${SERIES_END_ACTIONS.join(", ")}].`);
			}
			seriesAction = rawSeries as SeriesEndAction;
		}
		const rawNext = query.get("nextOccurrenceTaskId");
		return {
			taskId,
			expectedVersion,
			seriesAction,
			nextOccurrenceTaskId: rawNext !== null && rawNext !== "" ? rawNext : undefined,
		};
	}

	return {
		taskId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		seriesAction: expectOptionalEnum(obj, "seriesAction", SERIES_END_ACTIONS),
		nextOccurrenceTaskId: expectOptionalString(obj, "nextOccurrenceTaskId"),
	};
}

export function parseRestoreTaskBody(taskId: string, obj: JsonObject): RestoreTaskInput {
	return {
		taskId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		supersedeOpenSuccessor: expectOptionalBoolean(obj, "supersedeOpenSuccessor"),
		restoreToInbox: expectOptionalBoolean(obj, "restoreToInbox"),
	};
}

export function parseBatchOverdueTriageBody(obj: JsonObject): BatchOverdueTriageInput {
	const rawItems = obj["items"];
	if (!Array.isArray(rawItems)) {
		badInput("items", "items must be an array.");
	}
	const items: OverdueTriageItemInput[] = new Array<OverdueTriageItemInput>(rawItems.length);
	for (let i = 0; i < rawItems.length; i += 1) {
		const itemPrefix = `items[${i}]`;
		const itemObj = expectPlainObject(rawItems[i], itemPrefix);
		const actionPrefix = `${itemPrefix}.action`;
		const actionObj = expectPlainObject(itemObj["action"], actionPrefix);
		const kind = expectRequiredEnum(
			actionObj,
			"kind",
			["reschedule", "defer", "wait", "someday", "done", "skip", "drop"] as const,
			actionPrefix,
		);

		let action: OverdueTriageActionInput;
		switch (kind) {
			case "reschedule":
				action = {
					kind: "reschedule",
					committedForDate: expectOptionalNullableString(actionObj, "committedForDate", actionPrefix),
					scheduled: expectOptionalNullableString(actionObj, "scheduled", actionPrefix),
					deferUntil: expectOptionalNullableString(actionObj, "deferUntil", actionPrefix),
					hardDeadline: expectOptionalAnchoredDeadlineInput(actionObj, "hardDeadline", actionPrefix),
					followUpAt: expectOptionalNullableString(actionObj, "followUpAt", actionPrefix),
					activateIfWaiting: expectOptionalBoolean(actionObj, "activateIfWaiting", actionPrefix),
				};
				break;
			case "defer":
				action = {
					kind: "defer",
					deferUntil: expectRequiredString(actionObj, "deferUntil", actionPrefix),
				};
				break;
			case "wait":
				action = {
					kind: "wait",
					waitingOn: expectRequiredString(actionObj, "waitingOn", actionPrefix),
					followUpAt: expectOptionalNullableString(actionObj, "followUpAt", actionPrefix),
				};
				break;
			case "someday":
				action = { kind: "someday" };
				break;
			case "done":
				action = {
					kind: "done",
					nextOccurrenceTaskId: expectOptionalString(actionObj, "nextOccurrenceTaskId", actionPrefix),
				};
				break;
			case "skip":
				action = {
					kind: "skip",
					nextOccurrenceTaskId: expectOptionalString(actionObj, "nextOccurrenceTaskId", actionPrefix),
				};
				break;
			case "drop":
				action = {
					kind: "drop",
					dropReason: expectRequiredEnum(actionObj, "dropReason", DROP_REASONS, actionPrefix),
					seriesAction: expectOptionalEnum(actionObj, "seriesAction", SERIES_END_ACTIONS, actionPrefix),
					nextOccurrenceTaskId: expectOptionalString(actionObj, "nextOccurrenceTaskId", actionPrefix),
				};
				break;
		}

		items[i] = {
			taskId: expectRequiredString(itemObj, "taskId", itemPrefix),
			expectedVersion: expectOptionalNumber(itemObj, "expectedVersion", itemPrefix),
			action,
		};
	}

	return { items };
}

export function parseResolveConflictBody(
	originalTaskId: string,
	obj: JsonObject,
): ResolveTaskConflictInput {
	const bodyOriginal = expectOptionalString(obj, "originalTaskId");
	if (bodyOriginal !== undefined && bodyOriginal !== originalTaskId) {
		badInput("originalTaskId", "originalTaskId in body does not match URL path parameter.");
	}
	let mergedFields: TaskMergePatchInput | undefined;
	if (obj["mergedFields"] !== undefined) {
		const patchObj = expectPlainObject(obj["mergedFields"], "mergedFields");
		mergedFields = {
			...parseTaskFieldsBody(patchObj, "mergedFields"),
			lifecycle:
				patchObj["lifecycle"] !== undefined
					? parseTaskLifecycleBody(patchObj["lifecycle"], "mergedFields.lifecycle")
					: undefined,
		};
	}
	return {
		originalTaskId,
		conflictTaskId: expectRequiredString(obj, "conflictTaskId"),
		resolution: expectRequiredEnum(obj, "resolution", CONFLICT_RESOLUTIONS),
		mergedFields,
		expectedOriginalVersion: expectOptionalNumber(obj, "expectedOriginalVersion"),
	};
}

export function parseDependencyBody(
	obj: JsonObject,
	query?: URLSearchParams,
	bodyWasEmpty = false,
): DependencyMutationInput {
	if (bodyWasEmpty && query !== undefined) {
		const upstreamTaskId = query.get("upstreamTaskId");
		const downstreamTaskId = query.get("downstreamTaskId");
		if (upstreamTaskId === null || upstreamTaskId.length === 0) {
			badInput("upstreamTaskId", "upstreamTaskId is required.");
		}
		if (downstreamTaskId === null || downstreamTaskId.length === 0) {
			badInput("downstreamTaskId", "downstreamTaskId is required.");
		}
		return { upstreamTaskId, downstreamTaskId };
	}
	return {
		upstreamTaskId: expectRequiredString(obj, "upstreamTaskId"),
		downstreamTaskId: expectRequiredString(obj, "downstreamTaskId"),
	};
}

export function parseCreateProjectBody(obj: JsonObject): CreateProjectInput {
	return {
		id: expectOptionalString(obj, "id"),
		title: expectRequiredString(obj, "title"),
		notes: expectOptionalString(obj, "notes"),
		status: expectOptionalEnum(obj, "status", ["Active", "OnHold"] as const),
		areaId: expectOptionalNullableString(obj, "areaId"),
		internalTargetDate: expectOptionalNullableString(obj, "internalTargetDate"),
		hardDeadline: expectOptionalAnchoredDeadlineInput(obj, "hardDeadline"),
		warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays"),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS),
	};
}

export function parseUpdateProjectBody(projectId: string, obj: JsonObject): UpdateProjectInput {
	return {
		projectId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		title: expectOptionalString(obj, "title"),
		notes: expectOptionalString(obj, "notes"),
		areaId: expectOptionalNullableString(obj, "areaId"),
		internalTargetDate: expectOptionalNullableString(obj, "internalTargetDate"),
		hardDeadline: expectOptionalAnchoredDeadlineInput(obj, "hardDeadline"),
		warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays"),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS),
	};
}

export function parseTransitionProjectBody(
	projectId: string,
	obj: JsonObject,
): TransitionProjectInput {
	return {
		projectId,
		targetStatus: expectRequiredEnum(obj, "targetStatus", PROJECT_STATUSES),
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		childDisposition: expectOptionalEnum(obj, "childDisposition", PROJECT_CHILD_DISPOSITIONS),
		recurrenceDisposition: expectOptionalEnum(
			obj,
			"recurrenceDisposition",
			PROJECT_RECURRENCE_DISPOSITIONS,
		),
	};
}

export function parseSoftDeleteProjectInput(
	projectId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): SoftDeleteProjectInput {
	if (bodyWasEmpty) {
		const rawExpected = query.get("expectedVersion");
		let expectedVersion: number | undefined;
		if (rawExpected !== null && rawExpected !== "") {
			if (!/^\d+$/.test(rawExpected)) {
				badInput("expectedVersion", "expectedVersion must be a positive integer.");
			}
			expectedVersion = Number(rawExpected);
		}
		const rawChild = query.get("childDisposition");
		let childDisposition: ProjectChildDisposition | undefined;
		if (rawChild !== null && rawChild !== "") {
			if (!(PROJECT_CHILD_DISPOSITIONS as readonly string[]).includes(rawChild)) {
				badInput("childDisposition", "Invalid childDisposition.");
			}
			childDisposition = rawChild as ProjectChildDisposition;
		}
		const rawRec = query.get("recurrenceDisposition");
		let recurrenceDisposition: ProjectRecurrenceDisposition | undefined;
		if (rawRec !== null && rawRec !== "") {
			if (!(PROJECT_RECURRENCE_DISPOSITIONS as readonly string[]).includes(rawRec)) {
				badInput("recurrenceDisposition", "Invalid recurrenceDisposition.");
			}
			recurrenceDisposition = rawRec as ProjectRecurrenceDisposition;
		}
		return { projectId, expectedVersion, childDisposition, recurrenceDisposition };
	}

	return {
		projectId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		childDisposition: expectOptionalEnum(obj, "childDisposition", PROJECT_CHILD_DISPOSITIONS),
		recurrenceDisposition: expectOptionalEnum(
			obj,
			"recurrenceDisposition",
			PROJECT_RECURRENCE_DISPOSITIONS,
		),
	};
}

export function parseRestoreProjectBody(projectId: string, obj: JsonObject): RestoreProjectInput {
	return {
		projectId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
	};
}

export function parseCreateAreaBody(obj: JsonObject): CreateAreaInput {
	return {
		id: expectOptionalString(obj, "id"),
		name: expectRequiredString(obj, "name"),
		description: expectOptionalString(obj, "description"),
	};
}

export function parseUpdateAreaBody(areaId: string, obj: JsonObject): UpdateAreaInput {
	return {
		areaId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		name: expectOptionalString(obj, "name"),
		description: expectOptionalString(obj, "description"),
	};
}

export function parseSoftDeleteAreaInput(
	areaId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): SoftDeleteAreaInput {
	if (bodyWasEmpty) {
		const rawExpected = query.get("expectedVersion");
		let expectedVersion: number | undefined;
		if (rawExpected !== null && rawExpected !== "") {
			if (!/^\d+$/.test(rawExpected)) {
				badInput("expectedVersion", "expectedVersion must be a positive integer.");
			}
			expectedVersion = Number(rawExpected);
		}
		return { areaId, expectedVersion };
	}
	return {
		areaId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
	};
}

function parseRecurrenceDeadlineSpecInputBody(
	obj: JsonObject,
	key: string,
	prefix = "",
): RecurrenceDeadlineSpecInput | null | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const raw = obj[key];
	if (raw === undefined) {
		return undefined;
	}
	if (raw === null) {
		return null;
	}
	const specObj = expectPlainObject(raw, field);
	const kind = expectRequiredEnum(specObj, "kind", ["date", "instant"] as const, field);
	if (kind === "date") {
		return {
			kind: "date",
			tz: expectRequiredString(specObj, "tz", field),
		};
	}
	return {
		kind: "instant",
		localTimeHMS: expectRequiredString(specObj, "localTimeHMS", field),
		originTz: expectRequiredString(specObj, "originTz", field),
	};
}

function parseRelativeOffsetsBody(
	obj: JsonObject,
	key: string,
	prefix = "",
): Partial<RecurrenceRelativeOffsets> | undefined {
	const field = prefix ? `${prefix}.${key}` : key;
	const raw = obj[key];
	if (raw === undefined) {
		return undefined;
	}
	const offsetObj = expectPlainObject(raw, field);
	const deferOffsetDays = expectOptionalNullableNumber(offsetObj, "deferOffsetDays", field);
	const scheduledOffsetDays = expectOptionalNullableNumber(offsetObj, "scheduledOffsetDays", field);
	const deadlineOffsetDays = expectOptionalNullableNumber(offsetObj, "deadlineOffsetDays", field);
	const out: {
		deferOffsetDays?: number | null;
		scheduledOffsetDays?: number | null;
		deadlineOffsetDays?: number | null;
	} = {};
	if (deferOffsetDays !== undefined) {
		out.deferOffsetDays = deferOffsetDays;
	}
	if (scheduledOffsetDays !== undefined) {
		out.scheduledOffsetDays = scheduledOffsetDays;
	}
	if (deadlineOffsetDays !== undefined) {
		out.deadlineOffsetDays = deadlineOffsetDays;
	}
	return out;
}

export function parseCreateRecurrenceBody(obj: JsonObject): CreateRecurrenceSeriesInput {
	return {
		ruleId: expectOptionalString(obj, "ruleId"),
		firstTaskId: expectOptionalString(obj, "firstTaskId"),
		title: expectRequiredString(obj, "title"),
		notes: expectOptionalString(obj, "notes"),
		mode: expectRequiredEnum(obj, "mode", RECURRENCE_MODES),
		anchorField: expectRequiredEnum(obj, "anchorField", RECURRENCE_ANCHOR_FIELDS),
		anchorDate: expectRequiredString(obj, "anchorDate"),
		every: expectRequiredNumber(obj, "every"),
		unit: expectRequiredEnum(obj, "unit", RECURRENCE_UNITS),
		relativeOffsets: parseRelativeOffsetsBody(obj, "relativeOffsets"),
		deadlineSpec: parseRecurrenceDeadlineSpecInputBody(obj, "deadlineSpec"),
		anchorTz: expectOptionalNullableString(obj, "anchorTz"),
		projectId: expectOptionalNullableString(obj, "projectId"),
		areaId: expectOptionalNullableString(obj, "areaId"),
		tags: expectOptionalStringArray(obj, "tags"),
		priority: expectOptionalEnum(obj, "priority", PRIORITIES),
		estimatedMinutes: expectOptionalNullableNumber(obj, "estimatedMinutes"),
		timeboxCapMinutes: expectOptionalNullableNumber(obj, "timeboxCapMinutes"),
		warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays"),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS),
		deferUntil: expectOptionalNullableString(obj, "deferUntil"),
		scheduled: expectOptionalNullableString(obj, "scheduled"),
		hardDeadline: expectOptionalAnchoredDeadlineInput(obj, "hardDeadline"),
	};
}

export function parseUpdateRecurrenceBody(
	ruleId: string,
	obj: JsonObject,
): UpdateRecurrenceRuleInput {
	return {
		ruleId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
		title: expectOptionalString(obj, "title"),
		notes: expectOptionalString(obj, "notes"),
		mode: expectOptionalEnum(obj, "mode", RECURRENCE_MODES),
		anchorField: expectOptionalEnum(obj, "anchorField", RECURRENCE_ANCHOR_FIELDS),
		anchorDate: expectOptionalString(obj, "anchorDate"),
		every: expectOptionalNumber(obj, "every"),
		unit: expectOptionalEnum(obj, "unit", RECURRENCE_UNITS),
		projectId: expectOptionalNullableString(obj, "projectId"),
		areaId: expectOptionalNullableString(obj, "areaId"),
		priority: expectOptionalEnum(obj, "priority", PRIORITIES),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS),
		active: expectOptionalBoolean(obj, "active"),
	};
}

export function parseSoftDeleteRecurrenceInput(
	ruleId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): SoftDeleteRecurrenceRuleInput {
	if (bodyWasEmpty) {
		const rawExpected = query.get("expectedVersion");
		let expectedVersion: number | undefined;
		if (rawExpected !== null && rawExpected !== "") {
			if (!/^\d+$/.test(rawExpected)) {
				badInput("expectedVersion", "expectedVersion must be a positive integer.");
			}
			expectedVersion = Number(rawExpected);
		}
		return { ruleId, expectedVersion };
	}
	return {
		ruleId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
	};
}

export function parseRestoreRecurrenceBody(
	ruleId: string,
	obj: JsonObject,
): RestoreRecurrenceRuleInput {
	return {
		ruleId,
		expectedVersion: expectOptionalNumber(obj, "expectedVersion"),
	};
}

function parseQueryExpectedVersion(
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): number | undefined {
	if (bodyWasEmpty) {
		const rawExpected = query.get("expectedVersion");
		if (rawExpected !== null && rawExpected !== "") {
			if (!/^\d+$/.test(rawExpected)) {
				badInput("expectedVersion", "expectedVersion must be a positive integer.");
			}
			return Number(rawExpected);
		}
		return undefined;
	}
	return expectOptionalNumber(obj, "expectedVersion");
}

export function parseHardDeleteTaskInput(
	taskId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): HardDeleteTaskInput {
	return { taskId, expectedVersion: parseQueryExpectedVersion(obj, query, bodyWasEmpty) };
}

export function parseHardDeleteProjectInput(
	projectId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): HardDeleteProjectInput {
	return { projectId, expectedVersion: parseQueryExpectedVersion(obj, query, bodyWasEmpty) };
}

export function parseHardDeleteRecurrenceInput(
	ruleId: string,
	obj: JsonObject,
	query: URLSearchParams,
	bodyWasEmpty: boolean,
): HardDeleteRecurrenceRuleInput {
	return { ruleId, expectedVersion: parseQueryExpectedVersion(obj, query, bodyWasEmpty) };
}

export function parseUpdateSettingsBody(obj: JsonObject): UpdateSettingsInput {
	return {
		activeAreaId: expectOptionalNullableString(obj, "activeAreaId"),
		vacationMode: expectOptionalBoolean(obj, "vacationMode"),
		todayWipCap: expectOptionalNumber(obj, "todayWipCap"),
		lookaheadHorizonDays: expectOptionalNumber(obj, "lookaheadHorizonDays"),
		inProgressAgingDays: expectOptionalNumber(obj, "inProgressAgingDays"),
		waitingAgingDays: expectOptionalNumber(obj, "waitingAgingDays"),
		somedayReviewDays: expectOptionalNumber(obj, "somedayReviewDays"),
		nudgeWindowStart: expectOptionalString(obj, "nudgeWindowStart"),
		nudgeWindowEnd: expectOptionalString(obj, "nudgeWindowEnd"),
		defaultAlertLevel: expectOptionalEnum(obj, "defaultAlertLevel", ALERT_LEVELS),
		alertTickIntervalMs: expectOptionalNumber(obj, "alertTickIntervalMs"),
	};
}

function parseBrandedOptionalNullable<T>(
	raw: string | null | undefined,
	parser: (v: unknown, field: string) =>
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly field?: string | undefined } },
	field: string,
): T | null | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (raw === null) {
		return null;
	}
	return expectDomain(parser(raw, field));
}

function parseBrandedTags(tags: readonly string[] | undefined, prefix: string): readonly TagSlug[] | undefined {
	if (tags === undefined) {
		return undefined;
	}
	return tags.map((tag, idx) => expectDomain(parseTagSlug(tag, `${prefix}.tags[${idx}]`)));
}

function parseBrandedDeadline(
	raw: AnchoredDeadlineInput | null | undefined,
	field: string,
): AnchoredDeadline | null | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (raw === null) {
		return null;
	}
	if (raw.kind === "date") {
		return {
			kind: "date",
			date: expectDomain(parsePlainDate(raw.date, `${field}.date`)),
			tz: expectDomain(parseIanaTimeZone(raw.tz, `${field}.tz`)),
		};
	}
	return {
		kind: "instant",
		utc: expectDomain(parseIsoUtc(raw.utc, `${field}.utc`)),
		originTz: expectDomain(parseIanaTimeZone(raw.originTz, `${field}.originTz`)),
	};
}

function parseBrandedTaskEditableFields(obj: JsonObject, prefix: string): TaskEditableFields {
	const raw = parseTaskFieldsBody(obj, prefix);
	return {
		title: raw.title,
		notes: raw.notes,
		projectId: parseBrandedOptionalNullable(raw.projectId, parseProjectId, `${prefix}.projectId`),
		areaId: parseBrandedOptionalNullable(raw.areaId, parseAreaId, `${prefix}.areaId`),
		tags: parseBrandedTags(raw.tags, prefix),
		priority: raw.priority,
		estimatedMinutes: raw.estimatedMinutes,
		timeboxCapMinutes: raw.timeboxCapMinutes,
		deferUntil: parseBrandedOptionalNullable(raw.deferUntil, parsePlainDate, `${prefix}.deferUntil`),
		scheduled: parseBrandedOptionalNullable(raw.scheduled, parsePlainDate, `${prefix}.scheduled`),
		committedForDate: parseBrandedOptionalNullable(
			raw.committedForDate,
			parsePlainDate,
			`${prefix}.committedForDate`,
		),
		hardDeadline: parseBrandedDeadline(raw.hardDeadline, `${prefix}.hardDeadline`),
		warningLeadDays: raw.warningLeadDays,
		alertLevel: raw.alertLevel,
	};
}

function parseProposalTaskCommand(obj: JsonObject, prefix: string): TaskCommand {
	const kind = expectRequiredEnum(
		obj,
		"kind",
		[
			"CaptureTask",
			"UpdateTask",
			"TransitionTask",
			"ExtendTimebox",
			"CommitForToday",
			"BatchOverdueTriage",
			"AddDependency",
			"RemoveDependency",
			"ReviewSomedayTask",
			"SoftDeleteTask",
			"RestoreTask",
			"RecordTaskConflict",
			"ResolveConflict",
		] as const,
		prefix,
	);

	switch (kind) {
		case "CaptureTask": {
			const fields = parseBrandedTaskEditableFields(obj, prefix);
			const { title: _ignored, ...restFields } = fields;
			return {
				kind: "CaptureTask",
				id: expectDomain(parseTaskId(expectRequiredString(obj, "id", prefix), `${prefix}.id`)),
				title: expectRequiredString(obj, "title", prefix),
				recurrenceRuleId: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "recurrenceRuleId", prefix),
					parseRecurrenceRuleId,
					`${prefix}.recurrenceRuleId`,
				),
				occurrenceIndex: expectOptionalNullableNumber(obj, "occurrenceIndex", prefix),
				...restFields,
			};
		}
		case "UpdateTask":
			return {
				kind: "UpdateTask",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				waitingOn: expectOptionalString(obj, "waitingOn", prefix),
				followUpAt: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "followUpAt", prefix),
					parseIsoUtc,
					`${prefix}.followUpAt`,
				),
				resetWaitingSince: expectOptionalBoolean(obj, "resetWaitingSince", prefix),
				...parseBrandedTaskEditableFields(obj, prefix),
			};
		case "TransitionTask": {
			const rawNext = expectOptionalString(obj, "nextOccurrenceTaskId", prefix);
			return {
				kind: "TransitionTask",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				targetStatus: expectRequiredEnum(obj, "targetStatus", TASK_STATUSES, prefix),
				waitingOn: expectOptionalString(obj, "waitingOn", prefix),
				followUpAt: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "followUpAt", prefix),
					parseIsoUtc,
					`${prefix}.followUpAt`,
				),
				dropReason: expectOptionalEnum(obj, "dropReason", DROP_REASONS, prefix),
				seriesAction: expectOptionalEnum(obj, "seriesAction", SERIES_END_ACTIONS, prefix),
				supersedeOpenSuccessor: expectOptionalBoolean(obj, "supersedeOpenSuccessor", prefix),
				nextOccurrenceTaskId:
					rawNext !== undefined
						? expectDomain(parseTaskId(rawNext, `${prefix}.nextOccurrenceTaskId`))
						: undefined,
			};
		}
		case "ExtendTimebox":
			return {
				kind: "ExtendTimebox",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				newTimeboxCapMinutes: expectOptionalNullableNumber(obj, "newTimeboxCapMinutes", prefix),
			};
		case "CommitForToday":
			return {
				kind: "CommitForToday",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				committedForDate: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "committedForDate", prefix),
					parsePlainDate,
					`${prefix}.committedForDate`,
				),
			};
		case "BatchOverdueTriage": {
			const parsedBatch = parseBatchOverdueTriageBody(obj);
			const items: OverdueTriageItem[] = parsedBatch.items.map((item, idx) => {
				const itemPrefix = `${prefix}.items[${idx}]`;
				const taskId = expectDomain(parseTaskId(item.taskId, `${itemPrefix}.taskId`));
				let action: OverdueTriageAction;
				switch (item.action.kind) {
					case "reschedule":
						action = {
							kind: "reschedule",
							committedForDate: parseBrandedOptionalNullable(
								item.action.committedForDate,
								parsePlainDate,
								`${itemPrefix}.action.committedForDate`,
							),
							scheduled: parseBrandedOptionalNullable(
								item.action.scheduled,
								parsePlainDate,
								`${itemPrefix}.action.scheduled`,
							),
							deferUntil: parseBrandedOptionalNullable(
								item.action.deferUntil,
								parsePlainDate,
								`${itemPrefix}.action.deferUntil`,
							),
							hardDeadline: parseBrandedDeadline(
								item.action.hardDeadline,
								`${itemPrefix}.action.hardDeadline`,
							),
							followUpAt: parseBrandedOptionalNullable(
								item.action.followUpAt,
								parseIsoUtc,
								`${itemPrefix}.action.followUpAt`,
							),
							activateIfWaiting: item.action.activateIfWaiting,
						};
						break;
					case "defer":
						action = {
							kind: "defer",
							deferUntil: expectDomain(
								parsePlainDate(item.action.deferUntil, `${itemPrefix}.action.deferUntil`),
							),
						};
						break;
					case "wait":
						action = {
							kind: "wait",
							waitingOn: item.action.waitingOn,
							followUpAt: parseBrandedOptionalNullable(
								item.action.followUpAt,
								parseIsoUtc,
								`${itemPrefix}.action.followUpAt`,
							),
						};
						break;
					case "someday":
						action = { kind: "someday" };
						break;
					case "done":
						action = {
							kind: "done",
							nextOccurrenceTaskId:
								item.action.nextOccurrenceTaskId !== undefined
									? expectDomain(
											parseTaskId(
												item.action.nextOccurrenceTaskId,
												`${itemPrefix}.action.nextOccurrenceTaskId`,
											),
										)
									: undefined,
						};
						break;
					case "skip":
						action = {
							kind: "skip",
							nextOccurrenceTaskId:
								item.action.nextOccurrenceTaskId !== undefined
									? expectDomain(
											parseTaskId(
												item.action.nextOccurrenceTaskId,
												`${itemPrefix}.action.nextOccurrenceTaskId`,
											),
										)
									: undefined,
						};
						break;
					case "drop":
						action = {
							kind: "drop",
							dropReason: item.action.dropReason,
							seriesAction: item.action.seriesAction,
							nextOccurrenceTaskId:
								item.action.nextOccurrenceTaskId !== undefined
									? expectDomain(
											parseTaskId(
												item.action.nextOccurrenceTaskId,
												`${itemPrefix}.action.nextOccurrenceTaskId`,
											),
										)
									: undefined,
						};
						break;
				}
				return { taskId, action };
			});
			return { kind: "BatchOverdueTriage", items };
		}
		case "AddDependency":
			return {
				kind: "AddDependency",
				upstreamTaskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "upstreamTaskId", prefix), `${prefix}.upstreamTaskId`),
				),
				downstreamTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "downstreamTaskId", prefix),
						`${prefix}.downstreamTaskId`,
					),
				),
			};
		case "RemoveDependency":
			return {
				kind: "RemoveDependency",
				upstreamTaskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "upstreamTaskId", prefix), `${prefix}.upstreamTaskId`),
				),
				downstreamTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "downstreamTaskId", prefix),
						`${prefix}.downstreamTaskId`,
					),
				),
			};
		case "ReviewSomedayTask":
			return {
				kind: "ReviewSomedayTask",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
			};
		case "SoftDeleteTask": {
			const rawNext = expectOptionalString(obj, "nextOccurrenceTaskId", prefix);
			return {
				kind: "SoftDeleteTask",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				seriesAction: expectOptionalEnum(obj, "seriesAction", SERIES_END_ACTIONS, prefix),
				nextOccurrenceTaskId:
					rawNext !== undefined
						? expectDomain(parseTaskId(rawNext, `${prefix}.nextOccurrenceTaskId`))
						: undefined,
			};
		}
		case "RestoreTask":
			return {
				kind: "RestoreTask",
				taskId: expectDomain(
					parseTaskId(expectRequiredString(obj, "taskId", prefix), `${prefix}.taskId`),
				),
				supersedeOpenSuccessor: expectOptionalBoolean(obj, "supersedeOpenSuccessor", prefix),
				restoreToInbox: expectOptionalBoolean(obj, "restoreToInbox", prefix),
			};
		case "RecordTaskConflict": {
			const incomingObj = expectPlainObject(obj["incoming"], `${prefix}.incoming`);
			return {
				kind: "RecordTaskConflict",
				originalTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "originalTaskId", prefix),
						`${prefix}.originalTaskId`,
					),
				),
				conflictTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "conflictTaskId", prefix),
						`${prefix}.conflictTaskId`,
					),
				),
				incoming: {
					...parseBrandedTaskEditableFields(incomingObj, `${prefix}.incoming`),
					lifecycle:
						incomingObj["lifecycle"] !== undefined
							? parseTaskLifecycleBody(incomingObj["lifecycle"], `${prefix}.incoming.lifecycle`)
							: undefined,
					waitingProjectHoldPaused: expectOptionalBoolean(
						incomingObj,
						"waitingProjectHoldPaused",
						`${prefix}.incoming`,
					),
				},
			};
		}
		case "ResolveConflict": {
			let mergedFields: TaskMergePatch | undefined;
			if (obj["mergedFields"] !== undefined) {
				const patchObj = expectPlainObject(obj["mergedFields"], `${prefix}.mergedFields`);
				mergedFields = {
					...parseBrandedTaskEditableFields(patchObj, `${prefix}.mergedFields`),
					lifecycle:
						patchObj["lifecycle"] !== undefined
							? parseTaskLifecycleBody(patchObj["lifecycle"], `${prefix}.mergedFields.lifecycle`)
							: undefined,
				};
			}
			return {
				kind: "ResolveConflict",
				originalTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "originalTaskId", prefix),
						`${prefix}.originalTaskId`,
					),
				),
				conflictTaskId: expectDomain(
					parseTaskId(
						expectRequiredString(obj, "conflictTaskId", prefix),
						`${prefix}.conflictTaskId`,
					),
				),
				resolution: expectRequiredEnum(obj, "resolution", CONFLICT_RESOLUTIONS, prefix),
				mergedFields,
			};
		}
	}
}

function parseProposalProjectCommand(obj: JsonObject, prefix: string): ProjectCommand {
	const kind = expectRequiredEnum(
		obj,
		"kind",
		[
			"CreateProject",
			"UpdateProject",
			"TransitionProject",
			"SoftDeleteProject",
			"RestoreProject",
		] as const,
		prefix,
	);
	switch (kind) {
		case "CreateProject":
			return {
				kind: "CreateProject",
				id: expectDomain(parseProjectId(expectRequiredString(obj, "id", prefix), `${prefix}.id`)),
				title: expectRequiredString(obj, "title", prefix),
				notes: expectOptionalString(obj, "notes", prefix),
				status: expectOptionalEnum(obj, "status", ["Active", "OnHold"] as const, prefix),
				areaId: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "areaId", prefix),
					parseAreaId,
					`${prefix}.areaId`,
				),
				internalTargetDate: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "internalTargetDate", prefix),
					parsePlainDate,
					`${prefix}.internalTargetDate`,
				),
				hardDeadline: parseBrandedDeadline(
					expectOptionalAnchoredDeadlineInput(obj, "hardDeadline", prefix),
					`${prefix}.hardDeadline`,
				),
				warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays", prefix),
				alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS, prefix),
			};
		case "UpdateProject":
			return {
				kind: "UpdateProject",
				projectId: expectDomain(
					parseProjectId(expectRequiredString(obj, "projectId", prefix), `${prefix}.projectId`),
				),
				title: expectOptionalString(obj, "title", prefix),
				notes: expectOptionalString(obj, "notes", prefix),
				areaId: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "areaId", prefix),
					parseAreaId,
					`${prefix}.areaId`,
				),
				internalTargetDate: parseBrandedOptionalNullable(
					expectOptionalNullableString(obj, "internalTargetDate", prefix),
					parsePlainDate,
					`${prefix}.internalTargetDate`,
				),
				hardDeadline: parseBrandedDeadline(
					expectOptionalAnchoredDeadlineInput(obj, "hardDeadline", prefix),
					`${prefix}.hardDeadline`,
				),
				warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays", prefix),
				alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS, prefix),
			};
		case "TransitionProject":
			return {
				kind: "TransitionProject",
				projectId: expectDomain(
					parseProjectId(expectRequiredString(obj, "projectId", prefix), `${prefix}.projectId`),
				),
				targetStatus: expectRequiredEnum(obj, "targetStatus", PROJECT_STATUSES, prefix),
				childDisposition: expectOptionalEnum(
					obj,
					"childDisposition",
					PROJECT_CHILD_DISPOSITIONS,
					prefix,
				),
				recurrenceDisposition: expectOptionalEnum(
					obj,
					"recurrenceDisposition",
					PROJECT_RECURRENCE_DISPOSITIONS,
					prefix,
				),
			};
		case "SoftDeleteProject":
			return {
				kind: "SoftDeleteProject",
				projectId: expectDomain(
					parseProjectId(expectRequiredString(obj, "projectId", prefix), `${prefix}.projectId`),
				),
				childDisposition: expectOptionalEnum(
					obj,
					"childDisposition",
					PROJECT_CHILD_DISPOSITIONS,
					prefix,
				),
				recurrenceDisposition: expectOptionalEnum(
					obj,
					"recurrenceDisposition",
					PROJECT_RECURRENCE_DISPOSITIONS,
					prefix,
				),
			};
		case "RestoreProject":
			return {
				kind: "RestoreProject",
				projectId: expectDomain(
					parseProjectId(expectRequiredString(obj, "projectId", prefix), `${prefix}.projectId`),
				),
			};
	}
}

function parseProposalAreaCommand(obj: JsonObject, prefix: string): AreaCommand {
	const kind = expectRequiredEnum(
		obj,
		"kind",
		["CreateArea", "UpdateArea", "SoftDeleteArea"] as const,
		prefix,
	);
	switch (kind) {
		case "CreateArea":
			return {
				kind: "CreateArea",
				id: expectDomain(parseAreaId(expectRequiredString(obj, "id", prefix), `${prefix}.id`)),
				name: expectRequiredString(obj, "name", prefix),
				description: expectOptionalString(obj, "description", prefix),
			};
		case "UpdateArea":
			return {
				kind: "UpdateArea",
				areaId: expectDomain(
					parseAreaId(expectRequiredString(obj, "areaId", prefix), `${prefix}.areaId`),
				),
				name: expectOptionalString(obj, "name", prefix),
				description: expectOptionalString(obj, "description", prefix),
			};
		case "SoftDeleteArea":
			return {
				kind: "SoftDeleteArea",
				areaId: expectDomain(
					parseAreaId(expectRequiredString(obj, "areaId", prefix), `${prefix}.areaId`),
				),
			};
	}
}

function parseProposalSettingsCommand(obj: JsonObject, prefix: string): SettingsCommand {
	const kind = expectRequiredEnum(obj, "kind", ["UpdateSettings"] as const, prefix);
	const rawStart = expectOptionalString(obj, "nudgeWindowStart", prefix);
	const rawEnd = expectOptionalString(obj, "nudgeWindowEnd", prefix);
	return {
		kind,
		activeAreaId: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "activeAreaId", prefix),
			parseAreaId,
			`${prefix}.activeAreaId`,
		),
		vacationMode: expectOptionalBoolean(obj, "vacationMode", prefix),
		todayWipCap: expectOptionalNumber(obj, "todayWipCap", prefix),
		lookaheadHorizonDays: expectOptionalNumber(obj, "lookaheadHorizonDays", prefix),
		inProgressAgingDays: expectOptionalNumber(obj, "inProgressAgingDays", prefix),
		waitingAgingDays: expectOptionalNumber(obj, "waitingAgingDays", prefix),
		somedayReviewDays: expectOptionalNumber(obj, "somedayReviewDays", prefix),
		nudgeWindowStart:
			rawStart !== undefined
				? expectDomain(parseLocalTimeHM(rawStart, `${prefix}.nudgeWindowStart`))
				: undefined,
		nudgeWindowEnd:
			rawEnd !== undefined
				? expectDomain(parseLocalTimeHM(rawEnd, `${prefix}.nudgeWindowEnd`))
				: undefined,
		defaultAlertLevel: expectOptionalEnum(obj, "defaultAlertLevel", ALERT_LEVELS, prefix),
		alertTickIntervalMs: expectOptionalNumber(obj, "alertTickIntervalMs", prefix),
	};
}

function parseProposalRecurrenceCommand(obj: JsonObject, prefix: string): RecurrenceCommand {
	const kind = expectRequiredEnum(
		obj,
		"kind",
		[
			"CreateRecurrenceSeries",
			"UpdateRecurrenceRule",
			"SoftDeleteRecurrenceRule",
			"RestoreRecurrenceRule",
		] as const,
		prefix,
	);
	if (kind === "UpdateRecurrenceRule") {
		const rawAnchorDate = expectOptionalString(obj, "anchorDate", prefix);
		return {
			kind,
			ruleId: expectDomain(
				parseRecurrenceRuleId(expectRequiredString(obj, "ruleId", prefix), `${prefix}.ruleId`),
			),
			title: expectOptionalString(obj, "title", prefix),
			notes: expectOptionalString(obj, "notes", prefix),
			mode: expectOptionalEnum(obj, "mode", RECURRENCE_MODES, prefix),
			anchorField: expectOptionalEnum(obj, "anchorField", RECURRENCE_ANCHOR_FIELDS, prefix),
			anchorDate:
				rawAnchorDate !== undefined
					? expectDomain(parsePlainDate(rawAnchorDate, `${prefix}.anchorDate`))
					: undefined,
			every: expectOptionalNumber(obj, "every", prefix),
			unit: expectOptionalEnum(obj, "unit", RECURRENCE_UNITS, prefix),
			projectId: parseBrandedOptionalNullable(
				expectOptionalNullableString(obj, "projectId", prefix),
				parseProjectId,
				`${prefix}.projectId`,
			),
			areaId: parseBrandedOptionalNullable(
				expectOptionalNullableString(obj, "areaId", prefix),
				parseAreaId,
				`${prefix}.areaId`,
			),
			priority: expectOptionalEnum(obj, "priority", PRIORITIES, prefix),
			alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS, prefix),
			active: expectOptionalBoolean(obj, "active", prefix),
		};
	}
	if (kind === "SoftDeleteRecurrenceRule" || kind === "RestoreRecurrenceRule") {
		return {
			kind,
			ruleId: expectDomain(
				parseRecurrenceRuleId(expectRequiredString(obj, "ruleId", prefix), `${prefix}.ruleId`),
			),
		};
	}
	const rawSpec = parseRecurrenceDeadlineSpecInputBody(obj, "deadlineSpec", prefix);
	let deadlineSpec: RecurrenceDeadlineSpec | null | undefined;
	if (rawSpec === undefined || rawSpec === null) {
		deadlineSpec = rawSpec;
	} else if (rawSpec.kind === "date") {
		deadlineSpec = {
			kind: "date",
			tz: expectDomain(parseIanaTimeZone(rawSpec.tz, `${prefix}.deadlineSpec.tz`)),
		};
	} else {
		deadlineSpec = {
			kind: "instant",
			localTimeHMS: rawSpec.localTimeHMS,
			originTz: expectDomain(parseIanaTimeZone(rawSpec.originTz, `${prefix}.deadlineSpec.originTz`)),
		};
	}

	return {
		kind,
		ruleId: expectDomain(
			parseRecurrenceRuleId(expectRequiredString(obj, "ruleId", prefix), `${prefix}.ruleId`),
		),
		firstTaskId: expectDomain(
			parseTaskId(expectRequiredString(obj, "firstTaskId", prefix), `${prefix}.firstTaskId`),
		),
		title: expectRequiredString(obj, "title", prefix),
		notes: expectOptionalString(obj, "notes", prefix),
		mode: expectRequiredEnum(obj, "mode", RECURRENCE_MODES, prefix),
		anchorField: expectRequiredEnum(obj, "anchorField", RECURRENCE_ANCHOR_FIELDS, prefix),
		anchorDate: expectDomain(
			parsePlainDate(expectRequiredString(obj, "anchorDate", prefix), `${prefix}.anchorDate`),
		),
		every: expectRequiredNumber(obj, "every", prefix),
		unit: expectRequiredEnum(obj, "unit", RECURRENCE_UNITS, prefix),
		relativeOffsets: parseRelativeOffsetsBody(obj, "relativeOffsets", prefix),
		deadlineSpec,
		anchorTz: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "anchorTz", prefix),
			parseIanaTimeZone,
			`${prefix}.anchorTz`,
		),
		projectId: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "projectId", prefix),
			parseProjectId,
			`${prefix}.projectId`,
		),
		areaId: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "areaId", prefix),
			parseAreaId,
			`${prefix}.areaId`,
		),
		tags: parseBrandedTags(expectOptionalStringArray(obj, "tags", prefix), prefix),
		priority: expectOptionalEnum(obj, "priority", PRIORITIES, prefix),
		estimatedMinutes: expectOptionalNullableNumber(obj, "estimatedMinutes", prefix),
		timeboxCapMinutes: expectOptionalNullableNumber(obj, "timeboxCapMinutes", prefix),
		warningLeadDays: expectOptionalNullableNumber(obj, "warningLeadDays", prefix),
		alertLevel: expectOptionalEnum(obj, "alertLevel", ALERT_LEVELS, prefix),
		deferUntil: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "deferUntil", prefix),
			parsePlainDate,
			`${prefix}.deferUntil`,
		),
		scheduled: parseBrandedOptionalNullable(
			expectOptionalNullableString(obj, "scheduled", prefix),
			parsePlainDate,
			`${prefix}.scheduled`,
		),
		hardDeadline: parseBrandedDeadline(
			expectOptionalAnchoredDeadlineInput(obj, "hardDeadline", prefix),
			`${prefix}.hardDeadline`,
		),
	};
}

export function parseConfirmProposalBody(obj: JsonObject): ConfirmProposalInput {
	const proposalObj = expectPlainObject(obj["proposal"], "proposal");
	const commandObj = expectPlainObject(proposalObj["command"], "proposal.command");
	const target = expectRequiredEnum(
		commandObj,
		"target",
		["task", "project", "area", "settings", "recurrence"] as const,
		"proposal.command",
	);
	const innerObj = expectPlainObject(commandObj["command"], "proposal.command.command");

	let command: ProposalCommand;
	switch (target) {
		case "task":
			command = {
				target: "task",
				command: parseProposalTaskCommand(innerObj, "proposal.command.command"),
			};
			break;
		case "project":
			command = {
				target: "project",
				command: parseProposalProjectCommand(innerObj, "proposal.command.command"),
			};
			break;
		case "area":
			command = {
				target: "area",
				command: parseProposalAreaCommand(innerObj, "proposal.command.command"),
			};
			break;
		case "settings":
			command = {
				target: "settings",
				command: parseProposalSettingsCommand(innerObj, "proposal.command.command"),
			};
			break;
		case "recurrence":
			command = {
				target: "recurrence",
				command: parseProposalRecurrenceCommand(innerObj, "proposal.command.command"),
			};
			break;
	}

	const proposal: CommandProposal = {
		id: expectRequiredString(proposalObj, "id", "proposal"),
		proposedBy: expectRequiredEnum(proposalObj, "proposedBy", ["ai", "automation"] as const, "proposal"),
		summary: expectRequiredString(proposalObj, "summary", "proposal"),
		proposedAt: expectDomain(
			parseIsoUtc(expectRequiredString(proposalObj, "proposedAt", "proposal"), "proposal.proposedAt"),
		),
		command,
		status: expectRequiredEnum(
			proposalObj,
			"status",
			["pending", "confirmed", "rejected"] as const,
			"proposal",
		),
	};

	const approvalObj = expectPlainObject(obj["approval"], "approval");
	return {
		proposal,
		approval: {
			confirmedByUser: expectRequiredBoolean(approvalObj, "confirmedByUser", "approval"),
			confirmedAt: expectOptionalString(approvalObj, "confirmedAt", "approval"),
		},
	};
}

export function parseAckAlertBody(obj: JsonObject): AckAlertInput {
	return {
		taskId: expectRequiredString(obj, "taskId"),
		triggerKind: expectOptionalEnum(obj, "triggerKind", ALERT_TRIGGER_KINDS),
		alertEpoch: expectOptionalNumber(obj, "alertEpoch"),
		anchorKey: expectOptionalString(obj, "anchorKey"),
	};
}

export function parseSnoozeAlertBody(obj: JsonObject): SnoozeAlertInput {
	return {
		taskId: expectRequiredString(obj, "taskId"),
		triggerKind: expectRequiredEnum(obj, "triggerKind", ALERT_TRIGGER_KINDS),
		alertEpoch: expectRequiredNumber(obj, "alertEpoch"),
		anchorKey: expectRequiredString(obj, "anchorKey"),
		snoozedUntil: expectRequiredString(obj, "snoozedUntil"),
	};
}

export function parseExportBody(obj: JsonObject): {
	readonly targetPath: string;
	readonly exportedAt?: IsoUtc | undefined;
} {
	const targetPath = expectRequiredString(obj, "targetPath");
	if (targetPath.trim().length === 0) {
		badInput("targetPath", "targetPath must be a non-empty file path.");
	}
	const rawExportedAt = expectOptionalString(obj, "exportedAt");
	return {
		targetPath,
		exportedAt:
			rawExportedAt !== undefined
				? expectDomain(parseIsoUtc(rawExportedAt, "exportedAt"))
				: undefined,
	};
}

export function parseImportBody(obj: JsonObject): {
	readonly jsonlPath: string;
	readonly options: AppImportJsonlOptions;
} {
	const jsonlPath = expectRequiredString(obj, "jsonlPath");
	if (jsonlPath.trim().length === 0) {
		badInput("jsonlPath", "jsonlPath must be a non-empty file path.");
	}
	return {
		jsonlPath,
		options: {
			replace: expectOptionalBoolean(obj, "replace"),
			backupDir: expectOptionalString(obj, "backupDir"),
			targetDbPath: expectOptionalString(obj, "targetDbPath"),
		},
	};
}
