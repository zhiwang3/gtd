import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_MAIN = path.resolve(SCRIPT_DIR, "../dist/main.js");

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, intervalMs = 100, label = "condition") {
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

async function httpJson(baseUrl, authToken, method, route, body) {
	const headers = {
		Authorization: `Bearer ${authToken}`,
	};
	if (body !== undefined) {
		headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`${baseUrl}${route}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const data = await res.json();
	return { status: res.status, data };
}

function spawnDaemonProcess(dataDir) {
	const child = spawn(process.execPath, [DAEMON_MAIN], {
		env: {
			...process.env,
			GTD_DATA_DIR: dataDir,
			GTD_PORT: "0",
			ALERT_TICK_INTERVAL_MS: "1000",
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
	return {
		child,
		getLogs: () => ({ stdout, stderr }),
	};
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

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-daemon-"));
const lockPath = path.join(tempDir, "daemon.lock");
const portPath = path.join(tempDir, "daemon.port");
let activeChild = null;

try {
	assert.equal(fs.existsSync(DAEMON_MAIN), true, `Built daemon missing at ${DAEMON_MAIN}. Run npm run typecheck first.`);

	// 1. Spawn real daemon child #1
	const proc1 = spawnDaemonProcess(tempDir);
	activeChild = proc1.child;

	const portInfo1 = await waitFor(
		() => {
			if (proc1.child.exitCode !== null) {
				const logs = proc1.getLogs();
				throw new Error(`Daemon #1 exited prematurely (${proc1.child.exitCode}): ${logs.stderr}`);
			}
			const lock = readJsonIfExists(lockPath);
			const port = readJsonIfExists(portPath);
			if (lock && port && lock.pid === proc1.child.pid && port.pid === proc1.child.pid) {
				return port;
			}
			return null;
		},
		10_000,
		50,
		"daemon #1 lock and port discovery",
	);

	assert.equal(portInfo1.host, "127.0.0.1");
	assert.ok(portInfo1.port > 0);
	assert.ok(typeof portInfo1.authToken === "string" && portInfo1.authToken.length >= 32);
	const baseUrl1 = `http://${portInfo1.host}:${portInfo1.port}`;
	const token1 = portInfo1.authToken;

	// Verify unauthenticated request is rejected with 401
	const unauthRes = await fetch(`${baseUrl1}/health`);
	assert.equal(unauthRes.status, 401);

	// 2. Verify GET /health
	const health1 = await httpJson(baseUrl1, token1, "GET", "/health");
	assert.equal(health1.status, 200);
	assert.equal(health1.data.ok, true);
	assert.equal(health1.data.pid, proc1.child.pid);
	assert.equal(health1.data.alertTickIntervalMs, 1000);
	const daemonTz = health1.data.timeZone;

	// 3. Set vacationMode = true via PATCH /settings
	const settingsPatch = await httpJson(baseUrl1, token1, "PATCH", "/settings", { vacationMode: true });
	assert.equal(settingsPatch.status, 200);
	assert.equal(settingsPatch.data.settings.vacationMode, true);

	// 4. Create Critical task with Chinese + XML special chars and instant deadline ~4s in the future
	const taskId = "live-crit-tax";
	const taskTitle = '紧急报税 <A&B> "核对" \'确认\'';
	const deadlineUtc = new Date(Date.now() + 4_000).toISOString();

	const created = await httpJson(baseUrl1, token1, "POST", "/tasks", {
		id: taskId,
		title: taskTitle,
		alertLevel: "Critical",
		hardDeadline: {
			kind: "instant",
			utc: deadlineUtc,
			originTz: daemonTz,
		},
	});
	assert.equal(created.status, 201);

	const triaged = await httpJson(baseUrl1, token1, "POST", `/tasks/${taskId}/triage`, {
		targetStatus: "Active",
	});
	assert.equal(triaged.status, 200);

	// 5. Poll GET /alerts until OsDesktopAlertChannel completes step 0 delivery
	const tPollStart = Date.now();
	const firstDelivery = await waitFor(
		async () => {
			const res = await httpJson(baseUrl1, token1, "GET", "/alerts");
			if (res.status !== 200) {
				return null;
			}
			const found = res.data.deliveries.find(
				(d) => d.taskId === taskId && d.escalationStep === 0 && d.deliveryStatus === "sent",
			);
			return found ?? null;
		},
		15_000,
		250,
		"OsDesktopAlertChannel deliveryStatus === 'sent'",
	);
	const deliveryElapsedMs = Date.now() - tPollStart;
	assert.equal(firstDelivery.lastError, null);
	assert.equal(firstDelivery.attemptCount, 1);

	// 6. Kill child #1 and verify stale lock remains on disk before child #2 recovers it
	const exitPromise1 = new Promise((resolve) => proc1.child.once("close", resolve));
	proc1.child.kill();
	await exitPromise1;
	activeChild = null;
	assert.equal(fs.existsSync(lockPath), true, "Hard kill should leave stale daemon.lock for recovery test");

	// 7. Restart real daemon child #2 against same GTD_DATA_DIR + DB
	const proc2 = spawnDaemonProcess(tempDir);
	activeChild = proc2.child;

	const portInfo2 = await waitFor(
		() => {
			if (proc2.child.exitCode !== null) {
				const logs = proc2.getLogs();
				throw new Error(`Daemon #2 exited prematurely (${proc2.child.exitCode}): ${logs.stderr}`);
			}
			const lock = readJsonIfExists(lockPath);
			const port = readJsonIfExists(portPath);
			if (lock && port && lock.pid === proc2.child.pid && port.pid === proc2.child.pid) {
				return port;
			}
			return null;
		},
		10_000,
		50,
		"daemon #2 stale-lock recovery and port discovery",
	);
	const baseUrl2 = `http://${portInfo2.host}:${portInfo2.port}`;
	const token2 = portInfo2.authToken;
	assert.ok(typeof token2 === "string" && token2.length >= 32);
	assert.notEqual(token2, token1);

	const health2 = await httpJson(baseUrl2, token2, "GET", "/health");
	assert.equal(health2.status, 200);
	assert.equal(health2.data.pid, proc2.child.pid);

	// Wait >= 2.6 seconds (> 2 ticks) and assert step 0 was NOT re-sent
	await sleep(2_600);
	const alertsAfterRestart = await httpJson(baseUrl2, token2, "GET", "/alerts");
	assert.equal(alertsAfterRestart.status, 200);
	const taskDeliveriesRestart = alertsAfterRestart.data.deliveries.filter((d) => d.taskId === taskId);
	assert.equal(taskDeliveriesRestart.length, 1);
	assert.equal(taskDeliveriesRestart[0].escalationStep, 0);
	assert.equal(taskDeliveriesRestart[0].attemptCount, 1);

	// 8. Call POST /alerts/ack, wait >= 2.6 seconds, assert ackedAt !== null and no new deliveries
	const ackRes = await httpJson(baseUrl2, token2, "POST", "/alerts/ack", { taskId });
	assert.equal(ackRes.status, 200);
	assert.equal(ackRes.data.ackedStates.length, 1);
	assert.ok(ackRes.data.ackedStates[0].ackedAt !== null);

	await sleep(2_600);
	const alertsAfterAck = await httpJson(baseUrl2, token2, "GET", "/alerts");
	assert.equal(alertsAfterAck.status, 200);
	const ackedState = alertsAfterAck.data.states.find((s) => s.taskId === taskId);
	assert.ok(ackedState && ackedState.ackedAt !== null);
	assert.equal(
		alertsAfterAck.data.deliveries.filter((d) => d.taskId === taskId).length,
		1,
	);

	// 9. Stop daemon #2 gracefully and verify daemon.lock and daemon.port are removed
	const exitPromise2 = new Promise((resolve) =>
		proc2.child.once("close", (code, signal) => resolve({ code, signal })),
	);
	const shutdownRes = await httpJson(baseUrl2, token2, "POST", "/shutdown", {});
	assert.equal(shutdownRes.status, 200);
	const exit2 = await exitPromise2;
	activeChild = null;
	assert.equal(exit2.code, 0);

	assert.equal(fs.existsSync(lockPath), false, "daemon.lock must be removed after graceful shutdown");
	assert.equal(fs.existsSync(portPath), false, "daemon.port must be removed after graceful shutdown");

	console.log(
		JSON.stringify(
			{
				status: "PASS",
				daemon1Pid: proc1.child.pid,
				daemon1Port: portInfo1.port,
				daemon2Pid: proc2.child.pid,
				daemon2Port: portInfo2.port,
				timeZone: daemonTz,
				vacationMode: true,
				taskTitle,
				deliveryElapsedMs,
				delivery: firstDelivery,
				ackedAt: ackedState.ackedAt,
				lockCleaned: !fs.existsSync(lockPath),
				portCleaned: !fs.existsSync(portPath),
				note: "OsDesktopAlertChannel WinRT toast exited with code 0; Windows Focus Assist may suppress visual toast banners depending on OS notification settings.",
			},
			null,
			2,
		),
	);
} finally {
	if (activeChild !== null && activeChild.exitCode === null) {
		activeChild.kill();
		await new Promise((resolve) => activeChild.once("close", resolve));
	}
	fs.rmSync(tempDir, { recursive: true, force: true });
}
