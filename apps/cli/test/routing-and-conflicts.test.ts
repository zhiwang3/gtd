import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
	acquireDaemonLock,
	getDaemonLockPath,
	getDaemonPortPath,
	startDaemon,
	writePortDiscovery,
	type AlertChannel,
	type GtdDaemonHandle,
} from "@gtd/daemon";
import { openDatabase } from "@gtd/storage";
import { afterEach, describe, expect, it } from "vitest";
import { CliError, DaemonHttpClient, isSameFilePath, probeDaemonLiveness, runCli } from "../src/index.js";

const tempDirs: string[] = [];
const daemons: GtdDaemonHandle[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix = "gtd-cli-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

async function execCaptured(
	argv: readonly string[],
	extra?: Parameters<typeof runCli>[1],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
	let stdout = "";
	let stderr = "";
	const exitCode = await runCli(argv, {
		...extra,
		stdout: (s) => {
			stdout += s;
		},
		stderr: (s) => {
			stderr += s;
		},
	});
	return { exitCode, stdout, stderr };
}

async function closeServer(srv: http.Server): Promise<void> {
	await new Promise<void>((resolve) => {
		srv.close(() => resolve());
		srv.closeAllConnections?.();
	});
}

function getUnusedLocalPort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = http.createServer();
		srv.on("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			const port = typeof addr === "object" && addr !== null ? addr.port : 0;
			srv.close(() => resolve(port));
		});
	});
}

class RecordingChannel implements AlertChannel {
	readonly name = "recording-cli-test";
	readonly dispatches: unknown[] = [];
	async send(dispatch: unknown) {
		this.dispatches.push(dispatch);
		return { ok: true, exitCode: 0, stdout: "", stderr: "", errorMessage: null };
	}
}

