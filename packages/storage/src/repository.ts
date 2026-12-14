import crypto from "node:crypto";
import {
	DEFAULT_USER_SETTINGS,
	isOpenLifecycleStatus,
	type AlertDelivery,
	type AlertState,
	type Area,
	type AreaId,
	type DomainEntityType,
	type DomainSnapshot,
	type IsoUtc,
	type MutationBundle,
	type PlainDate,
	type Project,
	type ProjectId,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type TagSlug,
	type Task,
	type TaskDependency,
	type TaskId,
	type UserSettings,
} from "@gtd/domain";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { StorageError } from "./errors.js";
import {
	ALERT_DELIVERY_STATUSES,
	ALERT_LEVELS,
	ALERT_TRIGGER_KINDS,
	DOMAIN_ENTITY_TYPES,
	PRIORITIES,
	PROJECT_STATUSES,
	RECURRENCE_ANCHOR_FIELDS,
	RECURRENCE_MODES,
	RECURRENCE_UNITS,
	TASK_STATUSES,
	alertDeliveryRowToDomain,
	alertStateRowToDomain,
	createValidationCache,
	domainEventRowToStored,
	expectAreaId,
	expectBit,
	expectEnum,
	expectInt,
	expectLocalTimeHM,
	expectOptionalAreaId,
	expectOptionalIanaTimeZone,
	expectOptionalInt,
	expectOptionalIsoUtc,
	expectOptionalPlainDate,
	expectOptionalProjectId,
	expectOptionalRuleId,
	expectOptionalString,
	expectOptionalTaskId,
	expectPlainDate,
	expectProjectId,
	expectRuleId,
	expectString,
	expectTagSlug,
	expectTaskId,
	expectIsoUtc,
	parseAnchoredDeadlineJson,
	parseDeadlineSpecJson,
	parseRelativeOffsetsJson,
	parseTagsJson,
	parseTaskLifecycle,
	type AlertDeliveryRow,
	type AlertStateRow,
	type AreaRow,
	type DomainEventRow,
	type ProjectRow,
	type RecurrenceRuleRow,
	type StoredDomainEvent,
	type TaskDependencyRow,
	type TaskRow,
	type TaskTagRow,
	type UserSettingsRow,
} from "./rows.js";
import type { TableName } from "./schema.js";
import { withImmediateTransaction } from "./transactions.js";

const EMPTY_TAGS: readonly TagSlug[] = Object.freeze([]);

export type TableRowCounts = Record<TableName, number>;

export interface DatabaseTableDump {
	readonly areas: readonly AreaRow[];
	readonly projects: readonly ProjectRow[];
	readonly recurrence_rules: readonly RecurrenceRuleRow[];
	readonly tasks: readonly TaskRow[];
	readonly task_tags: readonly TaskTagRow[];
	readonly task_dependencies: readonly TaskDependencyRow[];
	readonly domain_events: readonly DomainEventRow[];
	readonly alert_states: readonly AlertStateRow[];
	readonly alert_deliveries: readonly AlertDeliveryRow[];
	readonly user_settings: readonly UserSettingsRow[];
}

export interface ListDomainEventsOptions {
	readonly afterSeq?: number | undefined;
	readonly entityType?: DomainEntityType | undefined;
	readonly entityId?: string | undefined;
	readonly limit?: number | undefined;
}

interface CachedStatements {
	readonly selectAreasArr: StatementSync;
	readonly selectProjectsArr: StatementSync;
	readonly selectRulesArr: StatementSync;
	readonly selectTasksArr: StatementSync;
	readonly selectTaskTagsArr: StatementSync;
	readonly selectDependenciesArr: StatementSync;
	readonly selectSettingsArr: StatementSync;
	readonly selectAlertStatesObj: StatementSync;
	readonly selectAlertDeliveriesObj: StatementSync;
	readonly upsertArea: StatementSync;
	readonly upsertProject: StatementSync;
	readonly upsertRule: StatementSync;
	readonly upsertTask: StatementSync;
	readonly deleteTaskTags: StatementSync;
	readonly insertTaskTag: StatementSync;
	readonly insertDependency: StatementSync;
	readonly deleteDependency: StatementSync;
	readonly updateSettings: StatementSync;
	readonly insertEvent: StatementSync;
	readonly upsertAlertState: StatementSync;
	readonly upsertAlertDelivery: StatementSync;
	readonly countRows: Record<TableName, StatementSync>;
}

const statementCache = new WeakMap<DatabaseSync, CachedStatements>();

export function clearStatementCache(db: DatabaseSync): void {
	statementCache.delete(db);
}

