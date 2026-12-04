import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	checkDomainInvariants,
	createClockContext,
	parseIanaTimeZone,
	parseIsoUtc,
	parseTaskId,
} from "@gtd/domain";
import {
	ALL_TABLE_NAMES,
	dumpAllTables,
	importJsonlToDatabaseFile,
	inspectDatabasePragmas,
	openDatabase,
	upsertAlertDelivery,
	upsertAlertState,
} from "@gtd/storage";
import { GtdAppService } from "../dist/index.js";

function must(res) {
	if (!res.ok) {
		throw new Error(`Command failed (${res.error.code}): ${res.error.message}`);
	}
	return res.value;
}

const NY = must(parseIanaTimeZone("America/New_York"));
let clockStep = 0;
function nextClock() {
	const ms = Date.parse("2026-03-10T10:00:00Z") + clockStep * 1000;
	clockStep += 1;
	return createClockContext(must(parseIsoUtc(new Date(ms).toISOString())), NY);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-e2e-"));

try {
	const srcDbPath = path.join(tempDir, "source.db");
	const exportPath = path.join(tempDir, "export.jsonl");
	const freshDbPath = path.join(tempDir, "fresh.db");
	const prePopDbPath = path.join(tempDir, "prepopulated.db");
	const backupDir = path.join(tempDir, "backups");

	const srcDb = openDatabase(srcDbPath);
	let expectedDump;
	try {
		const pragmas = inspectDatabasePragmas(srcDb);
		assert.equal(pragmas.busyTimeout, 5000);
		assert.equal(pragmas.journalMode.toLowerCase(), "wal");
		assert.equal(pragmas.foreignKeys, 1);
		assert.equal(pragmas.userVersion, 1);

		const app = new GtdAppService({ db: srcDb, clockProvider: nextClock });

		// 1. Capture
		const cap1 = must(app.captureInboxTask({ id: "t-up", title: "Design API" }));
		const cap2 = must(app.captureInboxTask({ id: "t-down", title: "Ship SDK" }));

		// 2. Create Area & Project
		const area = must(app.createArea({ id: "area-eng", name: "Engineering" })).area;
		must(app.updateSettings({ activeAreaId: area.id }));
		const project = must(
			app.createProject({
				id: "proj-v1",
				title: "Platform v1",
				areaId: area.id,
				internalTargetDate: "2026-03-20",
				hardDeadline: { kind: "date", date: "2026-03-25", tz: "America/New_York" },
			}),
		).project;

		// 3. Triage both tasks
		must(
			app.triageTask({
				taskId: cap1.task.id,
				projectId: project.id,
				tags: ["@deep", "desk"],
				priority: "P1",
				targetStatus: "Active",
			}),
		);
		must(
			app.triageTask({
				taskId: cap2.task.id,
				projectId: project.id,
				scheduled: "2026-03-11",
				targetStatus: "Active",
			}),
		);

		// 4. Add dependency
		must(app.addDependency({ upstreamTaskId: cap1.task.id, downstreamTaskId: cap2.task.id }));

		// 5. Create recurrence series and complete first occurrence (spawning occ_2)
		const rec = must(
			app.createRecurrenceSeries({
				ruleId: "rule-standup",
				firstTaskId: "rec-occ-1",
				title: "Daily triage",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: "2026-03-10",
				every: 1,
				unit: "day",
				tags: ["@daily"],
				projectId: project.id,
			}),
		);
		const recDone = must(
			app.transitionTask({
				taskId: rec.firstTask.id,
				targetStatus: "Done",
				nextOccurrenceTaskId: "rec-occ-2",
			}),
		);
		assert.equal(recDone.status, "applied");

		// 6. Stale expectedVersion update generating conflict copy with cloned tags
		const occ2 = app.getSnapshot().tasks.find((t) => t.id === "rec-occ-2");
		assert.ok(occ2 !== undefined);
		const freshUpdate = must(
			app.updateTask({
				taskId: occ2.id,
				expectedVersion: occ2.version,
				title: "Daily triage (updated)",
			}),
		);
		assert.equal(freshUpdate.status, "applied");

		const staleUpdate = must(
			app.updateTask({
				taskId: occ2.id,
				expectedVersion: occ2.version, // stale version!
				notes: "Offline conflicting edit",
			}),
		);
		assert.equal(staleUpdate.status, "conflict");
		assert.deepEqual(staleUpdate.conflictTask.tags, ["@daily"]);

		// 7. ResolveConflict
		const resolved = must(
			app.resolveTaskConflict({
				originalTaskId: occ2.id,
				conflictTaskId: staleUpdate.conflictId,
				resolution: "merge",
				mergedFields: { notes: "Merged offline edit" },
			}),
		);
		assert.ok(resolved.conflictTask.deletedAt !== null);
		assert.equal(resolved.originalTask.notes, "Merged offline edit");

		// 8. Soft delete non-recurring task
		const capTrash = must(app.captureInboxTask({ id: "t-trash", title: "Disposable" }));
		must(app.softDeleteTask({ taskId: capTrash.task.id }));

		// Populate alert_states & alert_deliveries so all 10 tables are exercised
		upsertAlertState(srcDb, {
			taskId: must(parseTaskId("t-down")),
			triggerKind: "ScheduledDue",
			alertEpoch: 0,
			anchorKey: "scheduled:2026-03-11",
			ackedAt: null,
			snoozedUntil: null,
			snoozeCount: 0,
		});
		upsertAlertDelivery(srcDb, {
			taskId: must(parseTaskId("t-down")),
			triggerKind: "ScheduledDue",
			alertEpoch: 0,
			anchorKey: "scheduled:2026-03-11",
			snoozeCount: 0,
			escalationStep: 0,
			deliveryStatus: "sent",
			attemptCount: 1,
			sentAt: must(parseIsoUtc("2026-03-10T10:05:00Z")),
			lastError: null,
		});

		const invCheck = checkDomainInvariants(app.getSnapshot());
		assert.equal(invCheck.ok, true);

		expectedDump = dumpAllTables(srcDb);
		const exportResult = app.exportJsonl(exportPath);
		assert.ok(exportResult.lineCount > 10);
	} finally {
		srcDb.close();
	}

	// 9. Import into fresh empty DB
	const freshImport = importJsonlToDatabaseFile(exportPath, freshDbPath);
	assert.equal(freshImport.backupPath, null);
	const freshDb = openDatabase(freshDbPath);
	try {
		const freshDump = dumpAllTables(freshDb);
		for (const table of ALL_TABLE_NAMES) {
			assert.deepStrictEqual(
				freshDump[table],
				expectedDump[table],
				`Row mismatch on table ${table} in fresh DB`,
			);
		}
	} finally {
		freshDb.close();
	}

	// 10. Pre-populate another DB, verify non-replace rejects, then replace: true backs up & matches 100%
	const prePopDb = openDatabase(prePopDbPath);
	let prePopDump;
	try {
		const preApp = new GtdAppService({ db: prePopDb, clockProvider: nextClock });
		must(preApp.captureInboxTask({ id: "pre-1", title: "Existing item before replace" }));
		prePopDump = dumpAllTables(prePopDb);
	} finally {
		prePopDb.close();
	}

	assert.throws(
		() => importJsonlToDatabaseFile(exportPath, prePopDbPath),
		(err) => err?.code === "IMPORT_TARGET_NOT_EMPTY",
	);

	const replaceRes = importJsonlToDatabaseFile(exportPath, prePopDbPath, {
		replace: true,
		backupDir,
	});
	assert.ok(replaceRes.backupPath !== null && fs.existsSync(replaceRes.backupPath));

	const replacedDb = openDatabase(prePopDbPath);
	try {
		const replacedDump = dumpAllTables(replacedDb);
		for (const table of ALL_TABLE_NAMES) {
			assert.deepStrictEqual(
				replacedDump[table],
				expectedDump[table],
				`Row mismatch on table ${table} in replaced DB`,
			);
		}
	} finally {
		replacedDb.close();
	}

	// Verify auto-backup restores pre-replace DB faithfully
	const backupCheckDbPath = path.join(tempDir, "backup-check.db");
	importJsonlToDatabaseFile(replaceRes.backupPath, backupCheckDbPath);
	const backupCheckDb = openDatabase(backupCheckDbPath);
	try {
		assert.deepStrictEqual(dumpAllTables(backupCheckDb), prePopDump);
	} finally {
		backupCheckDb.close();
	}

	// Verify zero .tmp files left behind
	const tempResiduals = fs
		.readdirSync(tempDir)
		.concat(fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [])
		.filter((name) => name.includes(".tmp"));
	assert.deepEqual(tempResiduals, []);

	console.log(
		JSON.stringify(
			{
				status: "PASS",
				tablesVerified: ALL_TABLE_NAMES.length,
				rowCounts: {
					areas: expectedDump.areas.length,
					projects: expectedDump.projects.length,
					recurrence_rules: expectedDump.recurrence_rules.length,
					tasks: expectedDump.tasks.length,
					task_tags: expectedDump.task_tags.length,
					task_dependencies: expectedDump.task_dependencies.length,
					domain_events: expectedDump.domain_events.length,
					alert_states: expectedDump.alert_states.length,
					alert_deliveries: expectedDump.alert_deliveries.length,
					user_settings: expectedDump.user_settings.length,
				},
				backupCreated: path.basename(replaceRes.backupPath),
				tmpResiduals: tempResiduals.length,
			},
			null,
			2,
		),
	);
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}
