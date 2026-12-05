export type CliErrorCode =
	| "INVALID_ARGS"
	| "UNKNOWN_COMMAND"
	| "MISSING_ARGUMENT"
	| "DAEMON_UNREACHABLE"
	| "DAEMON_ACTIVE"
	| "UNAUTHORIZED"
	| "HTTP_ERROR"
	| "DOMAIN_ERROR"
	| "STORAGE_ERROR"
	| "CONFLICT";

export interface CliErrorOptions {
	readonly category: CliErrorCode;
	readonly code?: string | undefined;
	readonly message: string;
	readonly exitCode?: number | undefined;
	readonly field?: string | undefined;
	readonly details?: Readonly<Record<string, unknown>> | undefined;
	readonly hint?: string | undefined;
	readonly cause?: unknown;
}

export class CliError extends Error {
	readonly category: CliErrorCode;
	readonly code: string;
	readonly exitCode: number;
	readonly field?: string | undefined;
	readonly details?: Readonly<Record<string, unknown>> | undefined;
	readonly hint?: string | undefined;

	constructor(options: CliErrorOptions) {
		super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "CliError";
		this.category = options.category;
		this.code = options.code ?? options.category;
		this.exitCode = options.exitCode ?? 1;
		if (options.field !== undefined) {
			this.field = options.field;
		}
		if (options.details !== undefined) {
			this.details = options.details;
		}
		if (options.hint !== undefined) {
			this.hint = options.hint;
		}
	}
}

export function toCliError(error: unknown): CliError {
	if (error instanceof CliError) {
		return error;
	}
	if (typeof error === "object" && error !== null) {
		const rec = error as Record<string, unknown>;
		const code = typeof rec["code"] === "string" ? rec["code"] : undefined;
		const message =
			typeof rec["message"] === "string" && rec["message"].length > 0
				? rec["message"]
				: error instanceof Error
					? error.message
					: String(error);
		const field = typeof rec["field"] === "string" ? rec["field"] : undefined;
		const details =
			typeof rec["details"] === "object" && rec["details"] !== null && !Array.isArray(rec["details"])
				? (rec["details"] as Readonly<Record<string, unknown>>)
				: undefined;
		const name = typeof rec["name"] === "string" ? rec["name"] : "";
		const category: CliErrorCode =
			name === "StorageError" ? "STORAGE_ERROR" : code !== undefined ? "DOMAIN_ERROR" : "HTTP_ERROR";
		return new CliError({
			category,
			code: code ?? category,
			message,
			field,
			details,
			cause: error,
		});
	}
	return new CliError({
		category: "HTTP_ERROR",
		code: "UNKNOWN_ERROR",
		message: String(error),
		cause: error,
	});
}

export function formatCliError(error: unknown, json: boolean): { readonly text: string; readonly exitCode: number } {
	const cliErr = toCliError(error);
	if (json) {
		const payload: Record<string, unknown> = {
			error: {
				code: cliErr.code,
				category: cliErr.category,
				message: cliErr.message,
				...(cliErr.field !== undefined ? { field: cliErr.field } : {}),
				...(cliErr.details !== undefined ? { details: cliErr.details } : {}),
				...(cliErr.hint !== undefined ? { hint: cliErr.hint } : {}),
			},
		};
		return { text: `${JSON.stringify(payload, null, 2)}\n`, exitCode: cliErr.exitCode };
	}

	const lines: string[] = [`Error [${cliErr.code}]: ${cliErr.message}`];
	if (cliErr.field !== undefined) {
		lines.push(`  Field: ${cliErr.field}`);
	}
	if (cliErr.hint !== undefined) {
		lines.push(`  Hint: ${cliErr.hint}`);
	}
	return { text: `${lines.join("\n")}\n`, exitCode: cliErr.exitCode };
}
