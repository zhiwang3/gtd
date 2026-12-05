import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DaemonError } from "./errors.js";

export const DAEMON_LOCK_FILENAME = "daemon.lock";
export const DAEMON_PORT_FILENAME = "daemon.port";

export interface DaemonLockInfo {
	readonly pid: number;
	readonly startedAt: string;
	readonly dbPath: string;
}

export interface DaemonPortInfo {
	readonly pid: number;
	readonly host: "127.0.0.1";
	readonly port: number;
	readonly dbPath: string;
	readonly startedAt: string;
	readonly authToken: string;
}

export interface AcquireDaemonLockMeta {
	readonly pid?: number | undefined;
	readonly startedAt: string;
	readonly dbPath: string;
}

export interface DaemonDiscoveryState {
	readonly status: "stopped" | "running" | "starting" | "stale";
	readonly lockPath: string;
	readonly portPath: string;
	readonly lock: DaemonLockInfo | null;
	readonly lockAlive: boolean;
	readonly portInfo: DaemonPortInfo | null;
}

export function getDaemonLockPath(dataDir: string): string {
	return path.join(dataDir, DAEMON_LOCK_FILENAME);
}

export function getDaemonPortPath(dataDir: string): string {
	return path.join(dataDir, DAEMON_PORT_FILENAME);
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ESRCH") {
			return false;
		}
		if (code === "EPERM") {
			return true;
		}
		return true;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLockInfo(raw: string): DaemonLockInfo | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed)) {
		return null;
	}
	const pid = parsed["pid"];
	const startedAt = parsed["startedAt"];
	const dbPath = parsed["dbPath"];
	if (
		typeof pid !== "number" ||
		!Number.isInteger(pid) ||
		pid <= 0 ||
		typeof startedAt !== "string" ||
		typeof dbPath !== "string"
	) {
		return null;
	}
	return { pid, startedAt, dbPath };
}

function parsePortInfo(raw: string): DaemonPortInfo | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed)) {
		return null;
	}
	const pid = parsed["pid"];
	const host = parsed["host"];
	const port = parsed["port"];
	const dbPath = parsed["dbPath"];
	const startedAt = parsed["startedAt"];
	const authToken = parsed["authToken"];
	if (
		typeof pid !== "number" ||
		!Number.isInteger(pid) ||
		pid <= 0 ||
		host !== "127.0.0.1" ||
		typeof port !== "number" ||
		!Number.isInteger(port) ||
		port <= 0 ||
		port > 65535 ||
		typeof dbPath !== "string" ||
		typeof startedAt !== "string" ||
		typeof authToken !== "string" ||
		authToken.trim().length === 0
	) {
		return null;
	}
	return { pid, host: "127.0.0.1", port, dbPath, startedAt, authToken };
}

