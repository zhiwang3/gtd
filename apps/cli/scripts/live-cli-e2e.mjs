import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDomainInvariants } from "@gtd/domain";
import { loadAlertStates, loadDomainSnapshot, openDatabase } from "@gtd/storage";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../../..");
const CLI_BIN = path.resolve(SCRIPT_DIR, "../dist/bin.js");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, intervalMs = 50, label = "condition") {
	const deadline = Date.now() + timeoutMs;
	let lastErr;
	while (Date.now() < deadline) {
		try {
			const val = await predicate();
			if (val) {
				return val;
			}
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	throw new Error(
		`Timed out waiting for ${label} after ${timeoutMs} ms${lastErr ? `: ${lastErr.message}` : ""}`,
	);
}

function readJsonIfExists(filePath) {
	if (!fs.existsSync(filePath)) {
		return null;
	}
	const raw = fs.readFileSync(filePath, "utf8").trim();
	if (!raw) {
		return null;
	}
	return JSON.parse(raw);
}

function runCliProc(args, envOverrides = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [CLI_BIN, ...args], {
			cwd: REPO_ROOT,
			env: { ...process.env, GTD_TZ: "America/New_York", ...envOverrides },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code, signal) => {
			resolve({ code: code ?? -1, signal, stdout, stderr });
		});
	});
}

