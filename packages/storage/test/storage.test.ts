import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	DEFAULT_USER_SETTINGS,
	applyAreaCommand,
	applyProjectCommand,
	applyRecurrenceCommand,
	applyTaskCommand,
	createClockContext,
	createEmptySnapshot,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTagSlug,
	parseTaskId,
	type AlertDelivery,
	type AlertState,
	type MutationBundle,
} from "@gtd/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
	ALL_TABLE_NAMES,
	SCHEMA_VERSION,
	StorageError,
	V1_SCHEMA_SQL,
	dumpAllTables,
	exportDatabaseToJsonl,
	getDatabaseInitMetadata,
	getTableRowCounts,
	importJsonlToDatabaseFile,
	inspectDatabasePragmas,
	listDomainEvents,
	loadAlertDeliveries,
	loadAlertStates,
	loadDomainSnapshot,
	openDatabase,
	persistMutationBundle,
	upsertAlertDelivery,
	upsertAlertState,
	withImmediateTransaction,
} from "../src/index.js";

function must<T>(
	res:
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: { readonly code: string; readonly message: string } },
): T {
	if (!res.ok) {
		throw new Error(`${res.error.code}: ${res.error.message}`);
	}
	return res.value;
}

const UTC = must(parseIanaTimeZone("UTC"));
const NY = must(parseIanaTimeZone("America/New_York"));
const T0 = createClockContext(must(parseIsoUtc("2026-03-10T10:00:00Z")), UTC);
const T1 = createClockContext(must(parseIsoUtc("2026-03-10T11:00:00Z")), NY);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const STORAGE_DIST_INDEX_URL = pathToFileURL(
	path.resolve(TEST_DIR, "../dist/index.js"),
).href;
const DOMAIN_DIST_INDEX_URL = pathToFileURL(
	path.resolve(TEST_DIR, "../../domain/dist/index.js"),
).href;

const tempDirs: string[] = [];

function makeTempDir(prefix = "gtd-storage-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function listTempArtifacts(dir: string): string[] {
	return fs.readdirSync(dir).filter((name) => name.includes(".tmp"));
}

