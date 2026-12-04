export type StorageErrorCode =
	| "SQLITE_BUSY"
	| "INVALID_JSONL"
	| "INVALID_JSONL_HEADER"
	| "INVALID_JSONL_RECORD"
	| "IMPORT_TARGET_NOT_EMPTY"
	| "IMPORT_BACKUP_FAILED"
	| "IMPORT_FOREIGN_KEY_VIOLATION"
	| "DATABASE_CORRUPT"
	| "SCHEMA_VERSION_MISMATCH"
	| "INVALID_DATABASE_STATE";

export class StorageError extends Error {
	readonly code: StorageErrorCode;
	readonly details?: Readonly<Record<string, unknown>> | undefined;

	constructor(
		code: StorageErrorCode,
		message: string,
		details?: Readonly<Record<string, unknown>> | undefined,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "StorageError";
		this.code = code;
		if (details !== undefined) {
			this.details = details;
		}
	}
}

export function isSqliteBusyError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) {
		return false;
	}
	const record = error as { readonly code?: unknown; readonly errcode?: unknown };
	if (record.code !== "ERR_SQLITE_ERROR") {
		return false;
	}
	if (typeof record.errcode === "number") {
		const primaryCode = record.errcode & 0xff;
		return primaryCode === 5 || primaryCode === 6;
	}
	return false;
}
