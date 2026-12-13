import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkDomainInvariants, DEFAULT_USER_SETTINGS, isIsoUtc, type IsoUtc } from "@gtd/domain";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./db.js";
import { StorageError } from "./errors.js";
import { getTableRowCounts, loadDomainSnapshot, type TableRowCounts } from "./repository.js";
import {
	createValidationCache,
	isRecord,
	validateAlertDeliveryRowObject,
	validateAlertStateRowObject,
	validateAreaRowObject,
	validateDomainEventRowObject,
	validateProjectRowObject,
	validateRecurrenceRuleRowObject,
	validateTaskDependencyRowObject,
	validateTaskRowObject,
	validateTaskTagRowObject,
	validateUserSettingsRowObject,
	type AlertDeliveryRow,
	type AlertStateRow,
	type AreaRow,
	type DomainEventRow,
	type ProjectRow,
	type RecurrenceRuleRow,
	type TaskDependencyRow,
	type TaskRow,
	type TaskTagRow,
	type UserSettingsRow,
} from "./rows.js";
import { ALL_TABLE_NAMES, SCHEMA_VERSION, type TableName } from "./schema.js";
import { withImmediateTransaction, withReadTransaction } from "./transactions.js";

export const JSONL_FORMAT_VERSION = 1 as const;
const DEFAULT_CHUNK_SIZE_BYTES = 64 * 1024;

export interface ExportJsonlOptions {
	readonly exportedAt?: IsoUtc | undefined;
	readonly chunkSizeBytes?: number | undefined;
	readonly includeEphemeral?: boolean | undefined;
}

export interface ExportJsonlResult {
	readonly targetPath: string;
	readonly exportedAt: IsoUtc;
	readonly lineCount: number;
	readonly rowCounts: TableRowCounts;
}

export interface ImportJsonlOptions {
	readonly replace?: boolean | undefined;
	readonly backupDir?: string | undefined;
	readonly createSafetyBackup?: boolean | undefined;
}

export interface ImportJsonlResult {
	readonly dbPath: string;
	readonly exportedAt: IsoUtc;
	readonly lineCount: number;
	readonly rowCounts: TableRowCounts;
	readonly backupPath: string | null;
}

interface ParsedJsonlData {
	readonly exportedAt: IsoUtc;
	readonly lineCount: number;
	readonly rowCounts: TableRowCounts;
	readonly areas: AreaRow[];
	readonly projects: ProjectRow[];
	readonly recurrence_rules: RecurrenceRuleRow[];
	readonly tasks: TaskRow[];
	readonly task_tags: TaskTagRow[];
	readonly task_dependencies: TaskDependencyRow[];
	readonly domain_events: DomainEventRow[];
	readonly alert_states: AlertStateRow[];
	readonly alert_deliveries: AlertDeliveryRow[];
	readonly user_settings: UserSettingsRow[];
}

const EXPORT_QUERIES: Readonly<Record<TableName, string>> = {
	areas:
		"SELECT id, name, description, version, conflict_of, deleted_at, created_at, updated_at FROM areas ORDER BY id",
	projects:
		"SELECT id, title, notes, status, area_id, internal_target_date, hard_deadline_json, warning_lead_days, alert_level, completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at FROM projects ORDER BY id",
	recurrence_rules:
		"SELECT id, title, notes, mode, anchor_field, anchor_date, every, unit, relative_offsets_json, deadline_spec_json, anchor_tz, project_id, area_id, tags_json, priority, estimated_minutes, timebox_cap_minutes, warning_lead_days, alert_level, last_occurrence_index, active, version, conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at FROM recurrence_rules ORDER BY id",
	tasks:
		"SELECT id, title, notes, status, lifecycle_json, project_id, area_id, priority, estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date, hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at, recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version, conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at FROM tasks ORDER BY id",
	task_tags: "SELECT task_id, tag_slug FROM task_tags ORDER BY task_id, tag_slug",
	task_dependencies:
		"SELECT upstream_task_id, downstream_task_id FROM task_dependencies ORDER BY upstream_task_id, downstream_task_id",
	domain_events:
		"SELECT seq, id, entity_type, entity_id, event_type, payload_json, occurred_at FROM domain_events ORDER BY seq",
	alert_states:
		"SELECT task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count FROM alert_states ORDER BY task_id, trigger_kind, alert_epoch, anchor_key",
	alert_deliveries:
		"SELECT task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step, delivery_status, attempt_count, sent_at, last_error FROM alert_deliveries ORDER BY task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step",
	user_settings:
		"SELECT singleton_id, active_area_id, vacation_mode, today_wip_cap, lookahead_horizon_days, in_progress_aging_days, waiting_aging_days, someday_review_days, nudge_window_start, nudge_window_end, default_alert_level, alert_tick_interval_ms FROM user_settings ORDER BY singleton_id",
};

