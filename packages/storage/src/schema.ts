import { DEFAULT_USER_SETTINGS } from "@gtd/domain";
import type { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 3 as const;

export const ALL_TABLE_NAMES = [
	"areas",
	"projects",
	"recurrence_rules",
	"tasks",
	"task_tags",
	"task_dependencies",
	"domain_events",
	"alert_states",
	"alert_deliveries",
	"user_settings",
] as const;

export type TableName = (typeof ALL_TABLE_NAMES)[number];

export const V1_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS areas (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT NOT NULL,
	version INTEGER NOT NULL,
	conflict_of TEXT REFERENCES areas(id),
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS projects (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	notes TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('Active','OnHold','Completed','Dropped')),
	area_id TEXT REFERENCES areas(id),
	internal_target_date TEXT,
	hard_deadline_json TEXT,
	completed_at TEXT,
	dropped_at TEXT,
	version INTEGER NOT NULL,
	conflict_of TEXT REFERENCES projects(id),
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS recurrence_rules (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	notes TEXT NOT NULL,
	mode TEXT NOT NULL CHECK (mode IN ('StrictCalendar','CatchUpCalendar','FromCompletion')),
	anchor_field TEXT NOT NULL CHECK (anchor_field IN ('scheduled','hardDeadline','deferUntil')),
	anchor_date TEXT NOT NULL,
	every INTEGER NOT NULL CHECK (every >= 1),
	unit TEXT NOT NULL CHECK (unit IN ('day','week','month','year')),
	relative_offsets_json TEXT NOT NULL,
	deadline_spec_json TEXT,
	anchor_tz TEXT,
	project_id TEXT REFERENCES projects(id),
	area_id TEXT REFERENCES areas(id),
	tags_json TEXT NOT NULL,
	priority TEXT NOT NULL CHECK (priority IN ('P1','P2','P3')),
	estimated_minutes INTEGER,
	timebox_cap_minutes INTEGER,
	warning_lead_days INTEGER,
	alert_level TEXT NOT NULL CHECK (alert_level IN ('Silent','Nudge','Critical')),
	last_occurrence_index INTEGER NOT NULL CHECK (last_occurrence_index >= 0),
	active INTEGER NOT NULL CHECK (active IN (0,1)),
	version INTEGER NOT NULL,
	conflict_of TEXT REFERENCES recurrence_rules(id),
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	notes TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('Inbox','Active','InProgress','Waiting','Someday','Done','Skipped','Dropped')),
	lifecycle_json TEXT NOT NULL,
	project_id TEXT REFERENCES projects(id),
	area_id TEXT REFERENCES areas(id),
	priority TEXT NOT NULL CHECK (priority IN ('P1','P2','P3')),
	estimated_minutes INTEGER,
	timebox_cap_minutes INTEGER,
	defer_until TEXT,
	scheduled TEXT,
	committed_for_date TEXT,
	hard_deadline_json TEXT,
	warning_lead_days INTEGER,
	alert_level TEXT NOT NULL CHECK (alert_level IN ('Silent','Nudge','Critical')),
	alert_epoch INTEGER NOT NULL,
	first_started_at TEXT,
	recurrence_rule_id TEXT REFERENCES recurrence_rules(id),
	occurrence_index INTEGER,
	waiting_project_hold_paused INTEGER NOT NULL CHECK (waiting_project_hold_paused IN (0,1)),
	version INTEGER NOT NULL,
	conflict_of TEXT REFERENCES tasks(id),
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	CHECK (project_id IS NULL OR area_id IS NULL),
	CHECK ((recurrence_rule_id IS NULL) = (occurrence_index IS NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_recurrence_occurrence
	ON tasks(recurrence_rule_id, occurrence_index)
	WHERE recurrence_rule_id IS NOT NULL AND conflict_of IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_recurrence_single_open
	ON tasks(recurrence_rule_id)
	WHERE recurrence_rule_id IS NOT NULL
	  AND conflict_of IS NULL
	  AND deleted_at IS NULL
	  AND status IN ('Inbox','Active','InProgress','Waiting','Someday');

CREATE INDEX IF NOT EXISTS idx_tasks_status_open
	ON tasks(status)
	WHERE deleted_at IS NULL AND conflict_of IS NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_project_id
	ON tasks(project_id)
	WHERE project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_area_id
	ON tasks(area_id)
	WHERE area_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_committed_for_date
	ON tasks(committed_for_date)
	WHERE committed_for_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_conflict_of
	ON tasks(conflict_of)
	WHERE conflict_of IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_deleted_at
	ON tasks(deleted_at)
	WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_tags (
	task_id TEXT NOT NULL REFERENCES tasks(id),
	tag_slug TEXT NOT NULL,
	PRIMARY KEY (task_id, tag_slug)
) STRICT;

CREATE TABLE IF NOT EXISTS task_dependencies (
	upstream_task_id TEXT NOT NULL REFERENCES tasks(id),
	downstream_task_id TEXT NOT NULL REFERENCES tasks(id),
	PRIMARY KEY (upstream_task_id, downstream_task_id),
	CHECK (upstream_task_id <> downstream_task_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_task_dependencies_downstream
	ON task_dependencies(downstream_task_id);

CREATE TABLE IF NOT EXISTS domain_events (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	id TEXT NOT NULL UNIQUE,
	entity_type TEXT NOT NULL CHECK (entity_type IN ('task','project','area','recurrence_rule','dependency','settings','alert','proposal','system')),
	entity_id TEXT NOT NULL,
	event_type TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	occurred_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_domain_events_entity
	ON domain_events(entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_domain_events_occurred_at
	ON domain_events(occurred_at);

CREATE TABLE IF NOT EXISTS alert_states (
	task_id TEXT NOT NULL REFERENCES tasks(id),
	trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('HardDeadline','WarningLead','WaitingFollowUp','ScheduledDue','TimeboxExceeded')),
	alert_epoch INTEGER NOT NULL,
	anchor_key TEXT NOT NULL,
	acked_at TEXT,
	snoozed_until TEXT,
	snooze_count INTEGER NOT NULL,
	PRIMARY KEY (task_id, trigger_kind, alert_epoch, anchor_key)
) STRICT;

CREATE TABLE IF NOT EXISTS alert_deliveries (
	task_id TEXT NOT NULL REFERENCES tasks(id),
	trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('HardDeadline','WarningLead','WaitingFollowUp','ScheduledDue','TimeboxExceeded')),
	alert_epoch INTEGER NOT NULL,
	anchor_key TEXT NOT NULL,
	snooze_count INTEGER NOT NULL,
	escalation_step INTEGER NOT NULL,
	delivery_status TEXT NOT NULL CHECK (delivery_status IN ('pending','sent','failed')),
	attempt_count INTEGER NOT NULL,
	sent_at TEXT,
	last_error TEXT,
	PRIMARY KEY (task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step)
) STRICT;

CREATE TABLE IF NOT EXISTS user_settings (
	singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
	active_area_id TEXT REFERENCES areas(id),
	vacation_mode INTEGER NOT NULL CHECK (vacation_mode IN (0,1)),
	today_wip_cap INTEGER NOT NULL,
	lookahead_horizon_days INTEGER NOT NULL,
	in_progress_aging_days INTEGER NOT NULL,
	waiting_aging_days INTEGER NOT NULL,
	someday_review_days INTEGER NOT NULL,
	nudge_window_start TEXT NOT NULL,
	nudge_window_end TEXT NOT NULL,
	default_alert_level TEXT NOT NULL CHECK (default_alert_level IN ('Silent','Nudge','Critical')),
	alert_tick_interval_ms INTEGER NOT NULL
) STRICT;
`;

export function applyMigrationV1(db: DatabaseSync): void {
	db.exec(V1_SCHEMA_SQL);
	db.prepare(
		`INSERT OR IGNORE INTO user_settings (
			singleton_id,
			active_area_id,
			vacation_mode,
			today_wip_cap,
			lookahead_horizon_days,
			in_progress_aging_days,
			waiting_aging_days,
			someday_review_days,
			nudge_window_start,
			nudge_window_end,
			default_alert_level,
			alert_tick_interval_ms
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		DEFAULT_USER_SETTINGS.singletonId,
		DEFAULT_USER_SETTINGS.activeAreaId,
		DEFAULT_USER_SETTINGS.vacationMode ? 1 : 0,
		DEFAULT_USER_SETTINGS.todayWipCap,
		DEFAULT_USER_SETTINGS.lookaheadHorizonDays,
		DEFAULT_USER_SETTINGS.inProgressAgingDays,
		DEFAULT_USER_SETTINGS.waitingAgingDays,
		DEFAULT_USER_SETTINGS.somedayReviewDays,
		DEFAULT_USER_SETTINGS.nudgeWindowStart,
		DEFAULT_USER_SETTINGS.nudgeWindowEnd,
		DEFAULT_USER_SETTINGS.defaultAlertLevel,
		DEFAULT_USER_SETTINGS.alertTickIntervalMs,
	);
	db.exec("PRAGMA user_version = 1;");
}

export function applyMigrationV2(db: DatabaseSync): void {
	db.exec(`
ALTER TABLE projects ADD COLUMN alert_level TEXT NOT NULL DEFAULT 'Silent' CHECK (alert_level IN ('Silent','Nudge','Critical'));
ALTER TABLE projects ADD COLUMN warning_lead_days INTEGER;
PRAGMA user_version = 2;
`);
}

export function applyMigrationV3(db: DatabaseSync): void {
	db.exec(`
ALTER TABLE recurrence_rules ADD COLUMN deleted_by_project_id TEXT DEFAULT NULL;
ALTER TABLE tasks ADD COLUMN deleted_by_project_id TEXT DEFAULT NULL;
PRAGMA user_version = 3;
`);
}
