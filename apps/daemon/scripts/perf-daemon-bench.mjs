import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	addCalendarDays,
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
	loadAlertDeliveries,
	openDatabase,
	persistMutationBundle,
	withImmediateTransaction,
} from "@gtd/storage";
import { AlertEngine } from "../dist/index.js";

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

function rssMb() {
	return process.memoryUsage().rss / (1024 * 1024);
}

const idleBaselineRssMb = rssMb();

const TZS = [
	must(parseIanaTimeZone("UTC")),
	must(parseIanaTimeZone("America/New_York")),
	must(parseIanaTimeZone("Asia/Shanghai")),
	must(parseIanaTimeZone("Europe/London")),
	must(parseIanaTimeZone("Asia/Tokyo")),
];
const BASE_UTC_MS = Date.parse("2026-03-10T14:00:00.000Z");
const BASE_CLOCK = createClockContext(must(parseIsoUtc("2026-03-10T14:00:00.000Z")), TZS[1]);
const TAGS = [must(parseTagSlug("@deep")), must(parseTagSlug("office")), must(parseTagSlug("home"))];

function build5kActiveSnapshot() {
	const base = createEmptySnapshot();
	const areas = [];
	for (let a = 0; a < 4; a += 1) {
		areas.push({
			id: must(parseAreaId(`area-${a}`)),
			name: `Area ${a}`,
			description: "",
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: BASE_CLOCK.nowUtc,
			updatedAt: BASE_CLOCK.nowUtc,
		});
	}

	const projects = [];
	for (let p = 0; p < 100; p += 1) {
		const status = p % 10 === 0 ? "OnHold" : "Active";
		projects.push({
			id: must(parseProjectId(`proj-${p}`)),
			title: `Project ${p}`,
			notes: "",
			status,
			areaId: areas[p % areas.length].id,
			internalTargetDate: addCalendarDays(BASE_CLOCK.localDate, 10),
			hardDeadline:
				p % 2 === 0
					? {
							kind: "date",
							date: addCalendarDays(BASE_CLOCK.localDate, 14),
							tz: TZS[p % TZS.length],
						}
					: null,
			completedAt: null,
			droppedAt: null,
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: BASE_CLOCK.nowUtc,
			updatedAt: BASE_CLOCK.nowUtc,
		});
	}

	const tasks = [];
	const pastUtc = must(parseIsoUtc("2026-03-01T10:00:00.000Z"));
	const futureFollowUpUtc = must(parseIsoUtc("2026-03-15T10:00:00.000Z"));
	const dueFollowUpUtc = must(parseIsoUtc("2026-03-10T13:55:00.000Z"));

	for (let i = 0; i < 5_000; i += 1) {
		const id = must(parseTaskId(`task-5k-${i}`));
		const proj = i % 5 === 0 ? null : projects[i % projects.length];
		const areaId = proj === null ? areas[i % areas.length].id : null;

		let lifecycle;
		const mod = i % 20;
		if (mod < 10) {
			lifecycle = { status: "Active" };
		} else if (mod < 13) {
			lifecycle =
				proj === null || proj.status === "Active"
					? {
							status: "InProgress",
							stateEnteredAt: pastUtc,
							timeboxBaselineAt:
								i < 30
									? must(parseIsoUtc("2026-03-10T13:00:00.000Z"))
									: must(parseIsoUtc("2026-03-10T13:50:00.000Z")),
						}
					: { status: "Active" };
		} else if (mod < 16) {
			lifecycle = {
				status: "Waiting",
				waitingOn: "External vendor",
				waitingSince: pastUtc,
				followUpAt: i < 40 ? dueFollowUpUtc : futureFollowUpUtc,
			};
		} else if (mod < 18) {
			lifecycle = { status: "Someday", parkedAt: pastUtc, lastReviewedAt: null };
		} else {
			lifecycle = { status: "Inbox" };
		}

		let hardDeadline = null;
		if (i < 50) {
			// Staggered instant deadlines firing across the 1,000 ticks
			const triggerAtIso = must(
				parseIsoUtc(new Date(BASE_UTC_MS + i * 15_000).toISOString()),
			);
			hardDeadline = { kind: "instant", utc: triggerAtIso, originTz: TZS[i % TZS.length] };
		} else if (i % 3 === 0) {
			hardDeadline = {
				kind: "date",
				date: addCalendarDays(BASE_CLOCK.localDate, (i % 30) + 1),
				tz: TZS[i % TZS.length],
			};
		}

		const scheduled =
			i >= 50 && i % 4 === 0 ? addCalendarDays(BASE_CLOCK.localDate, (i % 14) + 1) : null;
		const deferUntil =
			lifecycle.status === "Active" && i % 9 === 0
				? addCalendarDays(BASE_CLOCK.localDate, 3)
				: null;

		tasks.push({
			id,
			title: `Active Task ${i}`,
			notes: "",
			lifecycle,
			projectId: proj ? proj.id : null,
			areaId,
			tags: [TAGS[i % TAGS.length]],
			priority: i % 3 === 0 ? "P1" : i % 3 === 1 ? "P2" : "P3",
			estimatedMinutes: 30,
			timeboxCapMinutes: lifecycle.status === "InProgress" ? 45 : null,
			deferUntil,
			scheduled,
			committedForDate: null,
			hardDeadline,
			warningLeadDays: hardDeadline !== null ? 3 : null,
			alertLevel: i % 10 === 0 ? "Critical" : "Nudge",
			alertEpoch: 0,
			firstStartedAt: lifecycle.status === "InProgress" ? pastUtc : null,
			recurrenceRuleId: null,
			occurrenceIndex: null,
			waitingProjectHoldPaused:
				lifecycle.status === "Waiting" && proj !== null && proj.status === "OnHold",
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: pastUtc,
			updatedAt: pastUtc,
		});
	}

	return {
		...base,
		areas,
		projects,
		tasks,
	};
}

