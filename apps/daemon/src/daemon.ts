import crypto from "node:crypto";
import type http from "node:http";
import { GtdAppService, createClockProvider } from "@gtd/app";
import type { ClockContext } from "@gtd/domain";
import { openDatabase } from "@gtd/storage";
import type { DatabaseSync } from "node:sqlite";
import { OsDesktopAlertChannel, type AlertChannel } from "./alert-channel.js";
import { AlertEngine } from "./alert-engine.js";
import {
	MIN_ALERT_TICK_INTERVAL_MS,
	resolveDaemonConfig,
	type DaemonConfig,
	type ResolveDaemonConfigOptions,
} from "./config.js";
import { DaemonError } from "./errors.js";
import {
	createDaemonHttpServer,
	listenDaemonHttpServer,
	type DaemonHealthSnapshot,
} from "./http.js";
import {
	acquireDaemonLock,
	cleanupStaleDaemonLock,
	probeDaemonLiveness,
	releaseDaemonLock,
	writePortDiscovery,
	type DaemonPortInfo,
} from "./lock.js";

export interface StartDaemonOptions extends ResolveDaemonConfigOptions {
	readonly now?: (() => Date) | undefined;
	readonly clockProvider?: (() => ClockContext) | undefined;
	readonly idGenerator?: (() => string) | undefined;
	readonly alertChannel?: AlertChannel | undefined;
	readonly maxBodyBytes?: number | undefined;
	readonly authToken?: string | undefined;
	readonly allowedOrigins?: readonly string[] | undefined;
	readonly runInitialTick?: boolean | undefined;
	readonly onAlertEngineError?: ((error: unknown) => void) | undefined;
	readonly onShutdownRequested?: (() => void) | undefined;
}

export interface GtdDaemonHandle {
	readonly config: DaemonConfig;
	readonly port: number;
	readonly baseUrl: string;
	readonly authToken: string;
	readonly db: DatabaseSync;
	readonly app: GtdAppService;
	readonly alertEngine: AlertEngine;
	readonly server: http.Server;
	readonly startedAt: string;
	stop(): Promise<void>;
}

function resolveAuthToken(explicitToken: string | undefined): string {
	if (explicitToken === undefined) {
		return crypto.randomBytes(32).toString("hex");
	}
	const trimmed = explicitToken.trim();
	if (trimmed.length === 0) {
		throw new DaemonError("INVALID_CONFIG", "Daemon authToken cannot be empty.");
	}
	return trimmed;
}

