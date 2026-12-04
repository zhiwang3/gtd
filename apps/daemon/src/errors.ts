export type DaemonErrorCode =
	| "INVALID_CONFIG"
	| "DAEMON_ALREADY_RUNNING"
	| "DAEMON_LOCK_CORRUPT";

export class DaemonError extends Error {
	readonly code: DaemonErrorCode;
	readonly details?: Readonly<Record<string, unknown>> | undefined;

	constructor(
		code: DaemonErrorCode,
		message: string,
		details?: Readonly<Record<string, unknown>> | undefined,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "DaemonError";
		this.code = code;
		if (details !== undefined) {
			this.details = details;
		}
	}
}