function getStatements(db: DatabaseSync): CachedStatements {
	const existing = statementCache.get(db);
	if (existing !== undefined) {
		return existing;
	}

	const created: CachedStatements = {
		selectAreasArr: db.prepare(
			"SELECT id, name, description, version, conflict_of, deleted_at, created_at, updated_at FROM areas ORDER BY id",
			{ returnArrays: true },
		),
		selectProjectsArr: db.prepare(
			"SELECT id, title, notes, status, area_id, internal_target_date, hard_deadline_json, warning_lead_days, alert_level, completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at FROM projects ORDER BY id",
			{ returnArrays: true },
		),
		selectRulesArr: db.prepare(
			"SELECT id, title, notes, mode, anchor_field, anchor_date, every, unit, relative_offsets_json, deadline_spec_json, anchor_tz, project_id, area_id, tags_json, priority, estimated_minutes, timebox_cap_minutes, warning_lead_days, alert_level, last_occurrence_index, active, version, conflict_of, deleted_at, created_at, updated_at, deleted_by_project_id FROM recurrence_rules ORDER BY id",
			{ returnArrays: true },
		),
		selectTasksArr: db.prepare(
			"SELECT id, title, notes, status, lifecycle_json, project_id, area_id, priority, estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date, hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at, recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version, conflict_of, deleted_at, created_at, updated_at, deleted_by_project_id FROM tasks",
			{ returnArrays: true },
		),
		selectTaskTagsArr: db.prepare(
			"SELECT task_id, tag_slug FROM task_tags ORDER BY task_id, tag_slug",
			{ returnArrays: true },
		),
		selectDependenciesArr: db.prepare(
			"SELECT upstream_task_id, downstream_task_id FROM task_dependencies",
			{ returnArrays: true },
		),
		selectSettingsArr: db.prepare(
			"SELECT singleton_id, active_area_id, vacation_mode, today_wip_cap, lookahead_horizon_days, in_progress_aging_days, waiting_aging_days, someday_review_days, nudge_window_start, nudge_window_end, default_alert_level, alert_tick_interval_ms FROM user_settings WHERE singleton_id = 1",
			{ returnArrays: true },
		),
		selectAlertStatesObj: db.prepare(
			"SELECT task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count FROM alert_states ORDER BY task_id, trigger_kind, alert_epoch, anchor_key",
		),
		selectAlertDeliveriesObj: db.prepare(
			"SELECT task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step, delivery_status, attempt_count, sent_at, last_error FROM alert_deliveries ORDER BY task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step",
		),
		upsertArea: db.prepare(
			`INSERT INTO areas (
				id, name, description, version, conflict_of, deleted_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				description = excluded.description,
				version = excluded.version,
				conflict_of = excluded.conflict_of,
				deleted_at = excluded.deleted_at,
				created_at = excluded.created_at,
				updated_at = excluded.updated_at`,
		),
		upsertProject: db.prepare(
			`INSERT INTO projects (
				id, title, notes, status, area_id, internal_target_date, hard_deadline_json,
				warning_lead_days, alert_level, completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title = excluded.title,
				notes = excluded.notes,
				status = excluded.status,
				area_id = excluded.area_id,
				internal_target_date = excluded.internal_target_date,
				hard_deadline_json = excluded.hard_deadline_json,
				warning_lead_days = excluded.warning_lead_days,
				alert_level = excluded.alert_level,
				completed_at = excluded.completed_at,
				dropped_at = excluded.dropped_at,
				version = excluded.version,
				conflict_of = excluded.conflict_of,
				deleted_at = excluded.deleted_at,
				created_at = excluded.created_at,
				updated_at = excluded.updated_at`,
		),
		upsertRule: db.prepare(
			`INSERT INTO recurrence_rules (
				id, title, notes, mode, anchor_field, anchor_date, every, unit,
				relative_offsets_json, deadline_spec_json, anchor_tz, project_id, area_id,
				tags_json, priority, estimated_minutes, timebox_cap_minutes, warning_lead_days,
				alert_level, last_occurrence_index, active, version, conflict_of, deleted_at,
				deleted_by_project_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title = excluded.title,
				notes = excluded.notes,
				mode = excluded.mode,
				anchor_field = excluded.anchor_field,
				anchor_date = excluded.anchor_date,
				every = excluded.every,
				unit = excluded.unit,
				relative_offsets_json = excluded.relative_offsets_json,
				deadline_spec_json = excluded.deadline_spec_json,
				anchor_tz = excluded.anchor_tz,
				project_id = excluded.project_id,
				area_id = excluded.area_id,
				tags_json = excluded.tags_json,
				priority = excluded.priority,
				estimated_minutes = excluded.estimated_minutes,
				timebox_cap_minutes = excluded.timebox_cap_minutes,
				warning_lead_days = excluded.warning_lead_days,
				alert_level = excluded.alert_level,
				last_occurrence_index = excluded.last_occurrence_index,
				active = excluded.active,
				version = excluded.version,
				conflict_of = excluded.conflict_of,
				deleted_at = excluded.deleted_at,
				deleted_by_project_id = excluded.deleted_by_project_id,
				created_at = excluded.created_at,
				updated_at = excluded.updated_at`,
		),
		upsertTask: db.prepare(
			`INSERT INTO tasks (
				id, title, notes, status, lifecycle_json, project_id, area_id, priority,
				estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date,
				hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at,
				recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version,
				conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title = excluded.title,
				notes = excluded.notes,
				status = excluded.status,
				lifecycle_json = excluded.lifecycle_json,
				project_id = excluded.project_id,
				area_id = excluded.area_id,
				priority = excluded.priority,
				estimated_minutes = excluded.estimated_minutes,
				timebox_cap_minutes = excluded.timebox_cap_minutes,
				defer_until = excluded.defer_until,
				scheduled = excluded.scheduled,
				committed_for_date = excluded.committed_for_date,
				hard_deadline_json = excluded.hard_deadline_json,
				warning_lead_days = excluded.warning_lead_days,
				alert_level = excluded.alert_level,
				alert_epoch = excluded.alert_epoch,
				first_started_at = excluded.first_started_at,
				recurrence_rule_id = excluded.recurrence_rule_id,
				occurrence_index = excluded.occurrence_index,
				waiting_project_hold_paused = excluded.waiting_project_hold_paused,
				version = excluded.version,
				conflict_of = excluded.conflict_of,
				deleted_at = excluded.deleted_at,
				deleted_by_project_id = excluded.deleted_by_project_id,
				created_at = excluded.created_at,
				updated_at = excluded.updated_at`,
		),
		deleteTaskTags: db.prepare("DELETE FROM task_tags WHERE task_id = ?"),
		insertTaskTag: db.prepare(
			"INSERT OR IGNORE INTO task_tags (task_id, tag_slug) VALUES (?, ?)",
		),
		insertDependency: db.prepare(
			"INSERT OR IGNORE INTO task_dependencies (upstream_task_id, downstream_task_id) VALUES (?, ?)",
		),
		deleteDependency: db.prepare(
			"DELETE FROM task_dependencies WHERE upstream_task_id = ? AND downstream_task_id = ?",
		),
		updateSettings: db.prepare(
			`UPDATE user_settings SET
				active_area_id = ?,
				vacation_mode = ?,
				today_wip_cap = ?,
				lookahead_horizon_days = ?,
				in_progress_aging_days = ?,
				waiting_aging_days = ?,
				someday_review_days = ?,
				nudge_window_start = ?,
				nudge_window_end = ?,
				default_alert_level = ?,
				alert_tick_interval_ms = ?
			WHERE singleton_id = 1`,
		),
		insertEvent: db.prepare(
			`INSERT INTO domain_events (
				id, entity_type, entity_id, event_type, payload_json, occurred_at
			) VALUES (?, ?, ?, ?, ?, ?)`,
		),
		upsertAlertState: db.prepare(
			`INSERT INTO alert_states (
				task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(task_id, trigger_kind, alert_epoch, anchor_key) DO UPDATE SET
				acked_at = excluded.acked_at,
				snoozed_until = excluded.snoozed_until,
				snooze_count = excluded.snooze_count`,
		),
		upsertAlertDelivery: db.prepare(
			`INSERT INTO alert_deliveries (
				task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step,
				delivery_status, attempt_count, sent_at, last_error
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step) DO UPDATE SET
				delivery_status = excluded.delivery_status,
				attempt_count = excluded.attempt_count,
				sent_at = excluded.sent_at,
				last_error = excluded.last_error`,
		),
		countRows: {
			areas: db.prepare("SELECT COUNT(*) AS cnt FROM areas", { returnArrays: true }),
			projects: db.prepare("SELECT COUNT(*) AS cnt FROM projects", { returnArrays: true }),
			recurrence_rules: db.prepare("SELECT COUNT(*) AS cnt FROM recurrence_rules", {
				returnArrays: true,
			}),
			tasks: db.prepare("SELECT COUNT(*) AS cnt FROM tasks", { returnArrays: true }),
			task_tags: db.prepare("SELECT COUNT(*) AS cnt FROM task_tags", { returnArrays: true }),
			task_dependencies: db.prepare("SELECT COUNT(*) AS cnt FROM task_dependencies", {
				returnArrays: true,
			}),
			domain_events: db.prepare("SELECT COUNT(*) AS cnt FROM domain_events", { returnArrays: true }),
			alert_states: db.prepare("SELECT COUNT(*) AS cnt FROM alert_states", { returnArrays: true }),
			alert_deliveries: db.prepare("SELECT COUNT(*) AS cnt FROM alert_deliveries", {
				returnArrays: true,
			}),
			user_settings: db.prepare("SELECT COUNT(*) AS cnt FROM user_settings", { returnArrays: true }),
		},
	};

	statementCache.set(db, created);
	return created;
}