export async function startDaemon(options?: StartDaemonOptions): Promise<GtdDaemonHandle> {
	const initialConfig = resolveDaemonConfig(options);
	const authToken = resolveAuthToken(options?.authToken);
	const startedAt = new Date().toISOString();

	const probe = await probeDaemonLiveness(initialConfig.dataDir);
	if (probe.status === "stale") {
		cleanupStaleDaemonLock(probe);
	}

	acquireDaemonLock(initialConfig.dataDir, {
		pid: process.pid,
		startedAt,
		dbPath: initialConfig.dbPath,
	});

	let db: DatabaseSync | null = null;
	let server: http.Server | null = null;
	let tickTimer: NodeJS.Timeout | null = null;
	let alertEngine: AlertEngine | null = null;

	try {
		db = openDatabase(initialConfig.dbPath);
		const clockProvider =
			options?.clockProvider ??
			createClockProvider({
				timeZone: initialConfig.timeZone,
				now: options?.now,
			});

		const app = new GtdAppService({
			db,
			clockProvider,
			idGenerator: options?.idGenerator,
		});

		const dbSettings = app.getSettings();
		const effectiveTickIntervalMs = initialConfig.hasExplicitAlertTickInterval
			? initialConfig.alertTickIntervalMs
			: dbSettings.alertTickIntervalMs >= MIN_ALERT_TICK_INTERVAL_MS
				? dbSettings.alertTickIntervalMs
				: initialConfig.alertTickIntervalMs;

		const config: DaemonConfig = {
			...initialConfig,
			alertTickIntervalMs: effectiveTickIntervalMs,
		};

		const channel = options?.alertChannel ?? new OsDesktopAlertChannel();
		alertEngine = new AlertEngine({
			db,
			channel,
			clockProvider,
			idGenerator: options?.idGenerator,
			onError: options?.onAlertEngineError,
		});
		alertEngine.recoverOnStartup();

		let currentTickIntervalMs = config.alertTickIntervalMs;
		const engineRef = alertEngine;

		const getHealthSnapshot = (boundPort: number): DaemonHealthSnapshot => ({
			ok: true,
			status: "healthy",
			pid: process.pid,
			host: config.host,
			port: boundPort,
			dbPath: config.dbPath,
			timeZone: config.timeZone,
			alertTickIntervalMs: currentTickIntervalMs,
			startedAt,
			nowUtc: clockProvider().nowUtc,
			alertEngine: engineRef.getStatus(),
		});

		const scheduleTickTimer = (intervalMs: number): void => {
			if (tickTimer !== null) {
				clearInterval(tickTimer);
			}
			tickTimer = setInterval(() => {
				try {
					engineRef.runTick();
				} catch (error) {
					options?.onAlertEngineError?.(error);
				}
			}, intervalMs);
			tickTimer.unref();
		};

		let stopPromise: Promise<void> | null = null;
		const stop = (): Promise<void> => {
			if (stopPromise !== null) {
				return stopPromise;
			}
			stopPromise = (async () => {
				if (tickTimer !== null) {
					clearInterval(tickTimer);
					tickTimer = null;
				}
				if (server !== null) {
					const srv = server;
					await new Promise<void>((resolve) => {
						srv.close(() => {
							resolve();
						});
						srv.closeAllConnections?.();
					});
				}
				if (alertEngine !== null) {
					await alertEngine.stop();
				}
				if (db !== null && db.isOpen) {
					db.close();
				}
				releaseDaemonLock(config.dataDir, process.pid);
			})();
			return stopPromise;
		};

		server = createDaemonHttpServer({
			app,
			alertEngine,
			getHealthSnapshot,
			authToken,
			allowedOrigins: options?.allowedOrigins,
			maxBodyBytes: options?.maxBodyBytes,
			onSettingsUpdated: (nextSettings) => {
				if (
					!config.hasExplicitAlertTickInterval &&
					nextSettings.alertTickIntervalMs >= MIN_ALERT_TICK_INTERVAL_MS &&
					nextSettings.alertTickIntervalMs !== currentTickIntervalMs
				) {
					currentTickIntervalMs = nextSettings.alertTickIntervalMs;
					scheduleTickTimer(currentTickIntervalMs);
				}
			},
			onShutdown: () => {
				if (options?.onShutdownRequested !== undefined) {
					options.onShutdownRequested();
					return;
				}
				void stop();
			},
		});

		const boundPort = await listenDaemonHttpServer(server, config.port, config.host);
		const portInfo: DaemonPortInfo = {
			pid: process.pid,
			host: config.host,
			port: boundPort,
			dbPath: config.dbPath,
			startedAt,
			authToken,
		};
		writePortDiscovery(config.dataDir, portInfo);

		if (options?.runInitialTick !== false) {
			try {
				alertEngine.runTick();
			} catch (error) {
				options?.onAlertEngineError?.(error);
			}
		}
		scheduleTickTimer(currentTickIntervalMs);

		return {
			config,
			port: boundPort,
			baseUrl: `http://${config.host}:${boundPort}`,
			authToken,
			db,
			app,
			alertEngine,
			server,
			startedAt,
			stop,
		};
	} catch (error) {
		if (tickTimer !== null) {
			clearInterval(tickTimer);
		}
		if (server !== null && server.listening) {
			try {
				server.close();
				server.closeAllConnections?.();
			} catch {
				// Ignore cleanup errors.
			}
		}
		if (alertEngine !== null) {
			try {
				await alertEngine.stop();
			} catch {
				// Ignore cleanup errors.
			}
		}
		if (db !== null && db.isOpen) {
			try {
				db.close();
			} catch {
				// Ignore cleanup errors.
			}
		}
		releaseDaemonLock(initialConfig.dataDir, process.pid);
		throw error;
	}
}
