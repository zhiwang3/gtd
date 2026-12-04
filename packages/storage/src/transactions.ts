import type { DatabaseSync } from "node:sqlite";
import { StorageError, isSqliteBusyError } from "./errors.js";

export interface TransactionOptions {
	readonly maxBusyRetries?: number | undefined;
}

function rollbackQuietly(db: DatabaseSync): void {
	if (!db.isTransaction) {
		return;
	}
	try {
		db.exec("ROLLBACK;");
	} catch {
		// Preserve original error when SQLite already aborted the transaction.
	}
}

export function withImmediateTransaction<T>(
	db: DatabaseSync,
	fn: () => T,
	options?: TransactionOptions,
): T {
	if (db.isTransaction) {
		throw new StorageError(
			"INVALID_DATABASE_STATE",
			"Cannot start BEGIN IMMEDIATE while a transaction is already active.",
		);
	}

	const maxBusyRetries = options?.maxBusyRetries ?? 3;
	let attempt = 0;

	while (true) {
		try {
			db.exec("BEGIN IMMEDIATE;");
			break;
		} catch (error) {
			if (isSqliteBusyError(error) && attempt < maxBusyRetries) {
				attempt += 1;
				continue;
			}
			if (isSqliteBusyError(error)) {
				throw new StorageError(
					"SQLITE_BUSY",
					"Timed out waiting for SQLite write lock (BEGIN IMMEDIATE).",
					{ attempts: attempt + 1 },
					{ cause: error },
				);
			}
			throw error;
		}
	}

	try {
		const result = fn();
		db.exec("COMMIT;");
		return result;
	} catch (error) {
		rollbackQuietly(db);
		throw error;
	}
}

export function withReadTransaction<T>(db: DatabaseSync, fn: () => T): T {
	if (db.isTransaction) {
		return fn();
	}

	db.exec("BEGIN DEFERRED;");
	try {
		const result = fn();
		db.exec("COMMIT;");
		return result;
	} catch (error) {
		rollbackQuietly(db);
		throw error;
	}
}
