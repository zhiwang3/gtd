import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DaemonDiscoveryState, DaemonLockInfo, DaemonPortInfo } from "@gtd/daemon";
import type { IanaTimeZone } from "@gtd/domain";
import { CliError } from "./errors.js";

export const DAEMON_LOCK_FILENAME = "daemon.lock";
export const DAEMON_PORT_FILENAME = "daemon.port";
export const DEFAULT_STARTING_GRACE_MS = 15_000;
export const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 1_000;

export interface ProbeDaemonLivenessOptions {
	readonly startingGraceMs?: number | undefined;
	readonly healthTimeoutMs?: number | undefined;
	readonly nowMs?: number | undefined;
	readonly fetchImpl?: typeof fetch | undefined;
}

export function isSameFilePath(a: string, b: string): boolean {
	const resolvedA = path.resolve(a);
	const resolvedB = path.resolve(b);
	return process.platform === "win32"
		? resolvedA.toLowerCase() === resolvedB.toLowerCase()
		: resolvedA === resolvedB;
}

const IANA_TZ_SHAPE_RE =
	/^(?:UTC|GMT|Etc\/[A-Za-z0-9_+-]+|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,2})$/;
const validatedTimeZones = new Set<string>();

export interface ResolveCliPathsOptions {
	readonly dataDir?: string | undefined;
	readonly dbPath?: string | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface CliConfigPaths {
	readonly dataDir: string;
	readonly dbPath: string;
	readonly hasExplicitDataDir: boolean;
	readonly hasExplicitDbPath: boolean;
}

function nonBlank(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function resolveDefaultDataDir(env: Readonly<Record<string, string | undefined>>): string {
	const xdg = nonBlank(env["XDG_DATA_HOME"]);
	if (process.platform === "win32") {
		const localAppData = nonBlank(env["LOCALAPPDATA"]);
		if (localAppData !== undefined) {
			return path.join(localAppData, "gtd");
		}
	} else if (xdg !== undefined) {
		return path.join(xdg, "gtd");
	}
	return path.join(os.homedir(), ".gtd");
}

export function resolveCliConfigPaths(options?: ResolveCliPathsOptions): CliConfigPaths {
	const env = options?.env ?? process.env;
	const optDataDir = nonBlank(options?.dataDir);
	const envDataDir = nonBlank(env["GTD_DATA_DIR"]);
	const dataDirRaw = optDataDir ?? envDataDir ?? resolveDefaultDataDir(env);
	const dataDir = path.resolve(dataDirRaw);

	const optDbPath = nonBlank(options?.dbPath);
	const envDbPath = nonBlank(env["GTD_DB_PATH"]);
	const dbPathRaw = optDbPath ?? envDbPath;
	const dbPath =
		dbPathRaw === undefined
			? path.join(dataDir, "gtd.db")
			: dbPathRaw === ":memory:"
				? ":memory:"
				: path.resolve(dbPathRaw);

	return {
		dataDir,
		dbPath,
		hasExplicitDataDir: optDataDir !== undefined || envDataDir !== undefined,
		hasExplicitDbPath: dbPathRaw !== undefined,
	};
}

export function isValidIanaTimeZone(value: unknown): value is IanaTimeZone {
	if (typeof value !== "string") {
		return false;
	}
	if (validatedTimeZones.has(value)) {
		return true;
	}
	if (!IANA_TZ_SHAPE_RE.test(value)) {
		return false;
	}
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: value });
		validatedTimeZones.add(value);
		return true;
	} catch {
		return false;
	}
}

export function validateIanaTimeZone(value: string, field = "tz"): IanaTimeZone {
	if (!isValidIanaTimeZone(value)) {
		throw new CliError({
			category: "INVALID_ARGS",
			code: "INVALID_TIMEZONE",
			field,
			message: `Invalid IANA time zone "${value}".`,
			hint: 'Pass a valid IANA time zone such as "UTC" or "America/New_York".',
		});
	}
	return value;
}