function emptyRowCounts(): TableRowCounts {
	return {
		areas: 0,
		projects: 0,
		recurrence_rules: 0,
		tasks: 0,
		task_tags: 0,
		task_dependencies: 0,
		domain_events: 0,
		alert_states: 0,
		alert_deliveries: 0,
		user_settings: 0,
	};
}

function nowIsoUtc(): IsoUtc {
	const raw = new Date().toISOString();
	if (!isIsoUtc(raw)) {
		throw new StorageError("INVALID_DATABASE_STATE", `System clock produced invalid IsoUtc: ${raw}`);
	}
	return raw;
}

function removeFileQuietly(filePath: string): void {
	try {
		fs.rmSync(filePath, { force: true });
	} catch {
		// Best-effort cleanup of temp/sidecar files.
	}
}

export function exportDatabaseToJsonl(
	db: DatabaseSync,
	targetPath: string,
	options?: ExportJsonlOptions,
): ExportJsonlResult {
	const exportedAt = options?.exportedAt ?? nowIsoUtc();
	if (!isIsoUtc(exportedAt)) {
		throw new StorageError("INVALID_JSONL_HEADER", `Invalid exportedAt timestamp "${String(exportedAt)}".`);
	}
	const chunkSizeBytes = options?.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES;
	if (!Number.isInteger(chunkSizeBytes) || chunkSizeBytes < 1024) {
		throw new StorageError(
			"INVALID_DATABASE_STATE",
			`chunkSizeBytes must be an integer >= 1024, received ${String(chunkSizeBytes)}.`,
		);
	}

	fs.mkdirSync(path.dirname(targetPath), { recursive: true });
	const tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
	let fd: number | null = null;

	try {
		const result = withReadTransaction(db, () => {
			const uvRow = db.prepare("PRAGMA user_version;").get() as Record<string, unknown> | undefined;
			const userVersion = typeof uvRow?.["user_version"] === "number" ? uvRow["user_version"] : 0;
			if (userVersion !== SCHEMA_VERSION) {
				throw new StorageError(
					"SCHEMA_VERSION_MISMATCH",
					`Cannot export database with schema version ${userVersion}; expected ${SCHEMA_VERSION}.`,
					{ userVersion, expected: SCHEMA_VERSION },
				);
			}

			fd = fs.openSync(tmpPath, "w");
			const rowCounts = emptyRowCounts();
			let lineCount = 0;

			let buffer = "";
			const flushBuffer = (): void => {
				if (buffer.length > 0 && fd !== null) {
					fs.writeSync(fd, buffer, undefined, "utf8");
					buffer = "";
				}
			};
			const appendLine = (line: string): void => {
				buffer += line;
				lineCount += 1;
				if (buffer.length >= chunkSizeBytes) {
					flushBuffer();
				}
			};

			appendLine(
				`{"kind":"header","formatVersion":${JSONL_FORMAT_VERSION},"schemaVersion":${SCHEMA_VERSION},"exportedAt":${JSON.stringify(exportedAt)}}\n`,
			);

			const includeEphemeral = options?.includeEphemeral !== false;
			const ephemeralTables = new Set<TableName>([
				"domain_events",
				"alert_states",
				"alert_deliveries",
			]);

			for (const table of ALL_TABLE_NAMES) {
				if (!includeEphemeral && ephemeralTables.has(table)) {
					continue;
				}
				const stmt = db.prepare(EXPORT_QUERIES[table]);
				const prefix = `{"kind":"row","table":${JSON.stringify(table)},"data":`;
				let count = 0;
				for (const row of stmt.iterate()) {
					appendLine(`${prefix}${JSON.stringify(row)}}\n`);
					count += 1;
				}
				rowCounts[table] = count;
			}

			flushBuffer();
			fs.fsyncSync(fd);
			fs.closeSync(fd);
			fd = null;

			return { lineCount, rowCounts };
		});

		fs.renameSync(tmpPath, targetPath);

		return {
			targetPath,
			exportedAt,
			lineCount: result.lineCount,
			rowCounts: result.rowCounts,
		};
	} finally {
		if (fd !== null) {
			try {
				fs.closeSync(fd);
			} catch {
				// Ignore close failure during error unwinding.
			}
		}
		if (fs.existsSync(tmpPath)) {
			removeFileQuietly(tmpPath);
		}
	}
}

