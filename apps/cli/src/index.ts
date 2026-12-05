export {
	parseCliArgs,
	type CliCommand,
	type DeadlineArg,
	type GlobalCliOptions,
	type ParsedCliInvocation,
	type TriageTargetStatus,
} from "./args.js";

export { runCli, type CliIo } from "./cli.js";

export {
	DaemonHttpClient,
	OfflineSqliteClient,
	createCliClient,
	type CliAreaResult,
	type CliCaptureResult,
	type CliClientOptions,
	type CliDependencyResult,
	type CliProjectResult,
	type CliRecurrenceResult,
	type CliResolveConflictResult,
	type CliStatusResult,
	type CliTaskMutationResult,
	type GtdCliClient,
} from "./client.js";

export {
	DAEMON_LOCK_FILENAME,
	DAEMON_PORT_FILENAME,
	DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
	DEFAULT_STARTING_GRACE_MS,
	isProcessAlive,
	isSameFilePath,
	isStartingLockFresh,
	isValidIanaTimeZone,
	probeDaemonLiveness,
	readDaemonDiscovery,
	resolveCliConfigPaths,
	resolveConfiguredTimeZoneFast,
	validateIanaTimeZone,
	type CliConfigPaths,
	type ProbeDaemonLivenessOptions,
	type ResolveCliPathsOptions,
} from "./discovery.js";

export { formatPriorityLabel } from "./format.js";

export { CliError, formatCliError, toCliError, type CliErrorCode, type CliErrorOptions } from "./errors.js";
