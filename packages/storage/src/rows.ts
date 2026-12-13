import {
	isAreaId,
	isIanaTimeZone,
	isIsoUtc,
	isLocalTimeHM,
	isPlainDate,
	isProjectId,
	isRecurrenceRuleId,
	isTagSlug,
	isTaskId,
	type AlertDelivery,
	type AlertDeliveryStatus,
	type AlertLevel,
	type AlertState,
	type AlertTriggerKind,
	type AnchoredDeadline,
	type Area,
	type AreaId,
	type DomainEntityType,
	type DropReason,
	type IanaTimeZone,
	type IsoUtc,
	type LocalTimeHM,
	type PlainDate,
	type Priority,
	type Project,
	type ProjectId,
	type ProjectStatus,
	type RecurrenceAnchorField,
	type RecurrenceDeadlineSpec,
	type RecurrenceMode,
	type RecurrenceRelativeOffsets,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type RecurrenceUnit,
	type TagSlug,
	type Task,
	type TaskDependency,
	type TaskId,
	type TaskLifecycle,
	type TaskStatus,
	type UserSettings,
} from "@gtd/domain";
import { StorageError } from "./errors.js";

export interface AreaRow {
	readonly id: AreaId;
	readonly name: string;
	readonly description: string;
	readonly version: number;
	readonly conflict_of: AreaId | null;
	readonly deleted_at: IsoUtc | null;
	readonly created_at: IsoUtc;
	readonly updated_at: IsoUtc;
}

export interface ProjectRow {
	readonly id: ProjectId;
	readonly title: string;
	readonly notes: string;
	readonly status: ProjectStatus;
	readonly area_id: AreaId | null;
	readonly internal_target_date: PlainDate | null;
	readonly hard_deadline_json: string | null;
	readonly warning_lead_days: number | null;
	readonly alert_level: AlertLevel;
	readonly completed_at: IsoUtc | null;
	readonly dropped_at: IsoUtc | null;
	readonly version: number;
	readonly conflict_of: ProjectId | null;
	readonly deleted_at: IsoUtc | null;
	readonly created_at: IsoUtc;
	readonly updated_at: IsoUtc;
}

export interface RecurrenceRuleRow {
	readonly id: RecurrenceRuleId;
	readonly title: string;
	readonly notes: string;
	readonly mode: RecurrenceMode;
	readonly anchor_field: RecurrenceAnchorField;
	readonly anchor_date: PlainDate;
	readonly every: number;
	readonly unit: RecurrenceUnit;
	readonly relative_offsets_json: string;
	readonly deadline_spec_json: string | null;
	readonly anchor_tz: IanaTimeZone | null;
	readonly project_id: ProjectId | null;
	readonly area_id: AreaId | null;
	readonly tags_json: string;
	readonly priority: Priority;
	readonly estimated_minutes: number | null;
	readonly timebox_cap_minutes: number | null;
	readonly warning_lead_days: number | null;
	readonly alert_level: AlertLevel;
	readonly last_occurrence_index: number;
	readonly active: 0 | 1;
	readonly version: number;
	readonly conflict_of: RecurrenceRuleId | null;
	readonly deleted_at: IsoUtc | null;
	readonly deleted_by_project_id: ProjectId | null;
	readonly created_at: IsoUtc;
	readonly updated_at: IsoUtc;
}

export interface TaskRow {
	readonly id: TaskId;
	readonly title: string;
	readonly notes: string;
	readonly status: TaskStatus;
	readonly lifecycle_json: string;
	readonly project_id: ProjectId | null;
	readonly area_id: AreaId | null;
	readonly priority: Priority;
	readonly estimated_minutes: number | null;
	readonly timebox_cap_minutes: number | null;
	readonly defer_until: PlainDate | null;
	readonly scheduled: PlainDate | null;
	readonly committed_for_date: PlainDate | null;
	readonly hard_deadline_json: string | null;
	readonly warning_lead_days: number | null;
	readonly alert_level: AlertLevel;
	readonly alert_epoch: number;
	readonly first_started_at: IsoUtc | null;
	readonly recurrence_rule_id: RecurrenceRuleId | null;
	readonly occurrence_index: number | null;
	readonly waiting_project_hold_paused: 0 | 1;
	readonly version: number;
	readonly conflict_of: TaskId | null;
	readonly deleted_at: IsoUtc | null;
	readonly deleted_by_project_id: ProjectId | null;
	readonly created_at: IsoUtc;
	readonly updated_at: IsoUtc;
}

export interface TaskTagRow {
	readonly task_id: TaskId;
	readonly tag_slug: TagSlug;
}

export interface TaskDependencyRow {
	readonly upstream_task_id: TaskId;
	readonly downstream_task_id: TaskId;
}

export interface DomainEventRow {
	readonly seq: number;
	readonly id: string;
	readonly entity_type: DomainEntityType;
	readonly entity_id: string;
	readonly event_type: string;
	readonly payload_json: string;
	readonly occurred_at: IsoUtc;
}