function parseAndValidateJsonl(jsonlPath: string): ParsedJsonlData {
	if (!fs.existsSync(jsonlPath)) {
		throw new StorageError("INVALID_JSONL", `JSONL file does not exist: ${jsonlPath}`);
	}

	const rawText = fs.readFileSync(jsonlPath, "utf8");
	const rawLines = rawText.split(/\r?\n/);
	while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
		rawLines.pop();
	}
	if (rawLines.length === 0) {
		throw new StorageError("INVALID_JSONL_HEADER", "JSONL file is empty; missing header line.");
	}

	let headerObj: unknown;
	try {
		headerObj = JSON.parse(rawLines[0]!);
	} catch (error) {
		throw new StorageError("INVALID_JSONL_HEADER", "Line 1 is not valid JSON.", undefined, {
			cause: error,
		});
	}

	if (!isRecord(headerObj)) {
		throw new StorageError("INVALID_JSONL_HEADER", "JSONL header must be a JSON object.");
	}
	const schemaVer = headerObj["schemaVersion"];
	if (
		headerObj["kind"] !== "header" ||
		headerObj["formatVersion"] !== JSONL_FORMAT_VERSION ||
		typeof schemaVer !== "number" ||
		!Number.isInteger(schemaVer) ||
		schemaVer < 1 ||
		schemaVer > SCHEMA_VERSION ||
		!isIsoUtc(headerObj["exportedAt"])
	) {
		throw new StorageError(
			"INVALID_JSONL_HEADER",
			`Invalid JSONL header: expected kind='header', formatVersion=1, schemaVersion in [1..${SCHEMA_VERSION}], valid exportedAt.`,
			{ header: headerObj },
		);
	}

	const exportedAt = headerObj["exportedAt"];
	const cache = createValidationCache();
	const rowCounts = emptyRowCounts();

	const areas: AreaRow[] = [];
	const projects: ProjectRow[] = [];
	const recurrence_rules: RecurrenceRuleRow[] = [];
	const tasks: TaskRow[] = [];
	const task_tags: TaskTagRow[] = [];
	const task_dependencies: TaskDependencyRow[] = [];
	const domain_events: DomainEventRow[] = [];
	const alert_states: AlertStateRow[] = [];
	const alert_deliveries: AlertDeliveryRow[] = [];
	const user_settings: UserSettingsRow[] = [];

	for (let i = 1; i < rawLines.length; i += 1) {
		const lineText = rawLines[i]!;
		const lineNumber = i + 1;
		if (lineText.trim().length === 0) {
			throw new StorageError(
				"INVALID_JSONL_RECORD",
				`Unexpected blank line at line ${lineNumber}.`,
			);
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(lineText);
		} catch (error) {
			throw new StorageError(
				"INVALID_JSONL",
				`Invalid JSON at line ${lineNumber}.`,
				{ lineNumber },
				{ cause: error },
			);
		}

		if (!isRecord(parsed) || parsed["kind"] !== "row" || !isRecord(parsed["data"])) {
			throw new StorageError(
				"INVALID_JSONL_RECORD",
				`Line ${lineNumber} must be { kind: "row", table: string, data: object }.`,
				{ lineNumber },
			);
		}

		const table = parsed["table"];
		const data = parsed["data"];

		try {
			switch (table) {
				case "areas":
					areas.push(validateAreaRowObject(data, cache));
					rowCounts.areas += 1;
					break;
				case "projects":
					projects.push(validateProjectRowObject(data, cache));
					rowCounts.projects += 1;
					break;
				case "recurrence_rules":
					recurrence_rules.push(validateRecurrenceRuleRowObject(data, cache));
					rowCounts.recurrence_rules += 1;
					break;
				case "tasks":
					tasks.push(validateTaskRowObject(data, cache));
					rowCounts.tasks += 1;
					break;
				case "task_tags":
					task_tags.push(validateTaskTagRowObject(data, cache));
					rowCounts.task_tags += 1;
					break;
				case "task_dependencies":
					task_dependencies.push(validateTaskDependencyRowObject(data));
					rowCounts.task_dependencies += 1;
					break;
				case "domain_events":
					domain_events.push(validateDomainEventRowObject(data, cache));
					rowCounts.domain_events += 1;
					break;
				case "alert_states":
					alert_states.push(validateAlertStateRowObject(data, cache));
					rowCounts.alert_states += 1;
					break;
				case "alert_deliveries":
					alert_deliveries.push(validateAlertDeliveryRowObject(data, cache));
					rowCounts.alert_deliveries += 1;
					break;
				case "user_settings":
					user_settings.push(validateUserSettingsRowObject(data));
					rowCounts.user_settings += 1;
					break;
				default:
					throw new StorageError(
						"INVALID_JSONL_RECORD",
						`Unknown table "${String(table)}" at line ${lineNumber}.`,
						{ lineNumber, table },
					);
			}
		} catch (error) {
			if (error instanceof StorageError && error.code !== "DATABASE_CORRUPT") {
				throw error;
			}
			const message = error instanceof Error ? error.message : String(error);
			throw new StorageError(
				"INVALID_JSONL_RECORD",
				`Invalid ${String(table)} record at line ${lineNumber}: ${message}`,
				{ lineNumber, table },
				{ cause: error },
			);
		}
	}

	if (user_settings.length > 1) {
		throw new StorageError(
			"INVALID_JSONL_RECORD",
			`Expected at most 1 user_settings row, found ${user_settings.length}.`,
		);
	}

	return {
		exportedAt,
		lineCount: rawLines.length,
		rowCounts,
		areas,
		projects,
		recurrence_rules,
		tasks,
		task_tags,
		task_dependencies,
		domain_events,
		alert_states,
		alert_deliveries,
		user_settings,
	};
}

