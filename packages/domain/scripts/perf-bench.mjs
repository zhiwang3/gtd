import {
	addCalendarDays,
	buildLookaheadWindow,
	buildReviewWindow,
	buildTodayWindow,
	computeAvailability,
	createClockContext,
	createEmptySnapshot,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseTagSlug,
	parseTaskId,
} from "../dist/index.js";

function must(res) {
	if (!res.ok) {
		throw new Error(`Setup failed (${res.error.code}): ${res.error.message}`);
	}
	return res.value;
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

function buildSyntheticSnapshot(taskCount = 10_000, projectCount = 200) {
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
	for (let i = 10; i < taskCount - 60; i += 5) {
		const up = tasks[i - 2];
		const down = tasks[i];
		if (
			up.conflictOf === null &&
			down.conflictOf === null &&
			down.lifecycle.status !== "InProgress"
		) {
			dependencies.push({ upstreamTaskId: up.id, downstreamTaskId: down.id });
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

function percentile(sorted, p) {
	if (sorted.length === 0) return 0;
	const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[idx];
}

const snapshot = buildSyntheticSnapshot(10_000, 200);
const projectById = new Map(snapshot.projects.map((p) => [p.id, p]));
const taskById = new Map(snapshot.tasks.map((t) => [t.id, t]));
const upstreamsByTaskId = new Map();
for (const dep of snapshot.dependencies) {
	const up = taskById.get(dep.upstreamTaskId);
	if (!up) continue;
	let arr = upstreamsByTaskId.get(dep.downstreamTaskId);
	if (!arr) {
		arr = [];
		upstreamsByTaskId.set(dep.downstreamTaskId, arr);
	}
	arr.push(up);
}
const activeTasks = snapshot.tasks.filter(
	(t) => t.lifecycle.status === "Active" && t.deletedAt === null && t.conflictOf === null,
);
const EMPTY = [];

// 1. Measure empty-loop baseline
const BASELINE_ITERS = 50;
const baselineTimes = [];
let baselineAcc = 0;
for (let iter = 0; iter < BASELINE_ITERS; iter += 1) {
	const t0 = performance.now();
	let count = 0;
	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		if (snapshot.tasks[i].deletedAt === null) {
			count += 1;
		}
	}
	const t1 = performance.now();
	baselineAcc += count;
	baselineTimes.push(t1 - t0);
}
baselineTimes.sort((a, b) => a - b);

function runCombinedOnce() {
	let readyCount = 0;
	for (let i = 0; i < activeTasks.length; i += 1) {
		const t = activeTasks[i];
		const proj = t.projectId !== null ? (projectById.get(t.projectId) ?? null) : null;
		const ups = upstreamsByTaskId.get(t.id) ?? EMPTY;
		const avail = computeAvailability(t, proj, ups, CLOCK.localDate);
		if (avail === "Ready") {
			readyCount += 1;
		}
	}
	const today = buildTodayWindow(snapshot, CLOCK);
	const lookahead = buildLookaheadWindow(snapshot, CLOCK);
	const review = buildReviewWindow(snapshot, CLOCK);
	return (
		readyCount +
		today.items.length +
		today.overdueTriageItems.length +
		lookahead.hardDeadlineItems.length +
		lookahead.warningLeadItems.length +
		review.stalledProjects.length +
		review.unresolvedConflicts.length +
		review.inboxCount
	);
}

// 2. Measure cold run + warmup (5 iterations)
const coldStart = performance.now();
const firstChecksum = runCombinedOnce();
const coldMs = performance.now() - coldStart;

for (let w = 0; w < 5; w += 1) {
	const cs = runCombinedOnce();
	if (cs !== firstChecksum) {
		throw new Error(`Checksum mismatch during warmup: ${cs} vs ${firstChecksum}`);
	}
}

// 3. Measure 50 timed iterations
const ITERS = 50;
const samples = [];
let errors = 0;
let checksumSum = 0;

for (let iter = 0; iter < ITERS; iter += 1) {
	const t0 = performance.now();
	try {
		const cs = runCombinedOnce();
		if (cs !== firstChecksum) {
			errors += 1;
		}
		checksumSum += cs;
	} catch {
		errors += 1;
	}
	const t1 = performance.now();
	samples.push(t1 - t0);
}

samples.sort((a, b) => a - b);
const minMs = samples[0];
const p50Ms = percentile(samples, 50);
const p95Ms = percentile(samples, 95);
const maxMs = samples[samples.length - 1];
const baselineP50Ms = percentile(baselineTimes, 50);

const report = {
	tasks: snapshot.tasks.length,
	activeTasks: activeTasks.length,
	projects: snapshot.projects.length,
	dependencies: snapshot.dependencies.length,
	iterations: ITERS,
	errors,
	checksumPerRun: firstChecksum,
	checksumAggregate: checksumSum,
	baselineLoopP50Ms: Number(baselineP50Ms.toFixed(4)),
	coldFirstRunMs: Number(coldMs.toFixed(3)),
	minMs: Number(minMs.toFixed(3)),
	p50Ms: Number(p50Ms.toFixed(3)),
	p95Ms: Number(p95Ms.toFixed(3)),
	maxMs: Number(maxMs.toFixed(3)),
	thresholdMs: 30,
	baselineAck: baselineAcc,
	status: errors === 0 && p95Ms <= 30 ? "PASS" : "FAIL",
};

console.log(JSON.stringify(report, null, 2));

if (errors > 0 || p95Ms > 30) {
	process.exitCode = 1;
}