export function loadDomainSnapshot(db: DatabaseSync): DomainSnapshot {
	const stmts = getStatements(db);
	const cache = createValidationCache();

	const areaRows = stmts.selectAreasArr.all() as unknown as readonly (readonly unknown[])[];
	const areas: Area[] = new Array<Area>(areaRows.length);
	const validAreaIds = new Set<string>();
	for (let i = 0; i < areaRows.length; i += 1) {
		const row = areaRows[i]!;
		const id = expectAreaId(row[0], "areas.id");
		validAreaIds.add(id);
		cache.areaId.add(id);
		areas[i] = {
			id,
			name: expectString(row[1], "areas.name"),
			description: expectString(row[2], "areas.description"),
			version: expectInt(row[3], "areas.version"),
			conflictOf: expectOptionalAreaId(row[4], "areas.conflict_of", cache),
			deletedAt: expectOptionalIsoUtc(row[5], "areas.deleted_at", cache),
			createdAt: expectIsoUtc(row[6], "areas.created_at", cache),
			updatedAt: expectIsoUtc(row[7], "areas.updated_at", cache),
		};
	}

	const projectRows = stmts.selectProjectsArr.all() as unknown as readonly (readonly unknown[])[];
	const projects: Project[] = new Array<Project>(projectRows.length);
	const validProjectIds = new Set<string>();
	for (let i = 0; i < projectRows.length; i += 1) {
		const row = projectRows[i]!;
		const id = expectProjectId(row[0], "projects.id");
		validProjectIds.add(id);
		cache.projectId.add(id);
		const hardDeadlineJson = expectOptionalString(row[6], "projects.hard_deadline_json");
		projects[i] = {
			id,
			title: expectString(row[1], "projects.title"),
			notes: expectString(row[2], "projects.notes"),
			status: expectEnum(row[3], PROJECT_STATUSES, "projects.status"),
			areaId: expectOptionalAreaId(row[4], "projects.area_id", cache),
			internalTargetDate: expectOptionalPlainDate(row[5], "projects.internal_target_date", cache),
			hardDeadline:
				hardDeadlineJson !== null
					? parseAnchoredDeadlineJson(hardDeadlineJson, "projects.hard_deadline_json", cache)
					: null,
			warningLeadDays: expectOptionalInt(row[7], "projects.warning_lead_days"),
			alertLevel: expectEnum(row[8], ALERT_LEVELS, "projects.alert_level"),
			completedAt: expectOptionalIsoUtc(row[9], "projects.completed_at", cache),
			droppedAt: expectOptionalIsoUtc(row[10], "projects.dropped_at", cache),
			version: expectInt(row[11], "projects.version"),
			conflictOf: expectOptionalProjectId(row[12], "projects.conflict_of", cache),
			deletedAt: expectOptionalIsoUtc(row[13], "projects.deleted_at", cache),
			createdAt: expectIsoUtc(row[14], "projects.created_at", cache),
			updatedAt: expectIsoUtc(row[15], "projects.updated_at", cache),
		};
	}

	const ruleRows = stmts.selectRulesArr.all() as unknown as readonly (readonly unknown[])[];
	const recurrenceRules: RecurrenceRule[] = new Array<RecurrenceRule>(ruleRows.length);
	const validRuleIds = new Set<string>();
	for (let i = 0; i < ruleRows.length; i += 1) {
		const row = ruleRows[i]!;
		const id = expectRuleId(row[0], "recurrence_rules.id");
		validRuleIds.add(id);
		const deadlineSpecJson = expectOptionalString(row[9], "recurrence_rules.deadline_spec_json");
		recurrenceRules[i] = {
			id,
			title: expectString(row[1], "recurrence_rules.title"),
			notes: expectString(row[2], "recurrence_rules.notes"),
			mode: expectEnum(row[3], RECURRENCE_MODES, "recurrence_rules.mode"),
			anchorField: expectEnum(row[4], RECURRENCE_ANCHOR_FIELDS, "recurrence_rules.anchor_field"),
			anchorDate: expectPlainDate(row[5], "recurrence_rules.anchor_date", cache),
			every: expectInt(row[6], "recurrence_rules.every"),
			unit: expectEnum(row[7], RECURRENCE_UNITS, "recurrence_rules.unit"),
			relativeOffsets: parseRelativeOffsetsJson(
				expectString(row[8], "recurrence_rules.relative_offsets_json"),
			),
			deadlineSpec: deadlineSpecJson !== null ? parseDeadlineSpecJson(deadlineSpecJson) : null,
			anchorTz: expectOptionalIanaTimeZone(row[10], "recurrence_rules.anchor_tz"),
			projectId: expectOptionalProjectId(row[11], "recurrence_rules.project_id", cache),
			areaId: expectOptionalAreaId(row[12], "recurrence_rules.area_id", cache),
			tags: parseTagsJson(expectString(row[13], "recurrence_rules.tags_json"), cache),
			priority: expectEnum(row[14], PRIORITIES, "recurrence_rules.priority"),
			estimatedMinutes: expectOptionalInt(row[15], "recurrence_rules.estimated_minutes"),
			timeboxCapMinutes: expectOptionalInt(row[16], "recurrence_rules.timebox_cap_minutes"),
			warningLeadDays: expectOptionalInt(row[17], "recurrence_rules.warning_lead_days"),
			alertLevel: expectEnum(row[18], ALERT_LEVELS, "recurrence_rules.alert_level"),
			lastOccurrenceIndex: expectInt(row[19], "recurrence_rules.last_occurrence_index"),
			active: expectBit(row[20], "recurrence_rules.active") === 1,
			version: expectInt(row[21], "recurrence_rules.version"),
			conflictOf: expectOptionalRuleId(row[22], "recurrence_rules.conflict_of"),
			deletedAt: expectOptionalIsoUtc(row[23], "recurrence_rules.deleted_at", cache),
			deletedByProjectId: expectOptionalProjectId(
				row[26],
				"recurrence_rules.deleted_by_project_id",
				cache,
			),
			createdAt: expectIsoUtc(row[24], "recurrence_rules.created_at", cache),
			updatedAt: expectIsoUtc(row[25], "recurrence_rules.updated_at", cache),
		};
	}

	// Single batch query for all task_tags (zero N+1 queries).
	const tagRows = stmts.selectTaskTagsArr.all() as unknown as readonly (readonly unknown[])[];
	const tagsByTaskId = new Map<TaskId, TagSlug[]>();
	let lastTaskId: TaskId | null = null;
	let lastTagList: TagSlug[] | null = null;
	for (let i = 0; i < tagRows.length; i += 1) {
		const row = tagRows[i]!;
		const rawTaskId = row[0];
		const rawSlug = row[1];
		const tagSlug =
			typeof rawSlug === "string" && cache.tag.has(rawSlug)
				? (rawSlug as TagSlug)
				: expectTagSlug(rawSlug, "task_tags.tag_slug", cache);
		if (rawTaskId === lastTaskId && lastTagList !== null) {
			lastTagList.push(tagSlug);
		} else {
			const taskId = expectTaskId(rawTaskId, "task_tags.task_id");
			let list = tagsByTaskId.get(taskId);
			if (list === undefined) {
				list = [];
				tagsByTaskId.set(taskId, list);
			}
			list.push(tagSlug);
			lastTaskId = taskId;
			lastTagList = list;
		}
	}

	const taskRows = stmts.selectTasksArr.all() as unknown as readonly (readonly unknown[])[];
	const tasks: Task[] = new Array<Task>(taskRows.length);
	const validTaskIds = new Set<string>();
	for (let i = 0; i < taskRows.length; i += 1) {
		const row = taskRows[i]!;
		const rawId = row[0];
		const id =
			typeof rawId === "string" && tagsByTaskId.has(rawId as TaskId)
				? (rawId as TaskId)
				: expectTaskId(rawId, "tasks.id");
		validTaskIds.add(id);

		const rawStatus = row[3];
		const status = expectEnum(rawStatus, TASK_STATUSES, "tasks.status");
		const lifecycle =
			status === "Inbox" || status === "Active"
				? parseTaskLifecycle(status, "", cache)
				: parseTaskLifecycle(status, expectString(row[4], "tasks.lifecycle_json"), cache);

		const rawProj = row[5];
		const projectId =
			rawProj === null
				? null
				: typeof rawProj === "string" && validProjectIds.has(rawProj)
					? (rawProj as ProjectId)
					: expectProjectId(rawProj, "tasks.project_id");

		const rawArea = row[6];
		const areaId =
			rawArea === null
				? null
				: typeof rawArea === "string" && validAreaIds.has(rawArea)
					? (rawArea as AreaId)
					: expectAreaId(rawArea, "tasks.area_id");

		const rawDefer = row[10];
		const deferUntil =
			rawDefer === null
				? null
				: typeof rawDefer === "string" && cache.date.has(rawDefer)
					? (rawDefer as PlainDate)
					: expectPlainDate(rawDefer, "tasks.defer_until", cache);

		const rawScheduled = row[11];
		const scheduled =
			rawScheduled === null
				? null
				: typeof rawScheduled === "string" && cache.date.has(rawScheduled)
					? (rawScheduled as PlainDate)
					: expectPlainDate(rawScheduled, "tasks.scheduled", cache);

		const rawCommit = row[12];
		const committedForDate =
			rawCommit === null
				? null
				: typeof rawCommit === "string" && cache.date.has(rawCommit)
					? (rawCommit as PlainDate)
					: expectPlainDate(rawCommit, "tasks.committed_for_date", cache);

		const hardDeadlineJson = row[13];
		const hardDeadline =
			hardDeadlineJson === null
				? null
				: parseAnchoredDeadlineJson(
						expectString(hardDeadlineJson, "tasks.hard_deadline_json"),
						"tasks.hard_deadline_json",
						cache,
					);

		const rawFirstStarted = row[17];
		const firstStartedAt =
			rawFirstStarted === null
				? null
				: typeof rawFirstStarted === "string" && cache.utc.has(rawFirstStarted)
					? (rawFirstStarted as IsoUtc)
					: expectIsoUtc(rawFirstStarted, "tasks.first_started_at", cache);

		const rawRuleId = row[18];
		const recurrenceRuleId =
			rawRuleId === null
				? null
				: typeof rawRuleId === "string" && validRuleIds.has(rawRuleId)
					? (rawRuleId as RecurrenceRuleId)
					: expectRuleId(rawRuleId, "tasks.recurrence_rule_id");

		const rawConflict = row[22];
		const conflictOf =
			rawConflict === null ? null : expectTaskId(rawConflict, "tasks.conflict_of");

		const rawDeleted = row[23];
		const deletedAt =
			rawDeleted === null
				? null
				: typeof rawDeleted === "string" && cache.utc.has(rawDeleted)
					? (rawDeleted as IsoUtc)
					: expectIsoUtc(rawDeleted, "tasks.deleted_at", cache);

		const rawCreated = row[24];
		const createdAt =
			typeof rawCreated === "string" && cache.utc.has(rawCreated)
				? (rawCreated as IsoUtc)
				: expectIsoUtc(rawCreated, "tasks.created_at", cache);

		const rawUpdated = row[25];
		const updatedAt =
			typeof rawUpdated === "string" && cache.utc.has(rawUpdated)
				? (rawUpdated as IsoUtc)
				: expectIsoUtc(rawUpdated, "tasks.updated_at", cache);

		tasks[i] = {
			id,
			title: expectString(row[1], "tasks.title"),
			notes: expectString(row[2], "tasks.notes"),
			lifecycle,
			projectId,
			areaId,
			tags: tagsByTaskId.get(id) ?? EMPTY_TAGS,
			priority: expectEnum(row[7], PRIORITIES, "tasks.priority"),
			estimatedMinutes: expectOptionalInt(row[8], "tasks.estimated_minutes"),
			timeboxCapMinutes: expectOptionalInt(row[9], "tasks.timebox_cap_minutes"),
			deferUntil,
			scheduled,
			committedForDate,
			hardDeadline,
			warningLeadDays: expectOptionalInt(row[14], "tasks.warning_lead_days"),
			alertLevel: expectEnum(row[15], ALERT_LEVELS, "tasks.alert_level"),
			alertEpoch: expectInt(row[16], "tasks.alert_epoch"),
			firstStartedAt,
			recurrenceRuleId,
			occurrenceIndex: expectOptionalInt(row[19], "tasks.occurrence_index"),
			waitingProjectHoldPaused: expectBit(row[20], "tasks.waiting_project_hold_paused") === 1,
			version: expectInt(row[21], "tasks.version"),
			conflictOf: conflictOf,
			deletedAt,
			deletedByProjectId: expectOptionalProjectId(
				row[26],
				"tasks.deleted_by_project_id",
				cache,
			),
			createdAt,
			updatedAt,
		};
	}

	const depRows = stmts.selectDependenciesArr.all() as unknown as readonly (readonly unknown[])[];
	const dependencies: TaskDependency[] = new Array<TaskDependency>(depRows.length);
	for (let i = 0; i < depRows.length; i += 1) {
		const row = depRows[i]!;
		const rawUp = row[0];
		const rawDown = row[1];
		const upstreamTaskId =
			typeof rawUp === "string" && validTaskIds.has(rawUp)
				? (rawUp as TaskId)
				: expectTaskId(rawUp, "task_dependencies.upstream_task_id");
		const downstreamTaskId =
			typeof rawDown === "string" && validTaskIds.has(rawDown)
				? (rawDown as TaskId)
				: expectTaskId(rawDown, "task_dependencies.downstream_task_id");
		dependencies[i] = { upstreamTaskId, downstreamTaskId };
	}

	const settingsRows = stmts.selectSettingsArr.all() as unknown as readonly (readonly unknown[])[];
	let settings: UserSettings = DEFAULT_USER_SETTINGS;
	const settingsRow = settingsRows[0];
	if (settingsRow !== undefined) {
		settings = {
			singletonId: 1,
			activeAreaId: expectOptionalAreaId(settingsRow[1], "user_settings.active_area_id"),
			vacationMode: expectBit(settingsRow[2], "user_settings.vacation_mode") === 1,
			todayWipCap: expectInt(settingsRow[3], "user_settings.today_wip_cap"),
			lookaheadHorizonDays: expectInt(settingsRow[4], "user_settings.lookahead_horizon_days"),
			inProgressAgingDays: expectInt(settingsRow[5], "user_settings.in_progress_aging_days"),
			waitingAgingDays: expectInt(settingsRow[6], "user_settings.waiting_aging_days"),
			somedayReviewDays: expectInt(settingsRow[7], "user_settings.someday_review_days"),
			nudgeWindowStart: expectLocalTimeHM(settingsRow[8], "user_settings.nudge_window_start"),
			nudgeWindowEnd: expectLocalTimeHM(settingsRow[9], "user_settings.nudge_window_end"),
			defaultAlertLevel: expectEnum(
				settingsRow[10],
				ALERT_LEVELS,
				"user_settings.default_alert_level",
			),
			alertTickIntervalMs: expectInt(settingsRow[11], "user_settings.alert_tick_interval_ms"),
		};
	}

	return {
		areas,
		projects,
		recurrenceRules,
		tasks,
		dependencies,
		settings,
	};
}