async function mustCli(args, envOverrides = {}) {
	const res = await runCliProc(args, envOverrides);
	assert.equal(
		res.code,
		0,
		`CLI command failed (${res.code}): gtd ${args.join(" ")}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
	);
	return res;
}

function spawnDaemon(dataDir) {
	const child = spawn(process.execPath, [DAEMON_MAIN], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			GTD_DATA_DIR: dataDir,
			GTD_PORT: "0",
			GTD_TZ: "America/New_York",
			ALERT_TICK_INTERVAL_MS: "500",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (c) => {
		stdout += c;
	});
	child.stderr.on("data", (c) => {
		stderr += c;
	});
	return { child, getLogs: () => ({ stdout, stderr }) };
}

async function httpJson(portInfo, method, route, body) {
	const headers = { Authorization: `Bearer ${portInfo.authToken}` };
	if (body !== undefined) {
		headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`http://${portInfo.host}:${portInfo.port}${route}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	return { status: res.status, data: await res.json() };
}

function verifyCommonClosedLoopAssertions(dbPath, expectedTaskTitle, expectedOcc2Id, expectedAckTaskId) {
	const db = openDatabase(dbPath);
	try {
		const snapshot = loadDomainSnapshot(db);
		const inv = checkDomainInvariants(snapshot);
		assert.equal(inv.ok, true, `Invariant violations: ${JSON.stringify(inv)}`);

		const resolvedTask = snapshot.tasks.find((t) => t.title === expectedTaskTitle && t.conflictOf === null);
		assert.ok(resolvedTask !== undefined, `Expected task "${expectedTaskTitle}" in snapshot`);
		assert.equal(resolvedTask.lifecycle.status, "Active");
		assert.ok(resolvedTask.committedForDate !== null);

		const occ2 = snapshot.tasks.find((t) => t.id === expectedOcc2Id);
		assert.ok(occ2 !== undefined, `Expected next recurrence occurrence "${expectedOcc2Id}" in snapshot`);
		assert.equal(occ2.occurrenceIndex, 2);

		const ackStates = loadAlertStates(db).filter((s) => s.taskId === expectedAckTaskId);
		assert.ok(ackStates.length >= 1, `Expected alert_states entry for ${expectedAckTaskId}`);
		assert.ok(ackStates.some((s) => s.ackedAt !== null), `Expected ackedAt !== null for ${expectedAckTaskId}`);

		const deletedConflicts = snapshot.tasks.filter((t) => t.conflictOf !== null);
		assert.ok(deletedConflicts.length >= 1);
		assert.ok(deletedConflicts.every((c) => c.deletedAt !== null), "All conflict copies must be resolved");
	} finally {
		db.close();
	}
}

assert.equal(fs.existsSync(CLI_BIN), true, `Missing CLI build at ${CLI_BIN}`);
assert.equal(fs.existsSync(DAEMON_MAIN), true, `Missing Daemon build at ${DAEMON_MAIN}`);

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-cli-e2e-"));
let daemonProc = null;
let proxyServer = null;

try {
	// =========================================================================
	// Mode 1: Daemon-running mode (real apps/daemon/dist/main.js + 401 rotation)
	// =========================================================================
	const onlineDir = path.join(rootTmp, "online");
	fs.mkdirSync(onlineDir, { recursive: true });
	const lockPath = path.join(onlineDir, "daemon.lock");
	const portPath = path.join(onlineDir, "daemon.port");

	const started = spawnDaemon(onlineDir);
	daemonProc = started.child;

	const realPortInfo = await waitFor(
		() => {
			if (started.child.exitCode !== null) {
				const logs = started.getLogs();
				throw new Error(`Daemon exited early (${started.child.exitCode}): ${logs.stderr}`);
			}
			const lock = readJsonIfExists(lockPath);
			const port = readJsonIfExists(portPath);
			if (lock && port && lock.pid === started.child.pid && port.pid === started.child.pid) {
				return port;
			}
			return null;
		},
		10_000,
		50,
		"daemon lock and port discovery",
	);

	// 1a. Verify 401 automatic daemon.port re-read & retry with real child bin.js process
	const realPortRaw = fs.readFileSync(portPath, "utf8");
	let proxyHits = 0;
	proxyServer = http.createServer((req, res) => {
		proxyHits += 1;
		assert.equal(req.headers["authorization"], "Bearer stale-rotated-token");
		// Atomically restore real daemon.port before returning 401
		const tmpPort = `${portPath}.restore.tmp`;
		fs.writeFileSync(tmpPort, realPortRaw, "utf8");
		fs.renameSync(tmpPort, portPath);
		res.writeHead(401, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Rotated token" } }));
	});
	await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
	const proxyPort = proxyServer.address().port;

	fs.writeFileSync(
		portPath,
		JSON.stringify(
			{
				...realPortInfo,
				port: proxyPort,
				authToken: "stale-rotated-token",
			},
			null,
			2,
		),
		"utf8",
	);

	const recoveredAdd = await mustCli(["--data-dir", onlineDir, "--json", "add", "Recovered after 401"]);
	assert.equal(proxyHits, 1, "Expected CLI subprocess to hit stale token once before refreshing daemon.port");
	const recoveredParsed = JSON.parse(recoveredAdd.stdout);
	assert.equal(recoveredParsed.task.title, "Recovered after 401");
	await new Promise((resolve) => proxyServer.close(resolve));
	proxyServer = null;

	// 1b. Online closed loop via real bin.js subprocesses
	const helpRes = await mustCli(["--help"]);
	assert.ok(helpRes.stdout.includes("--priority high|normal|low"));
	assert.equal(helpRes.stdout.includes("--timebox"), false, "--timebox must not appear in CLI help");

	const addOnline = await mustCli(["--data-dir", onlineDir, "--json", "add", "Online E2E Task"]);
	const onlineTaskId = JSON.parse(addOnline.stdout).task.id;

	const inboxOnline = await mustCli(["--data-dir", onlineDir, "--json", "inbox"]);
	assert.ok(JSON.parse(inboxOnline.stdout).tasks.some((t) => t.id === onlineTaskId));

	await mustCli([
		"--data-dir",
		onlineDir,
		"project",
		"create",
		"Online Project",
		"--id",
		"proj-online",
		"--target",
		"2026-12-20",
		"--deadline",
		"2026-12-25",
	]);

	await mustCli([
		"--data-dir",
		onlineDir,
		"triage",
		onlineTaskId,
		"--project",
		"proj-online",
		"--status",
		"Active",
		"--tag",
		"@online",
		"--priority",
		"high",
	]);

	const todayOnline = await mustCli(["--data-dir", onlineDir, "--json", "today", "--commit", onlineTaskId]);
	assert.ok(JSON.parse(todayOnline.stdout).items.some((i) => i.task.id === onlineTaskId));

	const todayOnlineText = await mustCli(["--data-dir", onlineDir, "today"]);
	assert.ok(todayOnlineText.stdout.includes(" | High | "), "CLI text output must print High instead of P1");

	await mustCli([
		"--data-dir",
		onlineDir,
		"recur",
		"create",
		"Online Recurring",
		"--rule-id",
		"rule-online",
		"--first-task-id",
		"occ-on-1",
		"--mode",
		"StrictCalendar",
		"--anchor-field",
		"scheduled",
		"--anchor-date",
		"2026-12-05",
		"--every",
		"1",
		"--unit",
		"day",
		"--project",
		"proj-online",
	]);

	const doneOnline = await mustCli(["--data-dir", onlineDir, "done", "occ-on-1", "--next-id", "occ-on-2"]);
	assert.ok(doneOnline.stdout.includes("occ-on-2"));
	assert.ok(doneOnline.stdout.includes("2026-12-06"));

	// Create overdue Critical task so real daemon tick triggers & ack clears it
	const pastDeadlineUtc = new Date(Date.now() - 2_000).toISOString();
	await mustCli([
		"--data-dir",
		onlineDir,
		"add",
		"Online Critical Alert",
		"--id",
		"crit-on",
		"--alert",
		"Critical",
		"--deadline",
		pastDeadlineUtc,
	]);
	await mustCli(["--data-dir", onlineDir, "triage", "crit-on", "--status", "Active"]);

	await waitFor(
		async () => {
			const res = await httpJson(realPortInfo, "GET", "/alerts");
			return res.status === 200 && res.data.states.some((s) => s.taskId === "crit-on");
		},
		12_000,
		150,
		"daemon alert state creation for crit-on",
	);

	const ackOnline = await mustCli(["--data-dir", onlineDir, "--json", "ack", "crit-on"]);
	const ackOnlineJson = JSON.parse(ackOnline.stdout);
	assert.ok(ackOnlineJson.ackedStates.length >= 1);
	assert.ok(ackOnlineJson.ackedStates[0].ackedAt !== null);

	// Stale version conflict -> conflicts -> conflicts resolve
	await mustCli(["--data-dir", onlineDir, "triage", onlineTaskId, "--notes", "online v4"]);
	const onlineConflict = await runCliProc([
		"--data-dir",
		onlineDir,
		"--json",
		"triage",
		onlineTaskId,
		"--expected-version",
		"2",
		"--notes",
		"stale online edit",
	]);
	assert.equal(onlineConflict.code, 1);
	const onlineConflictId = JSON.parse(onlineConflict.stdout).conflictId;

	const conflictsListOnline = await mustCli(["--data-dir", onlineDir, "--json", "conflicts"]);
	assert.ok(
		JSON.parse(conflictsListOnline.stdout).conflicts.some((c) => c.conflictTask.id === onlineConflictId),
	);

	await mustCli([
		"--data-dir",
		onlineDir,
		"conflicts",
		"resolve",
		onlineTaskId,
		onlineConflictId,
		"--strategy",
		"merge",
		"--title",
		"Online E2E Resolved",
	]);

	const reviewOnline = await mustCli(["--data-dir", onlineDir, "review"]);
	assert.ok(reviewOnline.stdout.includes("8. Unresolved Conflicts (0):"));
	assert.ok(reviewOnline.stdout.includes("Inbox Count: 1"));

	const onlineExportPath = path.join(rootTmp, "online-export.jsonl");
	await mustCli(["--data-dir", onlineDir, "export", onlineExportPath]);
	assert.equal(fs.existsSync(onlineExportPath), true);

	// import --replace MUST refuse while daemon is alive
	const blockedImport = await runCliProc(["--data-dir", onlineDir, "import", onlineExportPath, "--replace"]);
	assert.notEqual(blockedImport.code, 0);
	assert.ok(blockedImport.stderr.includes("DAEMON_ACTIVE"));

	// Graceful daemon shutdown + DB check
	const daemonExit = new Promise((resolve) => started.child.once("close", (code) => resolve(code)));
	const shutdownRes = await httpJson(realPortInfo, "POST", "/shutdown", {});
	assert.equal(shutdownRes.status, 200);
	assert.equal(await daemonExit, 0);
	daemonProc = null;

	assert.equal(fs.existsSync(lockPath), false);
	assert.equal(fs.existsSync(portPath), false);
	verifyCommonClosedLoopAssertions(
		realPortInfo.dbPath,
		"Online E2E Resolved",
		"occ-on-2",
		"crit-on",
	);

	// =========================================================================
	// Mode 2: Daemon-stopped offline mode
	// =========================================================================
	const offlineDir = path.join(rootTmp, "offline");
	fs.mkdirSync(offlineDir, { recursive: true });
	const offlineDbPath = path.join(offlineDir, "gtd.db");

	const addOffline = await mustCli(["--data-dir", offlineDir, "--json", "add", "Offline E2E Task"]);
	const offlineTaskId = JSON.parse(addOffline.stdout).task.id;

	const inboxOffline = await mustCli(["--data-dir", offlineDir, "--json", "inbox"]);
	assert.ok(JSON.parse(inboxOffline.stdout).tasks.some((t) => t.id === offlineTaskId));

	await mustCli([
		"--data-dir",
		offlineDir,
		"project",
		"create",
		"Offline Project",
		"--id",
		"proj-offline",
		"--target",
		"2026-12-20",
		"--deadline",
		"2026-12-25",
	]);

	await mustCli([
		"--data-dir",
		offlineDir,
		"triage",
		offlineTaskId,
		"--project",
		"proj-offline",
		"--status",
		"Active",
		"--tag",
		"@offline",
		"--priority",
		"high",
	]);

	const todayOffline = await mustCli(["--data-dir", offlineDir, "--json", "today", "--commit", offlineTaskId]);
	assert.ok(JSON.parse(todayOffline.stdout).items.some((i) => i.task.id === offlineTaskId));

	await mustCli([
		"--data-dir",
		offlineDir,
		"recur",
		"create",
		"Offline Recurring",
		"--rule-id",
		"rule-offline",
		"--first-task-id",
		"occ-off-1",
		"--mode",
		"StrictCalendar",
		"--anchor-field",
		"scheduled",
		"--anchor-date",
		"2026-12-05",
		"--every",
		"1",
		"--unit",
		"day",
		"--project",
		"proj-offline",
	]);

	const doneOffline = await mustCli(["--data-dir", offlineDir, "done", "occ-off-1", "--next-id", "occ-off-2"]);
	assert.ok(doneOffline.stdout.includes("occ-off-2"));
	assert.ok(doneOffline.stdout.includes("2026-12-06"));

	const ackOffline = await mustCli([
		"--data-dir",
		offlineDir,
		"--json",
		"ack",
		offlineTaskId,
		"--trigger",
		"HardDeadline",
		"--epoch",
		"0",
		"--anchor",
		"date:2026-12-25",
	]);
	const ackOfflineJson = JSON.parse(ackOffline.stdout);
	assert.equal(ackOfflineJson.ackedStates.length, 1);
	assert.ok(ackOfflineJson.ackedStates[0].ackedAt !== null);

	// Stale version conflict -> conflicts -> conflicts resolve
	await mustCli(["--data-dir", offlineDir, "triage", offlineTaskId, "--notes", "offline v4"]);
	const offlineConflict = await runCliProc([
		"--data-dir",
		offlineDir,
		"--json",
		"triage",
		offlineTaskId,
		"--expected-version",
		"2",
		"--notes",
		"stale offline edit",
	]);
	assert.equal(offlineConflict.code, 1);
	const offlineConflictId = JSON.parse(offlineConflict.stdout).conflictId;

	const conflictsListOffline = await mustCli(["--data-dir", offlineDir, "--json", "conflicts"]);
	assert.ok(
		JSON.parse(conflictsListOffline.stdout).conflicts.some((c) => c.conflictTask.id === offlineConflictId),
	);

	await mustCli([
		"--data-dir",
		offlineDir,
		"conflicts",
		"resolve",
		offlineTaskId,
		offlineConflictId,
		"--strategy",
		"merge",
		"--title",
		"Offline E2E Resolved",
	]);

	const reviewOffline = await mustCli(["--data-dir", offlineDir, "review"]);
	assert.ok(reviewOffline.stdout.includes("8. Unresolved Conflicts (0):"));

	const offlineExportPath = path.join(rootTmp, "offline-export.jsonl");
	await mustCli(["--data-dir", offlineDir, "export", offlineExportPath]);
	assert.equal(fs.existsSync(offlineExportPath), true);

	assert.equal(fs.existsSync(path.join(offlineDir, "daemon.lock")), false);
	verifyCommonClosedLoopAssertions(
		offlineDbPath,
		"Offline E2E Resolved",
		"occ-off-2",
		offlineTaskId,
	);

	console.log(
		JSON.stringify(
			{
				status: "PASS",
				onlineMode: {
					daemonPid: started.child.pid,
					recovered401ProxyHits: proxyHits,
					onlineTaskId,
					onlineConflictId,
					nextOccurrenceId: "occ-on-2",
					ackedTaskId: "crit-on",
					importReplaceBlockedWhileAlive: true,
					lockCleaned: !fs.existsSync(lockPath),
				},
				offlineMode: {
					offlineTaskId,
					offlineConflictId,
					nextOccurrenceId: "occ-off-2",
					ackedTaskId: offlineTaskId,
					lockCreated: fs.existsSync(path.join(offlineDir, "daemon.lock")),
				},
			},
			null,
			2,
		),
	);
} finally {
	if (proxyServer !== null) {
		await new Promise((resolve) => proxyServer.close(resolve));
	}
	if (daemonProc !== null && daemonProc.exitCode === null) {
		daemonProc.kill();
		await new Promise((resolve) => daemonProc.once("close", resolve));
	}
	fs.rmSync(rootTmp, { recursive: true, force: true });
}
