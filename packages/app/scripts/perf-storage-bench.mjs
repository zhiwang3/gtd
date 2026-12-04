import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	addCalendarDays,
	applyAreaCommand,
	applyProjectCommand,
	applyTaskCommand,
	createClockContext,
	createEmptySnapshot,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parseProjectId,
	parseTagSlug,
	parseTaskId,
} from "@gtd/domain";
import {
	exportDatabaseToJsonl,
	openDatabase,
	persistMutationBundle,
	withImmediateTransaction,
} from "@gtd/storage";
import { GtdAppService } from "../dist/index.js";

function must(res) {
	if (!res.ok) {
		throw new Error(`Setup failed (${res.error.code}): ${res.error.message}`);
	}
	return res.value;
}

function percentile(sorted, p) {
	if (sorted.length === 0) return 0;
	const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[idx];
}

function summarizeMs(samples) {
	const sorted = samples.slice().sort((a, b) => a - b);
	return {
		minMs: Number(sorted[0].toFixed(3)),
		p50Ms: Number(percentile(sorted, 50).toFixed(3)),
		p95Ms: Number(percentile(sorted, 95).toFixed(3)),
		maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
	};
}

const TZS = [
	must(parseIanaTimeZone("UTC")),
	must(parseIanaTimeZone("America/New_York")),
	must(parseIanaTimeZone("Asia/Tokyo")),
	must(parseIanaTimeZone("Europe/London")),
	must(parseIanaTimeZone("America/Los_Angeles")),
];
const BASE_UTC = must(parseIsoUtc("2026-03-10T14:00:00Z"));
const CLOCK = createClockContext(BASE_UTC, TZS[1]);
const TAGS = [
	must(parseTagSlug("@5min")),
	must(parseTagSlug("deep_work")),
	must(parseTagSlug("home")),
	must(parseTagSlug("office")),
	must(parseTagSlug("calls")),
];