function seedBenchmarkDatabase(db) {
	const seedSnap = build5kActiveSnapshot();
	const seedStart = performance.now();
	withImmediateTransaction(db, () => {
		persistMutationBundle(db, {
			snapshot: seedSnap,
			events: [],
			changedTasks: seedSnap.tasks,
			changedProjects: seedSnap.projects,
			changedAreas: seedSnap.areas,
			changedRecurrenceRules: [],
			addedDependencies: [],
			removedDependencies: [],
			settingsChanged: false,
		});
	});
	return {
		activeTasks: seedSnap.tasks.length,
		projects: seedSnap.projects.length,
		areas: seedSnap.areas.length,
		seedDurationMs: Number((performance.now() - seedStart).toFixed(2)),
	};
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-daemon-perf-"));

try {
	const dbPath = path.join(tempDir, "perf-5k.db");
	const db = openDatabase(dbPath);
	const datasetInfo = seedBenchmarkDatabase(db);

	// Empty SQLite query baseline
	const baselineStmt = db.prepare("SELECT 1 AS ok");
	const baselineSamples = [];
	for (let i = 0; i < 100; i += 1) {
		const t0 = performance.now();
		baselineStmt.get();
		baselineSamples.push(performance.now() - t0);
	}

	let tickClockMs = BASE_UTC_MS;
	const clockProvider = () =>
		createClockContext(must(parseIsoUtc(new Date(tickClockMs).toISOString())), TZS[1]);

	let channelCalls = 0;
	const mockChannel = {
		name: "fast-async-mock",
		async send() {
			channelCalls += 1;
			return {
				ok: true,
				exitCode: 0,
				stdout: "",
				stderr: "",
				errorMessage: null,
			};
		},
	};

	const engine = new AlertEngine({
		db,
		channel: mockChannel,
		clockProvider,
		deliveryConcurrency: 2,
	});
	engine.recoverOnStartup();

	const tickSamples = [];
	let errors = 0;
	let totalQueued = 0;
	let quietTicks = 0;
	let activeTicks = 0;
	let peakRssMb = rssMb();

	for (let tick = 0; tick < 1_000; tick += 1) {
		tickClockMs = BASE_UTC_MS + tick * 1_000;
		const t0 = performance.now();
		let res;
		try {
			res = engine.runTick();
		} catch {
			errors += 1;
		}
		const t1 = performance.now();
		tickSamples.push(t1 - t0);

		if (res !== undefined) {
			if (res.skippedOverlap) {
				errors += 1;
			}
			if (res.queuedCount > 0) {
				activeTicks += 1;
				totalQueued += res.queuedCount;
				await engine.drain();
			} else {
				quietTicks += 1;
			}
		}

		if (tick % 50 === 0 || tick === 999) {
			const currentRss = rssMb();
			if (currentRss > peakRssMb) {
				peakRssMb = currentRss;
			}
		}
	}

	await engine.stop();
	const persistedDeliveries = loadAlertDeliveries(db);
	const sentCount = persistedDeliveries.filter((d) => d.deliveryStatus === "sent").length;
	if (channelCalls === 0 || sentCount !== totalQueued || channelCalls !== totalQueued) {
		errors += 1;
	}
	db.close();

	const finalRssMb = rssMb();
	if (finalRssMb > peakRssMb) {
		peakRssMb = finalRssMb;
	}

	const tickStats = summarizeMs(tickSamples);
	const tickP95LimitMs = 25;
	const peakRssLimitMb = 120;
	const passed =
		errors === 0 &&
		tickStats.p95Ms <= tickP95LimitMs &&
		peakRssMb <= peakRssLimitMb;

	const report = {
		status: passed ? "PASS" : "FAIL",
		dataset: datasetInfo,
		emptySqliteBaseline: {
			iterations: 100,
			...summarizeMs(baselineSamples),
		},
		ticks: {
			iterations: 1_000,
			errors,
			quietTicks,
			activeTicks,
			totalQueued,
			channelCalls,
			persistedSentCount: sentCount,
			thresholdP95Ms: tickP95LimitMs,
			...tickStats,
		},
		memoryMb: {
			idleBaselineRssMb: Number(idleBaselineRssMb.toFixed(2)),
			peakRssMb: Number(peakRssMb.toFixed(2)),
			finalRssMb: Number(finalRssMb.toFixed(2)),
			thresholdPeakRssMb: peakRssLimitMb,
		},
	};

	console.log(JSON.stringify(report, null, 2));
	if (!passed) {
		process.exitCode = 1;
	}
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}
