import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StorageError } from "./errors.js";
import { clearStatementCache } from "./repository.js";
import { SCHEMA_VERSION, applyMigrationV1, applyMigrationV2, applyMigrationV3 } from "./schema.js";
import { withImmediateTransaction } from "./transactions.js";

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export interface OpenDatabaseOptions {
	readonly busyTimeoutMs?: number | undefined;
	readonly readOnly?: boolean | undefined;
}

export interface DatabaseInitMetadata {
	readonly executedPragmas: readonly string[];
	readonly initialUserVersion: number;
	readonly finalUserVersion: number;
	readonly migrated: boolean;
}

export interface DatabasePragmaSnapshot {
	readonly busyTimeout: number;
	readonly journalMode: string;
	readonly foreignKeys: number;
	readonly userVersion: number;
	readonly initMetadata: DatabaseInitMetadata | null;
}

const connectionMetadataMap = new WeakMap<DatabaseSync, DatabaseInitMetadata>();

function readSinglePragmaNumber(db: DatabaseSync, pragma: string, column: string): number {
	const row = db.prepare(`PRAGMA ${pragma};`).get();
	if (row === undefined) {
		return 0;
	}
	const val = row[column];
	return typeof val === "number" ? val : Number(val ?? 0);
}

function readSinglePragmaString(db: DatabaseSync, pragma: string, column: string): string {
	const row = db.prepare(`PRAGMA ${pragma};`).get();
	if (row === undefined) {
		return "";
	}
	const val = row[column];
	return typeof val === "string" ? val : String(val ?? "");
}

export function configureDatabaseConnection(
	db: DatabaseSync,
	options?: OpenDatabaseOptions,
): DatabaseInitMetadata {
	clearStatementCache(db);
	const busyTimeoutMs = options?.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
	if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
		throw new StorageError(
			"INVALID_DATABASE_STATE",
			`busyTimeoutMs must be a non-negative integer, received ${String(busyTimeoutMs)}.`,
		);
	}
	const readOnly = options?.readOnly === true;
	const executedPragmas: string[] = [];

	// Step 1: busy_timeout MUST be set first so WAL switch and migration lock waits apply.
	const busySql = `PRAGMA busy_timeout = ${busyTimeoutMs};`;
	db.exec(busySql);
	executedPragmas.push(busySql);

	// Step 2: WAL journal mode (read-only connections inspect without modifying).
	if (!readOnly) {
		const walSql = "PRAGMA journal_mode = WAL;";
		db.exec(walSql);
		executedPragmas.push(walSql);
	} else {
		const readWalSql = "PRAGMA journal_mode;";
		db.prepare(readWalSql).get();
		executedPragmas.push(readWalSql);
	}

	// Step 3: foreign_keys = ON.
	const fkSql = "PRAGMA foreign_keys = ON;";
	db.exec(fkSql);
	executedPragmas.push(fkSql);

	// Step 4: Check user_version and run versioned incremental migrations inside BEGIN IMMEDIATE.
	const uvSql = "PRAGMA user_version;";
	const initialUserVersion = readSinglePragmaNumber(db, "user_version", "user_version");
	executedPragmas.push(uvSql);

	if (initialUserVersion > SCHEMA_VERSION) {
		throw new StorageError(
			"SCHEMA_VERSION_MISMATCH",
			`Database schema version ${initialUserVersion} is newer than supported version ${SCHEMA_VERSION}.`,
			{ initialUserVersion, supportedVersion: SCHEMA_VERSION },
		);
	}

	let finalUserVersion = initialUserVersion;
	let migrated = false;

	if (initialUserVersion < SCHEMA_VERSION) {
		if (readOnly) {
			throw new StorageError(
				"SCHEMA_VERSION_MISMATCH",
				`Read-only database has schema version ${initialUserVersion}; expected ${SCHEMA_VERSION}.`,
				{ initialUserVersion, supportedVersion: SCHEMA_VERSION },
			);
		}
		withImmediateTransaction(db, () => {
			// Re-check inside BEGIN IMMEDIATE so concurrent openers cannot double-migrate.
			const currentVersion = readSinglePragmaNumber(db, "user_version", "user_version");
			if (currentVersion > SCHEMA_VERSION) {
				throw new StorageError(
					"SCHEMA_VERSION_MISMATCH",
					`Database schema version ${currentVersion} is newer than supported version ${SCHEMA_VERSION}.`,
					{ currentVersion, supportedVersion: SCHEMA_VERSION },
				);
			}
			if (currentVersion < 1) {
				applyMigrationV1(db);
				migrated = true;
			}
			if (currentVersion < 2) {
				applyMigrationV2(db);
				migrated = true;
			}
			if (currentVersion < 3) {
				applyMigrationV3(db);
				migrated = true;
			}
			finalUserVersion = readSinglePragmaNumber(db, "user_version", "user_version");
		});
		executedPragmas.push(`PRAGMA user_version = ${finalUserVersion};`);
	}

	const metadata: DatabaseInitMetadata = {
		executedPragmas,
		initialUserVersion,
		finalUserVersion,
		migrated,
	};
	connectionMetadataMap.set(db, metadata);
	return metadata;
}

export function openDatabase(dbPath: string, options?: OpenDatabaseOptions): DatabaseSync {
	const readOnly = options?.readOnly === true;
	const isFile = dbPath !== ":memory:" && !dbPath.startsWith("file:");
	if (isFile && !readOnly) {
		fs.mkdirSync(path.dirname(dbPath), { recursive: true });
	}

	const db = new DatabaseSync(dbPath, {
		readOnly,
		enableForeignKeyConstraints: false,
		timeout: 0,
	});

	try {
		configureDatabaseConnection(db, options);
		return db;
	} catch (error) {
		try {
			if (db.isOpen) {
				db.close();
			}
		} catch {
			// Ignore close cleanup errors when initialization fails.
		}
		throw error;
	}
}

export function getDatabaseInitMetadata(db: DatabaseSync): DatabaseInitMetadata | null {
	return connectionMetadataMap.get(db) ?? null;
}

export function inspectDatabasePragmas(db: DatabaseSync): DatabasePragmaSnapshot {
	return {
		busyTimeout: readSinglePragmaNumber(db, "busy_timeout", "timeout"),
		journalMode: readSinglePragmaString(db, "journal_mode", "journal_mode"),
		foreignKeys: readSinglePragmaNumber(db, "foreign_keys", "foreign_keys"),
		userVersion: readSinglePragmaNumber(db, "user_version", "user_version"),
		initMetadata: connectionMetadataMap.get(db) ?? null,
	};
}