export interface AlertStateRow {
	readonly task_id: TaskId;
	readonly trigger_kind: AlertTriggerKind;
	readonly alert_epoch: number;
	readonly anchor_key: string;
	readonly acked_at: IsoUtc | null;
	readonly snoozed_until: IsoUtc | null;
	readonly snooze_count: number;
}

export interface AlertDeliveryRow {
	readonly task_id: TaskId;
	readonly trigger_kind: AlertTriggerKind;
	readonly alert_epoch: number;
	readonly anchor_key: string;
	readonly snooze_count: number;
	readonly escalation_step: number;
	readonly delivery_status: AlertDeliveryStatus;
	readonly attempt_count: number;
	readonly sent_at: IsoUtc | null;
	readonly last_error: string | null;
}

export interface UserSettingsRow {
	readonly singleton_id: 1;
	readonly active_area_id: AreaId | null;
	readonly vacation_mode: 0 | 1;
	readonly today_wip_cap: number;
	readonly lookahead_horizon_days: number;
	readonly in_progress_aging_days: number;
	readonly waiting_aging_days: number;
	readonly someday_review_days: number;
	readonly nudge_window_start: LocalTimeHM;
	readonly nudge_window_end: LocalTimeHM;
	readonly default_alert_level: AlertLevel;
	readonly alert_tick_interval_ms: number;
}

export interface StoredDomainEvent {
	readonly seq: number;
	readonly id: string;
	readonly entityType: DomainEntityType;
	readonly entityId: string;
	readonly eventType: string;
	readonly payload: Readonly<Record<string, unknown>>;
	readonly occurredAt: IsoUtc;
}

export interface ValidationCache {
	readonly utc: Set<string>;
	readonly date: Set<string>;
	readonly tag: Set<string>;
	readonly projectId: Set<string>;
	readonly areaId: Set<string>;
	readonly deadlineJson: Map<string, AnchoredDeadline>;
	readonly lifecycleJson: Map<string, TaskLifecycle>;
}

export function createValidationCache(): ValidationCache {
	return {
		utc: new Set<string>(),
		date: new Set<string>(),
		tag: new Set<string>(),
		projectId: new Set<string>(),
		areaId: new Set<string>(),
		deadlineJson: new Map<string, AnchoredDeadline>(),
		lifecycleJson: new Map<string, TaskLifecycle>(),
	};
}

const INBOX_LIFECYCLE: TaskLifecycle = Object.freeze({ status: "Inbox" });
const ACTIVE_LIFECYCLE: TaskLifecycle = Object.freeze({ status: "Active" });