function buildSeedSnapshot(taskCount = 10_000, projectCount = 200, targetDeps = 2_000) {
	const baseSnap = createEmptySnapshot();
	const areas = [];
	for (let a = 0; a < 4; a += 1) {
		areas.push({
			id: must(parseAreaId(`area-${a}`)),
			name: `Area ${a}`,
			description: "",
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: BASE_UTC,
			updatedAt: BASE_UTC,
		});
	}

	const projects = [];
	const projectStatuses = ["Active", "Active", "Active", "OnHold", "Completed"];
	for (let p = 0; p < projectCount; p += 1) {
		const status = projectStatuses[p % projectStatuses.length];
		const deadlineDate = addCalendarDays(CLOCK.localDate, (p % 45) + 1);
		const targetDate = addCalendarDays(deadlineDate, -3);
		projects.push({
			id: must(parseProjectId(`proj-${p}`)),
			title: `Project ${p}`,
			notes: "",
			status,
			areaId: areas[p % areas.length].id,
			internalTargetDate: targetDate,
			hardDeadline:
				p % 2 === 0
					? { kind: "date", date: deadlineDate, tz: TZS[p % TZS.length] }
					: null,
			completedAt: status === "Completed" ? BASE_UTC : null,
			droppedAt: null,
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: BASE_UTC,
			updatedAt: BASE_UTC,
		});
	}

	const tasks = [];
	const pastUtc = must(parseIsoUtc("2026-02-01T10:00:00Z"));
	const futureFollowUpUtc = must(parseIsoUtc("2026-03-15T10:00:00Z"));

	for (let i = 0; i < taskCount; i += 1) {
		const id = must(parseTaskId(`task-${i}`));
		const proj = i % 5 === 0 ? null : projects[i % projectCount];
		const areaId = proj === null ? areas[i % areas.length].id : null;

		let lifecycle;
		const mod = i % 10;
		if (proj !== null && proj.status === "Completed") {
			lifecycle = { status: "Done", completedAt: pastUtc };
		} else if (mod === 0) {
			lifecycle = { status: "Inbox" };
		} else if (mod >= 1 && mod <= 4) {
			lifecycle = { status: "Active" };
		} else if (mod === 5) {
			lifecycle =
				proj === null || proj.status === "Active"
					? { status: "InProgress", stateEnteredAt: pastUtc, timeboxBaselineAt: pastUtc }
					: { status: "Active" };
		} else if (mod === 6) {
			lifecycle = {
				status: "Waiting",
				waitingOn: "External partner",
				waitingSince: pastUtc,
				followUpAt: i % 20 === 6 ? futureFollowUpUtc : null,
			};
		} else if (mod === 7) {
			lifecycle = { status: "Someday", parkedAt: pastUtc, lastReviewedAt: null };
		} else if (mod === 8) {
			lifecycle = { status: "Done", completedAt: pastUtc };
		} else {
			lifecycle = { status: "Dropped", droppedAt: pastUtc, dropReason: "cancelled" };
		}

		const isConflict = i >= taskCount - 50;
		const conflictOf = isConflict ? tasks[i % 100].id : null;

		const deadlineOffset = (i % 60) - 5;
		const deadlineDate = addCalendarDays(CLOCK.localDate, deadlineOffset);
		const hardDeadline =
			i % 3 === 0
				? { kind: "date", date: deadlineDate, tz: TZS[i % TZS.length] }
				: null;

		const scheduled =
			i % 4 === 0 ? addCalendarDays(CLOCK.localDate, (i % 20) - 2) : null;
		const deferUntil =
			lifecycle.status === "Active" && i % 7 === 0
				? addCalendarDays(CLOCK.localDate, 5)
				: null;
		const committedForDate =
			(lifecycle.status === "Active" || lifecycle.status === "InProgress") && i % 40 === 0
				? addCalendarDays(CLOCK.localDate, (i % 3) - 1)
				: null;

		tasks.push({
			id,
			title: `Task ${i}`,
			notes: "",
			lifecycle,
			projectId: proj ? proj.id : null,
			areaId,
			tags: [TAGS[i % TAGS.length], TAGS[(i + 1) % TAGS.length]],
			priority: i % 3 === 0 ? "P1" : i % 3 === 1 ? "P2" : "P3",
			estimatedMinutes: 30,
			timeboxCapMinutes: lifecycle.status === "InProgress" ? 45 : null,
			deferUntil,
			scheduled,
			committedForDate,
			hardDeadline,
			warningLeadDays: hardDeadline !== null ? 5 : null,
			alertLevel: i % 10 === 0 ? "Critical" : "Nudge",
			alertEpoch: 0,
			firstStartedAt: lifecycle.status === "InProgress" ? pastUtc : null,
			recurrenceRuleId: null,
			occurrenceIndex: null,
			waitingProjectHoldPaused:
				lifecycle.status === "Waiting" && proj !== null && proj.status === "OnHold",
			version: 1,
			conflictOf,
			deletedAt: null,
			createdAt: pastUtc,
			updatedAt: pastUtc,
		});
	}

	const dependencies = [];
	const depSeen = new Set();
	for (let step = 1; dependencies.length < targetDeps && step < 20; step += 1) {
		for (let i = step * 2; i < taskCount - 60 && dependencies.length < targetDeps; i += 4) {
			const up = tasks[i - step];
			const down = tasks[i];
			if (
				up.conflictOf === null &&
				down.conflictOf === null &&
				down.lifecycle.status !== "InProgress"
			) {
				const key = `${up.id}\0${down.id}`;
				if (!depSeen.has(key)) {
					depSeen.add(key);
					dependencies.push({ upstreamTaskId: up.id, downstreamTaskId: down.id });
				}
			}
		}
	}

	return {
		...baseSnap,
		areas,
		projects,
		tasks,
		dependencies,
	};
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-perf-bench-"));

try {
	const dbPath = path.join(tempDir, "perf-10k.db");
	const db = openDatabase(dbPath);
	const app = new GtdAppService({ db, clockProvider: () => CLOCK });

	const seedSnap = buildSeedSnapshot(10_000, 200, 2_000);
	const seedStart = performance.now();
	withImmediateTransaction(db, () => {
		persistMutationBundle(db, {
			snapshot: seedSnap,
			events: [],
			changedTasks: seedSnap.tasks,
			changedProjects: seedSnap.projects,
			changedAreas: seedSnap.areas,
			changedRecurrenceRules: [],
			addedDependencies: seedSnap.dependencies,
			removedDependencies: [],
			settingsChanged: false,
		});
	});
	const seedMs = performance.now() - seedStart;

	// 1. Empty-query SQLite baseline
	const baselineStmt = db.prepare("SELECT 1 AS ok");
	const baselineSamples = [];
	let baselineAcc = 0;
	for (let i = 0; i < 100; i += 1) {
		const t0 = performance.now();
		const row = baselineStmt.get();
		const t1 = performance.now();
		baselineAcc += row.ok;
		baselineSamples.push(t1 - t0);
	}

	// 2. Window query benchmarks (warmup + 30 iterations each)
	function benchWindow(name, fn) {
		// Warmup (3 runs)
		let expectedChecksum = null;
		for (let w = 0; w < 3; w += 1) {
			const cs = fn();
			if (expectedChecksum === null) {
				expectedChecksum = cs;
			}
		}
		const samples = [];
		let errors = 0;
		let checksumSum = 0;
		for (let i = 0; i < 30; i += 1) {
			const t0 = performance.now();
			try {
				const cs = fn();
				if (cs !== expectedChecksum) {
					errors += 1;
				}
				checksumSum += cs;
			} catch {
				errors += 1;
			}
			const t1 = performance.now();
			samples.push(t1 - t0);
		}
		return {
			name,
			iterations: 30,
			errors,
			checksumPerRun: expectedChecksum,
			checksumAggregate: checksumSum,
			...summarizeMs(samples),
		};
	}

	const todayBench = benchWindow("getTodayWindow", () => {
		const w = app.getTodayWindow();
		return w.items.length + w.scheduledDueItems.length * 10 + w.overdueTriageItems.length * 100;
	});
	const lookaheadBench = benchWindow("getLookaheadWindow", () => {
		const w = app.getLookaheadWindow();
		return (
			w.warningLeadItems.length +
			w.scheduledItems.length * 10 +
			w.hardDeadlineItems.length * 100 +
			w.projectBuffers.length * 1000
		);
	});
	const reviewBench = benchWindow("getReviewWindow", () => {
		const w = app.getReviewWindow();
		return (
			w.stalledProjects.length +
			w.waitingOnlyProjects.length * 10 +
			w.agingInProgressTasks.length * 100 +
			w.unresolvedConflicts.length * 1000 +
			w.inboxCount
		);
	});

	// 3. 10,000-task JSONL export benchmark (5 runs)
	const exportRuns = [];
	let exportLineCount = 0;
	let exportBytes = 0;
	let exportErrors = 0;
	for (let r = 0; r < 5; r += 1) {
		const outPath = path.join(tempDir, `export-${r}.jsonl`);
		const t0 = performance.now();
		const res = exportDatabaseToJsonl(db, outPath, { exportedAt: BASE_UTC });
		const t1 = performance.now();
		exportRuns.push(t1 - t0);
		exportLineCount = res.lineCount;
		exportBytes = fs.statSync(outPath).size;
		if (res.rowCounts.tasks !== 10_000 || res.rowCounts.task_dependencies !== 2_000) {
			exportErrors += 1;
		}
	}

	const residualTmp = fs.readdirSync(tempDir).filter((n) => n.includes(".tmp")).length;
	db.close();

	const windowThresholdMs = 50;
	const exportThresholdMs = 1500;
	const exportStats = summarizeMs(exportRuns);

	const passed =
		todayBench.errors === 0 &&
		lookaheadBench.errors === 0 &&
		reviewBench.errors === 0 &&
		exportErrors === 0 &&
		residualTmp === 0 &&
		todayBench.p95Ms <= windowThresholdMs &&
		lookaheadBench.p95Ms <= windowThresholdMs &&
		reviewBench.p95Ms <= windowThresholdMs &&
		exportStats.p50Ms <= exportThresholdMs &&
		exportStats.maxMs <= exportThresholdMs;

	const report = {
		status: passed ? "PASS" : "FAIL",
		dataset: {
			tasks: seedSnap.tasks.length,
			projects: seedSnap.projects.length,
			areas: seedSnap.areas.length,
			dependencies: seedSnap.dependencies.length,
			seedDurationMs: Number(seedMs.toFixed(2)),
		},
		emptyQueryBaseline: {
			iterations: 100,
			ack: baselineAcc,
			...summarizeMs(baselineSamples),
		},
		windowQueries: {
			thresholdP95Ms: windowThresholdMs,
			today: todayBench,
			lookahead: lookaheadBench,
			review: reviewBench,
		},
		jsonlExport: {
			runs: 5,
			thresholdMs: exportThresholdMs,
			errors: exportErrors,
			lineCount: exportLineCount,
			bytes: exportBytes,
			residualTmpFiles: residualTmp,
			...exportStats,
		},
	};

	console.log(JSON.stringify(report, null, 2));
	if (!passed) {
		process.exitCode = 1;
	}
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}
