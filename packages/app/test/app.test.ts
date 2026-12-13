import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	checkDomainInvariants,
	createClockContext,
	createCommandProposal,
	hasDependencyCycle,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseTaskId,
	type ClockContext,
} from "@gtd/domain";
import {
	StorageError,
	dumpAllTables,
	listDomainEvents,
	openDatabase,
} from "@gtd/storage";
import { afterEach, describe, expect, it } from "vitest";
import {
	GtdAppService,
	createClockProvider,
	defaultClockProvider,
	resolveConfiguredTimeZone,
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
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIST_INDEX_URL = pathToFileURL(path.resolve(TEST_DIR, "../dist/index.js")).href;
const STORAGE_DIST_INDEX_URL = pathToFileURL(
	path.resolve(TEST_DIR, "../../storage/dist/index.js"),
).href;

const tempDirs: string[] = [];

function makeTempDir(prefix = "gtd-app-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeFixedClockSeq(startIso = "2026-03-10T10:00:00Z", tz = NY): () => ClockContext {
	let step = 0;
	const baseMs = Date.parse(startIso);
	return () => {
		const iso = new Date(baseMs + step * 1000).toISOString();
		step += 1;
		return createClockContext(must(parseIsoUtc(iso)), tz);
	};
}

function runChildProcess(
	script: string,
	args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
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

describe("@gtd/app GtdAppService PR-03", () => {
	it("captures, triages, manages dependencies, timebox, today/lookahead/review windows, and proposals (INV-09)", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "app-core.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });

			const area = must(app.createArea({ id: "area-work", name: "Work" })).area;
			must(app.updateSettings({ activeAreaId: area.id, todayWipCap: 3 }));
			const project = must(
				app.createProject({
					id: "proj-1",
					title: "Release",
					areaId: area.id,
					internalTargetDate: "2026-03-14",
					hardDeadline: { kind: "date", date: "2026-03-18", tz: "America/New_York" },
				}),
			).project;

			const cap = must(
				app.captureInboxTask({ id: "t-up", title: "Write tests" }),
			);
			expect(cap.task.lifecycle.status).toBe("Inbox");

			const triaged = must(
				app.triageTask({
					taskId: cap.task.id,
					projectId: project.id,
					tags: ["@deep", "office"],
					priority: "P1",
					timeboxCapMinutes: 30,
					targetStatus: "Active",
				}),
			);
			expect(triaged.status).toBe("applied");
			expect(triaged.status === "applied" && triaged.task.lifecycle.status).toBe("Active");
			expect(triaged.status === "applied" && triaged.task.tags).toEqual(["@deep", "office"]);

			const started = must(
				app.transitionTask({ taskId: "t-up", targetStatus: "InProgress" }),
			);
			expect(started.status === "applied" && started.task.lifecycle.status).toBe("InProgress");

			const extended = must(
				app.extendTimebox({ taskId: "t-up", newTimeboxCapMinutes: 45 }),
			);
			expect(extended.status === "applied" && extended.task.timeboxCapMinutes).toBe(45);

			must(app.captureInboxTask({ id: "t-down", title: "Deploy" }));
			must(
				app.triageTask({
					taskId: "t-down",
					projectId: project.id,
					scheduled: "2026-03-11",
					targetStatus: "Active",
				}),
			);
			must(app.addDependency({ upstreamTaskId: "t-up", downstreamTaskId: "t-down" }));

			// Today & Lookahead windows reflect persisted DB state (today scheduled is excluded from Lookahead)
			const today = app.getTodayWindow();
			expect(today.items.map((i) => i.task.id)).toEqual(["t-up"]);
			const lookahead = app.getLookaheadWindow();
			expect(lookahead.projectBuffers.length).toBe(1);
			expect(lookahead.scheduledItems.map((i) => i.task.id)).toEqual(["t-down"]);

			// INV-09: unconfirmed proposal must fail and leave DB unchanged
			const clock = createClockContext(must(parseIsoUtc("2026-03-10T10:10:00Z")), UTC);
			const proposal = createCommandProposal({
				id: "prop-1",
				proposedBy: "ai",
				summary: "Commit t-down for today",
				command: {
					target: "task",
					command: { kind: "CommitForToday", taskId: must(parseTaskId("t-down")) },
				},
				clock,
			});
			const rejected = app.confirmProposal({
				proposal,
				approval: { confirmedByUser: false },
			});
			expect(rejected.ok).toBe(false);
			if (!rejected.ok) {
				expect(rejected.error.code).toBe("PROPOSAL_NOT_CONFIRMED");
			}

			const approved = must(
				app.confirmProposal({
					proposal,
					approval: { confirmedByUser: true },
				}),
			);
			expect(approved.proposal.status).toBe("confirmed");
			expect(app.getTodayWindow().items.map((i) => i.task.id)).toContain("t-down");
			expect(checkDomainInvariants(app.getSnapshot()).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("handles stale expectedVersion on recurring tasks by creating conflict_of copy with cloned tags and resolving via ResolveConflict", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "conflict.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });
			const created = must(
				app.createRecurrenceSeries({
					ruleId: "rule-pay-rent",
					firstTaskId: "rent-1",
					title: "Pay rent",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-01",
					every: 1,
					unit: "month",
					tags: ["@finance", "home"],
				}),
			);
			expect(created.firstTask.version).toBe(1);

			// Actor A updates title & bumps version to 2
			const uA = must(
				app.updateTask({
					taskId: "rent-1",
					expectedVersion: 1,
					title: "Pay rent (online portal)",
				}),
			);
			expect(uA.status).toBe("applied");
			if (uA.status === "applied") {
				expect(uA.task.version).toBe(2);
			}

			// Actor B tries to complete rent-1 using stale expectedVersion: 1 -> creates conflict_of copy
			const staleDone = must(
				app.transitionTask({
					taskId: "rent-1",
					targetStatus: "Done",
					expectedVersion: 1,
				}),
			);
			expect(staleDone.status).toBe("conflict");
			if (staleDone.status !== "conflict") {
				throw new Error("Expected conflict outcome");
			}
			expect(staleDone.originalVersion).toBe(2);
			expect(staleDone.expectedVersion).toBe(1);
			expect(staleDone.conflictTask.conflictOf).toBe("rent-1");
			expect(staleDone.conflictTask.tags).toEqual(["@finance", "home"]);
			expect(staleDone.conflictTask.recurrenceRuleId).toBe("rule-pay-rent");
			expect(staleDone.conflictTask.occurrenceIndex).toBe(1);
			expect(staleDone.conflictTask.lifecycle.status).toBe("Done");

			// Original task remained Active v2 and no second occurrence was generated
			const snapAfterConflict = app.getSnapshot();
			expect(snapAfterConflict.tasks.filter((t) => t.conflictOf === null)).toHaveLength(1);
			expect(snapAfterConflict.tasks.find((t) => t.id === "rent-1")!.lifecycle.status).toBe("Active");
			expect(app.getReviewWindow().unresolvedConflicts.map((t) => t.id)).toEqual([
				staleDone.conflictId,
			]);
			expect(checkDomainInvariants(snapAfterConflict).ok).toBe(true);

			// Stale update on Project & Area returns typed CONFLICT error without mutating
			const proj = must(app.createProject({ id: "p-v", title: "P1" })).project;
			must(app.updateProject({ projectId: proj.id, title: "P1-v2" }));
			const staleProj = app.updateProject({
				projectId: proj.id,
				expectedVersion: 1,
				title: "Stale",
			});
			expect(staleProj.ok).toBe(false);
			if (!staleProj.ok) {
				expect(staleProj.error.code).toBe("CONFLICT");
			}

			const area = must(app.createArea({ id: "a-v", name: "A1" })).area;
			must(app.updateArea({ areaId: area.id, name: "A1-v2" }));
			const staleArea = app.updateArea({ areaId: area.id, expectedVersion: 1, name: "Stale" });
			expect(staleArea.ok).toBe(false);
			if (!staleArea.ok) {
				expect(staleArea.error.code).toBe("CONFLICT");
			}

			// Resolve task conflict via merge
			const resolved = must(
				app.resolveTaskConflict({
					originalTaskId: "rent-1",
					conflictTaskId: staleDone.conflictId,
					resolution: "merge",
					mergedFields: {
						notes: "Merged confirmation #123",
						tags: ["@finance", "home", "@verified"],
					},
				}),
			);
			expect(resolved.conflictTask.deletedAt).not.toBeNull();
			expect(resolved.originalTask.notes).toBe("Merged confirmation #123");
			expect(resolved.originalTask.tags).toEqual(["@finance", "home", "@verified"]);
			expect(app.getReviewWindow().unresolvedConflicts).toHaveLength(0);
		} finally {
			db.close();
		}
	});

	it("preserves monotonic occurrenceIndex across soft delete and restore, and clears activeAreaId on Area delete", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "area-recurrence.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });

			const area = must(app.createArea({ id: "area-focus", name: "Focus" })).area;
			must(app.updateSettings({ activeAreaId: area.id }));
			const standalone = must(
				app.captureInboxTask({ id: "t-stand", title: "Errand", areaId: area.id }),
			).task;
			expect(standalone.areaId).toBe(area.id);

			// Soft-deleting active Area clears activeAreaId and standalone task areaId (INV-01)
			must(app.softDeleteArea({ areaId: area.id }));
			expect(app.getSettings().activeAreaId).toBeNull();
			expect(app.getSnapshot().tasks.find((t) => t.id === standalone.id)!.areaId).toBeNull();

			// Recurring soft-delete + restore keeps occurrenceIndex strictly monotonic
			must(
				app.createRecurrenceSeries({
					ruleId: "rule-m",
					firstTaskId: "occ-1",
					title: "Meditation",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "day",
				}),
			);

			must(
				app.softDeleteTask({
					taskId: "occ-1",
					seriesAction: "advance_next",
					nextOccurrenceTaskId: "occ-2",
				}),
			);
			const afterDelete = app.getSnapshot();
			expect(afterDelete.tasks.find((t) => t.id === "occ-1")!.deletedAt).not.toBeNull();
			expect(afterDelete.tasks.find((t) => t.id === "occ-2")!.occurrenceIndex).toBe(2);

			// Restore occ-1 superseding occ-2
			must(app.restoreTask({ taskId: "occ-1", supersedeOpenSuccessor: true }));
			const afterRestore = app.getSnapshot();
			expect(afterRestore.tasks.find((t) => t.id === "occ-1")!.deletedAt).toBeNull();
			expect(afterRestore.tasks.find((t) => t.id === "occ-1")!.occurrenceIndex).toBe(1);
			expect(afterRestore.tasks.find((t) => t.id === "occ-2")!.lifecycle.status).toBe("Dropped");

			// Completing occ-1 spawns occ-3 (never reuses index 1 or 2)
			must(
				app.transitionTask({
					taskId: "occ-1",
					targetStatus: "Done",
					nextOccurrenceTaskId: "occ-3",
				}),
			);
			const afterDone = app.getSnapshot();
			expect(afterDone.tasks.find((t) => t.id === "occ-3")!.occurrenceIndex).toBe(3);
			expect(afterDone.recurrenceRules[0]!.lastOccurrenceIndex).toBe(3);
			expect(checkDomainInvariants(afterDone).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("rolls back completely if mid-transaction persistence fails", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "app-rollback.db"));
		try {
			let calls = 0;
			const app = new GtdAppService({
				db,
				clockProvider: makeFixedClockSeq(),
				idGenerator: () => {
					calls += 1;
					if (calls === 2) {
						throw new Error("Injected failure on event id generation");
					}
					return `gen-${calls}`;
				},
			});

			must(app.captureInboxTask({ id: "t-ok", title: "Safe task" }));
			expect(() =>
				app.captureInboxTask({ id: "t-boom", title: "Should roll back" }),
			).toThrow("Injected failure on event id generation");

			const snap = app.getSnapshot();
			expect(snap.tasks.map((t) => t.id)).toEqual(["t-ok"]);
			expect(listDomainEvents(db)).toHaveLength(1);
		} finally {
			db.close();
		}
	});

	it("supports app.exportJsonl and app.importJsonl on live open connection with safety backup", () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "live-app.db");
		const exportPath = path.join(dir, "snapshot.jsonl");
		const backupDir = path.join(dir, "backups");

		const db = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });
			must(app.captureInboxTask({ id: "t-v1", title: "Version 1 task" }));
			const dumpV1 = dumpAllTables(db);
			app.exportJsonl(exportPath);

			// Mutate DB further after export
			must(app.captureInboxTask({ id: "t-v2", title: "Extra item after export" }));
			const dumpV2 = dumpAllTables(db);

			// importJsonl without replace: true must reject and keep DB open & untouched
			expect(() => app.importJsonl(exportPath)).toThrowError(StorageError);
			expect(db.isOpen).toBe(true);
			expect(dumpAllTables(db)).toEqual(dumpV2);

			// importJsonl with replace: true creates backup of V2 and restores V1 cleanly
			const imported = app.importJsonl(exportPath, { replace: true, backupDir });
			expect(imported.backupPath).not.toBeNull();
			expect(fs.existsSync(imported.backupPath!)).toBe(true);
			expect(db.isOpen).toBe(true);
			expect(dumpAllTables(db)).toEqual(dumpV1);

			// Connection still works for subsequent writes
			must(app.captureInboxTask({ id: "t-v3", title: "Post-import task" }));
			expect(app.getSnapshot().tasks.map((t) => t.id)).toContain("t-v3");
		} finally {
			db.close();
		}
	});

	it("prevents dependency cycles across two concurrent Node processes (real multi-process race)", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "race-cycle.db");
		const readyFile = path.join(dir, "go.flag");

		const db = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });
			must(app.captureInboxTask({ id: "task-a", title: "Task A" }));
			must(app.captureInboxTask({ id: "task-b", title: "Task B" }));
			must(app.triageTask({ taskId: "task-a", targetStatus: "Active" }));
			must(app.triageTask({ taskId: "task-b", targetStatus: "Active" }));
		} finally {
			db.close();
		}

		const workerScript = `
import fs from "node:fs";
import { openDatabase } from ${JSON.stringify(STORAGE_DIST_INDEX_URL)};
import { GtdAppService } from ${JSON.stringify(APP_DIST_INDEX_URL)};

const [dbPath, readyFile, upId, downId] = process.argv.slice(2);
if (!dbPath || !readyFile || !upId || !downId) {
	throw new Error("Missing args");
}
const db = openDatabase(dbPath);
try {
	const app = new GtdAppService({ db });
	while (!fs.existsSync(readyFile)) {
		// Tight spin until both processes are loaded and ready to race.
	}
	const res = app.addDependency({ upstreamTaskId: upId, downstreamTaskId: downId });
	process.stdout.write(JSON.stringify(res.ok ? { ok: true } : { ok: false, code: res.error.code }));
} finally {
	db.close();
}
`;

		const p1 = runChildProcess(workerScript, [dbPath, readyFile, "task-a", "task-b"]);
		const p2 = runChildProcess(workerScript, [dbPath, readyFile, "task-b", "task-a"]);
		setTimeout(() => {
			fs.writeFileSync(readyFile, "go", "utf8");
		}, 120);

		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1.stderr).toBe("");
		expect(r2.stderr).toBe("");
		expect(r1.code).toBe(0);
		expect(r2.code).toBe(0);

		const o1 = JSON.parse(r1.stdout) as { ok: boolean; code?: string };
		const o2 = JSON.parse(r2.stdout) as { ok: boolean; code?: string };

		const winners = [o1, o2].filter((o) => o.ok);
		const losers = [o1, o2].filter((o) => !o.ok);
		expect(winners).toHaveLength(1);
		expect(losers).toHaveLength(1);
		expect(losers[0]!.code).toBe("CYCLE_DETECTED");

		const verifyDb = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db: verifyDb });
			const snap = app.getSnapshot();
			expect(snap.dependencies).toHaveLength(1);
			expect(hasDependencyCycle(snap.dependencies)).toBe(false);
			expect(checkDomainInvariants(snap).ok).toBe(true);
		} finally {
			verifyDb.close();
		}
	});

	it("prevents write-skew on concurrent recurring task completion/reopen across two Node processes", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "race-recur.db");
		const readyFile = path.join(dir, "go.flag");

		const db = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });
			must(
				app.createRecurrenceSeries({
					ruleId: "rule-daily",
					firstTaskId: "occ-1",
					title: "Daily check",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "day",
				}),
			);
		} finally {
			db.close();
		}

		// Both processes concurrently try to transition occ-1 -> Done with expectedVersion: 1
		const workerScript = `
import fs from "node:fs";
import { openDatabase } from ${JSON.stringify(STORAGE_DIST_INDEX_URL)};
import { GtdAppService } from ${JSON.stringify(APP_DIST_INDEX_URL)};

const [dbPath, readyFile] = process.argv.slice(2);
const db = openDatabase(dbPath);
try {
	const app = new GtdAppService({ db });
	while (!fs.existsSync(readyFile)) {}
	const res = app.transitionTask({
		taskId: "occ-1",
		targetStatus: "Done",
		expectedVersion: 1,
	});
	process.stdout.write(JSON.stringify(res.ok ? { ok: true, status: res.value.status } : { ok: false, code: res.error.code }));
} finally {
	db.close();
}
`;

		const p1 = runChildProcess(workerScript, [dbPath, readyFile]);
		const p2 = runChildProcess(workerScript, [dbPath, readyFile]);
		setTimeout(() => {
			fs.writeFileSync(readyFile, "go", "utf8");
		}, 120);

		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1.stderr).toBe("");
		expect(r2.stderr).toBe("");
		expect(r1.code).toBe(0);
		expect(r2.code).toBe(0);

		const o1 = JSON.parse(r1.stdout) as { ok: boolean; status?: string };
		const o2 = JSON.parse(r2.stdout) as { ok: boolean; status?: string };
		expect(o1.ok).toBe(true);
		expect(o2.ok).toBe(true);
		const statuses = [o1.status, o2.status].sort();
		expect(statuses).toEqual(["applied", "conflict"]);

		const verifyDb = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db: verifyDb });
			const snap = app.getSnapshot();
			// Exactly 1 Done (occ-1), 1 Active open successor (occ-2), and 1 conflict copy
			expect(snap.tasks).toHaveLength(3);
			const nonConflicts = snap.tasks.filter((t) => t.conflictOf === null);
			expect(nonConflicts).toHaveLength(2);
			expect(nonConflicts.filter((t) => t.lifecycle.status === "Active")).toHaveLength(1);
			expect(snap.tasks.filter((t) => t.conflictOf === "occ-1")).toHaveLength(1);
			expect(snap.recurrenceRules[0]!.lastOccurrenceIndex).toBe(2);
			expect(checkDomainInvariants(snap).ok).toBe(true);

			// Now also verify concurrent reopen of occ-1 (without expectedVersion) vs occ-2 already open
			const reopenNoForce = app.transitionTask({ taskId: "occ-1", targetStatus: "Active" });
			expect(reopenNoForce.ok).toBe(false);
			if (!reopenNoForce.ok) {
				expect(reopenNoForce.error.code).toBe("SUCCESSOR_CONFLICT");
			}
		} finally {
			verifyDb.close();
		}
	});

	it("prevents concurrent reopen of two historical occurrences from creating two open instances (two processes)", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "race-reopen.db");
		const readyFile = path.join(dir, "go.flag");

		const db = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq() });
			must(
				app.createRecurrenceSeries({
					ruleId: "rule-reopen",
					firstTaskId: "occ-1",
					title: "Weekly report",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-01",
					every: 1,
					unit: "week",
				}),
			);
			must(app.transitionTask({ taskId: "occ-1", targetStatus: "Done", nextOccurrenceTaskId: "occ-2" }));
			must(app.transitionTask({ taskId: "occ-2", targetStatus: "Done", nextOccurrenceTaskId: "occ-3" }));
			// Close occ-3 by dropping with end_series so there are 0 open instances, and both occ-1 and occ-2 are terminal!
			must(
				app.transitionTask({
					taskId: "occ-3",
					targetStatus: "Dropped",
					dropReason: "cancelled",
					seriesAction: "end_series",
				}),
			);
		} finally {
			db.close();
		}

		// Process 1 reopens occ-1 without supersedeOpenSuccessor; Process 2 reopens occ-2 without supersedeOpenSuccessor.
		// Whichever arrives second MUST hit SUCCESSOR_CONFLICT so INV-07 & idx_tasks_recurrence_single_open hold!
		const workerScript = `
import fs from "node:fs";
import { openDatabase } from ${JSON.stringify(STORAGE_DIST_INDEX_URL)};
import { GtdAppService } from ${JSON.stringify(APP_DIST_INDEX_URL)};

const [dbPath, readyFile, taskId] = process.argv.slice(2);
const db = openDatabase(dbPath);
try {
	const app = new GtdAppService({ db });
	while (!fs.existsSync(readyFile)) {}
	const res = app.transitionTask({
		taskId,
		targetStatus: "Active",
	});
	process.stdout.write(JSON.stringify(res.ok ? { ok: true, taskId } : { ok: false, code: res.error.code, taskId }));
} finally {
	db.close();
}
`;

		const p1 = runChildProcess(workerScript, [dbPath, readyFile, "occ-1"]);
		const p2 = runChildProcess(workerScript, [dbPath, readyFile, "occ-2"]);
		setTimeout(() => {
			fs.writeFileSync(readyFile, "go", "utf8");
		}, 120);

		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1.stderr).toBe("");
		expect(r2.stderr).toBe("");
		expect(r1.code).toBe(0);
		expect(r2.code).toBe(0);

		const o1 = JSON.parse(r1.stdout) as { ok: boolean; code?: string };
		const o2 = JSON.parse(r2.stdout) as { ok: boolean; code?: string };
		const winners = [o1, o2].filter((o) => o.ok);
		const losers = [o1, o2].filter((o) => !o.ok);
		expect(winners).toHaveLength(1);
		expect(losers).toHaveLength(1);
		expect(losers[0]!.code).toBe("SUCCESSOR_CONFLICT");

		const verifyDb = openDatabase(dbPath);
		try {
			const app = new GtdAppService({ db: verifyDb });
			const snap = app.getSnapshot();
			expect(
				snap.tasks.filter(
					(t) =>
						t.recurrenceRuleId === "rule-reopen" &&
						t.deletedAt === null &&
						t.conflictOf === null &&
						t.lifecycle.status === "Active",
				),
			).toHaveLength(1);
			expect(checkDomainInvariants(snap).ok).toBe(true);
		} finally {
			verifyDb.close();
		}
	});

	it("exercises batchOverdueTriage, commitForToday, reviewSomedayTask, project transitions, and keep/overwrite conflict resolution", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "full-surface.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq("2026-03-10T10:00:00Z") });
			const proj = must(app.createProject({ id: "p-hold", title: "Holdable" })).project;
			must(app.captureInboxTask({ id: "t-ip", title: "Active work", projectId: proj.id }));
			must(app.triageTask({ taskId: "t-ip", targetStatus: "Active" }));
			must(app.transitionTask({ taskId: "t-ip", targetStatus: "InProgress" }));

			must(app.captureInboxTask({ id: "t-wait", title: "Wait external", projectId: proj.id }));
			must(app.triageTask({ taskId: "t-wait", targetStatus: "Waiting", waitingOn: "Vendor" }));

			// Putting project OnHold demotes InProgress -> Active and pauses Waiting
			must(app.transitionProject({ projectId: proj.id, targetStatus: "OnHold" }));
			const onHoldSnap = app.getSnapshot();
			expect(onHoldSnap.tasks.find((t) => t.id === "t-ip")!.lifecycle.status).toBe("Active");
			expect(onHoldSnap.tasks.find((t) => t.id === "t-wait")!.waitingProjectHoldPaused).toBe(true);

			// Resume project Active -> completes with drop_remaining
			must(app.transitionProject({ projectId: proj.id, targetStatus: "Active" }));
			must(
				app.transitionProject({
					projectId: proj.id,
					targetStatus: "Completed",
					childDisposition: "drop_remaining",
				}),
			);
			expect(app.getSnapshot().projects[0]!.status).toBe("Completed");

			// CommitForToday + BatchOverdueTriage + ReviewSomedayTask
			must(app.captureInboxTask({ id: "t-ov1", title: "Overdue 1" }));
			must(app.triageTask({ taskId: "t-ov1", targetStatus: "Active" }));
			must(app.commitForToday({ taskId: "t-ov1", committedForDate: "2026-03-08" }));
			expect(app.getTodayWindow().overdueTriageItems.map((i) => i.task.id)).toEqual(["t-ov1"]);

			must(
				app.batchOverdueTriage({
					items: [{ taskId: "t-ov1", action: { kind: "reschedule", committedForDate: "2026-03-10" } }],
				}),
			);
			expect(app.getTodayWindow().items.map((i) => i.task.id)).toContain("t-ov1");

			must(app.captureInboxTask({ id: "t-someday", title: "Future idea" }));
			must(app.triageTask({ taskId: "t-someday", targetStatus: "Someday" }));
			const rev = must(app.reviewSomedayTask({ taskId: "t-someday" }));
			expect(
				rev.status === "applied" &&
					rev.task.lifecycle.status === "Someday" &&
					rev.task.lifecycle.lastReviewedAt !== null,
			).toBe(true);

			// keep_original and overwrite_original conflict resolutions
			must(app.updateTask({ taskId: "t-ov1", title: "Server title" }));
			const cKeep = must(app.updateTask({ taskId: "t-ov1", expectedVersion: 1, title: "Client stale" }));
			if (cKeep.status !== "conflict") throw new Error("Expected conflict");
			const rKeep = must(
				app.resolveTaskConflict({
					originalTaskId: "t-ov1",
					conflictTaskId: cKeep.conflictId,
					resolution: "keep_original",
				}),
			);
			expect(rKeep.originalTask.title).toBe("Server title");

			const cOver = must(app.updateTask({ taskId: "t-ov1", expectedVersion: 1, title: "Client wins" }));
			if (cOver.status !== "conflict") throw new Error("Expected conflict");
			const rOver = must(
				app.resolveTaskConflict({
					originalTaskId: "t-ov1",
					conflictTaskId: cOver.conflictId,
					resolution: "overwrite_original",
				}),
			);
			expect(rOver.originalTask.title).toBe("Client wins");
			expect(checkDomainInvariants(app.getSnapshot()).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("resolves configured time zone with explicit precedence and throws StorageError instead of UTC fallback on invalid GTD_TZ", () => {
		const prevGtdTz = process.env["GTD_TZ"];
		const prevTz = process.env["TZ"];

		try {
			// 1. Explicit option wins over GTD_TZ and TZ
			expect(
				resolveConfiguredTimeZone({
					timeZone: "Asia/Tokyo",
					env: { GTD_TZ: "America/New_York", TZ: "Europe/London" },
				}),
			).toBe("Asia/Tokyo");

			// 2. Blank option falls back to GTD_TZ; blank GTD_TZ falls back to TZ
			expect(
				resolveConfiguredTimeZone({
					timeZone: "   ",
					env: { GTD_TZ: "America/New_York", TZ: "Europe/London" },
				}),
			).toBe("America/New_York");
			expect(
				resolveConfiguredTimeZone({
					env: { GTD_TZ: " ", TZ: "Europe/London" },
				}),
			).toBe("Europe/London");

			// 3. Invalid GTD_TZ throws StorageError naming the invalid value and advising GTD_TZ (no UTC fallback)
			expect(() =>
				resolveConfiguredTimeZone({
					env: { GTD_TZ: "Mars/Olympus", TZ: "UTC" },
				}),
			).toThrowError(StorageError);

			try {
				resolveConfiguredTimeZone({ env: { GTD_TZ: "Mars/Olympus" } });
				throw new Error("Expected StorageError");
			} catch (error) {
				expect(error).toBeInstanceOf(StorageError);
				const storageErr = error as StorageError;
				expect(storageErr.code).toBe("INVALID_DATABASE_STATE");
				expect(storageErr.message).toContain("Mars/Olympus");
				expect(storageErr.message).toContain("GTD_TZ");
			}

			// 4. createClockProvider validates eagerly at creation and honors GTD_TZ override
			expect(() => createClockProvider({ timeZone: "Not/A_Zone" })).toThrowError(StorageError);
			const fixedDate = new Date("2026-06-15T23:30:00Z");
			const tokyoClock = createClockProvider({
				env: { GTD_TZ: "Asia/Tokyo" },
				now: () => fixedDate,
			});
			const tokyoCtx = tokyoClock();
			expect(tokyoCtx.tz).toBe("Asia/Tokyo");
			expect(tokyoCtx.localDate).toBe("2026-06-16");
			expect(tokyoCtx.localTimeHM).toBe("08:30");

			// 5. defaultClockProvider picks up valid GTD_TZ and throws on invalid GTD_TZ
			process.env["GTD_TZ"] = "America/Los_Angeles";
			expect(defaultClockProvider().tz).toBe("America/Los_Angeles");

			process.env["GTD_TZ"] = "Invalid/Zone";
			expect(() => defaultClockProvider()).toThrowError(StorageError);
		} finally {
			if (prevGtdTz === undefined) {
				delete process.env["GTD_TZ"];
			} else {
				process.env["GTD_TZ"] = prevGtdTz;
			}
			if (prevTz === undefined) {
				delete process.env["TZ"];
			} else {
				process.env["TZ"] = prevTz;
			}
		}
	});

	it("persists updateRecurrenceRule, softDeleteRecurrenceRule, restoreTask restoreToInbox, and extended batchOverdueTriage reschedule", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "stage1-service.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq("2026-03-10T10:00:00Z", UTC) });

			// Recurrence toggle & soft delete with optimistic concurrency
			const created = must(
				app.createRecurrenceSeries({
					ruleId: "r-svc",
					firstTaskId: "r-svc-1",
					title: "Service rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "day",
				}),
			);
			expect(created.rule.version).toBe(1);

			const paused = must(
				app.updateRecurrenceRule({ ruleId: "r-svc", expectedVersion: 1, active: false }),
			);
			expect(paused.rule.active).toBe(false);
			expect(paused.rule.version).toBe(2);

			const staleToggle = app.updateRecurrenceRule({
				ruleId: "r-svc",
				expectedVersion: 1,
				active: true,
			});
			expect(staleToggle.ok).toBe(false);
			if (!staleToggle.ok) {
				expect(staleToggle.error.code).toBe("CONFLICT");
			}

			const deleted = must(app.softDeleteRecurrenceRule({ ruleId: "r-svc", expectedVersion: 2 }));
			expect(deleted.rule.active).toBe(false);
			expect(deleted.rule.deletedAt).not.toBeNull();

			// RestoreTask with restoreToInbox
			must(app.captureInboxTask({ id: "t-del-inbox", title: "Trash recall" }));
			must(
				app.triageTask({
					taskId: "t-del-inbox",
					targetStatus: "Active",
					committedForDate: "2026-03-10",
				}),
			);
			must(app.softDeleteTask({ taskId: "t-del-inbox" }));
			const recalled = must(app.restoreTask({ taskId: "t-del-inbox", restoreToInbox: true }));
			expect(recalled.status === "applied" && recalled.task.lifecycle.status).toBe("Inbox");
			expect(recalled.status === "applied" && recalled.task.committedForDate).toBeNull();

			// Extended BatchOverdueTriage reschedule (Waiting followUpAt + hardDeadline)
			must(app.captureInboxTask({ id: "t-wait-ov", title: "Follow up" }));
			must(
				app.triageTask({
					taskId: "t-wait-ov",
					targetStatus: "Waiting",
					waitingOn: "Ops",
					followUpAt: "2026-03-09T10:00:00.000Z",
				}),
			);
			expect(app.getTodayWindow().overdueTriageItems.map((o) => o.task.id)).toEqual(["t-wait-ov"]);

			must(
				app.batchOverdueTriage({
					items: [
						{
							taskId: "t-wait-ov",
							action: {
								kind: "reschedule",
								committedForDate: null,
								followUpAt: "2026-03-12T10:00:00.000Z",
								hardDeadline: { kind: "date", date: "2026-03-15", tz: "UTC" },
							},
						},
					],
				}),
			);
			expect(app.getTodayWindow().overdueTriageItems).toHaveLength(0);
			const waitTask = app.getSnapshot().tasks.find((t) => t.id === "t-wait-ov")!;
			expect(waitTask.lifecycle.status).toBe("Waiting");
			if (waitTask.lifecycle.status === "Waiting") {
				expect(waitTask.lifecycle.followUpAt).toBe("2026-03-12T10:00:00.000Z");
			}
			expect(waitTask.hardDeadline).toEqual({ kind: "date", date: "2026-03-15", tz: "UTC" });
			expect(checkDomainInvariants(app.getSnapshot()).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("persists full updateRecurrenceRule field edits, validates inputs, and enforces INV-01", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "recurrence-full-edit.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq("2026-03-10T10:00:00Z", UTC) });
			const area = must(app.createArea({ id: "area-home", name: "Home" })).area;
			const proj = must(app.createProject({ id: "proj-ops", title: "Ops" })).project;

			must(
				app.createRecurrenceSeries({
					ruleId: "r-full",
					firstTaskId: "r-full-1",
					title: "Initial rule",
					notes: "Initial notes",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "day",
				}),
			);

			const updated = must(
				app.updateRecurrenceRule({
					ruleId: "r-full",
					expectedVersion: 1,
					title: "  Updated rule  ",
					notes: "Detailed notes",
					mode: "CatchUpCalendar",
					anchorField: "hardDeadline",
					anchorDate: "2026-03-12",
					every: 3,
					unit: "month",
					areaId: area.id,
					alertLevel: "Critical",
					active: false,
				}),
			);
			expect(updated.rule.title).toBe("Updated rule");
			expect(updated.rule.notes).toBe("Detailed notes");
			expect(updated.rule.mode).toBe("CatchUpCalendar");
			expect(updated.rule.anchorField).toBe("hardDeadline");
			expect(updated.rule.anchorDate).toBe("2026-03-12");
			expect(updated.rule.every).toBe(3);
			expect(updated.rule.unit).toBe("month");
			expect(updated.rule.areaId).toBe(area.id);
			expect(updated.rule.alertLevel).toBe("Critical");
			expect(updated.rule.active).toBe(false);
			expect(updated.rule.version).toBe(2);

			const clearedArea = must(
				app.updateRecurrenceRule({
					ruleId: "r-full",
					expectedVersion: 2,
					areaId: null,
					active: true,
				}),
			);
			expect(clearedArea.rule.areaId).toBeNull();
			expect(clearedArea.rule.active).toBe(true);
			expect(clearedArea.rule.version).toBe(3);

			// Validation failures
			const badDate = app.updateRecurrenceRule({ ruleId: "r-full", anchorDate: "2026-02-30" });
			expect(badDate.ok).toBe(false);
			if (!badDate.ok) expect(badDate.error.code).toBe("INVALID_DATE");

			const badAreaId = app.updateRecurrenceRule({ ruleId: "r-full", areaId: "   " });
			expect(badAreaId.ok).toBe(false);
			if (!badAreaId.ok) expect(badAreaId.error.code).toBe("INVALID_ID");

			const badEvery = app.updateRecurrenceRule({ ruleId: "r-full", every: -2 });
			expect(badEvery.ok).toBe(false);
			if (!badEvery.ok) expect(badEvery.error.code).toBe("INVALID_INPUT");

			const badTitle = app.updateRecurrenceRule({ ruleId: "r-full", title: "   " });
			expect(badTitle.ok).toBe(false);
			if (!badTitle.ok) expect(badTitle.error.code).toBe("INVALID_INPUT");

			const stale = app.updateRecurrenceRule({ ruleId: "r-full", expectedVersion: 2, title: "Stale" });
			expect(stale.ok).toBe(false);
			if (!stale.ok) expect(stale.error.code).toBe("CONFLICT");

			// Project-scoped rule keeps areaId === null (INV-01)
			must(
				app.createRecurrenceSeries({
					ruleId: "r-proj",
					firstTaskId: "r-proj-1",
					title: "Proj rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "week",
					projectId: proj.id,
				}),
			);
			const projUpdated = must(
				app.updateRecurrenceRule({
					ruleId: "r-proj",
					expectedVersion: 1,
					title: "Proj rule edited",
					areaId: area.id,
				}),
			);
			expect(projUpdated.rule.title).toBe("Proj rule edited");
			expect(projUpdated.rule.projectId).toBe(proj.id);
			expect(projUpdated.rule.areaId).toBeNull();
			expect(checkDomainInvariants(app.getSnapshot()).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("persists MECE Review pools, 14d somedayReviewDays default, and resetWaitingSince (including conflict copy)", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "stage1-mece-review.db"));
		try {
			let currentIso = "2026-03-01T10:00:00.000Z";
			const app = new GtdAppService({
				db,
				clockProvider: () => createClockContext(must(parseIsoUtc(currentIso)), UTC),
			});

			expect(app.getSettings().somedayReviewDays).toBe(14);

			must(app.createProject({ id: "p-active", title: "Active Proj" }));
			must(app.createProject({ id: "p-hold", title: "Held Proj", status: "OnHold" }));
			must(app.captureInboxTask({ id: "t-p-act", title: "Proj child", projectId: "p-active" }));
			must(app.triageTask({ taskId: "t-p-act", targetStatus: "Active" }));

			must(app.captureInboxTask({ id: "t-hold-act", title: "Held child", projectId: "p-hold" }));
			must(app.triageTask({ taskId: "t-hold-act", targetStatus: "Active" }));

			must(app.captureInboxTask({ id: "t-stand-act", title: "Standalone active" }));
			must(app.triageTask({ taskId: "t-stand-act", targetStatus: "Active" }));

			must(app.captureInboxTask({ id: "t-stand-wait", title: "Standalone waiting" }));
			must(
				app.triageTask({
					taskId: "t-stand-wait",
					targetStatus: "Waiting",
					waitingOn: "Vendor",
				}),
			);

			must(app.captureInboxTask({ id: "t-someday", title: "Someday task" }));
			must(app.triageTask({ taskId: "t-someday", targetStatus: "Someday" }));

			must(
				app.createRecurrenceSeries({
					ruleId: "r-paused",
					firstTaskId: "r-paused-1",
					title: "Paused recurring",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-01",
					every: 1,
					unit: "week",
				}),
			);
			must(app.updateRecurrenceRule({ ruleId: "r-paused", active: false }));

			// Advance 14 days
			currentIso = "2026-03-15T10:00:00.000Z";
			const revBefore = app.getReviewWindow();
			expect(revBefore.dueSomedayTasks.map((e) => e.task.id)).toEqual(["t-someday"]);
			expect(revBefore.dueSomedayTasks[0]!.thresholdDays).toBe(14);
			expect(revBefore.activePoolTasks.map((e) => e.task.id)).toEqual(["t-stand-act"]);
			expect(revBefore.activePoolTasks[0]!.isAging).toBe(true);
			expect(revBefore.activePoolProjects.map((e) => e.project.id)).toEqual(["p-active"]);
			expect(revBefore.activePoolProjects[0]!.isAging).toBe(true);
			expect(revBefore.waitingPoolTasks.map((e) => e.task.id)).toEqual(["t-stand-wait"]);
			expect(revBefore.waitingPoolTasks[0]!.isAging).toBe(true);
			expect(revBefore.inactivePoolTasks.map((t) => t.id)).toEqual(["t-someday"]);
			expect(revBefore.inactivePoolProjects.map((p) => p.id)).toEqual(["p-hold"]);
			expect(revBefore.inactivePoolRecurrences.map((r) => r.id)).toEqual(["r-paused"]);

			// Reset waitingSince via updateTask
			const waitVersionBefore = app.getSnapshot().tasks.find((t) => t.id === "t-stand-wait")!.version;
			const resetOutcome = must(
				app.updateTask({
					taskId: "t-stand-wait",
					expectedVersion: waitVersionBefore,
					resetWaitingSince: true,
				}),
			);
			expect(resetOutcome.status).toBe("applied");
			if (resetOutcome.status === "applied") {
				expect(resetOutcome.task.version).toBe(waitVersionBefore + 1);
				expect(resetOutcome.task.lifecycle.status).toBe("Waiting");
				if (resetOutcome.task.lifecycle.status === "Waiting") {
					expect(resetOutcome.task.lifecycle.waitingSince).toBe(currentIso);
				}
			}

			const revAfter = app.getReviewWindow();
			expect(revAfter.waitingPoolTasks[0]!.isAging).toBe(false);
			expect(revAfter.waitingPoolTasks[0]!.ageDays).toBe(0);
			expect(revAfter.agingWaitingTasks).toHaveLength(0);

			// Stale expectedVersion with resetWaitingSince: true records updated waitingSince on conflict copy
			currentIso = "2026-03-16T10:00:00.000Z";
			const staleOutcome = must(
				app.updateTask({
					taskId: "t-stand-wait",
					expectedVersion: waitVersionBefore,
					resetWaitingSince: true,
				}),
			);
			expect(staleOutcome.status).toBe("conflict");
			if (staleOutcome.status === "conflict") {
				expect(staleOutcome.conflictTask.lifecycle.status).toBe("Waiting");
				if (staleOutcome.conflictTask.lifecycle.status === "Waiting") {
					expect(staleOutcome.conflictTask.lifecycle.waitingSince).toBe(currentIso);
				}
			}
		} finally {
			db.close();
		}
	});

	it("persists project alertLevel & warningLeadDays, propagates changes to children, and supports recurrence projectId edits", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "stage1-project-alerts.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq("2026-04-02T09:00:00Z", UTC) });
			const area = must(app.createArea({ id: "area-app", name: "App Area" })).area;
			const proj = must(
				app.createProject({
					id: "proj-alerts",
					title: "Alerted Project",
					alertLevel: "Nudge",
					warningLeadDays: 3,
				}),
			).project;
			expect(proj.alertLevel).toBe("Nudge");
			expect(proj.warningLeadDays).toBe(3);

			// Child task and recurrence rule captured inside project inherit Nudge
			const tChild = must(
				app.captureInboxTask({ id: "t-proj-child", title: "Child", projectId: proj.id }),
			).task;
			expect(tChild.alertLevel).toBe("Nudge");

			const rProj = must(
				app.createRecurrenceSeries({
					ruleId: "r-proj-child",
					firstTaskId: "r-proj-child-1",
					title: "Proj Rec",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-04-03",
					every: 1,
					unit: "week",
					projectId: proj.id,
				}),
			);
			expect(rProj.rule.alertLevel).toBe("Nudge");

			// Standalone recurrence rule attached to project clears areaId and inherits Critical
			const rStand = must(
				app.createRecurrenceSeries({
					ruleId: "r-stand",
					firstTaskId: "r-stand-1",
					title: "Stand Rec",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-04-04",
					every: 2,
					unit: "day",
					areaId: area.id,
					alertLevel: "Silent",
				}),
			);
			expect(rStand.rule.areaId).toBe(area.id);

			const updatedProjOutcome = must(
				app.updateProject({
					projectId: proj.id,
					expectedVersion: 1,
					alertLevel: "Critical",
					warningLeadDays: 1,
				}),
			);
			expect(updatedProjOutcome.project.alertLevel).toBe("Critical");
			expect(updatedProjOutcome.project.warningLeadDays).toBe(1);
			expect(updatedProjOutcome.bundle.changedTasks.map((t) => t.id).sort()).toEqual([
				"r-proj-child-1",
				"t-proj-child",
			]);
			expect(updatedProjOutcome.bundle.changedRecurrenceRules.map((r) => r.id)).toEqual(["r-proj-child"]);

			const attachedRule = must(
				app.updateRecurrenceRule({
					ruleId: "r-stand",
					expectedVersion: 1,
					projectId: proj.id,
				}),
			);
			expect(attachedRule.rule.projectId).toBe(proj.id);
			expect(attachedRule.rule.areaId).toBeNull();
			expect(attachedRule.rule.alertLevel).toBe("Critical");

			const detachedRule = must(
				app.updateRecurrenceRule({
					ruleId: "r-stand",
					expectedVersion: 2,
					projectId: null,
					areaId: area.id,
					alertLevel: "Silent",
				}),
			);
			expect(detachedRule.rule.projectId).toBeNull();
			expect(detachedRule.rule.areaId).toBe(area.id);
			expect(detachedRule.rule.alertLevel).toBe("Silent");

			// Reload from SQLite to prove everything persisted across transaction
			const reloaded = new GtdAppService({ db }).getSnapshot();
			expect(reloaded.projects.find((p) => p.id === proj.id)!.alertLevel).toBe("Critical");
			expect(reloaded.projects.find((p) => p.id === proj.id)!.warningLeadDays).toBe(1);
			expect(reloaded.tasks.find((t) => t.id === "t-proj-child")!.alertLevel).toBe("Critical");
			expect(reloaded.tasks.find((t) => t.id === "r-proj-child-1")!.alertLevel).toBe("Critical");
			expect(reloaded.recurrenceRules.find((r) => r.id === "r-proj-child")!.alertLevel).toBe("Critical");
			expect(checkDomainInvariants(reloaded).ok).toBe(true);
		} finally {
			db.close();
		}
	});

	it("persists restoreProject and restoreRecurrenceRule with expectedVersion checks, detachment, and idempotency", () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "restore-project-rule.db"));
		try {
			const app = new GtdAppService({ db, clockProvider: makeFixedClockSeq("2026-05-05T09:00:00Z", UTC) });

			const area = must(app.createArea({ id: "area-app-res", name: "Area" })).area;
			const projOpen = must(
				app.createProject({
					id: "proj-app-open",
					title: "Open Proj",
					areaId: area.id,
					alertLevel: "Nudge",
				}),
			).project;
			const projClosed = must(
				app.createProject({
					id: "proj-app-closed",
					title: "Closed Proj",
					areaId: area.id,
				}),
			).project;

			must(app.captureInboxTask({ id: "t-pc-1", title: "Child", projectId: projClosed.id }));
			must(
				app.createRecurrenceSeries({
					ruleId: "r-app-open",
					firstTaskId: "r-app-open-1",
					title: "Open Proj Rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-05-06",
					every: 1,
					unit: "week",
					projectId: projOpen.id,
				}),
			);
			must(
				app.createRecurrenceSeries({
					ruleId: "r-app-stand",
					firstTaskId: "r-app-stand-1",
					title: "Standalone Rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-05-06",
					every: 1,
					unit: "day",
					areaId: area.id,
				}),
			);

			// Soft-delete projClosed and both rules
			const delProj = must(
				app.softDeleteProject({
					projectId: projClosed.id,
					expectedVersion: 1,
					childDisposition: "drop_remaining",
				}),
			);
			expect(delProj.project.deletedAt).not.toBeNull();
			expect(delProj.project.version).toBe(2); // 1 -> 2 (SoftDeleted with cascade)

			must(app.softDeleteRecurrenceRule({ ruleId: "r-app-open", expectedVersion: 1 }));
			must(app.softDeleteRecurrenceRule({ ruleId: "r-app-stand", expectedVersion: 1 }));

			// Delete area and bump projOpen alertLevel while entities are soft-deleted
			must(app.softDeleteArea({ areaId: area.id }));
			must(app.updateProject({ projectId: projOpen.id, alertLevel: "Critical" }));

			// Stale expectedVersion -> CONFLICT
			const staleProj = app.restoreProject({ projectId: projClosed.id, expectedVersion: 1 });
			expect(staleProj.ok).toBe(false);
			if (!staleProj.ok) {
				expect(staleProj.error.code).toBe("CONFLICT");
			}
			const staleRule = app.restoreRecurrenceRule({ ruleId: "r-app-open", expectedVersion: 1 });
			expect(staleRule.ok).toBe(false);
			if (!staleRule.ok) {
				expect(staleRule.error.code).toBe("CONFLICT");
			}

			// Missing entities -> NOT_FOUND
			const missingProj = app.restoreProject({ projectId: "missing-p" });
			expect(missingProj.ok).toBe(false);
			if (!missingProj.ok) expect(missingProj.error.code).toBe("NOT_FOUND");
			const missingRule = app.restoreRecurrenceRule({ ruleId: "missing-r" });
			expect(missingRule.ok).toBe(false);
			if (!missingRule.ok) expect(missingRule.error.code).toBe("NOT_FOUND");

			// Valid restoreProject
			const restoredProj = must(
				app.restoreProject({ projectId: projClosed.id, expectedVersion: 2 }),
			);
			expect(restoredProj.project.deletedAt).toBeNull();
			expect(restoredProj.project.status).toBe("Active");
			expect(restoredProj.project.droppedAt).toBeNull();
			expect(restoredProj.project.completedAt).toBeNull();
			expect(restoredProj.project.areaId).toBeNull();
			expect(restoredProj.project.version).toBe(3);
			expect(restoredProj.bundle.events.some((e) => e.eventType === "ProjectRestored")).toBe(true);

			// Idempotent restoreProject
			const idemProj = must(app.restoreProject({ projectId: projClosed.id }));
			expect(idemProj.project.version).toBe(3);
			expect(idemProj.bundle.events).toHaveLength(0);

			// Valid restoreRecurrenceRule (project-bound aligns alertLevel, standalone clears deleted areaId)
			const restoredOpenRule = must(
				app.restoreRecurrenceRule({ ruleId: "r-app-open", expectedVersion: 2 }),
			);
			expect(restoredOpenRule.rule.deletedAt).toBeNull();
			expect(restoredOpenRule.rule.active).toBe(true);
			expect(restoredOpenRule.rule.projectId).toBe(projOpen.id);
			expect(restoredOpenRule.rule.areaId).toBeNull();
			expect(restoredOpenRule.rule.alertLevel).toBe("Critical");
			expect(restoredOpenRule.rule.version).toBe(3);
			expect(restoredOpenRule.bundle.events.map((e) => e.eventType)).toEqual([
				"RecurrenceRuleRestored",
			]);

			const restoredStandRule = must(
				app.restoreRecurrenceRule({ ruleId: "r-app-stand", expectedVersion: 2 }),
			);
			expect(restoredStandRule.rule.deletedAt).toBeNull();
			expect(restoredStandRule.rule.active).toBe(true);
			expect(restoredStandRule.rule.areaId).toBeNull();
			expect(restoredStandRule.rule.version).toBe(3);

			// Idempotent restoreRecurrenceRule
			const idemRule = must(app.restoreRecurrenceRule({ ruleId: "r-app-stand" }));
			expect(idemRule.rule.version).toBe(3);
			expect(idemRule.bundle.events).toHaveLength(0);

			// Reload from SQLite and verify persistence + events + invariants
			const reloaded = new GtdAppService({ db }).getSnapshot();
			const reloadedProj = reloaded.projects.find((p) => p.id === projClosed.id)!;
			expect(reloadedProj.status).toBe("Active");
			expect(reloadedProj.deletedAt).toBeNull();
			expect(reloaded.tasks.find((t) => t.id === "t-pc-1")!.lifecycle.status).toBe("Inbox");
			expect(reloaded.tasks.find((t) => t.id === "t-pc-1")!.deletedAt).toBeNull();
			const reloadedOpenRule = reloaded.recurrenceRules.find((r) => r.id === "r-app-open")!;
			expect(reloadedOpenRule.active).toBe(true);
			expect(reloadedOpenRule.deletedAt).toBeNull();
			expect(reloadedOpenRule.alertLevel).toBe("Critical");
			const allEvents = listDomainEvents(db);
			expect(allEvents.some((e) => e.eventType === "ProjectRestored" && e.entityId === projClosed.id)).toBe(
				true,
			);
			expect(
				allEvents.some((e) => e.eventType === "RecurrenceRuleRestored" && e.entityId === "r-app-open"),
			).toBe(true);
			expect(checkDomainInvariants(reloaded).ok).toBe(true);
		} finally {
			db.close();
		}
	});
});