function settingsEqualDefault(row: Record<string, unknown> | undefined): boolean {
	if (row === undefined) {
		return true;
	}
	return (
		row["singleton_id"] === 1 &&
		row["active_area_id"] === DEFAULT_USER_SETTINGS.activeAreaId &&
		row["vacation_mode"] === (DEFAULT_USER_SETTINGS.vacationMode ? 1 : 0) &&
		row["today_wip_cap"] === DEFAULT_USER_SETTINGS.todayWipCap &&
		row["lookahead_horizon_days"] === DEFAULT_USER_SETTINGS.lookaheadHorizonDays &&
		row["in_progress_aging_days"] === DEFAULT_USER_SETTINGS.inProgressAgingDays &&
		row["waiting_aging_days"] === DEFAULT_USER_SETTINGS.waitingAgingDays &&
		row["someday_review_days"] === DEFAULT_USER_SETTINGS.somedayReviewDays &&
		row["nudge_window_start"] === DEFAULT_USER_SETTINGS.nudgeWindowStart &&
		row["nudge_window_end"] === DEFAULT_USER_SETTINGS.nudgeWindowEnd &&
		row["default_alert_level"] === DEFAULT_USER_SETTINGS.defaultAlertLevel &&
		row["alert_tick_interval_ms"] === DEFAULT_USER_SETTINGS.alertTickIntervalMs
	);
}

interface TargetDbInspection {
	readonly exists: boolean;
	readonly hasSchema: boolean;
	readonly isNonEmpty: boolean;
}