afterEach(async () => {
	while (daemons.length > 0) {
		await daemons.pop()!.stop();
	}
	while (servers.length > 0) {
		await closeServer(servers.pop()!);
	}
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("CLI daemon.lock routing, 401 token rotation recovery, import safety, and conflicts", () => {
	it("NEVER falls back to SQLite when daemon.lock is alive (running or starting) and HTTP fails or returns 503", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "gtd.db");

		// Case 1: daemon.lock alive ("starting" without daemon.port, fresh startedAt) -> never creates/opens gtd.db
		acquireDaemonLock(dir, {
			pid: process.pid,
			startedAt: new Date().toISOString(),
			dbPath,
		});
		const startingRes = await execCaptured(["--data-dir", dir, "add", "Should not touch sqlite"], {
			portPollIntervalMs: 5,
			portWaitTimeoutMs: 25,
		});
		expect(startingRes.exitCode).toBe(1);
		expect(startingRes.stderr).toContain("DAEMON_STARTING_TIMEOUT");
		expect(fs.existsSync(dbPath)).toBe(false);

		// Case 2: daemon.lock alive ("running") passes /health then closes port -> retries ECONNREFUSED and fails, never creates gtd.db
		let deadAfterHealthSrv: http.Server;
		deadAfterHealthSrv = http.createServer((req, res) => {
			if (req.method === "GET" && req.url === "/health") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, pid: process.pid }));
				deadAfterHealthSrv.close();
				deadAfterHealthSrv.closeAllConnections?.();
				return;
			}
			res.writeHead(500);
			res.end();
		});
		servers.push(deadAfterHealthSrv);
		await new Promise<void>((resolve) => deadAfterHealthSrv.listen(0, "127.0.0.1", () => resolve()));
		const closingPort = (deadAfterHealthSrv.address() as { port: number }).port;

		writePortDiscovery(dir, {
			pid: process.pid,
			host: "127.0.0.1",
			port: closingPort,
			dbPath,
			startedAt: new Date().toISOString(),
			authToken: "token-unreachable-0123456789abcdef",
		});
		const deadPortRes = await execCaptured(["--data-dir", dir, "add", "Still no sqlite"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 1000,
		});
		expect(deadPortRes.exitCode).toBe(1);
		expect(deadPortRes.stderr).toContain("DAEMON_UNREACHABLE");
		expect(fs.existsSync(dbPath)).toBe(false);

		// Case 3: daemon.lock alive ("running") with server returning 503 on POST -> retries boundedly, never touches gtd.db
		let attempts = 0;
		const busyServer = http.createServer((req, res) => {
			if (req.method === "GET" && req.url === "/health") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, pid: process.pid }));
				return;
			}
			attempts += 1;
			res.writeHead(503, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: { code: "SQLITE_BUSY", message: "Database busy" } }));
		});
		servers.push(busyServer);
		await new Promise<void>((resolve) => busyServer.listen(0, "127.0.0.1", () => resolve()));
		const busyPort = (busyServer.address() as { port: number }).port;

		writePortDiscovery(dir, {
			pid: process.pid,
			host: "127.0.0.1",
			port: busyPort,
			dbPath,
			startedAt: new Date().toISOString(),
			authToken: "token-busy-0123456789abcdef",
		});

		const busyRes = await execCaptured(["--data-dir", dir, "add", "Busy daemon"], {
			retryDelaysMs: [1, 1],
		});
		expect(busyRes.exitCode).toBe(1);
		expect(attempts).toBe(3);
		expect(busyRes.stderr).toContain("SQLITE_BUSY");
		expect(fs.existsSync(dbPath)).toBe(false);
	});

	it("automatically re-reads daemon.port and retries ONCE on 401 UNAUTHORIZED when authToken rotates", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "gtd.db");
		const oldToken = "old-token-0123456789abcdef01234567";
		const rotatedToken = "new-rotated-token-0123456789abcdef";

		acquireDaemonLock(dir, {
			pid: process.pid,
			startedAt: new Date().toISOString(),
			dbPath,
		});

		const seenAuthHeaders: string[] = [];
		let port = 0;
		const srv = http.createServer((req, res) => {
			const auth = req.headers["authorization"] ?? "";
			seenAuthHeaders.push(auth);
			if (auth === `Bearer ${oldToken}`) {
				// Simulate token rotation written to daemon.port before/as 401 returns
				writePortDiscovery(dir, {
					pid: process.pid,
					host: "127.0.0.1",
					port,
					dbPath,
					startedAt: new Date().toISOString(),
					authToken: rotatedToken,
				});
				res.writeHead(401, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Rotated token" } }));
				return;
			}
			if (auth === `Bearer ${rotatedToken}`) {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						ok: true,
						status: "healthy",
						pid: process.pid,
						host: "127.0.0.1",
						port,
						dbPath,
						timeZone: "UTC",
						alertTickIntervalMs: 15000,
						startedAt: new Date().toISOString(),
						nowUtc: "2026-04-01T10:00:01.000Z",
						alertEngine: {
							channelName: "test",
							pendingQueueSize: 0,
							activeDeliveries: 0,
							tickInFlight: false,
						},
					}),
				);
				return;
			}
			res.writeHead(401);
			res.end();
		});
		servers.push(srv);
		await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
		port = (srv.address() as { port: number }).port;

		const oldPortInfo = {
			pid: process.pid,
			host: "127.0.0.1" as const,
			port,
			dbPath,
			startedAt: new Date().toISOString(),
			authToken: oldToken,
		};
		writePortDiscovery(dir, oldPortInfo);

		// Test DaemonHttpClient direct 1-time 401 refresh + retry on GET /health
		const directClient = new DaemonHttpClient(
			{ dataDir: dir, dbPath, hasExplicitDataDir: true, hasExplicitDbPath: false },
			{
				status: "running",
				lockPath: getDaemonLockPath(dir),
				portPath: getDaemonPortPath(dir),
				lock: { pid: process.pid, startedAt: oldPortInfo.startedAt, dbPath },
				lockAlive: true,
				portInfo: oldPortInfo,
			},
			{ initialPortInfo: oldPortInfo },
		);
		const directStatus = await directClient.getStatus();
		expect(directStatus.health?.status).toBe("healthy");
		expect(seenAuthHeaders).toEqual([`Bearer ${oldToken}`, `Bearer ${rotatedToken}`]);

		// Also verify full runCli recovers cleanly across probe + command when token rotates
		writePortDiscovery(dir, oldPortInfo);
		const countBeforeCli = seenAuthHeaders.length;
		const okRes = await execCaptured(["--data-dir", dir, "--json", "status"]);
		expect(okRes.exitCode).toBe(0);
		expect(seenAuthHeaders.slice(countBeforeCli, countBeforeCli + 2)).toEqual([
			`Bearer ${oldToken}`,
			`Bearer ${rotatedToken}`,
		]);
		const parsed = JSON.parse(okRes.stdout) as { mode: string; health: { status: string } };
		expect(parsed.mode).toBe("online");
		expect(parsed.health.status).toBe("healthy");

		// If token remains rejected on retry, DaemonHttpClient retries only ONCE (total +2 calls) and throws UNAUTHORIZED
		const wrongPortInfo = {
			...oldPortInfo,
			authToken: "still-wrong-token-1234567890",
		};
		writePortDiscovery(dir, wrongPortInfo);
		const rejectingClient = new DaemonHttpClient(
			{ dataDir: dir, dbPath, hasExplicitDataDir: true, hasExplicitDbPath: false },
			{
				status: "running",
				lockPath: getDaemonLockPath(dir),
				portPath: getDaemonPortPath(dir),
				lock: { pid: process.pid, startedAt: oldPortInfo.startedAt, dbPath },
				lockAlive: true,
				portInfo: wrongPortInfo,
			},
			{ initialPortInfo: wrongPortInfo },
		);
		const countBefore = seenAuthHeaders.length;
		await expect(rejectingClient.getStatus()).rejects.toMatchObject({
			category: "UNAUTHORIZED",
			code: "UNAUTHORIZED",
		});
		expect(seenAuthHeaders.length - countBefore).toBe(2);
	});

	it("blocks import --replace with non-zero exit when daemon is alive without touching the DB", async () => {
		const dir = makeTempDir();
		const exportPath = path.join(dir, "backup.jsonl");
		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			timeZone: "UTC",
			alertChannel: new RecordingChannel(),
			runInitialTick: false,
		});
		daemons.push(daemon);

		const added = await execCaptured(["--data-dir", dir, "--json", "add", "Keep me intact"]);
		expect(added.exitCode).toBe(0);

		const exp = await execCaptured(["--data-dir", dir, "export", exportPath]);
		expect(exp.exitCode).toBe(0);

		// Add another task AFTER export so DB differs from exportPath
		const second = await execCaptured(["--data-dir", dir, "--json", "add", "After export"]);
		expect(second.exitCode).toBe(0);

		// Attempt import --replace while daemon is alive -> MUST refuse immediately without replacing DB
		const impRefused = await execCaptured(["--data-dir", dir, "import", exportPath, "--replace"]);
		expect(impRefused.exitCode).toBe(1);
		expect(impRefused.stderr).toContain("DAEMON_ACTIVE");
		expect(impRefused.stderr).toContain("import --replace");

		// Verify DB still has both tasks untouched
		const inboxAfter = await execCaptured(["--data-dir", dir, "--json", "inbox"]);
		expect(inboxAfter.exitCode).toBe(0);
		const inboxData = JSON.parse(inboxAfter.stdout) as { count: number; tasks: { title: string }[] };
		expect(inboxData.count).toBe(2);
		expect(inboxData.tasks.map((t) => t.title)).toEqual(["Keep me intact", "After export"]);
	});

	it("supports offline conflicts listing/resolution, today WIP/advance/overdue output, review 8 lists, recurring done, and silent offline ack", async () => {
		const dir = makeTempDir();
		const fixedNow = () => new Date("2026-04-10T12:00:00Z");

		// Create project and area offline
		const areaRes = await execCaptured(
			["--data-dir", dir, "--tz", "UTC", "--json", "area", "create", "Ops", "--id", "area-ops"],
			{ now: fixedNow },
		);
		expect(areaRes.exitCode).toBe(0);

		const projRes = await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"--json",
				"project",
				"create",
				"Migration",
				"--id",
				"proj-mig",
				"--area",
				"area-ops",
				"--deadline",
				"2026-04-20",
			],
			{ now: fixedNow },
		);
		expect(projRes.exitCode).toBe(0);

		// Add 6 tasks and commit all 6 to exceed todayWipCap (5), plus 1 advance commitment and 1 overdue
		const taskIds: string[] = [];
		for (let i = 1; i <= 6; i += 1) {
			const r = await execCaptured(
				[
					"--data-dir",
					dir,
					"--tz",
					"UTC",
					"--json",
					"add",
					`Task ${i}`,
					"--id",
					`t-${i}`,
					"--tag",
					"@work",
					"--alert",
					i === 1 ? "Critical" : "Nudge",
					...(i === 1 ? ["--deadline", "2026-04-10"] : []),
				],
				{ now: fixedNow },
			);
			expect(r.exitCode).toBe(0);
			taskIds.push(`t-${i}`);
			const tri = await execCaptured(
				[
					"--data-dir",
					dir,
					"--tz",
					"UTC",
					"triage",
					`t-${i}`,
					"--status",
					"Active",
					"--project",
					"proj-mig",
					"--commit",
					i === 6 ? "2026-04-11" : "2026-04-10",
				],
				{ now: fixedNow },
			);
			expect(tri.exitCode).toBe(0);
		}

		// Overdue commitment
		await execCaptured(["--data-dir", dir, "--tz", "UTC", "add", "Overdue", "--id", "t-old"], {
			now: fixedNow,
		});
		await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"triage",
				"t-old",
				"--status",
				"Active",
				"--commit",
				"2026-04-08",
			],
			{ now: fixedNow },
		);

		const todayText = await execCaptured(["--data-dir", dir, "--tz", "UTC", "today"], { now: fixedNow });
		expect(todayText.exitCode).toBe(0);
		expect(todayText.stdout).toContain("WIP: 6/5");
		expect(todayText.stdout).toContain("WIP cap exceeded");
		expect(todayText.stdout).toContain("ADVANCE 2026-04-11");
		expect(todayText.stdout).toContain("Overdue commitments: 1");

		// Recurring create + done prints next occurrence ID and date
		const recRes = await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"--json",
				"recur",
				"create",
				"Standup",
				"--rule-id",
				"r-standup",
				"--first-task-id",
				"occ-1",
				"--mode",
				"StrictCalendar",
				"--anchor-field",
				"scheduled",
				"--anchor-date",
				"2026-04-10",
				"--every",
				"1",
				"--unit",
				"day",
			],
			{ now: fixedNow },
		);
		expect(recRes.exitCode).toBe(0);

		const doneText = await execCaptured(
			["--data-dir", dir, "--tz", "UTC", "done", "occ-1", "--next-id", "occ-2"],
			{ now: fixedNow },
		);
		expect(doneText.exitCode).toBe(0);
		expect(doneText.stdout).toContain("Next occurrence: occ-2 (#2) scheduled=2026-04-11");

		// Stale version conflict -> conflicts list -> conflicts resolve --strategy merge
		// t-1 is at v2 (from triage). Bump to v3, then attempt stale expectedVersion 2.
		const v3 = await execCaptured(["--data-dir", dir, "--tz", "UTC", "triage", "t-1", "--notes", "v3 edit"], {
			now: fixedNow,
		});
		expect(v3.exitCode).toBe(0);

		const conflictAttempt = await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"--json",
				"triage",
				"t-1",
				"--expected-version",
				"2",
				"--notes",
				"stale offline edit",
			],
			{ now: fixedNow },
		);
		expect(conflictAttempt.exitCode).toBe(1);
		const conflictPayload = JSON.parse(conflictAttempt.stdout) as { status: string; conflictId: string };
		expect(conflictPayload.status).toBe("conflict");

		const listConflicts = await execCaptured(["--data-dir", dir, "--tz", "UTC", "conflicts"], {
			now: fixedNow,
		});
		expect(listConflicts.exitCode).toBe(0);
		expect(listConflicts.stdout).toContain(conflictPayload.conflictId);
		expect(listConflicts.stdout).toContain("Original t-1");

		const resolveRes = await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"conflicts",
				"resolve",
				"t-1",
				conflictPayload.conflictId,
				"--strategy",
				"merge",
				"--title",
				"Task 1 Merged",
			],
			{ now: fixedNow },
		);
		expect(resolveRes.exitCode).toBe(0);
		expect(resolveRes.stdout).toContain("Task 1 Merged");

		// Review prints all 8 sections + inbox count
		const reviewRes = await execCaptured(["--data-dir", dir, "--tz", "UTC", "review"], { now: fixedNow });
		expect(reviewRes.exitCode).toBe(0);
		for (const heading of [
			"1. Stalled Projects",
			"2. Waiting-Only Projects",
			"3. Dependency-Broken Tasks",
			"4. Blocked-by-Someday Tasks",
			"5. Aging In-Progress Tasks",
			"6. Aging Waiting Tasks",
			"7. Due Someday Tasks",
			"8. Unresolved Conflicts",
			"Inbox Count:",
		]) {
			expect(reviewRes.stdout).toContain(heading);
		}

		// Offline ack records acked_at in alert_states cleanly with zero notifications
		const ackRes = await execCaptured(
			[
				"--data-dir",
				dir,
				"--tz",
				"UTC",
				"--json",
				"ack",
				"t-1",
				"--trigger",
				"HardDeadline",
				"--epoch",
				"0",
				"--anchor",
				"date:2026-04-10",
			],
			{ now: fixedNow },
		);
		expect(ackRes.exitCode).toBe(0);
		const ackJson = JSON.parse(ackRes.stdout) as { ackedStates: { ackedAt: string | null }[] };
		expect(ackJson.ackedStates).toHaveLength(1);
		expect(ackJson.ackedStates[0]!.ackedAt).toBe("2026-04-10T12:00:00.000Z");

		// Stale daemon.lock falls back to offline SQLite cleanly
		acquireDaemonLock(dir, {
			pid: 999_999_999,
			startedAt: "2026-04-01T10:00:00.000Z",
			dbPath: path.join(dir, "gtd.db"),
		});
		const staleStatus = await execCaptured(["--data-dir", dir, "--json", "status"]);
		expect(staleStatus.exitCode).toBe(0);
		const parsedStatus = JSON.parse(staleStatus.stdout) as { mode: string; discovery: { status: string } };
		expect(parsedStatus.mode).toBe("offline");
		expect(parsedStatus.discovery.status).toBe("stale");
		expect(fs.existsSync(getDaemonLockPath(dir))).toBe(true);
		expect(fs.existsSync(getDaemonPortPath(dir))).toBe(false);

		// Confirm DB openable & contains merged task
		const db = openDatabase(path.join(dir, "gtd.db"));
		try {
			const row = db.prepare("SELECT title FROM tasks WHERE id = 't-1'").get() as { title: string };
			expect(row.title).toBe("Task 1 Merged");
		} finally {
			db.close();
		}
	});

	it("exercises full online command set via real startDaemon (dependencies, start/wait/skip/drop, lookahead, project transitions, today filters)", async () => {
		const dir = makeTempDir();
		const fixedNow = () => new Date("2026-04-10T12:00:00Z");
		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			timeZone: "UTC",
			now: fixedNow,
			alertChannel: new RecordingChannel(),
			runInitialTick: false,
		});
		daemons.push(daemon);

		expect((await execCaptured(["--data-dir", dir, "area", "create", "Engineering", "--id", "a-eng"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "area", "list"])).stdout).toContain("Engineering");

		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"project",
					"create",
					"API Launch",
					"--id",
					"p-api",
					"--area",
					"a-eng",
					"--target",
					"2026-04-15",
					"--deadline",
					"2026-04-20",
				])
			).exitCode,
		).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "project", "list"])).stdout).toContain("API Launch");

		expect((await execCaptured(["--data-dir", dir, "add", "Upstream", "--id", "u-1"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "add", "Downstream", "--id", "d-1"])).exitCode).toBe(0);
		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"triage",
					"u-1",
					"--project",
					"p-api",
					"--status",
					"Active",
					"--tag",
					"@deep",
				])
			).exitCode,
		).toBe(0);
		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"triage",
					"d-1",
					"--project",
					"p-api",
					"--status",
					"Active",
					"--scheduled",
					"2026-04-12",
				])
			).exitCode,
		).toBe(0);

		expect((await execCaptured(["--data-dir", dir, "dep", "add", "u-1", "d-1"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "start", "u-1"])).exitCode).toBe(0);

		// Downstream is blocked while u-1 is open, so start d-1 fails cleanly
		const blockedStart = await execCaptured(["--data-dir", dir, "start", "d-1"]);
		expect(blockedStart.exitCode).toBe(1);
		expect(blockedStart.stderr).toContain("ILLEGAL_TRANSITION");

		expect((await execCaptured(["--data-dir", dir, "today", "--commit", "u-1", "--area", "a-eng", "--tag", "@deep"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "today", "--uncommit", "u-1"])).exitCode).toBe(0);

		const lookRes = await execCaptured(["--data-dir", dir, "lookahead"]);
		expect(lookRes.exitCode).toBe(0);
		expect(lookRes.stdout).toContain("Project Buffers (1):");
		expect(lookRes.stdout).toContain("p-api");

		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"wait",
					"u-1",
					"--on",
					"Code review",
					"--follow-up",
					"2026-04-11T09:00:00Z",
				])
			).exitCode,
		).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "done", "u-1"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "dep", "rm", "u-1", "d-1"])).exitCode).toBe(0);
		expect(
			(await execCaptured(["--data-dir", dir, "drop", "d-1", "--reason", "cancelled"])).exitCode,
		).toBe(0);

		// Recurring skip prints next occurrence
		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"recur",
					"create",
					"Weekly Sync",
					"--rule-id",
					"r-sync",
					"--first-task-id",
					"s-1",
					"--mode",
					"StrictCalendar",
					"--anchor-field",
					"scheduled",
					"--anchor-date",
					"2026-04-10",
					"--every",
					"1",
					"--unit",
					"week",
					"--project",
					"p-api",
				])
			).exitCode,
		).toBe(0);
		const skipRes = await execCaptured(["--data-dir", dir, "skip", "s-1", "--next-id", "s-2"]);
		expect(skipRes.exitCode).toBe(0);
		expect(skipRes.stdout).toContain("Next occurrence: s-2 (#2) scheduled=2026-04-17");

		expect((await execCaptured(["--data-dir", dir, "project", "hold", "p-api"])).exitCode).toBe(0);
		expect((await execCaptured(["--data-dir", dir, "project", "activate", "p-api"])).exitCode).toBe(0);
		expect(
			(
				await execCaptured([
					"--data-dir",
					dir,
					"project",
					"complete",
					"p-api",
					"--disposition",
					"complete_remaining",
					"--recurrence",
					"end_series",
				])
			).exitCode,
		).toBe(0);
	});

	it("never retries POST/PATCH/DELETE on timeout or ECONNRESET (AMBIGUOUS_MUTATION_OUTCOME), retries POST 503/ECONNREFUSED and GET timeout, and attaches client UUIDs on creates", async () => {
		const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
		const dir = makeTempDir();
		const dbPath = path.join(dir, "gtd.db");
		const startedAt = new Date().toISOString();

		let postTimeoutCalls = 0;
		let postResetCalls = 0;
		let deleteResetCalls = 0;
		let getTimeoutCalls = 0;
		let post503Calls = 0;
		const post503Ids: string[] = [];

		const srv = http.createServer((req, res) => {
			if (req.method === "GET" && req.url === "/health") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, pid: process.pid }));
				return;
			}
			if (req.method === "GET" && req.url === "/windows/today") {
				getTimeoutCalls += 1;
				if (getTimeoutCalls < 3) {
					// Hang long enough to trigger requestTimeoutMs on first two attempts
					return;
				}
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						localDate: "2026-04-10",
						wipCount: 0,
						wipCap: 5,
						wipExceeded: false,
						items: [],
						scheduledDueItems: [],
						overdueTriageItems: [],
					}),
				);
				return;
			}
			if (req.method === "DELETE" && req.url === "/dependencies") {
				deleteResetCalls += 1;
				req.socket.destroy();
				return;
			}
			if (req.method === "POST" && req.url === "/tasks") {
				let raw = "";
				req.setEncoding("utf8");
				req.on("data", (c) => {
					raw += c;
				});
				req.on("end", () => {
					const parsed = JSON.parse(raw) as { id?: string; title?: string };
					if (parsed.title === "hang-timeout") {
						postTimeoutCalls += 1;
						return;
					}
					if (parsed.title === "socket-reset") {
						postResetCalls += 1;
						req.socket.destroy();
						return;
					}
					if (parsed.title === "retry-503") {
						post503Calls += 1;
						if (typeof parsed.id === "string") {
							post503Ids.push(parsed.id);
						}
						if (post503Calls < 3) {
							res.writeHead(503, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ error: { code: "SQLITE_BUSY", message: "Busy" } }));
							return;
						}
						res.writeHead(201, { "Content-Type": "application/json" });
						res.end(
							JSON.stringify({
								task: {
									id: parsed.id,
									title: parsed.title,
									notes: "",
									lifecycle: { status: "Inbox" },
									projectId: null,
									areaId: null,
									tags: [],
									priority: "P2",
									estimatedMinutes: null,
									timeboxCapMinutes: null,
									deferUntil: null,
									scheduled: null,
									committedForDate: null,
									hardDeadline: null,
									warningLeadDays: null,
									alertLevel: "Silent",
									alertEpoch: 0,
									firstStartedAt: null,
									recurrenceRuleId: null,
									occurrenceIndex: null,
									waitingProjectHoldPaused: false,
									version: 1,
									conflictOf: null,
									deletedAt: null,
									createdAt: "2026-04-10T12:00:00Z",
									updatedAt: "2026-04-10T12:00:00Z",
								},
								events: [],
							}),
						);
						return;
					}
				});
				return;
			}
			res.writeHead(404);
			res.end();
		});
		servers.push(srv);
		await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
		const port = (srv.address() as { port: number }).port;

		acquireDaemonLock(dir, { pid: process.pid, startedAt, dbPath });
		const portInfo = {
			pid: process.pid,
			host: "127.0.0.1" as const,
			port,
			dbPath,
			startedAt,
			authToken: "retry-test-token-0123456789abcdef",
		};
		writePortDiscovery(dir, portInfo);

		// 1. POST timeout -> NO retry, reports AMBIGUOUS_MUTATION_OUTCOME + gtd inbox / gtd today hint
		const postTimeoutRes = await execCaptured(["--data-dir", dir, "add", "hang-timeout"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 60,
		});
		expect(postTimeoutRes.exitCode).toBe(1);
		expect(postTimeoutCalls).toBe(1);
		expect(postTimeoutRes.stderr).toContain("AMBIGUOUS_MUTATION_OUTCOME");
		expect(postTimeoutRes.stderr).toContain("gtd inbox");
		expect(postTimeoutRes.stderr).toContain("gtd today");

		// 2. POST socket reset -> NO retry, reports AMBIGUOUS_MUTATION_OUTCOME
		const postResetRes = await execCaptured(["--data-dir", dir, "add", "socket-reset"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 500,
		});
		expect(postResetRes.exitCode).toBe(1);
		expect(postResetCalls).toBe(1);
		expect(postResetRes.stderr).toContain("AMBIGUOUS_MUTATION_OUTCOME");

		// 3. DELETE socket reset -> NO retry, reports AMBIGUOUS_MUTATION_OUTCOME
		const delResetRes = await execCaptured(["--data-dir", dir, "dep", "rm", "u-1", "d-1"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 500,
		});
		expect(delResetRes.exitCode).toBe(1);
		expect(deleteResetCalls).toBe(1);
		expect(delResetRes.stderr).toContain("AMBIGUOUS_MUTATION_OUTCOME");

		// 4. GET timeout -> IS retried and succeeds on attempt 3
		const getTimeoutRes = await execCaptured(["--data-dir", dir, "today"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 60,
		});
		expect(getTimeoutRes.exitCode).toBe(0);
		expect(getTimeoutCalls).toBe(3);

		// 5. POST 503 -> IS retried with the exact same client-generated UUID across retries
		const post503Res = await execCaptured(["--data-dir", dir, "--json", "add", "retry-503"], {
			retryDelaysMs: [1, 1],
			requestTimeoutMs: 500,
		});
		expect(post503Res.exitCode).toBe(0);
		expect(post503Calls).toBe(3);
		expect(post503Ids).toHaveLength(3);
		expect(post503Ids[0]).toMatch(UUID_RE);
		expect(new Set(post503Ids).size).toBe(1);

		// 6. POST ECONNREFUSED IS retried with the exact same client-generated UUID, while explicit ECONNRESET on DaemonHttpClient is NOT retried
		let refusedCalls = 0;
		const refusedIds: string[] = [];
		const refusedClient = new DaemonHttpClient(
			{ dataDir: dir, dbPath, hasExplicitDataDir: true, hasExplicitDbPath: false },
			{
				status: "running",
				lockPath: getDaemonLockPath(dir),
				portPath: getDaemonPortPath(dir),
				lock: { pid: process.pid, startedAt, dbPath },
				lockAlive: true,
				portInfo,
			},
			{
				initialPortInfo: portInfo,
				retryDelaysMs: [1, 1],
				sleepImpl: async () => {},
				fetchImpl: async (_url, init) => {
					refusedCalls += 1;
					const parsed = JSON.parse(String(init?.body)) as { id?: string };
					if (typeof parsed.id === "string") {
						refusedIds.push(parsed.id);
					}
					if (refusedCalls < 3) {
						throw new TypeError("fetch failed", {
							cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
						});
					}
					return new Response(
						JSON.stringify({
							task: {
								id: parsed.id,
								title: "Recovered ECONNREFUSED",
								notes: "",
								lifecycle: { status: "Inbox" },
								projectId: null,
								areaId: null,
								tags: [],
								priority: "P2",
								estimatedMinutes: null,
								timeboxCapMinutes: null,
								deferUntil: null,
								scheduled: null,
								committedForDate: null,
								hardDeadline: null,
								warningLeadDays: null,
								alertLevel: "Silent",
								alertEpoch: 0,
								firstStartedAt: null,
								recurrenceRuleId: null,
								occurrenceIndex: null,
								waitingProjectHoldPaused: false,
								version: 1,
								conflictOf: null,
								deletedAt: null,
								createdAt: "2026-04-10T12:00:00Z",
								updatedAt: "2026-04-10T12:00:00Z",
							},
							events: [],
						}),
						{ status: 201, headers: { "Content-Type": "application/json" } },
					);
				},
			},
		);
		const recoveredRefused = await refusedClient.captureTask({ title: "Recovered ECONNREFUSED" });
		expect(refusedCalls).toBe(3);
		expect(recoveredRefused.task.id).toMatch(UUID_RE);
		expect(new Set(refusedIds).size).toBe(1);

		let resetDirectCalls = 0;
		const resetClient = new DaemonHttpClient(
			{ dataDir: dir, dbPath, hasExplicitDataDir: true, hasExplicitDbPath: false },
			{
				status: "running",
				lockPath: getDaemonLockPath(dir),
				portPath: getDaemonPortPath(dir),
				lock: { pid: process.pid, startedAt, dbPath },
				lockAlive: true,
				portInfo,
			},
			{
				initialPortInfo: portInfo,
				retryDelaysMs: [1, 1],
				sleepImpl: async () => {},
				fetchImpl: async () => {
					resetDirectCalls += 1;
					throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
				},
			},
		);
		await expect(resetClient.triageTask({ taskId: "t-1", notes: "edited" })).rejects.toMatchObject({
			category: "DAEMON_UNREACHABLE",
			code: "AMBIGUOUS_MUTATION_OUTCOME",
		});
		expect(resetDirectCalls).toBe(1);

		// 7. All create endpoints supply client-generated UUIDs when omitted
		const seenBodies: Array<{ route: string; body: Record<string, unknown> }> = [];
		const uuidCheckClient = new DaemonHttpClient(
			{ dataDir: dir, dbPath, hasExplicitDataDir: true, hasExplicitDbPath: false },
			{
				status: "running",
				lockPath: getDaemonLockPath(dir),
				portPath: getDaemonPortPath(dir),
				lock: { pid: process.pid, startedAt, dbPath },
				lockAlive: true,
				portInfo,
			},
			{
				initialPortInfo: portInfo,
				fetchImpl: async (url, init) => {
					const route = new URL(String(url)).pathname;
					const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
					seenBodies.push({ route, body: parsed });
					if (route === "/tasks") {
						return new Response(JSON.stringify({ task: { id: parsed["id"] }, events: [] }), { status: 201 });
					}
					if (route === "/projects") {
						return new Response(JSON.stringify({ project: { id: parsed["id"] }, events: [] }), { status: 201 });
					}
					if (route === "/areas") {
						return new Response(JSON.stringify({ area: { id: parsed["id"] }, events: [] }), { status: 201 });
					}
					return new Response(
						JSON.stringify({
							rule: { id: parsed["ruleId"] },
							firstTask: { id: parsed["firstTaskId"] },
							events: [],
						}),
						{ status: 201 },
					);
				},
			},
		);
		await uuidCheckClient.captureTask({ title: "T" });
		await uuidCheckClient.createProject({ title: "P" });
		await uuidCheckClient.createArea({ name: "A" });
		await uuidCheckClient.createRecurrenceSeries({
			title: "R",
			mode: "StrictCalendar",
			anchorField: "scheduled",
			anchorDate: "2026-04-10",
			every: 1,
			unit: "day",
		});
		expect(seenBodies[0]!.body["id"]).toMatch(UUID_RE);
		expect(seenBodies[1]!.body["id"]).toMatch(UUID_RE);
		expect(seenBodies[2]!.body["id"]).toMatch(UUID_RE);
		expect(seenBodies[3]!.body["ruleId"]).toMatch(UUID_RE);
		expect(seenBodies[3]!.body["firstTaskId"]).toMatch(UUID_RE);
	});

	it("treats mixed-case Windows DB paths as identical and handles PID-reuse stale locks cleanly", async () => {
		const dir = makeTempDir();
		const mixedDbPath = path.join(dir, "GtdMixedCase.db");
		const daemon = await startDaemon({
			dataDir: dir,
			dbPath: mixedDbPath,
			port: 0,
			timeZone: "UTC",
			alertChannel: new RecordingChannel(),
			runInitialTick: false,
		});
		daemons.push(daemon);

		if (process.platform === "win32") {
			const lowerCaseArg = path.join(dir, "gtdmixedcase.DB");
			expect(isSameFilePath(mixedDbPath, lowerCaseArg)).toBe(true);
			const matchedRes = await execCaptured(["--data-dir", dir, "--db", lowerCaseArg, "--json", "status"]);
			expect(matchedRes.exitCode).toBe(0);
			const parsed = JSON.parse(matchedRes.stdout) as { mode: string };
			expect(parsed.mode).toBe("online");
		}

		// Truly distinct DB path still triggers DAEMON_DB_MISMATCH
		const otherDbArg = path.join(dir, "completely-different.db");
		const mismatchRes = await execCaptured(["--data-dir", dir, "--db", otherDbArg, "status"]);
		expect(mismatchRes.exitCode).toBe(1);
		expect(mismatchRes.stderr).toContain("DAEMON_DB_MISMATCH");

		await daemon.stop();
		daemons.pop();

		// PID reuse test: spawn live sleeper process and put its PID in daemon.lock with old startedAt & no daemon.port
		const staleDir = makeTempDir();
		const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			stdio: "ignore",
		});
		try {
			const reusedPid = sleeper.pid!;
			const staleDbPath = path.join(staleDir, "gtd.db");

			// 1. Fresh lock (<15s, no daemon.port) -> CLI waits/routes online and NEVER goes offline
			acquireDaemonLock(staleDir, {
				pid: reusedPid,
				startedAt: new Date().toISOString(),
				dbPath: staleDbPath,
			});
			const freshRes = await execCaptured(["--data-dir", staleDir, "add", "Must wait online"], {
				portPollIntervalMs: 5,
				portWaitTimeoutMs: 25,
			});
			expect(freshRes.exitCode).toBe(1);
			expect(freshRes.stderr).toContain("DAEMON_STARTING_TIMEOUT");
			expect(fs.existsSync(staleDbPath)).toBe(false);

			// 2. Old lock (>15s, no daemon.port) with live unrelated PID -> CLI routes offline cleanly
			fs.rmSync(getDaemonLockPath(staleDir), { force: true });
			acquireDaemonLock(staleDir, {
				pid: reusedPid,
				startedAt: new Date(Date.now() - 30_000).toISOString(),
				dbPath: staleDbPath,
			});
			const probeStale = await probeDaemonLiveness(staleDir);
			expect(probeStale.status).toBe("stale");
			expect(probeStale.lockAlive).toBe(true);

			const offlineStatus = await execCaptured(["--data-dir", staleDir, "--tz", "UTC", "--json", "status"]);
			expect(offlineStatus.exitCode).toBe(0);
			const offlineStatusJson = JSON.parse(offlineStatus.stdout) as {
				mode: string;
				discovery: { status: string; lockAlive: boolean };
			};
			expect(offlineStatusJson.mode).toBe("offline");
			expect(offlineStatusJson.discovery.status).toBe("stale");
			expect(offlineStatusJson.discovery.lockAlive).toBe(true);

			const offlineAdd = await execCaptured(["--data-dir", staleDir, "--tz", "UTC", "--json", "add", "Offline despite PID reuse"]);
			expect(offlineAdd.exitCode).toBe(0);

			// 3. startDaemon clears the stale lock (still held by live unrelated sleeper PID!) and starts cleanly
			const recoveredDaemon = await startDaemon({
				dataDir: staleDir,
				port: 0,
				timeZone: "UTC",
				alertChannel: new RecordingChannel(),
				runInitialTick: false,
			});
			daemons.push(recoveredDaemon);
			const onlineAfter = await execCaptured(["--data-dir", staleDir, "--json", "inbox"]);
			expect(onlineAfter.exitCode).toBe(0);
			const inboxParsed = JSON.parse(onlineAfter.stdout) as { tasks: Array<{ title: string }> };
			expect(inboxParsed.tasks.some((t) => t.title === "Offline despite PID reuse")).toBe(true);

			await recoveredDaemon.stop();
			daemons.pop();

			// 4. Stale daemon.port with live unrelated PID pointing to closed port -> CLI routes offline cleanly
			const closedPort = await getUnusedLocalPort();
			acquireDaemonLock(staleDir, {
				pid: reusedPid,
				startedAt: new Date().toISOString(),
				dbPath: staleDbPath,
			});
			writePortDiscovery(staleDir, {
				pid: reusedPid,
				host: "127.0.0.1",
				port: closedPort,
				dbPath: staleDbPath,
				startedAt: new Date().toISOString(),
				authToken: "dead-port-reused-pid-token",
			});
			const deadPortOffline = await execCaptured(["--data-dir", staleDir, "--tz", "UTC", "--json", "status"]);
			expect(deadPortOffline.exitCode).toBe(0);
			expect((JSON.parse(deadPortOffline.stdout) as { mode: string }).mode).toBe("offline");
		} finally {
			sleeper.kill();
			await new Promise<void>((resolve) => sleeper.once("close", () => resolve()));
		}
	});
});
