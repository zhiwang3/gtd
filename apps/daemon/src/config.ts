import os from "node:os";
import path from "node:path";
import { resolveConfiguredTimeZone } from "@gtd/app";
import { DEFAULT_USER_SETTINGS, type IanaTimeZone } from "@gtd/domain";
import { DaemonError } from "./errors.js";

export const DAEMON_HOST = "127.0.0.1" as const;
export const DEFAULT_DAEMON_PORT = 47831;
export const DEFAULT_ALERT_TICK_INTERVAL_MS = DEFAULT_USER_SETTINGS.alertTickIntervalMs;
export const MIN_ALERT_TICK_INTERVAL_MS = 50;

export interface ResolveDaemonConfigOptions {
	readonly dataDir?: string | undefined;
	readonly dbPath?: string | undefined;
	readonly host?: string | undefined;
	readonly port?: number | undefined;
	readonly defaultPort?: number | undefined;
	readonly alertTickIntervalMs?: number | undefined;
	readonly settingsAlertTickIntervalMs?: number | undefined;
	readonly timeZone?: string | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface DaemonConfig {
	readonly dataDir: string;
	readonly dbPath: string;
	readonly host: "127.0.0.1";
	readonly port: number;
	readonly alertTickIntervalMs: number;
	readonly hasExplicitAlertTickInterval: boolean;
	readonly timeZone: IanaTimeZone;
}

function nonBlank(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function parseStrictNonNegativeInt(raw: string, label: string): number {
	if (!/^\d+$/.test(raw)) {
		throw new DaemonError("INVALID_CONFIG", `${label} must be a valid integer, received "${raw}".`);
	}
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed)) {
		throw new DaemonError("INVALID_CONFIG", `${label} is out of safe integer range: "${raw}".`);
	}
	return parsed;
}

export function resolveAlertTickIntervalMs(value: unknown, sourceName: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_ALERT_TICK_INTERVAL_MS) {
		throw new DaemonError(
			"INVALID_CONFIG",
			`${sourceName} must be an integer >= ${MIN_ALERT_TICK_INTERVAL_MS} ms, received ${String(value)}.`,
		);
	}
	return value;
}

function validateLoopbackHost(rawHost: string | undefined, sourceName: string): void {
	const candidate = nonBlank(rawHost);
	if (candidate === undefined) {
		return;
	}
	if (candidate !== DAEMON_HOST) {
		throw new DaemonError(
			"INVALID_CONFIG",
			`${sourceName} is locked strictly to ${DAEMON_HOST}; non-loopback or alias host "${candidate}" is rejected.`,
			{ host: candidate },
		);
	}
}

function resolvePort(options: ResolveDaemonConfigOptions | undefined, env: Readonly<Record<string, string | undefined>>): number {
	let port: number;
	let source: string;

	if (options?.port !== undefined) {
		port = options.port;
		source = "options.port";
	} else {
		const envPort = nonBlank(env["GTD_PORT"]);
		if (envPort !== undefined) {
			port = parseStrictNonNegativeInt(envPort, "GTD_PORT");
			source = "GTD_PORT";
		} else {
			port = options?.defaultPort ?? DEFAULT_DAEMON_PORT;
			source = "defaultPort";
		}
	}

	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new DaemonError(
			"INVALID_CONFIG",
			`${source} must be an integer between 0 and 65535, received ${String(port)}.`,
		);
	}
	return port;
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

export function resolveDaemonConfig(options?: ResolveDaemonConfigOptions): DaemonConfig {
	const env = options?.env ?? process.env;

	validateLoopbackHost(options?.host, "options.host");
	validateLoopbackHost(env["GTD_HOST"], "GTD_HOST");

	const dataDirRaw =
		nonBlank(options?.dataDir) ?? nonBlank(env["GTD_DATA_DIR"]) ?? resolveDefaultDataDir(env);
	const dataDir = path.resolve(dataDirRaw);

	const dbPathRaw = nonBlank(options?.dbPath) ?? nonBlank(env["GTD_DB_PATH"]);
	const dbPath =
		dbPathRaw === undefined
			? path.join(dataDir, "gtd.db")
			: dbPathRaw === ":memory:"
				? ":memory:"
				: path.resolve(dbPathRaw);

	const port = resolvePort(options, env);

	const envTickRaw = nonBlank(env["ALERT_TICK_INTERVAL_MS"]);
	let alertTickIntervalMs: number;
	let hasExplicitAlertTickInterval = false;

	if (envTickRaw !== undefined) {
		const parsed = parseStrictNonNegativeInt(envTickRaw, "ALERT_TICK_INTERVAL_MS");
		alertTickIntervalMs = resolveAlertTickIntervalMs(parsed, "ALERT_TICK_INTERVAL_MS");
		hasExplicitAlertTickInterval = true;
	} else if (options?.alertTickIntervalMs !== undefined) {
		alertTickIntervalMs = resolveAlertTickIntervalMs(
			options.alertTickIntervalMs,
			"options.alertTickIntervalMs",
		);
		hasExplicitAlertTickInterval = true;
	} else if (options?.settingsAlertTickIntervalMs !== undefined) {
		alertTickIntervalMs = resolveAlertTickIntervalMs(
			options.settingsAlertTickIntervalMs,
			"settings.alertTickIntervalMs",
		);
	} else {
		alertTickIntervalMs = DEFAULT_ALERT_TICK_INTERVAL_MS;
	}

	const timeZone = resolveConfiguredTimeZone({
		timeZone: options?.timeZone,
		env,
	});

	return {
		dataDir,
		dbPath,
		host: DAEMON_HOST,
		port,
		alertTickIntervalMs,
		hasExplicitAlertTickInterval,
		timeZone,
	};
}