function taskPersistRank(task: Task): number {
	if (task.conflictOf !== null) {
		return 2;
	}
	if (task.deletedAt !== null || !isOpenLifecycleStatus(task.lifecycle.status)) {
		return 0;
	}
	return 1;
}

function sortNonConflictFirst<T extends { readonly conflictOf: string | null }>(
	items: readonly T[],
): readonly T[] {
	if (items.length <= 1) {
		return items;
	}
	return items.slice().sort((a, b) => {
		const aConflict = a.conflictOf !== null ? 1 : 0;
		const bConflict = b.conflictOf !== null ? 1 : 0;
		return aConflict - bConflict;
	});
}

function sortTasksForPersist(tasks: readonly Task[]): readonly Task[] {
	if (tasks.length <= 1) {
		return tasks;
	}
	return tasks.slice().sort((a, b) => taskPersistRank(a) - taskPersistRank(b));
}

function writeMutationBundleStatements(
	db: DatabaseSync,
	bundle: MutationBundle,
	idGenerator: () => string,
): void {
	const stmts = getStatements(db);

	for (const area of sortNonConflictFirst(bundle.changedAreas)) {
		stmts.upsertArea.run(
			area.id,
			area.name,
			area.description,
			area.version,
			area.conflictOf,
			area.deletedAt,
			area.createdAt,
			area.updatedAt,
		);
	}

	for (const project of sortNonConflictFirst(bundle.changedProjects)) {
		stmts.upsertProject.run(
			project.id,
			project.title,
			project.notes,
			project.status,
			project.areaId,
			project.internalTargetDate,
			project.hardDeadline !== null ? JSON.stringify(project.hardDeadline) : null,
			project.warningLeadDays,
			project.alertLevel,
			project.completedAt,
			project.droppedAt,
			project.version,
			project.conflictOf,
			project.deletedAt,
			project.createdAt,
			project.updatedAt,
		);
	}

	for (const rule of sortNonConflictFirst(bundle.changedRecurrenceRules)) {
		stmts.upsertRule.run(
			rule.id,
			rule.title,
			rule.notes,
			rule.mode,
			rule.anchorField,
			rule.anchorDate,
			rule.every,
			rule.unit,
			JSON.stringify(rule.relativeOffsets),
			rule.deadlineSpec !== null ? JSON.stringify(rule.deadlineSpec) : null,
			rule.anchorTz,
			rule.projectId,
			rule.areaId,
			JSON.stringify(rule.tags),
			rule.priority,
			rule.estimatedMinutes,
			rule.timeboxCapMinutes,
			rule.warningLeadDays,
			rule.alertLevel,
			rule.lastOccurrenceIndex,
			rule.active ? 1 : 0,
			rule.version,
			rule.conflictOf,
			rule.deletedAt,
			rule.deletedByProjectId ?? null,
			rule.createdAt,
			rule.updatedAt,
		);
	}

	// Upsert closed/deleted tasks before open tasks and original tasks before conflict copies
	// so partial unique indexes and self-FK constraints never hit transient conflicts.
	for (const task of sortTasksForPersist(bundle.changedTasks)) {
		stmts.upsertTask.run(
			task.id,
			task.title,
			task.notes,
			task.lifecycle.status,
			JSON.stringify(task.lifecycle),
			task.projectId,
			task.areaId,
			task.priority,
			task.estimatedMinutes,
			task.timeboxCapMinutes,
			task.deferUntil,
			task.scheduled,
			task.committedForDate,
			task.hardDeadline !== null ? JSON.stringify(task.hardDeadline) : null,
			task.warningLeadDays,
			task.alertLevel,
			task.alertEpoch,
			task.firstStartedAt,
			task.recurrenceRuleId,
			task.occurrenceIndex,
			task.waitingProjectHoldPaused ? 1 : 0,
			task.version,
			task.conflictOf,
			task.deletedAt,
			task.deletedByProjectId ?? null,
			task.createdAt,
			task.updatedAt,
		);

		stmts.deleteTaskTags.run(task.id);
		if (task.tags.length > 0) {
			const seen = new Set<TagSlug>();
			for (let i = 0; i < task.tags.length; i += 1) {
				const tag = task.tags[i];
				if (tag !== undefined && !seen.has(tag)) {
					seen.add(tag);
					stmts.insertTaskTag.run(task.id, tag);
				}
			}
		}
	}

	for (const dep of bundle.removedDependencies) {
		stmts.deleteDependency.run(dep.upstreamTaskId, dep.downstreamTaskId);
	}
	for (const dep of bundle.addedDependencies) {
		stmts.insertDependency.run(dep.upstreamTaskId, dep.downstreamTaskId);
	}

	applyHardDeletes(db, bundle);

	if (bundle.settingsChanged) {
		const s = bundle.snapshot.settings;
		stmts.updateSettings.run(
			s.activeAreaId,
			s.vacationMode ? 1 : 0,
			s.todayWipCap,
			s.lookaheadHorizonDays,
			s.inProgressAgingDays,
			s.waitingAgingDays,
			s.somedayReviewDays,
			s.nudgeWindowStart,
			s.nudgeWindowEnd,
			s.defaultAlertLevel,
			s.alertTickIntervalMs,
		);
	}

	for (const event of bundle.events) {
		stmts.insertEvent.run(
			idGenerator(),
			event.entityType,
			event.entityId,
			event.eventType,
			JSON.stringify(event.payload),
			event.occurredAt,
		);
	}
}