function inspectTargetDatabase(dbPath: string): TargetDbInspection {
	if (!fs.existsSync(dbPath)) {
		return { exists: false, hasSchema: false, isNonEmpty: false };
	}

	const stat = fs.statSync(dbPath);
	const walExists = fs.existsSync(`${dbPath}-wal`) && fs.statSync(`${dbPath}-wal`).size > 0;
	if (stat.size === 0 && !walExists) {
		return { exists: true, hasSchema: false, isNonEmpty: false };
	}

	let db: DatabaseSync | null = null;
	try {
		db = openDatabase(dbPath);
		const counts = getTableRowCounts(db);
		const userTableCount =
			counts.areas +
			counts.projects +
			counts.recurrence_rules +
			counts.tasks +
			counts.task_tags +
			counts.task_dependencies +
			counts.domain_events +
			counts.alert_states +
			counts.alert_deliveries;

		if (userTableCount > 0) {
			return { exists: true, hasSchema: true, isNonEmpty: true };
		}

		const settingsRow = db
			.prepare("SELECT * FROM user_settings WHERE singleton_id = 1")
			.get() as Record<string, unknown> | undefined;
		const hasCustomSettings = !settingsEqualDefault(settingsRow);
		return { exists: true, hasSchema: true, isNonEmpty: hasCustomSettings };
	} catch (error) {
		throw new StorageError(
			"IMPORT_TARGET_NOT_EMPTY",
			`Existing file at "${dbPath}" is not an empty GTD database and cannot be inspected safely.`,
			{ dbPath },
			{ cause: error },
		);
	} finally {
		if (db?.isOpen) {
			try {
				db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
			} catch {
				// Ignore checkpoint error during inspection close.
			}
			db.close();
		}
	}
}