function writeExclusiveFile(filePath: string, content: string): void {
	const fd = fs.openSync(filePath, "wx", 0o600);
	let closed = false;
	try {
		fs.writeFileSync(fd, content, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		closed = true;
	} catch (error) {
		if (!closed) {
			try {
				fs.closeSync(fd);
			} catch {
				// Ignore close error during cleanup.
			}
		}
		try {
			fs.unlinkSync(filePath);
		} catch {
			// Ignore unlink error during cleanup.
		}
		throw error;
	}
}

function unlinkIfExists(filePath: string): void {
	try {
		fs.unlinkSync(filePath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}
}

export function acquireDaemonLock(dataDir: string, meta: AcquireDaemonLockMeta): DaemonLockInfo {
	fs.mkdirSync(dataDir, { recursive: true });
	const lockPath = getDaemonLockPath(dataDir);
	const portPath = getDaemonPortPath(dataDir);
	const pid = meta.pid ?? process.pid;
	if (!Number.isInteger(pid) || pid <= 0) {
		throw new DaemonError("INVALID_CONFIG", `Invalid daemon PID: ${String(pid)}.`);
	}
	const lockInfo: DaemonLockInfo = {
		pid,
		startedAt: meta.startedAt,
		dbPath: meta.dbPath,
	};
	const payload = `${JSON.stringify(lockInfo, null, 2)}\n`;

	try {
		writeExclusiveFile(lockPath, payload);
		return lockInfo;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
			throw error;
		}
	}

	let existingRaw: string;
	try {
		existingRaw = fs.readFileSync(lockPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			// Lock vanished between EEXIST and read; retry once.
			try {
				writeExclusiveFile(lockPath, payload);
				return lockInfo;
			} catch (retryErr) {
				if ((retryErr as NodeJS.ErrnoException).code === "EEXIST") {
					throw new DaemonError("DAEMON_ALREADY_RUNNING", `Daemon lock ${lockPath} is already held.`);
				}
				throw retryErr;
			}
		}
		throw error;
	}

	const existing = parseLockInfo(existingRaw);
	if (existing === null) {
		throw new DaemonError(
			"DAEMON_LOCK_CORRUPT",
			`Existing daemon lock at ${lockPath} is unreadable or corrupt.`,
			{ lockPath },
		);
	}

	if (isProcessAlive(existing.pid)) {
		throw new DaemonError(
			"DAEMON_ALREADY_RUNNING",
			`GTD daemon is already running (pid ${existing.pid}, startedAt ${existing.startedAt}).`,
			{ pid: existing.pid, startedAt: existing.startedAt, dbPath: existing.dbPath, lockPath },
		);
	}

	// Stale lock from dead process: clean up stale lock and stale port file, then retry "wx" once.
	unlinkIfExists(lockPath);
	const existingPort = readFileSafe(portPath);
	if (existingPort !== null) {
		const parsedPort = parsePortInfo(existingPort);
		if (parsedPort === null || !isProcessAlive(parsedPort.pid)) {
			unlinkIfExists(portPath);
		}
	}

	try {
		writeExclusiveFile(lockPath, payload);
		return lockInfo;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			throw new DaemonError(
				"DAEMON_ALREADY_RUNNING",
				`GTD daemon lock ${lockPath} was acquired concurrently by another process.`,
				{ lockPath },
			);
		}
		throw error;
	}
}

export function writePortDiscovery(dataDir: string, info: DaemonPortInfo): string {
	fs.mkdirSync(dataDir, { recursive: true });
	const portPath = getDaemonPortPath(dataDir);
	const tmpPath = path.join(dataDir, `${DAEMON_PORT_FILENAME}.${info.pid}.${crypto.randomUUID()}.tmp`);
	const payload = `${JSON.stringify(info, null, 2)}\n`;

	try {
		writeExclusiveFile(tmpPath, payload);
		fs.renameSync(tmpPath, portPath);
		return portPath;
	} finally {
		unlinkIfExists(tmpPath);
	}
}

function readFileSafe(filePath: string): string | null {
	try {
		return fs.readFileSync(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return null;
		}
		throw error;
	}
}

export function releaseDaemonLock(dataDir: string, pid: number = process.pid): void {
	const lockPath = getDaemonLockPath(dataDir);
	const portPath = getDaemonPortPath(dataDir);

	const portRaw = readFileSafe(portPath);
	if (portRaw !== null) {
		const parsedPort = parsePortInfo(portRaw);
		if (parsedPort !== null && parsedPort.pid === pid) {
			unlinkIfExists(portPath);
		}
	}

	const lockRaw = readFileSafe(lockPath);
	if (lockRaw !== null) {
		const parsedLock = parseLockInfo(lockRaw);
		if (parsedLock !== null && parsedLock.pid === pid) {
			unlinkIfExists(lockPath);
		}
	}
}

export function readDaemonDiscovery(dataDir: string): DaemonDiscoveryState {
	const lockPath = getDaemonLockPath(dataDir);
	const portPath = getDaemonPortPath(dataDir);

	const lockRaw = readFileSafe(lockPath);
	const portRaw = readFileSafe(portPath);
	const lock = lockRaw !== null ? parseLockInfo(lockRaw) : null;
	const portInfo = portRaw !== null ? parsePortInfo(portRaw) : null;

	if (lockRaw === null || lock === null) {
		return {
			status: lockRaw === null ? "stopped" : "stale",
			lockPath,
			portPath,
			lock,
			lockAlive: false,
			portInfo,
		};
	}

	const lockAlive = isProcessAlive(lock.pid);
	if (!lockAlive) {
		return {
			status: "stale",
			lockPath,
			portPath,
			lock,
			lockAlive: false,
			portInfo,
		};
	}

	if (portInfo !== null && portInfo.pid === lock.pid) {
		return {
			status: "running",
			lockPath,
			portPath,
			lock,
			lockAlive: true,
			portInfo,
		};
	}

	return {
		status: "starting",
		lockPath,
		portPath,
		lock,
		lockAlive: true,
		portInfo,
	};
}
