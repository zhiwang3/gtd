import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
import { chromium } from "playwright-core";
import { build, preview } from "vite";
import {
	openDatabase,
	persistMutationBundle,
	withImmediateTransaction,
} from "../../../packages/storage/dist/index.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const THRESHOLD_MS = 200;
const ITERATIONS = 7;

function must(res) {
	if (!res.ok) {
		throw new Error(`Setup failed (${res.error.code}): ${res.error.message}`);
	}
	return res.value;
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function readLiveDaemonPortInfo(dataDir) {
	const portPath = path.join(dataDir, "daemon.port");
	if (!fs.existsSync(portPath)) return null;
	try {
		const info = JSON.parse(fs.readFileSync(portPath, "utf8"));
		if (!info || typeof info.pid !== "number" || typeof info.port !== "number" || !info.authToken) {
			return null;
		}
		process.kill(info.pid, 0);
		return info;
	} catch {
		return null;
	}
}

async function waitFor(predicate, timeoutMs, intervalMs = 50, label = "condition") {
	const deadline = Date.now() + timeoutMs;
	let lastErr;
	while (Date.now() < deadline) {
		try {
			const val = await predicate();
			if (val) return val;
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	throw new Error(
		`Timed out waiting for ${label} after ${timeoutMs} ms${lastErr ? `: ${lastErr.message}` : ""}`,
	);
}

function percentile(sorted, p) {
	if (sorted.length === 0) return 0;
	const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[idx];
}

function summarizeMs(samples) {
	const sorted = samples.slice().sort((a, b) => a - b);
	return {
		runs: samples.length,
		minMs: Number(sorted[0].toFixed(2)),
		p50Ms: Number(percentile(sorted, 50).toFixed(2)),
		p95Ms: Number(percentile(sorted, 95).toFixed(2)),
		maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
	};
}

function seed1kTasks(dbPath, timeZone) {
	const db = openDatabase(dbPath);
	const tz = must(parseIanaTimeZone(timeZone));
	const nowIso = must(parseIsoUtc(new Date().toISOString()));
	const clock = createClockContext(nowIso, tz);
	const pastIso = must(parseIsoUtc(new Date(Date.now() - 12 * 86_400_000).toISOString()));
	const veryOldIso = must(parseIsoUtc(new Date(Date.now() - 40 * 86_400_000).toISOString()));

	const base = createEmptySnapshot();
	const areas = [];
	for (let a = 0; a < 4; a += 1) {
		areas.push({
			id: must(parseAreaId(`perf-area-${a}`)),
			name: `Area ${a}`,
			description: "",
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: pastIso,
			updatedAt: pastIso,
		});
	}

	const projects = [];
	for (let p = 0; p < 40; p += 1) {
		projects.push({
			id: must(parseProjectId(`perf-proj-${p}`)),
			title: `Perf Project ${p}`,
			notes: "",
			status: p % 8 === 0 ? "OnHold" : "Active",
			areaId: areas[p % areas.length].id,
			internalTargetDate: addCalendarDays(clock.localDate, 5),
			hardDeadline:
				p % 2 === 0
					? {
							kind: "date",
							date: addCalendarDays(clock.localDate, 12),
							tz,
						}
					: null,
			warningLeadDays: null,
			alertLevel: "Silent",
			completedAt: null,
			droppedAt: null,
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: pastIso,
			updatedAt: pastIso,
		});
	}

	const tags = [must(parseTagSlug("@5min")), must(parseTagSlug("deep")), must(parseTagSlug("office"))];
	const tasks = [];
	const dependencies = [];

	for (let i = 0; i < 1_000; i += 1) {
		const id = must(parseTaskId(`perf-task-${i}`));
		const proj = i % 5 === 0 || i >= 950 || (i >= 460 && i < 500) ? null : projects[i % projects.length];
		const areaId = proj === null ? areas[i % areas.length].id : null;

		let lifecycle = { status: "Active" };
		let committedForDate = null;
		let scheduled = null;
		let firstStartedAt = null;
		let conflictOf = null;

		if (i < 40) {
			lifecycle = {
				status: "InProgress",
				stateEnteredAt: pastIso,
				timeboxBaselineAt: pastIso,
			};
			firstStartedAt = pastIso;
			committedForDate = clock.localDate;
		} else if (i < 120) {
			lifecycle = { status: "Active" };
			committedForDate = clock.localDate;
		} else if (i < 180) {
			lifecycle = { status: "Active" };
			scheduled = clock.localDate;
		} else if (i < 230) {
			lifecycle = { status: "Active" };
			committedForDate = addCalendarDays(clock.localDate, -3);
		} else if (i < 350) {
			lifecycle = { status: "Inbox" };
		} else if (i < 460) {
			lifecycle = {
				status: "Waiting",
				waitingOn: `Vendor ${i % 10}`,
				waitingSince: pastIso,
				followUpAt: nowIso,
			};
		} else if (i < 500) {
			lifecycle = {
				status: "Waiting",
				waitingOn: `Vendor ${i % 10}`,
				waitingSince: pastIso,
				followUpAt: null,
			};
		} else if (i < 700) {
			lifecycle = {
				status: "Someday",
				parkedAt: veryOldIso,
				lastReviewedAt: null,
			};
		} else if (i < 900) {
			lifecycle = { status: "Done", completedAt: pastIso };
		} else if (i < 950) {
			lifecycle = { status: "Active" };
			scheduled = addCalendarDays(clock.localDate, (i % 10) + 1);
		} else if (i < 990) {
			lifecycle = { status: "Active" };
		} else {
			// 10 conflict copies referencing tasks 0..9
			lifecycle = { status: "Active" };
			conflictOf = must(parseTaskId(`perf-task-${i - 990}`));
		}

		tasks.push({
			id,
			title: `Benchmark Task #${i}`,
			notes: "",
			lifecycle,
			projectId: proj ? proj.id : null,
			areaId,
			tags: [tags[i % tags.length]],
			priority: i % 3 === 0 ? "P1" : i % 3 === 1 ? "P2" : "P3",
			estimatedMinutes: 15,
			timeboxCapMinutes: lifecycle.status === "InProgress" ? 45 : null,
			deferUntil: null,
			scheduled,
			committedForDate,
			hardDeadline:
				i % 6 === 0
					? {
							kind: "date",
							date: addCalendarDays(clock.localDate, 4),
							tz,
						}
					: null,
			warningLeadDays: i % 6 === 0 ? 2 : null,
			alertLevel: "Silent",
			alertEpoch: 0,
			firstStartedAt,
			recurrenceRuleId: null,
			occurrenceIndex: null,
			waitingProjectHoldPaused: false,
			version: 1,
			conflictOf,
			deletedAt: null,
			createdAt: pastIso,
			updatedAt: pastIso,
		});
	}

	// Add 100 dependency edges (creating a few Blocked and BlockedBySomeday tasks)
	for (let i = 0; i < 100; i += 1) {
		dependencies.push({
			upstreamTaskId: tasks[500 + (i % 50)].id,
			downstreamTaskId: tasks[900 + (i % 80)].id,
		});
	}

	const snap = {
		...base,
		areas,
		projects,
		tasks,
		dependencies,
	};

	withImmediateTransaction(db, () => {
		persistMutationBundle(db, {
			snapshot: snap,
			events: [],
			changedTasks: tasks,
			changedProjects: projects,
			changedAreas: areas,
			changedRecurrenceRules: [],
			addedDependencies: dependencies,
			removedDependencies: [],
			settingsChanged: false,
		});
	});
	db.close();
}

async function spawnDaemon(dataDir) {
	const child = spawn(process.execPath, [DAEMON_MAIN], {
		env: {
			...process.env,
			GTD_DATA_DIR: dataDir,
			GTD_PORT: "0",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const portInfo = await waitFor(
		() => {
			if (child.exitCode !== null) {
				throw new Error(`Daemon exited (${child.exitCode}): ${stderr}`);
			}
			return readLiveDaemonPortInfo(dataDir);
		},
		10_000,
		50,
		"daemon.port",
	);
	return { child, portInfo };
}

async function stopDaemon(child, portInfo) {
	if (child === null || child.exitCode !== null) return;
	try {
		await fetch(`http://127.0.0.1:${portInfo.port}/shutdown`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${portInfo.authToken}`,
				"Content-Type": "application/json",
			},
			body: "{}",
		});
	} catch {
		child.kill();
	}
	await new Promise((resolve) => child.once("close", resolve));
}

async function measureTodayLoad(page, url) {
	const t0 = performance.now();
	await page.goto(url, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready="today"]');
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	return performance.now() - t0;
}

async function measureTabSwitch(page, tabShortcut, expectedTab) {
	const t0 = performance.now();
	await page.keyboard.press(tabShortcut);
	await page.waitForSelector(`main[data-ready="${expectedTab}"]`);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	return performance.now() - t0;
}

const tempEmptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-web-perf-empty-"));
const temp1kDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-web-perf-1k-"));
let activeDaemon = null;
let previewServer = null;
let browser = null;

try {
	assert.equal(fs.existsSync(DAEMON_MAIN), true, `Missing daemon build at ${DAEMON_MAIN}`);
	assert.equal(fs.existsSync(CHROME_PATH), true, `Missing Chrome at ${CHROME_PATH}`);

	// Build fresh production bundle for vite preview
	await build({
		configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
		root: WEB_ROOT,
		logLevel: "silent",
	});

	process.env.GTD_DATA_DIR = tempEmptyDir;
	previewServer = await preview({
		configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
		root: WEB_ROOT,
		logLevel: "silent",
		preview: {
			host: "127.0.0.1",
			port: 0,
			strictPort: false,
		},
	});
	const previewAddr = previewServer.httpServer.address();
	const previewUrl = `http://127.0.0.1:${previewAddr.port}`;

	browser = await chromium.launch({
		executablePath: CHROME_PATH,
		headless: true,
	});
	const context = await browser.newContext();
	const page = await context.newPage();

	const consoleErrors = [];
	const pageErrors = [];
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});
	page.on("pageerror", (err) => {
		pageErrors.push(err.message);
	});

	// 1. Blank/Empty-DB Today baseline
	activeDaemon = await spawnDaemon(tempEmptyDir);
	const emptyHealth = await fetch(`http://127.0.0.1:${activeDaemon.portInfo.port}/health`, {
		headers: { Authorization: `Bearer ${activeDaemon.portInfo.authToken}` },
	}).then((r) => r.json());
	const systemTz = emptyHealth.timeZone;

	// 1 warmup load + ITERATIONS measured loads
	await measureTodayLoad(page, previewUrl);
	const emptyBaselineSamples = [];
	for (let i = 0; i < ITERATIONS; i += 1) {
		emptyBaselineSamples.push(await measureTodayLoad(page, previewUrl));
	}

	await stopDaemon(activeDaemon.child, activeDaemon.portInfo);
	activeDaemon = null;

	// 2. Seed 1,000 tasks into temp1kDir SQLite DB, then start daemon on temp1kDir
	const seededDbPath = path.join(temp1kDir, "gtd.db");
	seed1kTasks(seededDbPath, systemTz);
	process.env.GTD_DATA_DIR = temp1kDir;
	activeDaemon = await spawnDaemon(temp1kDir);

	// Warmup load on 1,000-task DB
	await measureTodayLoad(page, previewUrl);

	// Verify real 1k DOM & counts rendered
	const wipText = await page.locator('[data-testid="wip-warning-banner"]').textContent();
	assert.ok(wipText && wipText.includes("120 / 5"), `Expected 120 / 5 WIP on 1k dataset, got: ${wipText}`);
	const renderedTodayCards = await page.locator('[data-testid^="today-item-"]').count();
	assert.ok(renderedTodayCards > 0, "Expected rendered Today cards > 0");

	const today1kSamples = [];
	const review1kSamples = [];

	for (let i = 0; i < ITERATIONS; i += 1) {
		const todayMs = await measureTodayLoad(page, previewUrl);
		today1kSamples.push(todayMs);

		const reviewMs = await measureTabSwitch(page, "4", "review");
		review1kSamples.push(reviewMs);
	}

	// Verify real Review MECE sections rendered on 1k dataset
	await page.waitForSelector('[data-testid="review-exceptions-section"]');
	await page.waitForSelector('[data-testid="review-active-pool-section"]');
	await page.waitForSelector('[data-testid="review-waiting-pool-section"]');
	await page.waitForSelector('[data-testid="review-inactive-pool-section"]');
	const conflictCardsCount = await page.locator('[data-testid^="conflict-item-"]').count();
	assert.equal(conflictCardsCount, 10, "Expected 10 unresolved conflict rows rendered in Review");
	const activePoolTaskCardsCount = await page.locator('[data-testid^="active-pool-task-"]').count();
	assert.ok(activePoolTaskCardsCount > 0 && activePoolTaskCardsCount <= 5, `Expected 1-5 paged active pool task rows in Review, got: ${activePoolTaskCardsCount}`);
	const activePoolProjectCardsCount = await page.locator('[data-testid^="active-pool-project-"]').count();
	assert.ok(activePoolProjectCardsCount > 0 && activePoolProjectCardsCount <= 5, `Expected 1-5 paged active pool project rows in Review, got: ${activePoolProjectCardsCount}`);
	const waitingPoolTaskCardsCount = await page.locator('[data-testid^="waiting-pool-task-"]').count();
	assert.ok(waitingPoolTaskCardsCount > 0 && waitingPoolTaskCardsCount <= 5, `Expected 1-5 paged waiting pool task rows in Review, got: ${waitingPoolTaskCardsCount}`);
	const inactiveToggleText = await page.locator('[data-testid="review-inactive-toggle"]').textContent();
	assert.ok(inactiveToggleText && inactiveToggleText.includes("205"), `Expected 205 inactive items in collapsed toggle, got: ${inactiveToggleText}`);
	assert.equal(await page.locator('[data-testid^="inactive-pool-task-"]').count(), 0, "Inactive pool must be collapsed by default");

	assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(" | ")}`);
	assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(" | ")}`);

	const emptyStats = summarizeMs(emptyBaselineSamples);
	const todayStats = summarizeMs(today1kSamples);
	const reviewStats = summarizeMs(review1kSamples);

	const passed =
		consoleErrors.length === 0 &&
		pageErrors.length === 0 &&
		todayStats.p50Ms <= THRESHOLD_MS &&
		todayStats.p95Ms <= THRESHOLD_MS &&
		reviewStats.p50Ms <= THRESHOLD_MS &&
		reviewStats.p95Ms <= THRESHOLD_MS;

	const report = {
		status: passed ? "PASS" : "FAIL",
		previewUrl,
		dataset: {
			tasks: 1000,
			projects: 40,
			areas: 4,
			dependencies: 100,
			conflicts: 10,
			renderedTodayCards,
			renderedReviewConflictCards: conflictCardsCount,
			renderedReviewActivePoolTaskCards: activePoolTaskCardsCount,
			renderedReviewActivePoolProjectCards: activePoolProjectCardsCount,
			renderedReviewWaitingPoolTaskCards: waitingPoolTaskCardsCount,
		},
		thresholdMs: THRESHOLD_MS,
		emptyTodayBaseline: emptyStats,
		today1kRender: todayStats,
		review1kSwitchRender: reviewStats,
		errors: {
			consoleErrors: consoleErrors.length,
			pageErrors: pageErrors.length,
		},
	};

	console.log(JSON.stringify(report, null, 2));
	if (!passed) {
		process.exitCode = 1;
	}
} finally {
	if (browser !== null) {
		await browser.close();
	}
	if (previewServer !== null) {
		await new Promise((resolve) => previewServer.httpServer.close(() => resolve()));
	}
	if (activeDaemon !== null) {
		await stopDaemon(activeDaemon.child, activeDaemon.portInfo);
	}
	fs.rmSync(tempEmptyDir, { recursive: true, force: true });
	fs.rmSync(temp1kDir, { recursive: true, force: true });
}
