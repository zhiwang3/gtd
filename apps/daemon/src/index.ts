export {
	DEFAULT_TOAST_TIMEOUT_MS,
	DEFAULT_WINDOWS_POWERSHELL_AUMID,
	OsDesktopAlertChannel,
	buildPowerShellToastScript,
	buildToastXml,
	encodePowerShellCommand,
	escapeToastXml,
	type AlertChannel,
	type AlertChannelResult,
	type OsDesktopAlertChannelOptions,
} from "./alert-channel.js";

export {
	AlertEngine,
	DEFAULT_DELIVERY_CONCURRENCY,
	DEFAULT_MAX_DELIVERY_ATTEMPTS,
	DEFAULT_RETRY_BACKOFF_MS,
	type AckAlertInput,
	type AckAlertOutcome,
	type AlertEngineOptions,
	type AlertEngineStatus,
	type AlertTickResult,
	type AlertsOverview,
	type SnoozeAlertInput,
	type SnoozeAlertOutcome,
} from "./alert-engine.js";

export {
	DAEMON_HOST,
	DEFAULT_ALERT_TICK_INTERVAL_MS,
	DEFAULT_DAEMON_PORT,
	MIN_ALERT_TICK_INTERVAL_MS,
	resolveAlertTickIntervalMs,
	resolveDaemonConfig,
	type DaemonConfig,
	type ResolveDaemonConfigOptions,
} from "./config.js";

export { startDaemon, type GtdDaemonHandle, type StartDaemonOptions } from "./daemon.js";

export { DaemonError, type DaemonErrorCode } from "./errors.js";

export {
	DEFAULT_MAX_BODY_BYTES,
	createDaemonHttpServer,
	domainErrorToHttpStatus,
	listenDaemonHttpServer,
	type DaemonHealthSnapshot,
	type DaemonHttpServerOptions,
} from "./http.js";

export {
	DAEMON_LOCK_FILENAME,
	DAEMON_PORT_FILENAME,
	acquireDaemonLock,
	getDaemonLockPath,
	getDaemonPortPath,
	isProcessAlive,
	readDaemonDiscovery,
	releaseDaemonLock,
	writePortDiscovery,
	type AcquireDaemonLockMeta,
	type DaemonDiscoveryState,
	type DaemonLockInfo,
	type DaemonPortInfo,
} from "./lock.js";

export { HttpBoundaryError } from "./validation.js";
