export {
	DEFAULT_BUSY_TIMEOUT_MS,
	configureDatabaseConnection,
	getDatabaseInitMetadata,
	inspectDatabasePragmas,
	openDatabase,
	type DatabaseInitMetadata,
	type DatabasePragmaSnapshot,
	type OpenDatabaseOptions,
} from "./db.js";

export { StorageError, isSqliteBusyError, type StorageErrorCode } from "./errors.js";

export {
	JSONL_FORMAT_VERSION,
	exportDatabaseToJsonl,
	importJsonlToDatabaseFile,
	type ExportJsonlOptions,
	type ExportJsonlResult,
	type ImportJsonlOptions,
	type ImportJsonlResult,
} from "./jsonl.js";

export {
	clearStatementCache,
	dumpAllTables,
	getLatestDomainEventSeq,
	getTableRowCounts,
	listDomainEvents,
	loadAlertDeliveries,
	loadAlertStates,
	loadDomainSnapshot,
	persistMutationBundle,
	upsertAlertDelivery,
	upsertAlertState,
	type DatabaseTableDump,
	type ListDomainEventsOptions,
	type TableRowCounts,
} from "./repository.js";

export type {
	AlertDeliveryRow,
	AlertStateRow,
	AreaRow,
	DomainEventRow,
	ProjectRow,
	RecurrenceRuleRow,
	StoredDomainEvent,
	TaskDependencyRow,
	TaskRow,
	TaskTagRow,
	UserSettingsRow,
} from "./rows.js";

export { ALL_TABLE_NAMES, SCHEMA_VERSION, V1_SCHEMA_SQL, type TableName } from "./schema.js";

export {
	withImmediateTransaction,
	withReadTransaction,
	type TransactionOptions,
} from "./transactions.js";