function makeInClause(count: number): string {
	return Array.from({ length: count }, () => "?").join(", ");
}

function hardDeleteTasksFromDb(db: DatabaseSync, rawTaskIds: readonly string[]): void {
	if (rawTaskIds.length === 0) return;
	const idSet = new Set<string>(rawTaskIds);
	while (true) {
		const ids = Array.from(idSet);
		const rows = db
			.prepare(`SELECT id FROM tasks WHERE conflict_of IN (${makeInClause(ids.length)})`)
			.all(...ids) as Array<{ id: string }>;
		let added = false;
		for (const row of rows) {
			if (!idSet.has(row.id)) {
				idSet.add(row.id);
				added = true;
			}
		}
		if (!added) break;
	}
	const ids = Array.from(idSet);
	const inClause = makeInClause(ids.length);
	db.prepare(`DELETE FROM alert_deliveries WHERE task_id IN (${inClause})`).run(...ids);
	db.prepare(`DELETE FROM alert_states WHERE task_id IN (${inClause})`).run(...ids);
	db.prepare(`DELETE FROM task_tags WHERE task_id IN (${inClause})`).run(...ids);
	db.prepare(
		`DELETE FROM task_dependencies WHERE upstream_task_id IN (${inClause}) OR downstream_task_id IN (${inClause})`,
	).run(...ids, ...ids);
	db.prepare(`DELETE FROM tasks WHERE id IN (${inClause}) AND conflict_of IS NOT NULL`).run(...ids);
	db.prepare(`DELETE FROM tasks WHERE id IN (${inClause})`).run(...ids);
}