function createSafetyBackup(dbPath: string, backupDir: string): string {
	fs.mkdirSync(backupDir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const backupPath = path.join(
		backupDir,
		`${path.basename(dbPath)}.backup.${stamp}.${crypto.randomUUID()}.jsonl`,
	);

	let existingDb: DatabaseSync | null = null;
	try {
		existingDb = openDatabase(dbPath);
		exportDatabaseToJsonl(existingDb, backupPath);
		existingDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		existingDb.close();
		existingDb = null;
	} catch (error) {
		throw new StorageError(
			"IMPORT_BACKUP_FAILED",
			`Failed to create safety backup before replacing "${dbPath}".`,
			{ dbPath, backupPath },
			{ cause: error },
		);
	} finally {
		if (existingDb?.isOpen) {
			try {
				existingDb.close();
			} catch {
				// Ignore close failure.
			}
		}
	}

	if (!fs.existsSync(backupPath) || fs.statSync(backupPath).size === 0) {
		throw new StorageError(
			"IMPORT_BACKUP_FAILED",
			`Safety backup file was not written: "${backupPath}".`,
			{ backupPath },
		);
	}

	return backupPath;
}

function insertImportedData(db: DatabaseSync, data: ParsedJsonlData): void {
	db.exec("PRAGMA defer_foreign_keys = ON;");

	const insertArea = db.prepare(
		"INSERT INTO areas (id, name, description, version, conflict_of, deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
	);
	for (const row of data.areas) {
		insertArea.run(
			row.id,
			row.name,
			row.description,
			row.version,
			row.conflict_of,
			row.deleted_at,
			row.created_at,
			row.updated_at,
		);
	}

	const insertProject = db.prepare(
		`INSERT INTO projects (
			id, title, notes, status, area_id, internal_target_date, hard_deadline_json,
			warning_lead_days, alert_level, completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of data.projects) {
		insertProject.run(
			row.id,
			row.title,
			row.notes,
			row.status,
			row.area_id,
			row.internal_target_date,
			row.hard_deadline_json,
			row.warning_lead_days,
			row.alert_level,
			row.completed_at,
			row.dropped_at,
			row.version,
			row.conflict_of,
			row.deleted_at,
			row.created_at,
			row.updated_at,
		);
	}

	const insertRule = db.prepare(
		`INSERT INTO recurrence_rules (
			id, title, notes, mode, anchor_field, anchor_date, every, unit,
			relative_offsets_json, deadline_spec_json, anchor_tz, project_id, area_id,
			tags_json, priority, estimated_minutes, timebox_cap_minutes, warning_lead_days,
			alert_level, last_occurrence_index, active, version, conflict_of, deleted_at,
			deleted_by_project_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of data.recurrence_rules) {
		insertRule.run(
			row.id,
			row.title,
			row.notes,
			row.mode,
			row.anchor_field,
			row.anchor_date,
			row.every,
			row.unit,
			row.relative_offsets_json,
			row.deadline_spec_json,
			row.anchor_tz,
			row.project_id,
			row.area_id,
			row.tags_json,
			row.priority,
			row.estimated_minutes,
			row.timebox_cap_minutes,
			row.warning_lead_days,
			row.alert_level,
			row.last_occurrence_index,
			row.active,
			row.version,
			row.conflict_of,
			row.deleted_at,
			row.deleted_by_project_id,
			row.created_at,
			row.updated_at,
		);
	}

	const insertTask = db.prepare(
		`INSERT INTO tasks (
			id, title, notes, status, lifecycle_json, project_id, area_id, priority,
			estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date,
			hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at,
			recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version,
			conflict_of, deleted_at, deleted_by_project_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of data.tasks) {
		insertTask.run(
			row.id,
			row.title,
			row.notes,
			row.status,
			row.lifecycle_json,
			row.project_id,
			row.area_id,
			row.priority,
			row.estimated_minutes,
			row.timebox_cap_minutes,
			row.defer_until,
			row.scheduled,
			row.committed_for_date,
			row.hard_deadline_json,
			row.warning_lead_days,
			row.alert_level,
			row.alert_epoch,
			row.first_started_at,
			row.recurrence_rule_id,
			row.occurrence_index,
			row.waiting_project_hold_paused,
			row.version,
			row.conflict_of,
			row.deleted_at,
			row.deleted_by_project_id,
			row.created_at,
			row.updated_at,
		);
	}

	const insertTag = db.prepare("INSERT INTO task_tags (task_id, tag_slug) VALUES (?, ?)");
	for (const row of data.task_tags) {
		insertTag.run(row.task_id, row.tag_slug);
	}

	const insertDep = db.prepare(
		"INSERT INTO task_dependencies (upstream_task_id, downstream_task_id) VALUES (?, ?)",
	);
	for (const row of data.task_dependencies) {
		insertDep.run(row.upstream_task_id, row.downstream_task_id);
	}

	const insertEvent = db.prepare(
		`INSERT INTO domain_events (
			seq, id, entity_type, entity_id, event_type, payload_json, occurred_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)`,
	);
	let maxSeq = 0;
	for (const row of data.domain_events) {
		insertEvent.run(
			row.seq,
			row.id,
			row.entity_type,
			row.entity_id,
			row.event_type,
			row.payload_json,
			row.occurred_at,
		);
		if (row.seq > maxSeq) {
			maxSeq = row.seq;
		}
	}
	if (maxSeq > 0) {
		db.prepare(
			"INSERT INTO sqlite_sequence (name, seq) SELECT 'domain_events', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'domain_events')",
		).run(maxSeq);
		db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'domain_events'").run(
			maxSeq,
		);
	}

	const insertAlertState = db.prepare(
		`INSERT INTO alert_states (
			task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
		) VALUES (?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of data.alert_states) {
		insertAlertState.run(
			row.task_id,
			row.trigger_kind,
			row.alert_epoch,
			row.anchor_key,
			row.acked_at,
			row.snoozed_until,
			row.snooze_count,
		);
	}

	const insertAlertDelivery = db.prepare(
		`INSERT INTO alert_deliveries (
			task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step,
			delivery_status, attempt_count, sent_at, last_error
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of data.alert_deliveries) {
		insertAlertDelivery.run(
			row.task_id,
			row.trigger_kind,
			row.alert_epoch,
			row.anchor_key,
			row.snooze_count,
			row.escalation_step,
			row.delivery_status,
			row.attempt_count,
			row.sent_at,
			row.last_error,
		);
	}

	if (data.user_settings.length === 1) {
		const settings = data.user_settings[0]!;
		db.exec("DELETE FROM user_settings;");
		db.prepare(
			`INSERT INTO user_settings (
				singleton_id, active_area_id, vacation_mode, today_wip_cap, lookahead_horizon_days,
				in_progress_aging_days, waiting_aging_days, someday_review_days,
				nudge_window_start, nudge_window_end, default_alert_level, alert_tick_interval_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			settings.singleton_id,
			settings.active_area_id,
			settings.vacation_mode,
			settings.today_wip_cap,
			settings.lookahead_horizon_days,
			settings.in_progress_aging_days,
			settings.waiting_aging_days,
			settings.someday_review_days,
			settings.nudge_window_start,
			settings.nudge_window_end,
			settings.default_alert_level,
			settings.alert_tick_interval_ms,
		);
	}

	const fkViolations = db.prepare("PRAGMA foreign_key_check;").all();
	if (fkViolations.length > 0) {
		throw new StorageError(
			"IMPORT_FOREIGN_KEY_VIOLATION",
			`Imported JSONL violates ${fkViolations.length} foreign key constraint(s).`,
			{ violations: fkViolations },
		);
	}

	const invariantResult = checkDomainInvariants(loadDomainSnapshot(db));
	if (!invariantResult.ok) {
		throw new StorageError(
			"INVALID_JSONL_RECORD",
			`Imported JSONL violates domain invariant ${invariantResult.violations[0]?.invariant ?? "UNKNOWN"}: ${invariantResult.violations[0]?.message ?? ""}`,
			{ violations: invariantResult.violations },
		);
	}
}

export function importJsonlToDatabaseFile(
	jsonlPath: string,
	dbPath: string,
	options?: ImportJsonlOptions,
): ImportJsonlResult {
	const parsed = parseAndValidateJsonl(jsonlPath);
	const replace = options?.replace === true;
	const inspection = inspectTargetDatabase(dbPath);

	if (inspection.isNonEmpty && !replace) {
		throw new StorageError(
			"IMPORT_TARGET_NOT_EMPTY",
			`Target database "${dbPath}" is non-empty. Pass replace: true to back up and replace it.`,
			{ dbPath },
		);
	}

	let backupPath: string | null = null;
	if (inspection.isNonEmpty && replace && options?.createSafetyBackup !== false) {
		const backupDir = options?.backupDir ?? path.dirname(dbPath);
		backupPath = createSafetyBackup(dbPath, backupDir);
	}

	fs.mkdirSync(path.dirname(dbPath), { recursive: true });
	const tmpDbPath = `${dbPath}.restore.${process.pid}.${crypto.randomUUID()}.tmp.db`;
	let tmpDb: DatabaseSync | null = null;

	try {
		tmpDb = openDatabase(tmpDbPath);
		withImmediateTransaction(tmpDb, () => {
			insertImportedData(tmpDb!, parsed);
		});

		tmpDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		tmpDb.exec("PRAGMA journal_mode = DELETE;");
		tmpDb.close();
		tmpDb = null;

		removeFileQuietly(`${tmpDbPath}-wal`);
		removeFileQuietly(`${tmpDbPath}-shm`);
		removeFileQuietly(`${dbPath}-wal`);
		removeFileQuietly(`${dbPath}-shm`);

		fs.renameSync(tmpDbPath, dbPath);

		return {
			dbPath,
			exportedAt: parsed.exportedAt,
			lineCount: parsed.lineCount,
			rowCounts: parsed.rowCounts,
			backupPath,
		};
	} finally {
		if (tmpDb?.isOpen) {
			try {
				tmpDb.close();
			} catch {
				// Ignore close failure during cleanup.
			}
		}
		removeFileQuietly(tmpDbPath);
		removeFileQuietly(`${tmpDbPath}-wal`);
		removeFileQuietly(`${tmpDbPath}-shm`);
		removeFileQuietly(`${tmpDbPath}-journal`);
	}
}
