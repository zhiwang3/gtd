import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@gtd/storage";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../../..");
const CLI_BIN = path.resolve(SCRIPT_DIR, "../dist/bin.js");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const THRESHOLD_MEDIAN_MS = 250;
const RUNS = 10;

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, intervalMs = 50, label = "condition") {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const val = await predicate();
		if (val) {
			return val;
		}
		await sleep(intervalMs);
	}
	throw new Error(`Timed out waiting for ${label} after ${timeoutMs} ms`);
}

function readJsonIfExists(filePath) {
	if (!fs.existsSync(filePath)) return null;
	const raw = fs.readFileSync(filePath, "utf8").trim();
	return raw ? JSON.parse(raw) : null;
}

function percentile(sorted, p) {
	const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[idx];
}

function summarize(samples) {
	const sorted = samples.slice().sort((a, b) => a - b);
	return {
		runs: samples.length,
		minMs: Number(sorted[0].toFixed(2)),
		medianMs: Number(percentile(sorted, 50).toFixed(2)),
		p95Ms: Number(percentile(sorted, 95).toFixed(2)),
		maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
		samplesMs: samples.map((s) => Number(s.toFixed(2))),
	};
}

function measureColdRun(args, envOverrides = {}) {
	const t0 = performance.now();
	const res = spawnSync(process.execPath, args, {
		cwd: REPO_ROOT,
		env: { ...process.env, GTD_TZ: "UTC", ...envOverrides },
		encoding: "utf8",
	});
	const elapsedMs = performance.now() - t0;
	return { elapsedMs, status: res.status ?? -1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function countPerfProbeTasks(dbPath) {
	const db = openDatabase(dbPath);
	try {
		const row = db
			.prepare("SELECT COUNT(*) AS cnt FROM tasks WHERE title = 'perf probe' AND deleted_at IS NULL")
			.get();
		return Number(row.cnt);
	} finally {
		db.close();
	}
}

assert.equal(fs.existsSync(CLI_BIN), true, `Missing CLI build at ${CLI_BIN}`);
assert.equal(fs.existsSync(DAEMON_MAIN), true, `Missing Daemon build at ${DAEMON_MAIN}`);

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-perf-cli-"));
let daemonProc = null;

try {
	// 1. Measure 10 runs of `node -e ""` cold-start baseline
	const baselineSamples = [];
	let baselineErrors = 0;
	for (let i = 0; i < RUNS; i += 1) {
		const run = measureColdRun(["-e", ""]);
		baselineSamples.push(run.elapsedMs);
		if (run.status !== 0) baselineErrors += 1;
	}
	const baselineStats = summarize(baselineSamples);

	// 2. Measure 10 consecutive cold starts of `gtd add "perf probe"` in daemon-online mode
	const onlineDir = path.join(rootTmp, "online");
	fs.mkdirSync(onlineDir, { recursive: true });
	const lockPath = path.join(onlineDir, "daemon.lock");
	const portPath = path.join(onlineDir, "daemon.port");

	daemonProc = spawn(process.execPath, [DAEMON_MAIN], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			GTD_DATA_DIR: onlineDir,
			GTD_PORT: "0",
			GTD_TZ: "UTC",
			ALERT_TICK_INTERVAL_MS: "60000",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});

	const portInfo = await waitFor(
		() => {
			if (daemonProc.exitCode !== null) {
				throw new Error(`Daemon exited early (${daemonProc.exitCode})`);
			}
			const lock = readJsonIfExists(lockPath);
			const port = readJsonIfExists(portPath);
			if (lock && port && lock.pid === daemonProc.pid && port.pid === daemonProc.pid) {
				return port;
			}
			return null;
		},
		10_000,
		50,
		"perf daemon startup",
	);

	const onlineSamples = [];
	let onlineErrors = 0;
	for (let i = 0; i < RUNS; i += 1) {
		const run = measureColdRun([CLI_BIN, "--data-dir", onlineDir, "add", "perf probe"]);
		onlineSamples.push(run.elapsedMs);
		if (run.status !== 0 || !run.stdout.includes("Added ")) {
			onlineErrors += 1;
		}
	}
	const onlineStats = summarize(onlineSamples);

	const exitPromise = new Promise((resolve) => daemonProc.once("close", (code) => resolve(code)));
	const shutdownRes = await fetch(`http://${portInfo.host}:${portInfo.port}/shutdown`, {
		method: "POST",
		headers: { Authorization: `Bearer ${portInfo.authToken}`, "Content-Type": "application/json" },
		body: "{}",
	});
	assert.equal(shutdownRes.status, 200);
	assert.equal(await exitPromise, 0);
	daemonProc = null;

	const onlinePersistedCount = countPerfProbeTasks(portInfo.dbPath);

	// 3. Measure 10 consecutive cold starts of `gtd add "perf probe"` in daemon-offline mode (pre-initialized DB)
	const offlineDir = path.join(rootTmp, "offline");
	fs.mkdirSync(offlineDir, { recursive: true });
	const offlineDbPath = path.join(offlineDir, "gtd.db");
	openDatabase(offlineDbPath).close();

	const offlineSamples = [];
	let offlineErrors = 0;
	for (let i = 0; i < RUNS; i += 1) {
		const run = measureColdRun([CLI_BIN, "--data-dir", offlineDir, "add", "perf probe"]);
		offlineSamples.push(run.elapsedMs);
		if (run.status !== 0 || !run.stdout.includes("Added ")) {
			offlineErrors += 1;
		}
	}
	const offlineStats = summarize(offlineSamples);
	const offlinePersistedCount = countPerfProbeTasks(offlineDbPath);

	const passed =
		baselineErrors === 0 &&
		onlineErrors === 0 &&
		offlineErrors === 0 &&
		onlinePersistedCount === RUNS &&
		offlinePersistedCount === RUNS &&
		onlineStats.medianMs <= THRESHOLD_MEDIAN_MS &&
		offlineStats.medianMs <= THRESHOLD_MEDIAN_MS;

	const report = {
		status: passed ? "PASS" : "FAIL",
		thresholdMedianMs: THRESHOLD_MEDIAN_MS,
		nodeBaselineEmpty: {
			errors: baselineErrors,
			...baselineStats,
		},
		cliAddOnline: {
			errors: onlineErrors,
			persistedCount: onlinePersistedCount,
			...onlineStats,
		},
		cliAddOffline: {
			errors: offlineErrors,
			persistedCount: offlinePersistedCount,
			...offlineStats,
		},
		limiter:
			"Process spawn + V8 ESM startup (~node -e \"\" baseline) + loopback HTTP POST /tasks (online) or lazy node:sqlite openDatabase + BEGIN IMMEDIATE transaction (offline)",
	};

	console.log(JSON.stringify(report, null, 2));
	if (!passed) {
		process.exitCode = 1;
	}
} finally {
	if (daemonProc !== null && daemonProc.exitCode === null) {
		daemonProc.kill();
		await new Promise((resolve) => daemonProc.once("close", resolve));
	}
	fs.rmSync(rootTmp, { recursive: true, force: true });
}