function hardDeleteRecurrenceRulesFromDb(db: DatabaseSync, rawRuleIds: readonly string[]): void {
	if (rawRuleIds.length === 0) return;
	const idSet = new Set<string>(rawRuleIds);
	while (true) {
		const ids = Array.from(idSet);
		const rows = db
			.prepare(`SELECT id FROM recurrence_rules WHERE conflict_of IN (${makeInClause(ids.length)})`)
			.all(...ids) as Array<{ id: string }>;
		let added = false;
		for (const row of rows) {
			if (!idSet.has(row.id)) {
				idSet.add(row.id);
				added = true;
			}
		}
		if (!added) break;
	}
	const ids = Array.from(idSet);
	const inClause = makeInClause(ids.length);
	const linkedTasks = db
		.prepare(
			`SELECT id, status, deleted_at FROM tasks WHERE recurrence_rule_id IN (${inClause})`,
		)
		.all(...ids) as Array<{ id: string; status: string; deleted_at: string | null }>;
	const taskIdsToHardDelete: string[] = [];
	for (const t of linkedTasks) {
		if (t.deleted_at !== null || t.status === "Skipped") {
			taskIdsToHardDelete.push(t.id);
		}
	}
	if (taskIdsToHardDelete.length > 0) {
		hardDeleteTasksFromDb(db, taskIdsToHardDelete);
	}
	db.prepare(
		`UPDATE tasks SET recurrence_rule_id = NULL, occurrence_index = NULL WHERE recurrence_rule_id IN (${inClause})`,
	).run(...ids);
	db.prepare(`DELETE FROM recurrence_rules WHERE id IN (${inClause}) AND conflict_of IS NOT NULL`).run(
		...ids,
	);
	db.prepare(`DELETE FROM recurrence_rules WHERE id IN (${inClause})`).run(...ids);
}

