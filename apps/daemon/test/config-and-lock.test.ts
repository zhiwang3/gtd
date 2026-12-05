import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StorageError } from "@gtd/storage";
import { afterEach, describe, expect, it } from "vitest";
import {
	DAEMON_HOST,
	DEFAULT_ALERT_TICK_INTERVAL_MS,
	DEFAULT_DAEMON_PORT,
	DaemonError,
	acquireDaemonLock,
	getDaemonLockPath,
	getDaemonPortPath,
	readDaemonDiscovery,
	releaseDaemonLock,
	resolveDaemonConfig,
	writePortDiscovery,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gtd-daemon-lock-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("@gtd/daemon config, lock, and port discovery", () => {
	it("resolves config with strict 127.0.0.1 loopback host, ALERT_TICK_INTERVAL_MS precedence, and eager TZ validation", () => {
		const dir = makeTempDir();

		const cfg = resolveDaemonConfig({
			dataDir: dir,
			env: {
				GTD_TZ: "America/New_York",
				GTD_PORT: "48100",
			},
			settingsAlertTickIntervalMs: 20_000,
		});
		expect(cfg.host).toBe(DAEMON_HOST);
		expect(cfg.port).toBe(48100);
		expect(cfg.dbPath).toBe(path.join(path.resolve(dir), "gtd.db"));
		expect(cfg.alertTickIntervalMs).toBe(20_000);
		expect(cfg.hasExplicitAlertTickInterval).toBe(false);
		expect(cfg.timeZone).toBe("America/New_York");

		// ALERT_TICK_INTERVAL_MS beats explicit option and settings
		const envOverride = resolveDaemonConfig({
			dataDir: dir,
			alertTickIntervalMs: 5000,
			settingsAlertTickIntervalMs: 20_000,
			env: {
				GTD_TZ: "UTC",
				ALERT_TICK_INTERVAL_MS: "1000",
			},
		});
		expect(envOverride.alertTickIntervalMs).toBe(1000);
		expect(envOverride.hasExplicitAlertTickInterval).toBe(true);
		expect(envOverride.port).toBe(DEFAULT_DAEMON_PORT);

		// Defaults when settings not passed
		const defaults = resolveDaemonConfig({
			dataDir: dir,
			env: { GTD_TZ: "UTC" },
		});
		expect(defaults.alertTickIntervalMs).toBe(DEFAULT_ALERT_TICK_INTERVAL_MS);

		// Reject non-loopback / alias hosts
		for (const badHost of ["0.0.0.0", "localhost", "::1", "192.168.1.20"]) {
			expect(() =>
				resolveDaemonConfig({ dataDir: dir, host: badHost, env: { GTD_TZ: "UTC" } }),
			).toThrowError(DaemonError);
			expect(() =>
				resolveDaemonConfig({ dataDir: dir, env: { GTD_TZ: "UTC", GTD_HOST: badHost } }),
			).toThrowError(DaemonError);
		}

		// Reject invalid tick intervals (< 50 or non-integer)
		expect(() =>
			resolveDaemonConfig({ dataDir: dir, env: { GTD_TZ: "UTC", ALERT_TICK_INTERVAL_MS: "49" } }),
		).toThrowError(DaemonError);
		expect(() =>
			resolveDaemonConfig({ dataDir: dir, alertTickIntervalMs: 10.5, env: { GTD_TZ: "UTC" } }),
		).toThrowError(DaemonError);

		// Reject invalid GTD_TZ eagerly (never silently fall back to UTC)
		expect(() =>
			resolveDaemonConfig({ dataDir: dir, env: { GTD_TZ: "Invalid/TimeZone" } }),
		).toThrowError(StorageError);
	});

	it("acquires exclusive daemon.lock, blocks on live PID, recovers stale dead PID, and cleans up atomically", async () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "gtd.db");

		// 1. Live child process holds the lock -> second acquirer must fail with DAEMON_ALREADY_RUNNING
		const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			stdio: "ignore",
		});
		try {
			const livePid = sleeper.pid!;
			acquireDaemonLock(dir, {
				pid: livePid,
				startedAt: "2026-03-10T10:00:00.000Z",
				dbPath,
			});

			writePortDiscovery(dir, {
				pid: livePid,
				host: "127.0.0.1",
				port: 47831,
				dbPath,
				startedAt: "2026-03-10T10:00:00.000Z",
				authToken: "test-token-live",
			});

			const runningState = readDaemonDiscovery(dir);
			expect(runningState.status).toBe("running");
			expect(runningState.lockAlive).toBe(true);
			expect(runningState.portInfo?.port).toBe(47831);
			expect(runningState.portInfo?.authToken).toBe("test-token-live");

			try {
				acquireDaemonLock(dir, {
					pid: process.pid,
					startedAt: "2026-03-10T10:01:00.000Z",
					dbPath,
				});
				throw new Error("Expected DAEMON_ALREADY_RUNNING");
			} catch (error) {
				expect(error).toBeInstanceOf(DaemonError);
				expect((error as DaemonError).code).toBe("DAEMON_ALREADY_RUNNING");
			}

			// Releasing with a different PID must NOT remove live lock or port file
			releaseDaemonLock(dir, process.pid);
			expect(fs.existsSync(getDaemonLockPath(dir))).toBe(true);
			expect(fs.existsSync(getDaemonPortPath(dir))).toBe(true);
		} finally {
			sleeper.kill();
			await new Promise<void>((resolve) => sleeper.once("close", () => resolve()));
		}

		// 2. Dead PID lock is recognized as stale and recovered atomically
		const deadRun = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
		const deadPid = deadRun.pid;
		fs.rmSync(getDaemonLockPath(dir), { force: true });
		fs.rmSync(getDaemonPortPath(dir), { force: true });

		acquireDaemonLock(dir, {
			pid: deadPid,
			startedAt: "2026-03-10T09:00:00.000Z",
			dbPath,
		});
		writePortDiscovery(dir, {
			pid: deadPid,
			host: "127.0.0.1",
			port: 47831,
			dbPath,
			startedAt: "2026-03-10T09:00:00.000Z",
			authToken: "test-token-stale",
		});
		expect(readDaemonDiscovery(dir).status).toBe("stale");

		// New process recovers stale lock & stale port file
		const acquired = acquireDaemonLock(dir, {
			pid: process.pid,
			startedAt: "2026-03-10T10:05:00.000Z",
			dbPath,
		});
		expect(acquired.pid).toBe(process.pid);
		expect(readDaemonDiscovery(dir).status).toBe("starting");

		writePortDiscovery(dir, {
			pid: process.pid,
			host: "127.0.0.1",
			port: 49999,
			dbPath,
			startedAt: "2026-03-10T10:05:00.000Z",
			authToken: "test-token-new",
		});
		expect(readDaemonDiscovery(dir).status).toBe("running");

		// Zero .tmp leftovers
		expect(fs.readdirSync(dir).filter((f) => f.includes(".tmp"))).toEqual([]);

		// Cleanup by owner removes both files
		releaseDaemonLock(dir, process.pid);
		expect(fs.existsSync(getDaemonLockPath(dir))).toBe(false);
		expect(fs.existsSync(getDaemonPortPath(dir))).toBe(false);
		expect(readDaemonDiscovery(dir).status).toBe("stopped");
	});
});