function failRow(context: string, detail: string): never {
	throw new StorageError("DATABASE_CORRUPT", `${context}: ${detail}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function expectString(value: unknown, field: string): string {
	if (typeof value !== "string") {
		failRow(field, `expected string, got ${typeof value}.`);
	}
	return value;
}

export function expectOptionalString(value: unknown, field: string): string | null {
	if (value === null) {
		return null;
	}
	return expectString(value, field);
}

export function expectInt(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		failRow(field, `expected integer, got ${String(value)}.`);
	}
	return value;
}

export function expectOptionalInt(value: unknown, field: string): number | null {
	if (value === null) {
		return null;
	}
	return expectInt(value, field);
}

export function expectBit(value: unknown, field: string): 0 | 1 {
	if (value !== 0 && value !== 1) {
		failRow(field, `expected 0 or 1, got ${String(value)}.`);
	}
	return value;
}

export function expectTaskId(value: unknown, field: string): TaskId {
	if (!isTaskId(value)) {
		failRow(field, `invalid TaskId "${String(value)}".`);
	}
	return value;
}

export function expectOptionalTaskId(value: unknown, field: string): TaskId | null {
	if (value === null) {
		return null;
	}
	return expectTaskId(value, field);
}

export function expectProjectId(value: unknown, field: string): ProjectId {
	if (!isProjectId(value)) {
		failRow(field, `invalid ProjectId "${String(value)}".`);
	}
	return value;
}

export function expectOptionalProjectId(
	value: unknown,
	field: string,
	cache?: ValidationCache,
): ProjectId | null {
	if (value === null) {
		return null;
	}
	if (typeof value === "string" && cache?.projectId.has(value)) {
		return value as ProjectId;
	}
	const parsed = expectProjectId(value, field);
	cache?.projectId.add(parsed);
	return parsed;
}

export function expectAreaId(value: unknown, field: string): AreaId {
	if (!isAreaId(value)) {
		failRow(field, `invalid AreaId "${String(value)}".`);
	}
	return value;
}

export function expectOptionalAreaId(
	value: unknown,
	field: string,
	cache?: ValidationCache,
): AreaId | null {
	if (value === null) {
		return null;
	}
	if (typeof value === "string" && cache?.areaId.has(value)) {
		return value as AreaId;
	}
	const parsed = expectAreaId(value, field);
	cache?.areaId.add(parsed);
	return parsed;
}

export function expectRuleId(value: unknown, field: string): RecurrenceRuleId {
	if (!isRecurrenceRuleId(value)) {
		failRow(field, `invalid RecurrenceRuleId "${String(value)}".`);
	}
	return value;
}

export function expectOptionalRuleId(value: unknown, field: string): RecurrenceRuleId | null {
	if (value === null) {
		return null;
	}
	return expectRuleId(value, field);
}

export function expectTagSlug(value: unknown, field: string, cache?: ValidationCache): TagSlug {
	if (typeof value !== "string") {
		failRow(field, `invalid TagSlug "${String(value)}".`);
	}
	if (cache?.tag.has(value)) {
		return value as TagSlug;
	}
	if (!isTagSlug(value)) {
		failRow(field, `invalid TagSlug "${value}".`);
	}
	cache?.tag.add(value);
	return value;
}

export function expectPlainDate(value: unknown, field: string, cache?: ValidationCache): PlainDate {
	if (typeof value !== "string") {
		failRow(field, `invalid PlainDate "${String(value)}".`);
	}
	if (cache?.date.has(value)) {
		return value as PlainDate;
	}
	if (!isPlainDate(value)) {
		failRow(field, `invalid PlainDate "${value}".`);
	}
	cache?.date.add(value);
	return value;
}

export function expectOptionalPlainDate(
	value: unknown,
	field: string,
	cache?: ValidationCache,
): PlainDate | null {
	if (value === null) {
		return null;
	}
	return expectPlainDate(value, field, cache);
}

export function expectIsoUtc(value: unknown, field: string, cache?: ValidationCache): IsoUtc {
	if (typeof value !== "string") {
		failRow(field, `invalid IsoUtc "${String(value)}".`);
	}
	if (cache?.utc.has(value)) {
		return value as IsoUtc;
	}
	if (!isIsoUtc(value)) {
		failRow(field, `invalid IsoUtc "${value}".`);
	}
	cache?.utc.add(value);
	return value;
}

export function expectOptionalIsoUtc(
	value: unknown,
	field: string,
	cache?: ValidationCache,
): IsoUtc | null {
	if (value === null) {
		return null;
	}
	return expectIsoUtc(value, field, cache);
}

export function expectIanaTimeZone(value: unknown, field: string): IanaTimeZone {
	if (!isIanaTimeZone(value)) {
		failRow(field, `invalid IanaTimeZone "${String(value)}".`);
	}
	return value;
}

export function expectOptionalIanaTimeZone(value: unknown, field: string): IanaTimeZone | null {
	if (value === null) {
		return null;
	}
	return expectIanaTimeZone(value, field);
}

export function expectLocalTimeHM(value: unknown, field: string): LocalTimeHM {
	if (!isLocalTimeHM(value)) {
		failRow(field, `invalid LocalTimeHM "${String(value)}".`);
	}
	return value;
}

export function expectEnum<const T extends readonly string[]>(
	value: unknown,
	allowed: T,
	field: string,
): T[number] {
	if (typeof value === "string") {
		for (let i = 0; i < allowed.length; i += 1) {
			if (allowed[i] === value) {
				return value as T[number];
			}
		}
	}
	failRow(field, `expected one of [${allowed.join(", ")}], got "${String(value)}".`);
}

export const PROJECT_STATUSES = ["Active", "OnHold", "Completed", "Dropped"] as const;
export const TASK_STATUSES = [
	"Inbox",
	"Active",
	"InProgress",
	"Waiting",
	"Someday",
	"Done",
	"Skipped",
	"Dropped",
] as const;
export const DROP_REASONS = ["cancelled", "handed_off", "superseded"] as const;
export const PRIORITIES = ["P1", "P2", "P3"] as const;
export const ALERT_LEVELS = ["Silent", "Nudge", "Critical"] as const;
export const RECURRENCE_MODES = ["StrictCalendar", "CatchUpCalendar", "FromCompletion"] as const;
export const RECURRENCE_ANCHOR_FIELDS = ["scheduled", "hardDeadline", "deferUntil"] as const;
export const RECURRENCE_UNITS = ["day", "week", "month", "year"] as const;
export const DOMAIN_ENTITY_TYPES = [
	"task",
	"project",
	"area",
	"recurrence_rule",
	"dependency",
	"settings",
	"alert",
	"proposal",
	"system",
] as const;
export const ALERT_TRIGGER_KINDS = [
	"HardDeadline",
	"WarningLead",
	"WaitingFollowUp",
	"ScheduledDue",
	"TimeboxExceeded",
] as const;
export const ALERT_DELIVERY_STATUSES = ["pending", "sent", "failed"] as const;

export function parseAnchoredDeadlineJson(
	rawJson: string,
	field: string,
	cache?: ValidationCache,
): AnchoredDeadline {
	const cached = cache?.deadlineJson.get(rawJson);
	if (cached !== undefined) {
		return cached;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", `${field}: invalid JSON.`, undefined, {
			cause: error,
		});
	}
	if (!isRecord(parsed)) {
		failRow(field, "expected JSON object.");
	}
	if (parsed["kind"] === "date") {
		const out: AnchoredDeadline = {
			kind: "date",
			date: expectPlainDate(parsed["date"], `${field}.date`, cache),
			tz: expectIanaTimeZone(parsed["tz"], `${field}.tz`),
		};
		cache?.deadlineJson.set(rawJson, out);
		return out;
	}
	if (parsed["kind"] === "instant") {
		const out: AnchoredDeadline = {
			kind: "instant",
			utc: expectIsoUtc(parsed["utc"], `${field}.utc`, cache),
			originTz: expectIanaTimeZone(parsed["originTz"], `${field}.originTz`),
		};
		cache?.deadlineJson.set(rawJson, out);
		return out;
	}
	failRow(field, `unknown AnchoredDeadline kind "${String(parsed["kind"])}".`);
}

export function parseTaskLifecycle(
	status: TaskStatus,
	lifecycleJson: string,
	cache?: ValidationCache,
): TaskLifecycle {
	if (status === "Inbox") {
		return INBOX_LIFECYCLE;
	}
	if (status === "Active") {
		return ACTIVE_LIFECYCLE;
	}

	const cached = cache?.lifecycleJson.get(lifecycleJson);
	if (cached !== undefined && cached.status === status) {
		return cached;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(lifecycleJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "tasks.lifecycle_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (!isRecord(parsed) || parsed["status"] !== status) {
		failRow(
			"tasks.lifecycle_json",
			`lifecycle status "${String(isRecord(parsed) ? parsed["status"] : parsed)}" does not match column "${status}".`,
		);
	}

	let result: TaskLifecycle;
	switch (status) {
		case "InProgress":
			result = {
				status: "InProgress",
				stateEnteredAt: expectIsoUtc(parsed["stateEnteredAt"], "lifecycle.stateEnteredAt", cache),
				timeboxBaselineAt: expectIsoUtc(
					parsed["timeboxBaselineAt"],
					"lifecycle.timeboxBaselineAt",
					cache,
				),
			};
			break;
		case "Waiting":
			result = {
				status: "Waiting",
				waitingOn: expectString(parsed["waitingOn"], "lifecycle.waitingOn"),
				waitingSince: expectIsoUtc(parsed["waitingSince"], "lifecycle.waitingSince", cache),
				followUpAt: expectOptionalIsoUtc(parsed["followUpAt"], "lifecycle.followUpAt", cache),
			};
			break;
		case "Someday":
			result = {
				status: "Someday",
				parkedAt: expectIsoUtc(parsed["parkedAt"], "lifecycle.parkedAt", cache),
				lastReviewedAt: expectOptionalIsoUtc(
					parsed["lastReviewedAt"],
					"lifecycle.lastReviewedAt",
					cache,
				),
			};
			break;
		case "Done":
			result = {
				status: "Done",
				completedAt: expectIsoUtc(parsed["completedAt"], "lifecycle.completedAt", cache),
			};
			break;
		case "Skipped":
			result = {
				status: "Skipped",
				skippedAt: expectIsoUtc(parsed["skippedAt"], "lifecycle.skippedAt", cache),
			};
			break;
		case "Dropped":
			result = {
				status: "Dropped",
				droppedAt: expectIsoUtc(parsed["droppedAt"], "lifecycle.droppedAt", cache),
				dropReason: expectEnum(parsed["dropReason"], DROP_REASONS, "lifecycle.dropReason") as DropReason,
			};
			break;
	}
	cache?.lifecycleJson.set(lifecycleJson, result);
	return result;
}

export function parseRelativeOffsetsJson(rawJson: string): RecurrenceRelativeOffsets {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "recurrence_rules.relative_offsets_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (!isRecord(parsed)) {
		failRow("recurrence_rules.relative_offsets_json", "expected JSON object.");
	}
	return {
		deferOffsetDays: expectOptionalInt(parsed["deferOffsetDays"], "relativeOffsets.deferOffsetDays"),
		scheduledOffsetDays: expectOptionalInt(
			parsed["scheduledOffsetDays"],
			"relativeOffsets.scheduledOffsetDays",
		),
		deadlineOffsetDays: expectOptionalInt(
			parsed["deadlineOffsetDays"],
			"relativeOffsets.deadlineOffsetDays",
		),
	};
}

export function parseDeadlineSpecJson(rawJson: string): RecurrenceDeadlineSpec {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "recurrence_rules.deadline_spec_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (!isRecord(parsed)) {
		failRow("recurrence_rules.deadline_spec_json", "expected JSON object.");
	}
	if (parsed["kind"] === "date") {
		return {
			kind: "date",
			tz: expectIanaTimeZone(parsed["tz"], "deadlineSpec.tz"),
		};
	}
	if (parsed["kind"] === "instant") {
		return {
			kind: "instant",
			localTimeHMS: expectString(parsed["localTimeHMS"], "deadlineSpec.localTimeHMS"),
			originTz: expectIanaTimeZone(parsed["originTz"], "deadlineSpec.originTz"),
		};
	}
	failRow("recurrence_rules.deadline_spec_json", `unknown kind "${String(parsed["kind"])}".`);
}

export function parseTagsJson(rawJson: string, cache?: ValidationCache): readonly TagSlug[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "recurrence_rules.tags_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (!Array.isArray(parsed)) {
		failRow("recurrence_rules.tags_json", "expected JSON array.");
	}
	const out: TagSlug[] = [];
	for (let i = 0; i < parsed.length; i += 1) {
		out.push(expectTagSlug(parsed[i], `recurrence_rules.tags_json[${i}]`, cache));
	}
	return out;
}

export function parsePayloadJson(rawJson: string): Readonly<Record<string, unknown>> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "domain_events.payload_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (!isRecord(parsed)) {
		failRow("domain_events.payload_json", "expected JSON object.");
	}
	return parsed;
}

export function areaRowToDomain(row: AreaRow): Area {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		version: row.version,
		conflictOf: row.conflict_of,
		deletedAt: row.deleted_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function projectRowToDomain(row: ProjectRow, cache?: ValidationCache): Project {
	return {
		id: row.id,
		title: row.title,
		notes: row.notes,
		status: row.status,
		areaId: row.area_id,
		internalTargetDate: row.internal_target_date,
		hardDeadline:
			row.hard_deadline_json !== null
				? parseAnchoredDeadlineJson(row.hard_deadline_json, "projects.hard_deadline_json", cache)
				: null,
		warningLeadDays: row.warning_lead_days,
		alertLevel: row.alert_level,
		completedAt: row.completed_at,
		droppedAt: row.dropped_at,
		version: row.version,
		conflictOf: row.conflict_of,
		deletedAt: row.deleted_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function ruleRowToDomain(row: RecurrenceRuleRow, cache?: ValidationCache): RecurrenceRule {
	return {
		id: row.id,
		title: row.title,
		notes: row.notes,
		mode: row.mode,
		anchorField: row.anchor_field,
		anchorDate: row.anchor_date,
		every: row.every,
		unit: row.unit,
		relativeOffsets: parseRelativeOffsetsJson(row.relative_offsets_json),
		deadlineSpec: row.deadline_spec_json !== null ? parseDeadlineSpecJson(row.deadline_spec_json) : null,
		anchorTz: row.anchor_tz,
		projectId: row.project_id,
		areaId: row.area_id,
		tags: parseTagsJson(row.tags_json, cache),
		priority: row.priority,
		estimatedMinutes: row.estimated_minutes,
		timeboxCapMinutes: row.timebox_cap_minutes,
		warningLeadDays: row.warning_lead_days,
		alertLevel: row.alert_level,
		lastOccurrenceIndex: row.last_occurrence_index,
		active: row.active === 1,
		version: row.version,
		conflictOf: row.conflict_of,
		deletedAt: row.deleted_at,
		deletedByProjectId: row.deleted_by_project_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function alertStateRowToDomain(row: AlertStateRow): AlertState {
	return {
		taskId: row.task_id,
		triggerKind: row.trigger_kind,
		alertEpoch: row.alert_epoch,
		anchorKey: row.anchor_key,
		ackedAt: row.acked_at,
		snoozedUntil: row.snoozed_until,
		snoozeCount: row.snooze_count,
	};
}

export function alertDeliveryRowToDomain(row: AlertDeliveryRow): AlertDelivery {
	return {
		taskId: row.task_id,
		triggerKind: row.trigger_kind,
		alertEpoch: row.alert_epoch,
		anchorKey: row.anchor_key,
		snoozeCount: row.snooze_count,
		escalationStep: row.escalation_step,
		deliveryStatus: row.delivery_status,
		attemptCount: row.attempt_count,
		sentAt: row.sent_at,
		lastError: row.last_error,
	};
}

export function settingsRowToDomain(row: UserSettingsRow): UserSettings {
	return {
		singletonId: 1,
		activeAreaId: row.active_area_id,
		vacationMode: row.vacation_mode === 1,
		todayWipCap: row.today_wip_cap,
		lookaheadHorizonDays: row.lookahead_horizon_days,
		inProgressAgingDays: row.in_progress_aging_days,
		waitingAgingDays: row.waiting_aging_days,
		somedayReviewDays: row.someday_review_days,
		nudgeWindowStart: row.nudge_window_start,
		nudgeWindowEnd: row.nudge_window_end,
		defaultAlertLevel: row.default_alert_level,
		alertTickIntervalMs: row.alert_tick_interval_ms,
	};
}

export function domainEventRowToStored(row: DomainEventRow): StoredDomainEvent {
	return {
		seq: row.seq,
		id: row.id,
		entityType: row.entity_type,
		entityId: row.entity_id,
		eventType: row.event_type,
		payload: parsePayloadJson(row.payload_json),
		occurredAt: row.occurred_at,
	};
}

export function validateAreaRowObject(raw: Record<string, unknown>, cache?: ValidationCache): AreaRow {
	return {
		id: expectAreaId(raw["id"], "areas.id"),
		name: expectString(raw["name"], "areas.name"),
		description: expectString(raw["description"], "areas.description"),
		version: expectInt(raw["version"], "areas.version"),
		conflict_of: expectOptionalAreaId(raw["conflict_of"], "areas.conflict_of"),
		deleted_at: expectOptionalIsoUtc(raw["deleted_at"], "areas.deleted_at", cache),
		created_at: expectIsoUtc(raw["created_at"], "areas.created_at", cache),
		updated_at: expectIsoUtc(raw["updated_at"], "areas.updated_at", cache),
	};
}

export function validateProjectRowObject(raw: Record<string, unknown>, cache?: ValidationCache): ProjectRow {
	const hardDeadlineJson = expectOptionalString(raw["hard_deadline_json"], "projects.hard_deadline_json");
	if (hardDeadlineJson !== null) {
		parseAnchoredDeadlineJson(hardDeadlineJson, "projects.hard_deadline_json", cache);
	}
	return {
		id: expectProjectId(raw["id"], "projects.id"),
		title: expectString(raw["title"], "projects.title"),
		notes: expectString(raw["notes"], "projects.notes"),
		status: expectEnum(raw["status"], PROJECT_STATUSES, "projects.status"),
		area_id: expectOptionalAreaId(raw["area_id"], "projects.area_id"),
		internal_target_date: expectOptionalPlainDate(
			raw["internal_target_date"],
			"projects.internal_target_date",
			cache,
		),
		hard_deadline_json: hardDeadlineJson,
		warning_lead_days:
			raw["warning_lead_days"] === undefined
				? null
				: expectOptionalInt(raw["warning_lead_days"], "projects.warning_lead_days"),
		alert_level:
			raw["alert_level"] === undefined
				? "Silent"
				: expectEnum(raw["alert_level"], ALERT_LEVELS, "projects.alert_level"),
		completed_at: expectOptionalIsoUtc(raw["completed_at"], "projects.completed_at", cache),
		dropped_at: expectOptionalIsoUtc(raw["dropped_at"], "projects.dropped_at", cache),
		version: expectInt(raw["version"], "projects.version"),
		conflict_of: expectOptionalProjectId(raw["conflict_of"], "projects.conflict_of"),
		deleted_at: expectOptionalIsoUtc(raw["deleted_at"], "projects.deleted_at", cache),
		created_at: expectIsoUtc(raw["created_at"], "projects.created_at", cache),
		updated_at: expectIsoUtc(raw["updated_at"], "projects.updated_at", cache),
	};
}

export function validateRecurrenceRuleRowObject(
	raw: Record<string, unknown>,
	cache?: ValidationCache,
): RecurrenceRuleRow {
	const every = expectInt(raw["every"], "recurrence_rules.every");
	if (every < 1) {
		failRow("recurrence_rules.every", "must be >= 1.");
	}
	const lastOccurrenceIndex = expectInt(
		raw["last_occurrence_index"],
		"recurrence_rules.last_occurrence_index",
	);
	if (lastOccurrenceIndex < 0) {
		failRow("recurrence_rules.last_occurrence_index", "must be >= 0.");
	}
	const relativeOffsetsJson = expectString(
		raw["relative_offsets_json"],
		"recurrence_rules.relative_offsets_json",
	);
	parseRelativeOffsetsJson(relativeOffsetsJson);
	const deadlineSpecJson = expectOptionalString(
		raw["deadline_spec_json"],
		"recurrence_rules.deadline_spec_json",
	);
	if (deadlineSpecJson !== null) {
		parseDeadlineSpecJson(deadlineSpecJson);
	}
	const tagsJson = expectString(raw["tags_json"], "recurrence_rules.tags_json");
	parseTagsJson(tagsJson, cache);

	return {
		id: expectRuleId(raw["id"], "recurrence_rules.id"),
		title: expectString(raw["title"], "recurrence_rules.title"),
		notes: expectString(raw["notes"], "recurrence_rules.notes"),
		mode: expectEnum(raw["mode"], RECURRENCE_MODES, "recurrence_rules.mode"),
		anchor_field: expectEnum(
			raw["anchor_field"],
			RECURRENCE_ANCHOR_FIELDS,
			"recurrence_rules.anchor_field",
		),
		anchor_date: expectPlainDate(raw["anchor_date"], "recurrence_rules.anchor_date", cache),
		every,
		unit: expectEnum(raw["unit"], RECURRENCE_UNITS, "recurrence_rules.unit"),
		relative_offsets_json: relativeOffsetsJson,
		deadline_spec_json: deadlineSpecJson,
		anchor_tz: expectOptionalIanaTimeZone(raw["anchor_tz"], "recurrence_rules.anchor_tz"),
		project_id: expectOptionalProjectId(raw["project_id"], "recurrence_rules.project_id"),
		area_id: expectOptionalAreaId(raw["area_id"], "recurrence_rules.area_id"),
		tags_json: tagsJson,
		priority: expectEnum(raw["priority"], PRIORITIES, "recurrence_rules.priority"),
		estimated_minutes: expectOptionalInt(
			raw["estimated_minutes"],
			"recurrence_rules.estimated_minutes",
		),
		timebox_cap_minutes: expectOptionalInt(
			raw["timebox_cap_minutes"],
			"recurrence_rules.timebox_cap_minutes",
		),
		warning_lead_days: expectOptionalInt(
			raw["warning_lead_days"],
			"recurrence_rules.warning_lead_days",
		),
		alert_level: expectEnum(raw["alert_level"], ALERT_LEVELS, "recurrence_rules.alert_level"),
		last_occurrence_index: lastOccurrenceIndex,
		active: expectBit(raw["active"], "recurrence_rules.active"),
		version: expectInt(raw["version"], "recurrence_rules.version"),
		conflict_of: expectOptionalRuleId(raw["conflict_of"], "recurrence_rules.conflict_of"),
		deleted_at: expectOptionalIsoUtc(raw["deleted_at"], "recurrence_rules.deleted_at", cache),
		deleted_by_project_id:
			raw["deleted_by_project_id"] === undefined
				? null
				: expectOptionalProjectId(
						raw["deleted_by_project_id"],
						"recurrence_rules.deleted_by_project_id",
						cache,
					),
		created_at: expectIsoUtc(raw["created_at"], "recurrence_rules.created_at", cache),
		updated_at: expectIsoUtc(raw["updated_at"], "recurrence_rules.updated_at", cache),
	};
}

export function validateTaskRowObject(raw: Record<string, unknown>, cache?: ValidationCache): TaskRow {
	const status = expectEnum(raw["status"], TASK_STATUSES, "tasks.status");
	const lifecycleJson = expectString(raw["lifecycle_json"], "tasks.lifecycle_json");
	parseTaskLifecycle(status, lifecycleJson, cache);
	const projectId = expectOptionalProjectId(raw["project_id"], "tasks.project_id");
	const areaId = expectOptionalAreaId(raw["area_id"], "tasks.area_id");
	if (projectId !== null && areaId !== null) {
		failRow("tasks", "project_id and area_id cannot both be non-null.");
	}
	const recurrenceRuleId = expectOptionalRuleId(
		raw["recurrence_rule_id"],
		"tasks.recurrence_rule_id",
	);
	const occurrenceIndex = expectOptionalInt(raw["occurrence_index"], "tasks.occurrence_index");
	if ((recurrenceRuleId === null) !== (occurrenceIndex === null)) {
		failRow("tasks", "recurrence_rule_id and occurrence_index must both be null or both set.");
	}
	const hardDeadlineJson = expectOptionalString(
		raw["hard_deadline_json"],
		"tasks.hard_deadline_json",
	);
	if (hardDeadlineJson !== null) {
		parseAnchoredDeadlineJson(hardDeadlineJson, "tasks.hard_deadline_json", cache);
	}

	return {
		id: expectTaskId(raw["id"], "tasks.id"),
		title: expectString(raw["title"], "tasks.title"),
		notes: expectString(raw["notes"], "tasks.notes"),
		status,
		lifecycle_json: lifecycleJson,
		project_id: projectId,
		area_id: areaId,
		priority: expectEnum(raw["priority"], PRIORITIES, "tasks.priority"),
		estimated_minutes: expectOptionalInt(raw["estimated_minutes"], "tasks.estimated_minutes"),
		timebox_cap_minutes: expectOptionalInt(raw["timebox_cap_minutes"], "tasks.timebox_cap_minutes"),
		defer_until: expectOptionalPlainDate(raw["defer_until"], "tasks.defer_until", cache),
		scheduled: expectOptionalPlainDate(raw["scheduled"], "tasks.scheduled", cache),
		committed_for_date: expectOptionalPlainDate(
			raw["committed_for_date"],
			"tasks.committed_for_date",
			cache,
		),
		hard_deadline_json: hardDeadlineJson,
		warning_lead_days: expectOptionalInt(raw["warning_lead_days"], "tasks.warning_lead_days"),
		alert_level: expectEnum(raw["alert_level"], ALERT_LEVELS, "tasks.alert_level"),
		alert_epoch: expectInt(raw["alert_epoch"], "tasks.alert_epoch"),
		first_started_at: expectOptionalIsoUtc(raw["first_started_at"], "tasks.first_started_at", cache),
		recurrence_rule_id: recurrenceRuleId,
		occurrence_index: occurrenceIndex,
		waiting_project_hold_paused: expectBit(
			raw["waiting_project_hold_paused"],
			"tasks.waiting_project_hold_paused",
		),
		version: expectInt(raw["version"], "tasks.version"),
		conflict_of: expectOptionalTaskId(raw["conflict_of"], "tasks.conflict_of"),
		deleted_at: expectOptionalIsoUtc(raw["deleted_at"], "tasks.deleted_at", cache),
		deleted_by_project_id:
			raw["deleted_by_project_id"] === undefined
				? null
				: expectOptionalProjectId(
						raw["deleted_by_project_id"],
						"tasks.deleted_by_project_id",
						cache,
					),
		created_at: expectIsoUtc(raw["created_at"], "tasks.created_at", cache),
		updated_at: expectIsoUtc(raw["updated_at"], "tasks.updated_at", cache),
	};
}

export function validateTaskTagRowObject(raw: Record<string, unknown>, cache?: ValidationCache): TaskTagRow {
	return {
		task_id: expectTaskId(raw["task_id"], "task_tags.task_id"),
		tag_slug: expectTagSlug(raw["tag_slug"], "task_tags.tag_slug", cache),
	};
}

export function validateTaskDependencyRowObject(raw: Record<string, unknown>): TaskDependencyRow {
	const upstream = expectTaskId(raw["upstream_task_id"], "task_dependencies.upstream_task_id");
	const downstream = expectTaskId(
		raw["downstream_task_id"],
		"task_dependencies.downstream_task_id",
	);
	if (upstream === downstream) {
		failRow("task_dependencies", "upstream_task_id cannot equal downstream_task_id.");
	}
	return {
		upstream_task_id: upstream,
		downstream_task_id: downstream,
	};
}

export function validateDomainEventRowObject(
	raw: Record<string, unknown>,
	cache?: ValidationCache,
): DomainEventRow {
	const seq = expectInt(raw["seq"], "domain_events.seq");
	if (seq < 1) {
		failRow("domain_events.seq", "must be >= 1.");
	}
	const payloadJson = expectString(raw["payload_json"], "domain_events.payload_json");
	parsePayloadJson(payloadJson);
	return {
		seq,
		id: expectString(raw["id"], "domain_events.id"),
		entity_type: expectEnum(raw["entity_type"], DOMAIN_ENTITY_TYPES, "domain_events.entity_type"),
		entity_id: expectString(raw["entity_id"], "domain_events.entity_id"),
		event_type: expectString(raw["event_type"], "domain_events.event_type"),
		payload_json: payloadJson,
		occurred_at: expectIsoUtc(raw["occurred_at"], "domain_events.occurred_at", cache),
	};
}

export function validateAlertStateRowObject(
	raw: Record<string, unknown>,
	cache?: ValidationCache,
): AlertStateRow {
	return {
		task_id: expectTaskId(raw["task_id"], "alert_states.task_id"),
		trigger_kind: expectEnum(
			raw["trigger_kind"],
			ALERT_TRIGGER_KINDS,
			"alert_states.trigger_kind",
		),
		alert_epoch: expectInt(raw["alert_epoch"], "alert_states.alert_epoch"),
		anchor_key: expectString(raw["anchor_key"], "alert_states.anchor_key"),
		acked_at: expectOptionalIsoUtc(raw["acked_at"], "alert_states.acked_at", cache),
		snoozed_until: expectOptionalIsoUtc(raw["snoozed_until"], "alert_states.snoozed_until", cache),
		snooze_count: expectInt(raw["snooze_count"], "alert_states.snooze_count"),
	};
}

export function validateAlertDeliveryRowObject(
	raw: Record<string, unknown>,
	cache?: ValidationCache,
): AlertDeliveryRow {
	return {
		task_id: expectTaskId(raw["task_id"], "alert_deliveries.task_id"),
		trigger_kind: expectEnum(
			raw["trigger_kind"],
			ALERT_TRIGGER_KINDS,
			"alert_deliveries.trigger_kind",
		),
		alert_epoch: expectInt(raw["alert_epoch"], "alert_deliveries.alert_epoch"),
		anchor_key: expectString(raw["anchor_key"], "alert_deliveries.anchor_key"),
		snooze_count: expectInt(raw["snooze_count"], "alert_deliveries.snooze_count"),
		escalation_step: expectInt(raw["escalation_step"], "alert_deliveries.escalation_step"),
		delivery_status: expectEnum(
			raw["delivery_status"],
			ALERT_DELIVERY_STATUSES,
			"alert_deliveries.delivery_status",
		),
		attempt_count: expectInt(raw["attempt_count"], "alert_deliveries.attempt_count"),
		sent_at: expectOptionalIsoUtc(raw["sent_at"], "alert_deliveries.sent_at", cache),
		last_error: expectOptionalString(raw["last_error"], "alert_deliveries.last_error"),
	};
}

export function validateUserSettingsRowObject(raw: Record<string, unknown>): UserSettingsRow {
	const singletonId = expectInt(raw["singleton_id"], "user_settings.singleton_id");
	if (singletonId !== 1) {
		failRow("user_settings.singleton_id", "must equal 1.");
	}
	return {
		singleton_id: 1,
		active_area_id: expectOptionalAreaId(raw["active_area_id"], "user_settings.active_area_id"),
		vacation_mode: expectBit(raw["vacation_mode"], "user_settings.vacation_mode"),
		today_wip_cap: expectInt(raw["today_wip_cap"], "user_settings.today_wip_cap"),
		lookahead_horizon_days: expectInt(
			raw["lookahead_horizon_days"],
			"user_settings.lookahead_horizon_days",
		),
		in_progress_aging_days: expectInt(
			raw["in_progress_aging_days"],
			"user_settings.in_progress_aging_days",
		),
		waiting_aging_days: expectInt(raw["waiting_aging_days"], "user_settings.waiting_aging_days"),
		someday_review_days: expectInt(
			raw["someday_review_days"],
			"user_settings.someday_review_days",
		),
		nudge_window_start: expectLocalTimeHM(
			raw["nudge_window_start"],
			"user_settings.nudge_window_start",
		),
		nudge_window_end: expectLocalTimeHM(
			raw["nudge_window_end"],
			"user_settings.nudge_window_end",
		),
		default_alert_level: expectEnum(
			raw["default_alert_level"],
			ALERT_LEVELS,
			"user_settings.default_alert_level",
		),
		alert_tick_interval_ms: expectInt(
			raw["alert_tick_interval_ms"],
			"user_settings.alert_tick_interval_ms",
		),
	};
}