function hardDeleteProjectsFromDb(db: DatabaseSync, rawProjectIds: readonly string[]): void {
	if (rawProjectIds.length === 0) return;
	const idSet = new Set<string>(rawProjectIds);
	while (true) {
		const ids = Array.from(idSet);
		const rows = db
			.prepare(`SELECT id FROM projects WHERE conflict_of IN (${makeInClause(ids.length)})`)
			.all(...ids) as Array<{ id: string }>;
		let added = false;
		for (const row of rows) {
			if (!idSet.has(row.id)) {
				idSet.add(row.id);
				added = true;
			}
		}
		if (!added) break;
	}
	const ids = Array.from(idSet);
	const inClause = makeInClause(ids.length);

	const childRules = db
		.prepare(`SELECT id, deleted_at FROM recurrence_rules WHERE project_id IN (${inClause})`)
		.all(...ids) as Array<{ id: string; deleted_at: string | null }>;
	const deletedRuleIds = childRules.filter((r) => r.deleted_at !== null).map((r) => r.id);
	if (deletedRuleIds.length > 0) {
		hardDeleteRecurrenceRulesFromDb(db, deletedRuleIds);
	}
	db.prepare(
		`UPDATE recurrence_rules SET project_id = NULL, area_id = COALESCE(area_id, (SELECT area_id FROM projects WHERE id = recurrence_rules.project_id)) WHERE project_id IN (${inClause})`,
	).run(...ids);

	const childTasks = db
		.prepare(`SELECT id, deleted_at FROM tasks WHERE project_id IN (${inClause})`)
		.all(...ids) as Array<{ id: string; deleted_at: string | null }>;
	const deletedTaskIds = childTasks.filter((t) => t.deleted_at !== null).map((t) => t.id);
	if (deletedTaskIds.length > 0) {
		hardDeleteTasksFromDb(db, deletedTaskIds);
	}
	db.prepare(
		`UPDATE tasks SET project_id = NULL, area_id = COALESCE(area_id, (SELECT area_id FROM projects WHERE id = tasks.project_id)), waiting_project_hold_paused = 0 WHERE project_id IN (${inClause})`,
	).run(...ids);

	db.prepare(`UPDATE tasks SET deleted_by_project_id = NULL WHERE deleted_by_project_id IN (${inClause})`).run(
		...ids,
	);
	db.prepare(
		`UPDATE recurrence_rules SET deleted_by_project_id = NULL WHERE deleted_by_project_id IN (${inClause})`,
	).run(...ids);
	db.prepare(`DELETE FROM projects WHERE id IN (${inClause}) AND conflict_of IS NOT NULL`).run(...ids);
	db.prepare(`DELETE FROM projects WHERE id IN (${inClause})`).run(...ids);
}

function applyHardDeletes(db: DatabaseSync, bundle: MutationBundle): void {
	if (bundle.hardDeletedTaskIds && bundle.hardDeletedTaskIds.length > 0) {
		hardDeleteTasksFromDb(db, bundle.hardDeletedTaskIds);
	}
	if (bundle.hardDeletedRecurrenceRuleIds && bundle.hardDeletedRecurrenceRuleIds.length > 0) {
		hardDeleteRecurrenceRulesFromDb(db, bundle.hardDeletedRecurrenceRuleIds);
	}
	if (bundle.hardDeletedProjectIds && bundle.hardDeletedProjectIds.length > 0) {
		hardDeleteProjectsFromDb(db, bundle.hardDeletedProjectIds);
	}
}

export function persistMutationBundle(
	db: DatabaseSync,
	bundle: MutationBundle,
	idGenerator: () => string = () => crypto.randomUUID(),
): void {
	if (db.isTransaction) {
		writeMutationBundleStatements(db, bundle, idGenerator);
		return;
	}
	withImmediateTransaction(db, () => {
		writeMutationBundleStatements(db, bundle, idGenerator);
	});
}