function runChildProcess(script: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--input-type=module", "-", ...args], {
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			resolve({ code: code ?? 1, stdout, stderr });
		});
		child.stdin.end(script);
	});
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("@gtd/storage PR-03 persistence", () => {
	it("initializes PRAGMAs in exact order (busy_timeout -> WAL -> foreign_keys -> user_version) and seeds defaults", () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "init.db");
		const db = openDatabase(dbPath);
		try {
			const pragmas = inspectDatabasePragmas(db);
			const meta = getDatabaseInitMetadata(db);
			expect(meta).not.toBeNull();
			expect(meta!.executedPragmas).toEqual([
				"PRAGMA busy_timeout = 5000;",
				"PRAGMA journal_mode = WAL;",
				"PRAGMA foreign_keys = ON;",
				"PRAGMA user_version;",
				`PRAGMA user_version = ${SCHEMA_VERSION};`,
			]);
			expect(meta!.initialUserVersion).toBe(0);
			expect(meta!.finalUserVersion).toBe(SCHEMA_VERSION);
			expect(meta!.migrated).toBe(true);

			expect(pragmas.busyTimeout).toBe(5000);
			expect(pragmas.journalMode.toLowerCase()).toBe("wal");
			expect(pragmas.foreignKeys).toBe(1);
			expect(pragmas.userVersion).toBe(SCHEMA_VERSION);

			const tables = db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
				)
				.all()
				.map((r) => String(r["name"]));
			expect(tables).toEqual([...ALL_TABLE_NAMES].sort());

			const snap = loadDomainSnapshot(db);
			expect(snap.settings).toEqual(DEFAULT_USER_SETTINGS);
		} finally {
			db.close();
		}

		// Re-opening does not re-run migration.
		const db2 = openDatabase(dbPath);
		try {
			const meta2 = getDatabaseInitMetadata(db2);
			expect(meta2!.initialUserVersion).toBe(SCHEMA_VERSION);
			expect(meta2!.finalUserVersion).toBe(SCHEMA_VERSION);
			expect(meta2!.migrated).toBe(false);
		} finally {
			db2.close();
		}
	});

	it("migrates existing V1 databases to V2 with default project alert columns and round-trips V2 projects through JSONL", () => {
		const dir = makeTempDir();
		const v1DbPath = path.join(dir, "legacy-v1.db");
		const jsonlPath = path.join(dir, "migrated-v2.jsonl");
		const reimportedDbPath = path.join(dir, "reimported-v2.db");

		// Seed a genuine V1 SQLite DB before opening via openDatabase
		const rawV1 = new DatabaseSync(v1DbPath);
		try {
			rawV1.exec(V1_SCHEMA_SQL);
			rawV1.exec("PRAGMA user_version = 1;");
			rawV1.prepare(
				`INSERT INTO user_settings (
					singleton_id, active_area_id, vacation_mode, today_wip_cap,
					lookahead_horizon_days, in_progress_aging_days, waiting_aging_days,
					someday_review_days, nudge_window_start, nudge_window_end,
					default_alert_level, alert_tick_interval_ms
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				DEFAULT_USER_SETTINGS.singletonId,
				null,
				0,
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
			rawV1.prepare(
				`INSERT INTO projects (
					id, title, notes, status, area_id, internal_target_date, hard_deadline_json,
					completed_at, dropped_at, version, conflict_of, deleted_at, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				"legacy-proj",
				"Legacy V1 Project",
				"",
				"Active",
				null,
				null,
				null,
				null,
				null,
				1,
				null,
				null,
				T0.nowUtc,
				T0.nowUtc,
			);
			rawV1.prepare(
				`INSERT INTO tasks (
					id, title, notes, status, lifecycle_json, project_id, area_id,
					priority, estimated_minutes, timebox_cap_minutes, defer_until, scheduled,
					committed_for_date, hard_deadline_json, warning_lead_days, alert_level, alert_epoch,
					first_started_at, recurrence_rule_id, occurrence_index, waiting_project_hold_paused,
					version, conflict_of, deleted_at, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				"legacy-task",
				"Legacy V1 Task",
				"",
				"Active",
				'{"status":"Active"}',
				"legacy-proj",
				null,
				"P2",
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				"Silent",
				0,
				null,
				null,
				null,
				0,
				1,
				null,
				null,
				T0.nowUtc,
				T0.nowUtc,
			);
		} finally {
			rawV1.close();
		}

		// Opening triggers V1 -> V3 migration
		const migratedDb = openDatabase(v1DbPath);
		try {
			const meta = getDatabaseInitMetadata(migratedDb);
			expect(meta!.initialUserVersion).toBe(1);
			expect(meta!.finalUserVersion).toBe(SCHEMA_VERSION);
			expect(meta!.migrated).toBe(true);

			const snap = loadDomainSnapshot(migratedDb);
			const legacyProj = snap.projects.find((p) => p.id === "legacy-proj")!;
			expect(legacyProj.alertLevel).toBe("Silent");
			expect(legacyProj.warningLeadDays).toBeNull();
			expect(snap.tasks.find((t) => t.id === "legacy-task")!.projectId).toBe("legacy-proj");

			// Persist a new project with explicit Critical & warningLeadDays: 4 and export JSONL
			const p2Id = must(parseProjectId("v2-proj"));
			const b = must(
				applyProjectCommand(
					snap,
					{ kind: "CreateProject", id: p2Id, title: "V2 Project", alertLevel: "Critical", warningLeadDays: 4 },
					T1,
				),
			);
			persistMutationBundle(migratedDb, b);
			exportDatabaseToJsonl(migratedDb, jsonlPath, { exportedAt: T1.nowUtc });
		} finally {
			migratedDb.close();
		}

		importJsonlToDatabaseFile(jsonlPath, reimportedDbPath);
		const verifyDb = openDatabase(reimportedDbPath);
		try {
			const snap2 = loadDomainSnapshot(verifyDb);
			const p2 = snap2.projects.find((p) => p.id === "v2-proj")!;
			expect(p2.alertLevel).toBe("Critical");
			expect(p2.warningLeadDays).toBe(4);
			expect(snap2.projects.find((p) => p.id === "legacy-proj")!.alertLevel).toBe("Silent");
		} finally {
			verifyDb.close();
		}
	});

	it("enforces STRICT types, CHECK constraints, and recurrence partial unique indexes while isolating conflicts", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "constraints.db"));
		try {
			// STRICT rejects invalid integer string in version
			expect(() =>
				db
					.prepare(
						"INSERT INTO areas (id, name, description, version, conflict_of, deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
					)
					.run("a1", "Work", "", "not-an-int", null, null, T0.nowUtc, T0.nowUtc),
			).toThrow();

			// Create recurrence rule + first occurrence via domain, persist, then verify partial indexes.
			let snap = loadDomainSnapshot(db);
			const ruleId = must(parseRecurrenceRuleId("rule-1"));
			const t1 = must(parseTaskId("task-occ-1"));
			const b1 = must(
				applyRecurrenceCommand(
					snap,
					{
						kind: "CreateRecurrenceSeries",
						ruleId,
						firstTaskId: t1,
						title: "Weekly review",
						mode: "StrictCalendar",
						anchorField: "scheduled",
						anchorDate: must(parsePlainDate("2026-03-10")),
						every: 1,
						unit: "week",
						tags: [must(parseTagSlug("@review"))],
					},
					T0,
				),
			);
			persistMutationBundle(db, b1);
			snap = b1.snapshot;

			// Direct SQL insert of second open non-conflict instance on same rule must fail idx_tasks_recurrence_single_open
			expect(() =>
				db
					.prepare(
						`INSERT INTO tasks (
							id, title, notes, status, lifecycle_json, project_id, area_id, priority,
							estimated_minutes, timebox_cap_minutes, defer_until, scheduled, committed_for_date,
							hard_deadline_json, warning_lead_days, alert_level, alert_epoch, first_started_at,
							recurrence_rule_id, occurrence_index, waiting_project_hold_paused, version,
							conflict_of, deleted_at, created_at, updated_at
						) VALUES (?, ?, '', 'Active', '{"status":"Active"}', NULL, NULL, 'P2', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Nudge', 0, NULL, ?, 2, 0, 1, NULL, NULL, ?, ?)`,
					)
					.run("illegal-second-open", "Bad", ruleId, T0.nowUtc, T0.nowUtc),
			).toThrow();

			// Conflict copy of recurring open task with same occurrence_index=1 MUST succeed (isolated from both partial unique indexes)
			const conflictId = must(parseTaskId("task-occ-1-conflict"));
			const bConflict = must(
				applyTaskCommand(
					snap,
					{
						kind: "RecordTaskConflict",
						originalTaskId: t1,
						conflictTaskId: conflictId,
						incoming: { title: "Weekly review edited offline" },
					},
					T1,
				),
			);
			persistMutationBundle(db, bConflict);

			const loaded = loadDomainSnapshot(db);
			const conflictTask = loaded.tasks.find((t) => t.id === conflictId);
			expect(conflictTask).toBeDefined();
			expect(conflictTask!.conflictOf).toBe(t1);
			expect(conflictTask!.recurrenceRuleId).toBe(ruleId);
			expect(conflictTask!.occurrenceIndex).toBe(1);
			expect(conflictTask!.tags).toEqual(["@review"]);
		} finally {
			db.close();
		}
	});

	it("rolls back the entire transaction when an exception is thrown mid-transaction", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "rollback.db"));
		try {
			const areaId = must(parseAreaId("area-1"));
			const taskId = must(parseTaskId("task-1"));
			const bArea = must(
				applyAreaCommand(
					loadDomainSnapshot(db),
					{ kind: "CreateArea", id: areaId, name: "Work" },
					T0,
				),
			);
			persistMutationBundle(db, bArea);

			let snap = loadDomainSnapshot(db);
			const bTask = must(
				applyTaskCommand(
					snap,
					{
						kind: "CaptureTask",
						id: taskId,
						title: "Should rollback",
						areaId,
						tags: [must(parseTagSlug("@focus"))],
					},
					T1,
				),
			);

			expect(() =>
				withImmediateTransaction(db, () => {
					persistMutationBundle(db, bTask);
					throw new Error("Simulated crash mid-transaction");
				}),
			).toThrow("Simulated crash mid-transaction");

			expect(db.isTransaction).toBe(false);
			snap = loadDomainSnapshot(db);
			expect(snap.tasks).toHaveLength(0);
			expect(getTableRowCounts(db).task_tags).toBe(0);
			expect(listDomainEvents(db)).toHaveLength(1);
		} finally {
			db.close();
		}
	});

	it("supports lossless JSONL export, fresh import, rejection of non-empty DB, and backup-first replace", () => {
		const dir = makeTempDir();
		const srcPath = path.join(dir, "source.db");
		const exportPath = path.join(dir, "export.jsonl");
		const freshPath = path.join(dir, "fresh.db");
		const existingPath = path.join(dir, "existing.db");
		const backupDir = path.join(dir, "backups");

		const srcDb = openDatabase(srcPath);
		let expectedDump;
		try {
			let snap = loadDomainSnapshot(srcDb);
			const areaId = must(parseAreaId("area-work"));
			const projId = must(parseProjectId("proj-launch"));
			const ruleId = must(parseRecurrenceRuleId("rule-standup"));
			const t1 = must(parseTaskId("task-1"));
			const t2 = must(parseTaskId("task-2"));
			const tRec = must(parseTaskId("task-rec-1"));

			const bundles: MutationBundle[] = [];
			const run = (b: MutationBundle) => {
				snap = b.snapshot;
				bundles.push(b);
			};

			run(must(applyAreaCommand(snap, { kind: "CreateArea", id: areaId, name: "Work" }, T0)));
			run(
				must(
					applyProjectCommand(
						snap,
						{
							kind: "CreateProject",
							id: projId,
							title: "Launch",
							areaId,
							internalTargetDate: must(parsePlainDate("2026-03-20")),
							hardDeadline: {
								kind: "instant",
								utc: must(parseIsoUtc("2026-03-25T16:00:00Z")),
								originTz: NY,
							},
						},
						T0,
					),
				),
			);
			run(
				must(
					applyTaskCommand(
						snap,
						{
							kind: "CaptureTask",
							id: t1,
							title: "Draft spec",
							projectId: projId,
							tags: [must(parseTagSlug("@deep")), must(parseTagSlug("desk"))],
						},
						T0,
					),
				),
			);
			run(
				must(
					applyTaskCommand(
						snap,
						{ kind: "CaptureTask", id: t2, title: "Publish spec", projectId: projId },
						T0,
					),
				),
			);
			run(
				must(
					applyTaskCommand(
						snap,
						{ kind: "AddDependency", upstreamTaskId: t1, downstreamTaskId: t2 },
						T0,
					),
				),
			);
			run(
				must(
					applyRecurrenceCommand(
						snap,
						{
							kind: "CreateRecurrenceSeries",
							ruleId,
							firstTaskId: tRec,
							title: "Daily sync",
							mode: "StrictCalendar",
							anchorField: "scheduled",
							anchorDate: must(parsePlainDate("2026-03-10")),
							every: 1,
							unit: "day",
							projectId: projId,
						},
						T0,
					),
				),
			);

			withImmediateTransaction(srcDb, () => {
				for (const b of bundles) {
					persistMutationBundle(srcDb, b);
				}
				const alertState: AlertState = {
					taskId: t1,
					triggerKind: "ScheduledDue",
					alertEpoch: 0,
					anchorKey: "scheduled:2026-03-10",
					ackedAt: null,
					snoozedUntil: T1.nowUtc,
					snoozeCount: 1,
				};
				upsertAlertState(srcDb, alertState);
				const delivery: AlertDelivery = {
					taskId: t1,
					triggerKind: "ScheduledDue",
					alertEpoch: 0,
					anchorKey: "scheduled:2026-03-10",
					snoozeCount: 1,
					escalationStep: 0,
					deliveryStatus: "sent",
					attemptCount: 1,
					sentAt: T0.nowUtc,
					lastError: null,
				};
				upsertAlertDelivery(srcDb, delivery);
			});

			expectedDump = dumpAllTables(srcDb);
			const exportRes = exportDatabaseToJsonl(srcDb, exportPath, { exportedAt: T1.nowUtc });
			expect(exportRes.exportedAt).toBe(T1.nowUtc);
			expect(exportRes.rowCounts.tasks).toBe(3);
			expect(exportRes.rowCounts.alert_states).toBe(1);
			expect(exportRes.rowCounts.alert_deliveries).toBe(1);
			expect(listTempArtifacts(dir)).toEqual([]);
		} finally {
			srcDb.close();
		}

		// Import into fresh DB
		const importFreshRes = importJsonlToDatabaseFile(exportPath, freshPath);
		expect(importFreshRes.backupPath).toBeNull();
		expect(listTempArtifacts(dir)).toEqual([]);

		const freshDb = openDatabase(freshPath);
		try {
			expect(dumpAllTables(freshDb)).toEqual(expectedDump);
			expect(loadAlertStates(freshDb)).toHaveLength(1);
			expect(loadAlertDeliveries(freshDb)).toHaveLength(1);

			// Verify sqlite_sequence was updated so next event gets seq > max
			const maxSeq = expectedDump.domain_events[expectedDump.domain_events.length - 1]!.seq;
			const nextTask = must(
				applyTaskCommand(
					loadDomainSnapshot(freshDb),
					{ kind: "CaptureTask", id: must(parseTaskId("task-after-import")), title: "After" },
					T1,
				),
			);
			persistMutationBundle(freshDb, nextTask);
			const eventsAfter = listDomainEvents(freshDb, { afterSeq: maxSeq });
			expect(eventsAfter).toHaveLength(1);
			expect(eventsAfter[0]!.seq).toBe(maxSeq + 1);
		} finally {
			freshDb.close();
		}

		// Prepare pre-populated existing DB and verify rejection without replace: true
		const existingDb = openDatabase(existingPath);
		let preReplaceDump;
		try {
			const b = must(
				applyTaskCommand(
					createEmptySnapshot(),
					{ kind: "CaptureTask", id: must(parseTaskId("old-task")), title: "Existing item" },
					T0,
				),
			);
			persistMutationBundle(existingDb, b);
			preReplaceDump = dumpAllTables(existingDb);
		} finally {
			existingDb.close();
		}

		expect(() => importJsonlToDatabaseFile(exportPath, existingPath)).toThrowError(StorageError);
		try {
			importJsonlToDatabaseFile(exportPath, existingPath);
		} catch (error) {
			expect((error as StorageError).code).toBe("IMPORT_TARGET_NOT_EMPTY");
		}
		// Existing DB remains untouched
		const verifyUntouched = openDatabase(existingPath);
		try {
			expect(dumpAllTables(verifyUntouched)).toEqual(preReplaceDump);
		} finally {
			verifyUntouched.close();
		}

		// Replace with replace: true creates valid backup first, then replaces cleanly
		const replaceRes = importJsonlToDatabaseFile(exportPath, existingPath, {
			replace: true,
			backupDir,
		});
		expect(replaceRes.backupPath).not.toBeNull();
		expect(fs.existsSync(replaceRes.backupPath!)).toBe(true);
		expect(listTempArtifacts(dir)).toEqual([]);

		const replacedDb = openDatabase(existingPath);
		try {
			expect(dumpAllTables(replacedDb)).toEqual(expectedDump);
		} finally {
			replacedDb.close();
		}

		// Verify backup JSONL restores the pre-replace state losslessly
		const restoredFromBackupPath = path.join(dir, "restored-backup.db");
		importJsonlToDatabaseFile(replaceRes.backupPath!, restoredFromBackupPath);
		const backupVerifyDb = openDatabase(restoredFromBackupPath);
		try {
			expect(dumpAllTables(backupVerifyDb)).toEqual(preReplaceDump);
		} finally {
			backupVerifyDb.close();
		}
	});

	it("rejects invalid JSONL and broken foreign keys without leaving temp artifacts", () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "target.db");
		const badHeaderPath = path.join(dir, "bad-header.jsonl");
		const badFkPath = path.join(dir, "bad-fk.jsonl");

		fs.writeFileSync(
			badHeaderPath,
			'{"kind":"header","formatVersion":2,"schemaVersion":1,"exportedAt":"2026-03-10T10:00:00Z"}\n',
			"utf8",
		);
		expect(() => importJsonlToDatabaseFile(badHeaderPath, dbPath)).toThrowError(StorageError);
		expect(fs.existsSync(dbPath)).toBe(false);
		expect(listTempArtifacts(dir)).toEqual([]);

		const brokenTask = {
			kind: "row",
			table: "tasks",
			data: {
				id: "orphan-task",
				title: "Broken FK",
				notes: "",
				status: "Inbox",
				lifecycle_json: '{"status":"Inbox"}',
				project_id: "nonexistent-project",
				area_id: null,
				priority: "P2",
				estimated_minutes: null,
				timebox_cap_minutes: null,
				defer_until: null,
				scheduled: null,
				committed_for_date: null,
				hard_deadline_json: null,
				warning_lead_days: null,
				alert_level: "Nudge",
				alert_epoch: 0,
				first_started_at: null,
				recurrence_rule_id: null,
				occurrence_index: null,
				waiting_project_hold_paused: 0,
				version: 1,
				conflict_of: null,
				deleted_at: null,
				created_at: T0.nowUtc,
				updated_at: T0.nowUtc,
			},
		};
		fs.writeFileSync(
			badFkPath,
			`{"kind":"header","formatVersion":1,"schemaVersion":1,"exportedAt":"2026-03-10T10:00:00Z"}\n${JSON.stringify(brokenTask)}\n`,
			"utf8",
		);
		expect(() => importJsonlToDatabaseFile(badFkPath, dbPath)).toThrowError(StorageError);
		expect(fs.existsSync(dbPath)).toBe(false);
		expect(listTempArtifacts(dir)).toEqual([]);
	});

	it("handles concurrent two-process WAL writes safely with BEGIN IMMEDIATE", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "concurrent.db");
		const db = openDatabase(dbPath);
		db.close();

		const workerScript = `
import { openDatabase, withImmediateTransaction, loadDomainSnapshot, persistMutationBundle } from ${JSON.stringify(STORAGE_DIST_INDEX_URL)};
import { applyTaskCommand, createClockContext, parseIanaTimeZone, parseIsoUtc, parseTaskId } from ${JSON.stringify(DOMAIN_DIST_INDEX_URL)};

const [dbPath, workerId, countStr] = process.argv.slice(2);
const count = Number(countStr);
if (!dbPath || !workerId || !Number.isInteger(count) || count <= 0) {
	throw new Error("Invalid worker args: " + JSON.stringify(process.argv));
}
const tz = parseIanaTimeZone("UTC").value;
const db = openDatabase(dbPath);
try {
	for (let i = 0; i < count; i += 1) {
		const now = new Date(Date.UTC(2026, 2, 10, 10, 0, i)).toISOString();
		const clock = createClockContext(parseIsoUtc(now).value, tz);
		const taskId = parseTaskId(workerId + "-task-" + i).value;
		withImmediateTransaction(db, () => {
			const snap = loadDomainSnapshot(db);
			const res = applyTaskCommand(snap, { kind: "CaptureTask", id: taskId, title: "W " + workerId + " #" + i }, clock);
			if (!res.ok) throw new Error(res.error.message);
			persistMutationBundle(db, res.value);
		});
	}
	process.stdout.write("OK\\n");
} finally {
	db.close();
}
`;

		const [r1, r2] = await Promise.all([
			runChildProcess(workerScript, [dbPath, "p1", "15"]),
			runChildProcess(workerScript, [dbPath, "p2", "15"]),
		]);

		expect(r1.stderr).toBe("");
		expect(r2.stderr).toBe("");
		expect(r1.code).toBe(0);
		expect(r2.code).toBe(0);

		const verifyDb = openDatabase(dbPath);
		try {
			const snap = loadDomainSnapshot(verifyDb);
			const events = listDomainEvents(verifyDb);
			expect(snap.tasks).toHaveLength(30);
			expect(events).toHaveLength(30);
			expect(events.map((e) => e.seq)).toEqual(
				Array.from({ length: 30 }, (_, idx) => idx + 1),
			);
		} finally {
			verifyDb.close();
		}
	});

	it("omits ephemeral rows in refined JSONL export, avoids safety backup clutter, validates domain invariants on import, and hard-deletes FK graphs cleanly", () => {
		const dir = makeTempDir();
		const srcPath = path.join(dir, "refined-src.db");
		const jsonlPath = path.join(dir, "refined.jsonl");
		const dstPath = path.join(dir, "refined-dst.db");

		const srcDb = openDatabase(srcPath);
		try {
			let snap = loadDomainSnapshot(srcDb);
			const areaId = must(parseAreaId("a-ref"));
			const projId = must(parseProjectId("p-ref"));
			const ruleId = must(parseRecurrenceRuleId("r-ref"));
			const occId = must(parseTaskId("t-ref-occ-1"));
			const trashProjId = must(parseProjectId("p-hard"));
			const trashChildId = must(parseTaskId("t-hard-child"));

			for (const b of [
				must(applyAreaCommand(snap, { kind: "CreateArea", id: areaId, name: "Work" }, T0)),
			]) {
				persistMutationBundle(srcDb, b);
				snap = b.snapshot;
			}
			const bProj = must(applyProjectCommand(snap, { kind: "CreateProject", id: projId, title: "Keep Proj", areaId }, T0));
			persistMutationBundle(srcDb, bProj);
			snap = bProj.snapshot;

			const bRule = must(
				applyRecurrenceCommand(
					snap,
					{
						kind: "CreateRecurrenceSeries",
						ruleId,
						firstTaskId: occId,
						title: "Daily Series",
						mode: "StrictCalendar",
						anchorField: "scheduled",
						anchorDate: must(parsePlainDate("2026-03-11")),
						every: 1,
						unit: "day",
						projectId: projId,
					},
					T0,
				),
			);
			persistMutationBundle(srcDb, bRule);
			snap = bRule.snapshot;

			upsertAlertState(srcDb, {
				taskId: occId,
				triggerKind: "ScheduledDue",
				alertEpoch: 0,
				anchorKey: "scheduled:2026-03-11",
				ackedAt: null,
				snoozedUntil: T1.nowUtc,
				snoozeCount: 1,
			});
			upsertAlertDelivery(srcDb, {
				taskId: occId,
				triggerKind: "ScheduledDue",
				alertEpoch: 0,
				anchorKey: "scheduled:2026-03-11",
				snoozeCount: 1,
				escalationStep: 0,
				deliveryStatus: "sent",
				attemptCount: 1,
				sentAt: T0.nowUtc,
			});

			// Soft-delete and hard-delete another project + child inside SQLite FK graph
			const bTrashProj = must(applyProjectCommand(snap, { kind: "CreateProject", id: trashProjId, title: "Hard Delete Proj" }, T0));
			persistMutationBundle(srcDb, bTrashProj);
			snap = bTrashProj.snapshot;
			const bChild = must(applyTaskCommand(snap, { kind: "CaptureTask", id: trashChildId, title: "Hard Child", projectId: trashProjId }, T0));
			persistMutationBundle(srcDb, bChild);
			snap = bChild.snapshot;
			const bSoftProj = must(
				applyProjectCommand(
					snap,
					{ kind: "SoftDeleteProject", projectId: trashProjId, childDisposition: "drop_remaining", recurrenceDisposition: "end_series" },
					T1,
				),
			);
			persistMutationBundle(srcDb, bSoftProj);
			snap = bSoftProj.snapshot;
			const bHardProj = must(applyProjectCommand(snap, { kind: "HardDeleteProject", projectId: trashProjId }, T1));
			persistMutationBundle(srcDb, bHardProj);
			snap = bHardProj.snapshot;

			// Also verify FK-safe hard delete of recurrence rule with open occurrence
			const bSoftRule = must(applyRecurrenceCommand(snap, { kind: "SoftDeleteRecurrenceRule", ruleId }, T1));
			persistMutationBundle(srcDb, bSoftRule);
			const bHardRule = must(applyRecurrenceCommand(bSoftRule.snapshot, { kind: "HardDeleteRecurrenceRule", ruleId }, T1));
			persistMutationBundle(srcDb, bHardRule);

			const refreshed = loadDomainSnapshot(srcDb);
			expect(refreshed.projects.some((p) => p.id === trashProjId)).toBe(false);
			expect(refreshed.tasks.some((t) => t.id === trashChildId)).toBe(false);
			expect(refreshed.recurrenceRules.some((r) => r.id === ruleId)).toBe(false);

			exportDatabaseToJsonl(srcDb, jsonlPath, { exportedAt: T1.nowUtc, includeEphemeral: false });
		} finally {
			srcDb.close();
		}

		const lines = fs
			.readFileSync(jsonlPath, "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as { kind: string; table?: string; data?: Record<string, unknown> });
		expect(lines.some((l) => l.table === "domain_events" || l.table === "alert_states" || l.table === "alert_deliveries")).toBe(false);

		const dstInit = openDatabase(dstPath);
		dstInit.close();
		importJsonlToDatabaseFile(jsonlPath, dstPath, { replace: true, createSafetyBackup: false });
		expect(fs.readdirSync(dir).some((f) => f.includes(".backup."))).toBe(false);

		// Invariant check rejects task violating INV-01 (both project_id and area_id set)
		const badInvJsonl = path.join(dir, "bad-invariant.jsonl");
		const corrupted = lines.map((l) =>
			l.table === "tasks" ? { ...l, data: { ...l.data, project_id: "p-ref", area_id: "a-ref" } } : l,
		);
		fs.writeFileSync(badInvJsonl, `${corrupted.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
		expect(() => importJsonlToDatabaseFile(badInvJsonl, path.join(dir, "bad-inv.db"))).toThrowError(StorageError);
	});
});