export function resolveConfiguredTimeZoneFast(options?: {
	readonly timeZone?: string | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): IanaTimeZone {
	const env = options?.env ?? process.env;
	const candidate =
		nonBlank(options?.timeZone) ??
		nonBlank(env["GTD_TZ"]) ??
		nonBlank(env["TZ"]) ??
		nonBlank(Intl.DateTimeFormat().resolvedOptions().timeZone);

	if (candidate === undefined) {
		throw new CliError({
			category: "INVALID_ARGS",
			code: "INVALID_TIMEZONE",
			field: "tz",
			message:
				'No configured or system IANA time zone is available. Pass --tz or set GTD_TZ (for example, "UTC" or "America/New_York").',
		});
	}

	return validateIanaTimeZone(candidate, "tz");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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

export function readDaemonDiscovery(dataDir: string): DaemonDiscoveryState {
	const lockPath = path.join(dataDir, DAEMON_LOCK_FILENAME);
	const portPath = path.join(dataDir, DAEMON_PORT_FILENAME);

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

export function isStartingLockFresh(
	lock: DaemonLockInfo,
	nowMs: number = Date.now(),
	startingGraceMs: number = DEFAULT_STARTING_GRACE_MS,
): boolean {
	const startedMs = Date.parse(lock.startedAt);
	if (!Number.isFinite(startedMs)) {
		return false;
	}
	const ageMs = nowMs - startedMs;
	return ageMs >= -5_000 && ageMs < startingGraceMs;
}

async function probeHealthEndpoint(
	info: DaemonPortInfo,
	expectedPid: number,
	timeoutMs: number,
	fetchFn: typeof fetch,
): Promise<"ok" | "unauthorized" | "dead"> {
	try {
		const response = await fetchFn(`http://127.0.0.1:${info.port}/health`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${info.authToken}`,
				Host: `127.0.0.1:${info.port}`,
			},
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (response.status === 401) {
			return "unauthorized";
		}
		if (response.status !== 200) {
			return "dead";
		}
		const payload: unknown = await response.json();
		if (isRecord(payload) && payload["ok"] === true && payload["pid"] === expectedPid) {
			return "ok";
		}
		return "dead";
	} catch {
		return "dead";
	}
}

export async function probeDaemonLiveness(
	dataDir: string,
	options?: ProbeDaemonLivenessOptions,
): Promise<DaemonDiscoveryState> {
	const startingGraceMs = options?.startingGraceMs ?? DEFAULT_STARTING_GRACE_MS;
	const healthTimeoutMs = options?.healthTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS;
	const nowMs = options?.nowMs ?? Date.now();
	const fetchFn = options?.fetchImpl ?? fetch;

	const lockPath = path.join(dataDir, DAEMON_LOCK_FILENAME);
	const portPath = path.join(dataDir, DAEMON_PORT_FILENAME);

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

	if (portInfo === null || portInfo.pid !== lock.pid) {
		return {
			status: isStartingLockFresh(lock, nowMs, startingGraceMs) ? "starting" : "stale",
			lockPath,
			portPath,
			lock,
			lockAlive: true,
			portInfo,
		};
	}

	let activePortInfo = portInfo;
	const firstProbe = await probeHealthEndpoint(activePortInfo, lock.pid, healthTimeoutMs, fetchFn);
	if (firstProbe === "ok") {
		return {
			status: "running",
			lockPath,
			portPath,
			lock,
			lockAlive: true,
			portInfo: activePortInfo,
		};
	}

	if (firstProbe === "unauthorized") {
		const refreshedRaw = readFileSafe(portPath);
		const refreshed = refreshedRaw !== null ? parsePortInfo(refreshedRaw) : null;
		if (
			refreshed !== null &&
			refreshed.pid === lock.pid &&
			(refreshed.port !== activePortInfo.port || refreshed.authToken !== activePortInfo.authToken)
		) {
			activePortInfo = refreshed;
			const secondProbe = await probeHealthEndpoint(
				activePortInfo,
				lock.pid,
				healthTimeoutMs,
				fetchFn,
			);
			if (secondProbe === "ok") {
				return {
					status: "running",
					lockPath,
					portPath,
					lock,
					lockAlive: true,
					portInfo: activePortInfo,
				};
			}
		}
	}

	return {
		status: "stale",
		lockPath,
		portPath,
		lock,
		lockAlive: true,
		portInfo: activePortInfo,
	};
}