export function getLatestDomainEventSeq(db: DatabaseSync): number {
	const row = db
		.prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM domain_events", { returnArrays: true })
		.get() as unknown as readonly unknown[] | undefined;
	const val = row?.[0];
	return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

export function listDomainEvents(
	db: DatabaseSync,
	options?: ListDomainEventsOptions,
): StoredDomainEvent[] {
	const clauses: string[] = [];
	const params: (string | number)[] = [];

	if (options?.afterSeq !== undefined) {
		clauses.push("seq > ?");
		params.push(options.afterSeq);
	}
	if (options?.entityType !== undefined) {
		clauses.push("entity_type = ?");
		params.push(options.entityType);
	}
	if (options?.entityId !== undefined) {
		clauses.push("entity_id = ?");
		params.push(options.entityId);
	}

	let sql =
		"SELECT seq, id, entity_type, entity_id, event_type, payload_json, occurred_at FROM domain_events";
	if (clauses.length > 0) {
		sql += ` WHERE ${clauses.join(" AND ")}`;
	}
	sql += " ORDER BY seq ASC";
	if (options?.limit !== undefined) {
		sql += " LIMIT ?";
		params.push(options.limit);
	}

	const rows = db.prepare(sql).all(...params) as unknown as readonly DomainEventRow[];
	const cache = createValidationCache();
	return rows.map((row) => {
		const raw = row as unknown as Record<string, unknown>;
		return domainEventRowToStored({
			seq: expectInt(raw["seq"], "domain_events.seq"),
			id: expectString(raw["id"], "domain_events.id"),
			entity_type: expectEnum(raw["entity_type"], DOMAIN_ENTITY_TYPES, "domain_events.entity_type"),
			entity_id: expectString(raw["entity_id"], "domain_events.entity_id"),
			event_type: expectString(raw["event_type"], "domain_events.event_type"),
			payload_json: expectString(raw["payload_json"], "domain_events.payload_json"),
			occurred_at: expectIsoUtc(raw["occurred_at"], "domain_events.occurred_at", cache),
		});
	});
}

export function loadAlertStates(db: DatabaseSync): AlertState[] {
	const rows = getStatements(db).selectAlertStatesObj.all() as unknown as readonly Record<
		string,
		unknown
	>[];
	const cache = createValidationCache();
	return rows.map((raw) =>
		alertStateRowToDomain({
			task_id: expectTaskId(raw["task_id"], "alert_states.task_id"),
			trigger_kind: expectEnum(raw["trigger_kind"], ALERT_TRIGGER_KINDS, "alert_states.trigger_kind"),
			alert_epoch: expectInt(raw["alert_epoch"], "alert_states.alert_epoch"),
			anchor_key: expectString(raw["anchor_key"], "alert_states.anchor_key"),
			acked_at: expectOptionalIsoUtc(raw["acked_at"], "alert_states.acked_at", cache),
			snoozed_until: expectOptionalIsoUtc(raw["snoozed_until"], "alert_states.snoozed_until", cache),
			snooze_count: expectInt(raw["snooze_count"], "alert_states.snooze_count"),
		}),
	);
}

export function upsertAlertState(db: DatabaseSync, state: AlertState): void {
	const stmt = getStatements(db).upsertAlertState;
	const run = () => {
		stmt.run(
			state.taskId,
			state.triggerKind,
			state.alertEpoch,
			state.anchorKey,
			state.ackedAt,
			state.snoozedUntil,
			state.snoozeCount,
		);
	};
	if (db.isTransaction) {
		run();
		return;
	}
	withImmediateTransaction(db, run);
}

export function loadAlertDeliveries(db: DatabaseSync): AlertDelivery[] {
	const rows = getStatements(db).selectAlertDeliveriesObj.all() as unknown as readonly Record<
		string,
		unknown
	>[];
	const cache = createValidationCache();
	return rows.map((raw) =>
		alertDeliveryRowToDomain({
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
		}),
	);
}

export function upsertAlertDelivery(db: DatabaseSync, delivery: AlertDelivery): void {
	const stmt = getStatements(db).upsertAlertDelivery;
	const run = () => {
		stmt.run(
			delivery.taskId,
			delivery.triggerKind,
			delivery.alertEpoch,
			delivery.anchorKey,
			delivery.snoozeCount,
			delivery.escalationStep,
			delivery.deliveryStatus,
			delivery.attemptCount,
			delivery.sentAt,
			delivery.lastError,
		);
	};
	if (db.isTransaction) {
		run();
		return;
	}
	withImmediateTransaction(db, run);
}

export function getTableRowCounts(db: DatabaseSync): TableRowCounts {
	const counts = getStatements(db).countRows;
	const readCount = (stmt: StatementSync): number => {
		const row = stmt.get() as unknown as readonly unknown[] | undefined;
		const val = row?.[0];
		if (typeof val !== "number") {
			throw new StorageError("DATABASE_CORRUPT", "Failed to read table row count.");
		}
		return val;
	};
	return {
		areas: readCount(counts.areas),
		projects: readCount(counts.projects),
		recurrence_rules: readCount(counts.recurrence_rules),
		tasks: readCount(counts.tasks),
		task_tags: readCount(counts.task_tags),
		task_dependencies: readCount(counts.task_dependencies),
		domain_events: readCount(counts.domain_events),
		alert_states: readCount(counts.alert_states),
		alert_deliveries: readCount(counts.alert_deliveries),
		user_settings: readCount(counts.user_settings),
	};
}

export function dumpAllTables(db: DatabaseSync): DatabaseTableDump {
	return {
		areas: db
			.prepare(
				"SELECT id, name, description, version, conflict_of, deleted_at, created_at, updated_at FROM areas ORDER BY id",
			)
			.all() as unknown as AreaRow[],
		projects: db
			.prepare(
				"SELECT id, title, notes, status, area_id, internal_target_date, hard_deadline_json, warning_lead_days, alert_level, completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at FROM projects ORDER BY id",
			)
			.all() as unknown as ProjectRow[],
		recurrence_rules: db
			.prepare(
				"SELECT id, title, notes, mode, anchor_field, anchor_date, every, unit, relative_offsets_json, deadline_spec_json, anchor_tz, project_id, area_id, tags_json, priority, estimated_minutes, timebox_cap_minutes, warning_lead_days, alert_level, last_occurrence_index, active, version, conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at FROM recurrence_rules ORDER BY id",
			)
			.all() as unknown as RecurrenceRuleRow[],
		tasks: db
			.prepare(
				"SELECT id, title, notes, status, lifecycle_json, project_id, area_id, priority, estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date, hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at, recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version, conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at FROM tasks ORDER BY id",
			)
			.all() as unknown as TaskRow[],
		task_tags: db
			.prepare("SELECT task_id, tag_slug FROM task_tags ORDER BY task_id, tag_slug")
			.all() as unknown as TaskTagRow[],
		task_dependencies: db
			.prepare(
				"SELECT upstream_task_id, downstream_task_id FROM task_dependencies ORDER BY upstream_task_id, downstream_task_id",
			)
			.all() as unknown as TaskDependencyRow[],
		domain_events: db
			.prepare(
				"SELECT seq, id, entity_type, entity_id, event_type, payload_json, occurred_at FROM domain_events ORDER BY seq",
			)
			.all() as unknown as DomainEventRow[],
		alert_states: db
			.prepare(
				"SELECT task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count FROM alert_states ORDER BY task_id, trigger_kind, alert_epoch, anchor_key",
			)
			.all() as unknown as AlertStateRow[],
		alert_deliveries: db
			.prepare(
				"SELECT task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step, delivery_status, attempt_count, sent_at, last_error FROM alert_deliveries ORDER BY task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step",
			)
			.all() as unknown as AlertDeliveryRow[],
		user_settings: db
			.prepare(
				"SELECT singleton_id, active_area_id, vacation_mode, today_wip_cap, lookahead_horizon_days, in_progress_aging_days, waiting_aging_days, someday_review_days, nudge_window_start, nudge_window_end, default_alert_level, alert_tick_interval_ms FROM user_settings ORDER BY singleton_id",
			)
			.all() as unknown as UserSettingsRow[],
	};
}
