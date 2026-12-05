import type {
	AlertLevel,
	AlertTriggerKind,
	DropReason,
	IanaTimeZone,
	IsoUtc,
	PlainDate,
	Priority,
	ProjectChildDisposition,
	ProjectRecurrenceDisposition,
	ProjectStatus,
	RecurrenceAnchorField,
	RecurrenceMode,
	RecurrenceUnit,
	SeriesEndAction,
	TagSlug,
	TaskConflictResolution,
} from "@gtd/domain";
import { validateIanaTimeZone } from "./discovery.js";
import { CliError } from "./errors.js";

export type DeadlineArg =
	| { readonly kind: "date"; readonly date: PlainDate }
	| { readonly kind: "instant"; readonly utc: IsoUtc };

export interface GlobalCliOptions {
	readonly dataDir?: string | undefined;
	readonly dbPath?: string | undefined;
	readonly timeZone?: IanaTimeZone | undefined;
	readonly json: boolean;
	readonly help: boolean;
}

export type TriageTargetStatus = "Active" | "Waiting" | "Someday" | "Dropped";

export type CliCommand =
	| { readonly kind: "help"; readonly topic?: string | undefined }
	| { readonly kind: "status" }
	| {
			readonly kind: "add";
			readonly id?: string | undefined;
			readonly title: string;
			readonly notes?: string | undefined;
			readonly projectId?: string | undefined;
			readonly areaId?: string | undefined;
			readonly tags?: readonly TagSlug[] | undefined;
			readonly priority?: Priority | undefined;
			readonly alertLevel?: AlertLevel | undefined;
			readonly scheduled?: PlainDate | undefined;
			readonly deferUntil?: PlainDate | undefined;
			readonly deadline?: DeadlineArg | undefined;
			readonly warningLeadDays?: number | undefined;
			readonly timeboxCapMinutes?: number | undefined;
	  }
	| { readonly kind: "inbox" }
	| {
			readonly kind: "triage";
			readonly taskId: string;
			readonly targetStatus?: TriageTargetStatus | undefined;
			readonly projectId?: string | null | undefined;
			readonly areaId?: string | null | undefined;
			readonly tags?: readonly TagSlug[] | undefined;
			readonly waitingOn?: string | undefined;
			readonly followUpAt?: IsoUtc | null | undefined;
			readonly scheduled?: PlainDate | null | undefined;
			readonly deferUntil?: PlainDate | null | undefined;
			readonly committedForDate?: PlainDate | null | undefined;
			readonly dropReason?: DropReason | undefined;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly priority?: Priority | undefined;
			readonly alertLevel?: AlertLevel | undefined;
			readonly notes?: string | undefined;
			readonly expectedVersion?: number | undefined;
	  }
	| {
			readonly kind: "today";
			readonly commitTaskId?: string | undefined;
			readonly uncommitTaskId?: string | undefined;
			readonly areaId?: string | undefined;
			readonly tag?: TagSlug | undefined;
	  }
	| { readonly kind: "lookahead" }
	| {
			readonly kind: "start";
			readonly taskId: string;
			readonly expectedVersion?: number | undefined;
	  }
	| {
			readonly kind: "done";
			readonly taskId: string;
			readonly expectedVersion?: number | undefined;
			readonly nextOccurrenceTaskId?: string | undefined;
	  }
	| {
			readonly kind: "skip";
			readonly taskId: string;
			readonly expectedVersion?: number | undefined;
			readonly nextOccurrenceTaskId?: string | undefined;
	  }
	| {
			readonly kind: "drop";
			readonly taskId: string;
			readonly dropReason: DropReason;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly expectedVersion?: number | undefined;
			readonly nextOccurrenceTaskId?: string | undefined;
	  }
	| {
			readonly kind: "wait";
			readonly taskId: string;
			readonly waitingOn: string;
			readonly followUpAt?: IsoUtc | undefined;
			readonly expectedVersion?: number | undefined;
	  }
	| {
			readonly kind: "ack";
			readonly taskId: string;
			readonly triggerKind?: AlertTriggerKind | undefined;
			readonly alertEpoch?: number | undefined;
			readonly anchorKey?: string | undefined;
	  }
	| { readonly kind: "review" }
	| { readonly kind: "conflicts_list" }
	| {
			readonly kind: "conflicts_resolve";
			readonly originalTaskId: string;
			readonly conflictTaskId: string;
			readonly resolution: TaskConflictResolution;
			readonly title?: string | undefined;
			readonly notes?: string | undefined;
			readonly priority?: Priority | undefined;
			readonly scheduled?: PlainDate | null | undefined;
			readonly deferUntil?: PlainDate | null | undefined;
			readonly expectedOriginalVersion?: number | undefined;
	  }
	| { readonly kind: "export"; readonly targetPath: string }
	| { readonly kind: "import"; readonly jsonlPath: string; readonly replace: boolean }
	| {
			readonly kind: "project_create";
			readonly title: string;
			readonly id?: string | undefined;
			readonly areaId?: string | undefined;
			readonly notes?: string | undefined;
			readonly status?: "Active" | "OnHold" | undefined;
			readonly internalTargetDate?: PlainDate | undefined;
			readonly deadline?: DeadlineArg | undefined;
	  }
	| { readonly kind: "project_list" }
	| {
			readonly kind: "project_transition";
			readonly projectId: string;
			readonly targetStatus: ProjectStatus;
			readonly childDisposition?: ProjectChildDisposition | undefined;
			readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
			readonly expectedVersion?: number | undefined;
	  }
	| {
			readonly kind: "area_create";
			readonly name: string;
			readonly id?: string | undefined;
			readonly description?: string | undefined;
	  }
	| { readonly kind: "area_list" }
	| { readonly kind: "dep_add"; readonly upstreamTaskId: string; readonly downstreamTaskId: string }
	| { readonly kind: "dep_rm"; readonly upstreamTaskId: string; readonly downstreamTaskId: string }
	| {
			readonly kind: "recur_create";
			readonly title: string;
			readonly ruleId?: string | undefined;
			readonly firstTaskId?: string | undefined;
			readonly notes?: string | undefined;
			readonly mode: RecurrenceMode;
			readonly anchorField: RecurrenceAnchorField;
			readonly anchorDate: PlainDate;
			readonly every: number;
			readonly unit: RecurrenceUnit;
			readonly projectId?: string | undefined;
			readonly areaId?: string | undefined;
			readonly tags?: readonly TagSlug[] | undefined;
			readonly priority?: Priority | undefined;
			readonly alertLevel?: AlertLevel | undefined;
			readonly anchorTz?: IanaTimeZone | undefined;
			readonly warningLeadDays?: number | undefined;
			readonly timeboxCapMinutes?: number | undefined;
			readonly deferOffsetDays?: number | undefined;
			readonly scheduledOffsetDays?: number | undefined;
			readonly deadlineOffsetDays?: number | undefined;
	  };

export interface ParsedCliInvocation {
	readonly global: GlobalCliOptions;
	readonly command: CliCommand;
}

const PRIORITIES: readonly Priority[] = ["P1", "P2", "P3"];
const ALERT_LEVELS: readonly AlertLevel[] = ["Silent", "Nudge", "Critical"];
const TRIAGE_STATUSES: readonly TriageTargetStatus[] = ["Active", "Waiting", "Someday", "Dropped"];
const DROP_REASONS: readonly DropReason[] = ["cancelled", "handed_off", "superseded"];
const SERIES_ACTIONS: readonly SeriesEndAction[] = ["advance_next", "end_series"];
const CONFLICT_STRATEGIES: readonly TaskConflictResolution[] = [
	"keep_original",
	"overwrite_original",
	"merge",
];
const ALERT_TRIGGERS: readonly AlertTriggerKind[] = [
	"HardDeadline",
	"WarningLead",
	"WaitingFollowUp",
	"ScheduledDue",
	"TimeboxExceeded",
];
const PROJECT_CREATE_STATUSES: readonly ("Active" | "OnHold")[] = ["Active", "OnHold"];
const PROJECT_DISPOSITIONS: readonly ProjectChildDisposition[] = [
	"complete_remaining",
	"drop_remaining",
	"detach",
];
const PROJECT_RECURRENCE_DISPOSITIONS: readonly ProjectRecurrenceDisposition[] = [
	"end_series",
	"detach",
];
const RECURRENCE_MODES: readonly RecurrenceMode[] = [
	"StrictCalendar",
	"CatchUpCalendar",
	"FromCompletion",
];
const RECURRENCE_ANCHOR_FIELDS: readonly RecurrenceAnchorField[] = [
	"scheduled",
	"hardDeadline",
	"deferUntil",
];
const RECURRENCE_UNITS: readonly RecurrenceUnit[] = ["day", "week", "month", "year"];

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const TAG_SLUG_RE = /^@?[a-z0-9][a-z0-9_-]{0,63}$/;
const PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_UTC_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;
const ISO_OFFSET_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([+-])(\d{2}):(\d{2})$/;

const ALL_LONG_FLAGS = new Set([
	"--data-dir",
	"--db",
	"--tz",
	"--json",
	"--help",
	"--id",
	"--notes",
	"--project",
	"--area",
	"--tag",
	"--priority",
	"--alert",
	"--scheduled",
	"--defer",
	"--deadline",
	"--warn-days",
	"--timebox",
	"--status",
	"--waiting-on",
	"--follow-up",
	"--commit",
	"--uncommit",
	"--drop-reason",
	"--reason",
	"--series",
	"--expected-version",
	"--next-id",
	"--on",
	"--trigger",
	"--epoch",
	"--anchor",
	"--strategy",
	"--title",
	"--replace",
	"--target",
	"--disposition",
	"--recurrence",
	"--description",
	"--mode",
	"--anchor-field",
	"--anchor-date",
	"--every",
	"--unit",
	"--rule-id",
	"--first-task-id",
	"--anchor-tz",
	"--defer-offset",
	"--scheduled-offset",
	"--deadline-offset",
]);

function invalidArg(message: string, field?: string): never {
	throw new CliError({
		category: "INVALID_ARGS",
		code: "INVALID_ARGS",
		message,
		field,
	});
}

function missingArg(message: string, field?: string): never {
	throw new CliError({
		category: "MISSING_ARGUMENT",
		code: "MISSING_ARGUMENT",
		message,
		field,
	});
}

function isKnownFlagLookahead(token: string | undefined): boolean {
	if (token === undefined) {
		return true;
	}
	if (token === "-h" || token === "--") {
		return true;
	}
	const eqIdx = token.indexOf("=");
	const name = eqIdx !== -1 ? token.slice(0, eqIdx) : token;
	return ALL_LONG_FLAGS.has(name);
}

function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
	switch (month) {
		case 1:
		case 3:
		case 5:
		case 7:
		case 8:
		case 10:
		case 12:
			return 31;
		case 4:
		case 6:
		case 9:
		case 11:
			return 30;
		case 2:
			return isLeapYear(year) ? 29 : 28;
		default:
			return 0;
	}
}

function parsePlainDateValue(raw: string, field: string): PlainDate {
	const match = PLAIN_DATE_RE.exec(raw);
	if (match === null) {
		invalidArg(`${field} must be a valid YYYY-MM-DD date, received "${raw}".`, field);
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
		invalidArg(`${field} is not a valid calendar date: "${raw}".`, field);
	}
	return raw as PlainDate;
}

function parseIsoUtcValue(raw: string, field: string): IsoUtc {
	const utcMatch = ISO_UTC_RE.exec(raw);
	if (utcMatch !== null) {
		parsePlainDateValue(utcMatch[1]!, field);
		const hour = Number(utcMatch[2]);
		const minute = Number(utcMatch[3]);
		const second = Number(utcMatch[4]);
		if (hour > 23 || minute > 59 || second > 59 || !Number.isFinite(Date.parse(raw))) {
			invalidArg(`${field} is not a valid ISO-8601 UTC timestamp: "${raw}".`, field);
		}
		return raw as IsoUtc;
	}

	const offsetMatch = ISO_OFFSET_RE.exec(raw);
	if (offsetMatch !== null) {
		parsePlainDateValue(offsetMatch[1]!, field);
		const hour = Number(offsetMatch[2]);
		const minute = Number(offsetMatch[3]);
		const second = Number(offsetMatch[4]);
		const offHour = Number(offsetMatch[7]);
		const offMin = Number(offsetMatch[8]);
		if (hour > 23 || minute > 59 || second > 59 || offHour > 23 || offMin > 59) {
			invalidArg(`${field} is not a valid ISO-8601 timestamp: "${raw}".`, field);
		}
		const ms = Date.parse(raw);
		if (!Number.isFinite(ms)) {
			invalidArg(`${field} is not a valid ISO-8601 timestamp: "${raw}".`, field);
		}
		return new Date(ms).toISOString() as IsoUtc;
	}

	invalidArg(
		`${field} must be an ISO-8601 timestamp (e.g. 2026-04-01T09:00:00Z), received "${raw}".`,
		field,
	);
}

function parseDeadlineValue(raw: string, field = "deadline"): DeadlineArg {
	if (PLAIN_DATE_RE.test(raw)) {
		return { kind: "date", date: parsePlainDateValue(raw, field) };
	}
	return { kind: "instant", utc: parseIsoUtcValue(raw, field) };
}

function parseEntityIdValue(raw: string, field: string): string {
	if (raw.length === 0 || raw.length > 256 || raw.trim() !== raw || CONTROL_CHARS_RE.test(raw)) {
		invalidArg(`${field} must be a non-empty trimmed identifier without control characters.`, field);
	}
	return raw;
}

function parseNonEmptyText(raw: string, field: string): string {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		invalidArg(`${field} cannot be empty or whitespace.`, field);
	}
	return trimmed;
}

function parseTagValues(raw: string, field = "tag"): readonly TagSlug[] {
	const parts = raw.includes(",") ? raw.split(",") : [raw];
	const out: TagSlug[] = [];
	for (const part of parts) {
		if (!TAG_SLUG_RE.test(part)) {
			invalidArg(
				`Invalid tag "${part}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
				field,
			);
		}
		out.push(part as TagSlug);
	}
	return out;
}

function parseEnumValue<const T extends readonly string[]>(
	raw: string,
	allowed: T,
	field: string,
): T[number] {
	if ((allowed as readonly string[]).includes(raw)) {
		return raw as T[number];
	}
	invalidArg(`${field} must be one of [${allowed.join(", ")}], received "${raw}".`, field);
}

function parseIntValue(raw: string, field: string, min: number): number {
	if (!/^-?\d+$/.test(raw)) {
		invalidArg(`${field} must be an integer, received "${raw}".`, field);
	}
	const num = Number(raw);
	if (!Number.isSafeInteger(num) || num < min) {
		invalidArg(`${field} must be an integer >= ${min}, received "${raw}".`, field);
	}
	return num;
}

function parsePositiveNumberValue(raw: string, field: string): number {
	if (raw.trim().length === 0) {
		invalidArg(`${field} must be a positive number.`, field);
	}
	const num = Number(raw);
	if (!Number.isFinite(num) || num <= 0) {
		invalidArg(`${field} must be a positive finite number, received "${raw}".`, field);
	}
	return num;
}

interface ScannedTokenStream {
	readonly global: GlobalCliOptions;
	readonly positionals: readonly string[];
	readonly flags: ReadonlyMap<string, readonly string[]>;
}

function scanTokens(
	argv: readonly string[],
	booleanFlags: ReadonlySet<string>,
	commandFlags: ReadonlySet<string>,
): ScannedTokenStream {
	let dataDir: string | undefined;
	let dbPath: string | undefined;
	let timeZone: IanaTimeZone | undefined;
	let json = false;
	let help = false;

	const positionals: string[] = [];
	const flags = new Map<string, string[]>();
	let endOfFlags = false;

	const pushFlagValue = (flag: string, value: string): void => {
		let list = flags.get(flag);
		if (list === undefined) {
			list = [];
			flags.set(flag, list);
		}
		list.push(value);
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i]!;
		if (endOfFlags) {
			positionals.push(token);
			continue;
		}
		if (token === "--") {
			endOfFlags = true;
			continue;
		}
		if (token === "-h" || token === "--help") {
			help = true;
			continue;
		}
		if (token === "--json") {
			json = true;
			continue;
		}
		if (!token.startsWith("-") || token === "-") {
			positionals.push(token);
			continue;
		}

		const eqIdx = token.indexOf("=");
		const flagName = eqIdx !== -1 ? token.slice(0, eqIdx) : token;
		const inlineValue = eqIdx !== -1 ? token.slice(eqIdx + 1) : undefined;

		if (flagName === "--data-dir" || flagName === "--db" || flagName === "--tz") {
			const val = inlineValue ?? argv[i + 1];
			if (inlineValue === undefined) {
				if (isKnownFlagLookahead(val)) {
					missingArg(`Option ${flagName} requires a value.`, flagName.slice(2));
				}
				i += 1;
			}
			const resolvedVal = val!;
			if (flagName === "--data-dir") {
				dataDir = parseNonEmptyText(resolvedVal, "data-dir");
			} else if (flagName === "--db") {
				dbPath = parseNonEmptyText(resolvedVal, "db");
			} else {
				timeZone = validateIanaTimeZone(resolvedVal.trim(), "tz");
			}
			continue;
		}

		if (booleanFlags.has(flagName)) {
			if (inlineValue !== undefined) {
				invalidArg(`Flag ${flagName} does not accept a value.`, flagName.slice(2));
			}
			pushFlagValue(flagName, "true");
			continue;
		}

		if (commandFlags.has(flagName)) {
			const val = inlineValue ?? argv[i + 1];
			if (inlineValue === undefined) {
				if (isKnownFlagLookahead(val)) {
					missingArg(`Option ${flagName} requires a value.`, flagName.slice(2));
				}
				i += 1;
			}
			pushFlagValue(flagName, val!);
			continue;
		}

		invalidArg(`Unknown option "${flagName}".`);
	}

	return {
		global: { dataDir, dbPath, timeZone, json, help },
		positionals,
		flags,
	};
}

function getSingleFlag(flags: ReadonlyMap<string, readonly string[]>, name: string): string | undefined {
	const vals = flags.get(name);
	if (vals === undefined || vals.length === 0) {
		return undefined;
	}
	if (vals.length > 1) {
		invalidArg(`Option ${name} cannot be specified multiple times.`, name.slice(2));
	}
	return vals[0]!;
}

function hasBoolFlag(flags: ReadonlyMap<string, readonly string[]>, name: string): boolean {
	return flags.has(name);
}

function getTagFlags(flags: ReadonlyMap<string, readonly string[]>): readonly TagSlug[] | undefined {
	const rawList = flags.get("--tag");
	if (rawList === undefined || rawList.length === 0) {
		return undefined;
	}
	const deduped: TagSlug[] = [];
	const seen = new Set<TagSlug>();
	for (const raw of rawList) {
		for (const slug of parseTagValues(raw)) {
			if (!seen.has(slug)) {
				seen.add(slug);
				deduped.push(slug);
			}
		}
	}
	return deduped;
}

function assertExactPositionals(positionals: readonly string[], expectedCount: number, usage: string): void {
	if (positionals.length < expectedCount) {
		missingArg(`Missing required argument. Usage: ${usage}`);
	}
	if (positionals.length > expectedCount) {
		invalidArg(`Unexpected extra argument "${positionals[expectedCount]!}". Usage: ${usage}`);
	}
}

function extractCommandKeyword(argv: readonly string[]): {
	readonly cmd?: string | undefined;
	readonly sub?: string | undefined;
} {
	let endOfFlags = false;
	const words: string[] = [];
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i]!;
		if (endOfFlags) {
			words.push(token);
			if (words.length >= 2) break;
			continue;
		}
		if (token === "--") {
			endOfFlags = true;
			continue;
		}
		if (token === "--data-dir" || token === "--db" || token === "--tz") {
			if (i + 1 < argv.length && !isKnownFlagLookahead(argv[i + 1])) {
				i += 1;
			}
			continue;
		}
		if (
			token.startsWith("--data-dir=") ||
			token.startsWith("--db=") ||
			token.startsWith("--tz=") ||
			token === "--json" ||
			token === "--help" ||
			token === "-h"
		) {
			continue;
		}
		if (token.startsWith("-")) {
			// Stop scanning command words if unknown/command flag appears before positional command.
			if (token.includes("=")) {
				continue;
			}
			if (ALL_LONG_FLAGS.has(token) && i + 1 < argv.length && !isKnownFlagLookahead(argv[i + 1])) {
				i += 1;
			}
			continue;
		}
		words.push(token);
		if (words.length >= 2) {
			break;
		}
	}
	return { cmd: words[0], sub: words[1] };
}

function parseNullableIdFlag(raw: string | undefined, field: string): string | null | undefined {
	if (raw === undefined) return undefined;
	if (raw === "null") return null;
	return parseEntityIdValue(raw, field);
}

function parseNullablePlainDateFlag(raw: string | undefined, field: string): PlainDate | null | undefined {
	if (raw === undefined) return undefined;
	if (raw === "null") return null;
	return parsePlainDateValue(raw, field);
}

function parseNullableIsoUtcFlag(raw: string | undefined, field: string): IsoUtc | null | undefined {
	if (raw === undefined) return undefined;
	if (raw === "null") return null;
	return parseIsoUtcValue(raw, field);
}

export function parseCliArgs(argv: readonly string[]): ParsedCliInvocation {
	const { cmd, sub } = extractCommandKeyword(argv);

	if (cmd === undefined || cmd === "help") {
		const scanned = scanTokens(argv, new Set(), new Set());
		if (scanned.global.help || cmd === undefined) {
			return { global: scanned.global, command: { kind: "help" } };
		}
		// `help [topic...]`
		const topic = scanned.positionals.slice(1).join(" ").trim();
		return {
			global: scanned.global,
			command: { kind: "help", topic: topic.length > 0 ? topic : undefined },
		};
	}

	// Quick help shortcut anywhere for a specific command (e.g. `gtd triage --help`)
	for (let i = 0; i < argv.length; i += 1) {
		const t = argv[i]!;
		if (t === "--") break;
		if (t === "-h" || t === "--help") {
			const scanned = scanTokens(
				argv.filter((tok) => tok === "--json" || tok === "--help" || tok === "-h"),
				new Set(),
				new Set(),
			);
			const topic =
				(cmd === "project" || cmd === "area" || cmd === "dep" || cmd === "recur" || cmd === "conflicts") &&
				sub !== undefined
					? `${cmd} ${sub}`
					: cmd;
			return {
				global: { ...scanned.global, help: true },
				command: { kind: "help", topic },
			};
		}
	}

	switch (cmd) {
		case "status": {
			const s = scanTokens(argv, new Set(), new Set());
			assertExactPositionals(s.positionals, 1, "gtd status");
			return { global: s.global, command: { kind: "status" } };
		}

		case "add": {
			const s = scanTokens(
				argv,
				new Set(),
				new Set([
					"--id",
					"--notes",
					"--project",
					"--area",
					"--tag",
					"--priority",
					"--alert",
					"--scheduled",
					"--defer",
					"--deadline",
					"--warn-days",
					"--timebox",
				]),
			);
			assertExactPositionals(s.positionals, 2, 'gtd add "<title>" [options]');
			const title = parseNonEmptyText(s.positionals[1]!, "title");
			const rawId = getSingleFlag(s.flags, "--id");
			const rawNotes = getSingleFlag(s.flags, "--notes");
			const rawProject = getSingleFlag(s.flags, "--project");
			const rawArea = getSingleFlag(s.flags, "--area");
			const tags = getTagFlags(s.flags);
			const rawPri = getSingleFlag(s.flags, "--priority");
			const rawAlert = getSingleFlag(s.flags, "--alert");
			const rawSched = getSingleFlag(s.flags, "--scheduled");
			const rawDefer = getSingleFlag(s.flags, "--defer");
			const rawDeadline = getSingleFlag(s.flags, "--deadline");
			const rawWarn = getSingleFlag(s.flags, "--warn-days");
			const rawTimebox = getSingleFlag(s.flags, "--timebox");

			return {
				global: s.global,
				command: {
					kind: "add",
					id: rawId !== undefined ? parseEntityIdValue(rawId, "id") : undefined,
					title,
					notes: rawNotes,
					projectId: rawProject !== undefined ? parseEntityIdValue(rawProject, "project") : undefined,
					areaId: rawArea !== undefined ? parseEntityIdValue(rawArea, "area") : undefined,
					tags,
					priority: rawPri !== undefined ? parseEnumValue(rawPri, PRIORITIES, "priority") : undefined,
					alertLevel: rawAlert !== undefined ? parseEnumValue(rawAlert, ALERT_LEVELS, "alert") : undefined,
					scheduled: rawSched !== undefined ? parsePlainDateValue(rawSched, "scheduled") : undefined,
					deferUntil: rawDefer !== undefined ? parsePlainDateValue(rawDefer, "defer") : undefined,
					deadline: rawDeadline !== undefined ? parseDeadlineValue(rawDeadline, "deadline") : undefined,
					warningLeadDays: rawWarn !== undefined ? parseIntValue(rawWarn, "warn-days", 0) : undefined,
					timeboxCapMinutes:
						rawTimebox !== undefined ? parsePositiveNumberValue(rawTimebox, "timebox") : undefined,
				},
			};
		}

		case "inbox": {
			const s = scanTokens(argv, new Set(), new Set());
			assertExactPositionals(s.positionals, 1, "gtd inbox");
			return { global: s.global, command: { kind: "inbox" } };
		}

		case "triage": {
			const s = scanTokens(
				argv,
				new Set(),
				new Set([
					"--status",
					"--project",
					"--area",
					"--tag",
					"--waiting-on",
					"--follow-up",
					"--scheduled",
					"--defer",
					"--commit",
					"--drop-reason",
					"--series",
					"--priority",
					"--alert",
					"--notes",
					"--expected-version",
				]),
			);
			assertExactPositionals(s.positionals, 2, "gtd triage <taskId> [options]");
			const taskId = parseEntityIdValue(s.positionals[1]!, "taskId");
			const rawStatus = getSingleFlag(s.flags, "--status");
			const targetStatus =
				rawStatus !== undefined ? parseEnumValue(rawStatus, TRIAGE_STATUSES, "status") : undefined;
			const projectId = parseNullableIdFlag(getSingleFlag(s.flags, "--project"), "project");
			const areaId = parseNullableIdFlag(getSingleFlag(s.flags, "--area"), "area");
			const tags = getTagFlags(s.flags);
			const rawWaitingOn = getSingleFlag(s.flags, "--waiting-on");
			const waitingOn = rawWaitingOn !== undefined ? parseNonEmptyText(rawWaitingOn, "waiting-on") : undefined;
			const followUpAt = parseNullableIsoUtcFlag(getSingleFlag(s.flags, "--follow-up"), "follow-up");
			const scheduled = parseNullablePlainDateFlag(getSingleFlag(s.flags, "--scheduled"), "scheduled");
			const deferUntil = parseNullablePlainDateFlag(getSingleFlag(s.flags, "--defer"), "defer");
			const committedForDate = parseNullablePlainDateFlag(getSingleFlag(s.flags, "--commit"), "commit");
			const rawDropReason = getSingleFlag(s.flags, "--drop-reason");
			const dropReason =
				rawDropReason !== undefined
					? parseEnumValue(rawDropReason, DROP_REASONS, "drop-reason")
					: undefined;
			const rawSeries = getSingleFlag(s.flags, "--series");
			const seriesAction =
				rawSeries !== undefined ? parseEnumValue(rawSeries, SERIES_ACTIONS, "series") : undefined;
			const rawPri = getSingleFlag(s.flags, "--priority");
			const priority = rawPri !== undefined ? parseEnumValue(rawPri, PRIORITIES, "priority") : undefined;
			const rawAlert = getSingleFlag(s.flags, "--alert");
			const alertLevel = rawAlert !== undefined ? parseEnumValue(rawAlert, ALERT_LEVELS, "alert") : undefined;
			const notes = getSingleFlag(s.flags, "--notes");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			const expectedVersion =
				rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined;

			if (
				targetStatus === undefined &&
				projectId === undefined &&
				areaId === undefined &&
				tags === undefined &&
				waitingOn === undefined &&
				followUpAt === undefined &&
				scheduled === undefined &&
				deferUntil === undefined &&
				committedForDate === undefined &&
				dropReason === undefined &&
				seriesAction === undefined &&
				priority === undefined &&
				alertLevel === undefined &&
				notes === undefined
			) {
				missingArg("triage requires at least one flag (such as --status, --project, --scheduled, or --commit).");
			}
			if (targetStatus === "Waiting" && waitingOn === undefined) {
				missingArg('triage --status Waiting requires "--waiting-on <text>".', "waiting-on");
			}
			if (targetStatus === "Dropped" && dropReason === undefined) {
				missingArg(
					'triage --status Dropped requires "--drop-reason cancelled|handed_off|superseded".',
					"drop-reason",
				);
			}

			return {
				global: s.global,
				command: {
					kind: "triage",
					taskId,
					targetStatus,
					projectId,
					areaId,
					tags,
					waitingOn,
					followUpAt,
					scheduled,
					deferUntil,
					committedForDate,
					dropReason,
					seriesAction,
					priority,
					alertLevel,
					notes,
					expectedVersion,
				},
			};
		}

		case "today": {
			const s = scanTokens(argv, new Set(), new Set(["--commit", "--uncommit", "--area", "--tag"]));
			assertExactPositionals(s.positionals, 1, "gtd today [options]");
			const rawCommit = getSingleFlag(s.flags, "--commit");
			const rawUncommit = getSingleFlag(s.flags, "--uncommit");
			const rawArea = getSingleFlag(s.flags, "--area");
			const rawTag = getSingleFlag(s.flags, "--tag");

			if (rawCommit !== undefined && rawUncommit !== undefined) {
				invalidArg("Options --commit and --uncommit cannot be used together.");
			}
			const parsedTags = rawTag !== undefined ? parseTagValues(rawTag, "tag") : undefined;
			if (parsedTags !== undefined && parsedTags.length !== 1) {
				invalidArg("Option --tag on today accepts a single tag slug.", "tag");
			}

			return {
				global: s.global,
				command: {
					kind: "today",
					commitTaskId: rawCommit !== undefined ? parseEntityIdValue(rawCommit, "commit") : undefined,
					uncommitTaskId:
						rawUncommit !== undefined ? parseEntityIdValue(rawUncommit, "uncommit") : undefined,
					areaId: rawArea !== undefined ? parseEntityIdValue(rawArea, "area") : undefined,
					tag: parsedTags?.[0],
				},
			};
		}

		case "lookahead": {
			const s = scanTokens(argv, new Set(), new Set());
			assertExactPositionals(s.positionals, 1, "gtd lookahead");
			return { global: s.global, command: { kind: "lookahead" } };
		}

		case "start": {
			const s = scanTokens(argv, new Set(), new Set(["--expected-version"]));
			assertExactPositionals(s.positionals, 2, "gtd start <taskId>");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			return {
				global: s.global,
				command: {
					kind: "start",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					expectedVersion:
						rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
				},
			};
		}

		case "done": {
			const s = scanTokens(argv, new Set(), new Set(["--expected-version", "--next-id"]));
			assertExactPositionals(s.positionals, 2, "gtd done <taskId>");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			const rawNext = getSingleFlag(s.flags, "--next-id");
			return {
				global: s.global,
				command: {
					kind: "done",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					expectedVersion:
						rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
					nextOccurrenceTaskId:
						rawNext !== undefined ? parseEntityIdValue(rawNext, "next-id") : undefined,
				},
			};
		}

		case "skip": {
			const s = scanTokens(argv, new Set(), new Set(["--expected-version", "--next-id"]));
			assertExactPositionals(s.positionals, 2, "gtd skip <taskId>");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			const rawNext = getSingleFlag(s.flags, "--next-id");
			return {
				global: s.global,
				command: {
					kind: "skip",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					expectedVersion:
						rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
					nextOccurrenceTaskId:
						rawNext !== undefined ? parseEntityIdValue(rawNext, "next-id") : undefined,
				},
			};
		}

		case "drop": {
			const s = scanTokens(
				argv,
				new Set(),
				new Set(["--reason", "--series", "--expected-version", "--next-id"]),
			);
			assertExactPositionals(
				s.positionals,
				2,
				"gtd drop <taskId> --reason cancelled|handed_off|superseded [--series advance_next|end_series]",
			);
			const rawReason = getSingleFlag(s.flags, "--reason");
			if (rawReason === undefined) {
				missingArg('drop requires "--reason cancelled|handed_off|superseded".', "reason");
			}
			const rawSeries = getSingleFlag(s.flags, "--series");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			const rawNext = getSingleFlag(s.flags, "--next-id");
			return {
				global: s.global,
				command: {
					kind: "drop",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					dropReason: parseEnumValue(rawReason, DROP_REASONS, "reason"),
					seriesAction: rawSeries !== undefined ? parseEnumValue(rawSeries, SERIES_ACTIONS, "series") : undefined,
					expectedVersion:
						rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
					nextOccurrenceTaskId:
						rawNext !== undefined ? parseEntityIdValue(rawNext, "next-id") : undefined,
				},
			};
		}

		case "wait": {
			const s = scanTokens(argv, new Set(), new Set(["--on", "--follow-up", "--expected-version"]));
			assertExactPositionals(s.positionals, 2, 'gtd wait <taskId> --on "<text>" [--follow-up <ISO>]');
			const rawOn = getSingleFlag(s.flags, "--on");
			if (rawOn === undefined) {
				missingArg('wait requires "--on <text>".', "on");
			}
			const rawFollow = getSingleFlag(s.flags, "--follow-up");
			const rawExpVer = getSingleFlag(s.flags, "--expected-version");
			return {
				global: s.global,
				command: {
					kind: "wait",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					waitingOn: parseNonEmptyText(rawOn, "on"),
					followUpAt: rawFollow !== undefined ? parseIsoUtcValue(rawFollow, "follow-up") : undefined,
					expectedVersion:
						rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
				},
			};
		}

		case "ack": {
			const s = scanTokens(argv, new Set(), new Set(["--trigger", "--epoch", "--anchor"]));
			assertExactPositionals(
				s.positionals,
				2,
				"gtd ack <taskId> [--trigger <kind>] [--epoch N] [--anchor <key>]",
			);
			const rawTrigger = getSingleFlag(s.flags, "--trigger");
			const rawEpoch = getSingleFlag(s.flags, "--epoch");
			const rawAnchor = getSingleFlag(s.flags, "--anchor");
			return {
				global: s.global,
				command: {
					kind: "ack",
					taskId: parseEntityIdValue(s.positionals[1]!, "taskId"),
					triggerKind:
						rawTrigger !== undefined ? parseEnumValue(rawTrigger, ALERT_TRIGGERS, "trigger") : undefined,
					alertEpoch: rawEpoch !== undefined ? parseIntValue(rawEpoch, "epoch", 0) : undefined,
					anchorKey: rawAnchor !== undefined ? parseNonEmptyText(rawAnchor, "anchor") : undefined,
				},
			};
		}

		case "review": {
			const s = scanTokens(argv, new Set(), new Set());
			assertExactPositionals(s.positionals, 1, "gtd review");
			return { global: s.global, command: { kind: "review" } };
		}

		case "conflicts": {
			if (sub === undefined || sub === "list") {
				const s = scanTokens(argv, new Set(), new Set());
				assertExactPositionals(s.positionals, sub === undefined ? 1 : 2, "gtd conflicts");
				return { global: s.global, command: { kind: "conflicts_list" } };
			}
			if (sub === "resolve") {
				const s = scanTokens(
					argv,
					new Set(),
					new Set([
						"--strategy",
						"--title",
						"--notes",
						"--priority",
						"--scheduled",
						"--defer",
						"--expected-version",
					]),
				);
				assertExactPositionals(
					s.positionals,
					4,
					"gtd conflicts resolve <originalId> <conflictId> --strategy keep_original|overwrite_original|merge [--title <text>]",
				);
				const rawStrategy = getSingleFlag(s.flags, "--strategy");
				if (rawStrategy === undefined) {
					missingArg(
						'conflicts resolve requires "--strategy keep_original|overwrite_original|merge".',
						"strategy",
					);
				}
				const resolution = parseEnumValue(rawStrategy, CONFLICT_STRATEGIES, "strategy");
				const rawTitle = getSingleFlag(s.flags, "--title");
				const rawNotes = getSingleFlag(s.flags, "--notes");
				const rawPri = getSingleFlag(s.flags, "--priority");
				const rawSched = getSingleFlag(s.flags, "--scheduled");
				const rawDefer = getSingleFlag(s.flags, "--defer");
				const rawExpVer = getSingleFlag(s.flags, "--expected-version");

				if (
					resolution !== "merge" &&
					(rawTitle !== undefined ||
						rawNotes !== undefined ||
						rawPri !== undefined ||
						rawSched !== undefined ||
						rawDefer !== undefined)
				) {
					invalidArg(
						`Merge field options (--title, --notes, --priority, --scheduled, --defer) can only be used with "--strategy merge".`,
						"strategy",
					);
				}

				return {
					global: s.global,
					command: {
						kind: "conflicts_resolve",
						originalTaskId: parseEntityIdValue(s.positionals[2]!, "originalId"),
						conflictTaskId: parseEntityIdValue(s.positionals[3]!, "conflictId"),
						resolution,
						title: rawTitle !== undefined ? parseNonEmptyText(rawTitle, "title") : undefined,
						notes: rawNotes,
						priority: rawPri !== undefined ? parseEnumValue(rawPri, PRIORITIES, "priority") : undefined,
						scheduled: parseNullablePlainDateFlag(rawSched, "scheduled"),
						deferUntil: parseNullablePlainDateFlag(rawDefer, "defer"),
						expectedOriginalVersion:
							rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
					},
				};
			}
			invalidArg(`Unknown conflicts subcommand "${sub}". Expected "list" or "resolve".`);
		}

		case "export": {
			const s = scanTokens(argv, new Set(), new Set());
			assertExactPositionals(s.positionals, 2, "gtd export <targetPath>");
			return {
				global: s.global,
				command: {
					kind: "export",
					targetPath: parseNonEmptyText(s.positionals[1]!, "targetPath"),
				},
			};
		}

		case "import": {
			const s = scanTokens(argv, new Set(["--replace"]), new Set());
			assertExactPositionals(s.positionals, 2, "gtd import <jsonlPath> [--replace]");
			return {
				global: s.global,
				command: {
					kind: "import",
					jsonlPath: parseNonEmptyText(s.positionals[1]!, "jsonlPath"),
					replace: hasBoolFlag(s.flags, "--replace"),
				},
			};
		}

		case "project": {
			if (sub === undefined) {
				missingArg("project requires a subcommand: create | list | hold | activate | complete | drop");
			}
			switch (sub) {
				case "create": {
					const s = scanTokens(
						argv,
						new Set(),
						new Set(["--id", "--area", "--notes", "--status", "--target", "--deadline"]),
					);
					assertExactPositionals(s.positionals, 3, 'gtd project create "<title>" [options]');
					const rawId = getSingleFlag(s.flags, "--id");
					const rawArea = getSingleFlag(s.flags, "--area");
					const rawNotes = getSingleFlag(s.flags, "--notes");
					const rawStatus = getSingleFlag(s.flags, "--status");
					const rawTarget = getSingleFlag(s.flags, "--target");
					const rawDeadline = getSingleFlag(s.flags, "--deadline");
					return {
						global: s.global,
						command: {
							kind: "project_create",
							title: parseNonEmptyText(s.positionals[2]!, "title"),
							id: rawId !== undefined ? parseEntityIdValue(rawId, "id") : undefined,
							areaId: rawArea !== undefined ? parseEntityIdValue(rawArea, "area") : undefined,
							notes: rawNotes,
							status:
								rawStatus !== undefined
									? parseEnumValue(rawStatus, PROJECT_CREATE_STATUSES, "status")
									: undefined,
							internalTargetDate:
								rawTarget !== undefined ? parsePlainDateValue(rawTarget, "target") : undefined,
							deadline:
								rawDeadline !== undefined ? parseDeadlineValue(rawDeadline, "deadline") : undefined,
						},
					};
				}
				case "list": {
					const s = scanTokens(argv, new Set(), new Set());
					assertExactPositionals(s.positionals, 2, "gtd project list");
					return { global: s.global, command: { kind: "project_list" } };
				}
				case "hold":
				case "activate": {
					const s = scanTokens(argv, new Set(), new Set(["--expected-version"]));
					assertExactPositionals(s.positionals, 3, `gtd project ${sub} <projectId>`);
					const rawExpVer = getSingleFlag(s.flags, "--expected-version");
					return {
						global: s.global,
						command: {
							kind: "project_transition",
							projectId: parseEntityIdValue(s.positionals[2]!, "projectId"),
							targetStatus: sub === "hold" ? "OnHold" : "Active",
							expectedVersion:
								rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
						},
					};
				}
				case "complete":
				case "drop": {
					const s = scanTokens(
						argv,
						new Set(),
						new Set(["--disposition", "--recurrence", "--expected-version"]),
					);
					assertExactPositionals(
						s.positionals,
						3,
						`gtd project ${sub} <projectId> [--disposition complete_remaining|drop_remaining|detach]`,
					);
					const rawDisp = getSingleFlag(s.flags, "--disposition");
					const rawRecDisp = getSingleFlag(s.flags, "--recurrence");
					const rawExpVer = getSingleFlag(s.flags, "--expected-version");
					return {
						global: s.global,
						command: {
							kind: "project_transition",
							projectId: parseEntityIdValue(s.positionals[2]!, "projectId"),
							targetStatus: sub === "complete" ? "Completed" : "Dropped",
							childDisposition:
								rawDisp !== undefined
									? parseEnumValue(rawDisp, PROJECT_DISPOSITIONS, "disposition")
									: undefined,
							recurrenceDisposition:
								rawRecDisp !== undefined
									? parseEnumValue(rawRecDisp, PROJECT_RECURRENCE_DISPOSITIONS, "recurrence")
									: undefined,
							expectedVersion:
								rawExpVer !== undefined ? parseIntValue(rawExpVer, "expected-version", 1) : undefined,
						},
					};
				}
				default:
					invalidArg(`Unknown project subcommand "${sub}". Expected create|list|hold|activate|complete|drop.`);
			}
		}

		case "area": {
			if (sub === undefined) {
				missingArg("area requires a subcommand: create | list");
			}
			switch (sub) {
				case "create": {
					const s = scanTokens(argv, new Set(), new Set(["--id", "--description"]));
					assertExactPositionals(s.positionals, 3, 'gtd area create "<name>" [--id <id>]');
					const rawId = getSingleFlag(s.flags, "--id");
					return {
						global: s.global,
						command: {
							kind: "area_create",
							name: parseNonEmptyText(s.positionals[2]!, "name"),
							id: rawId !== undefined ? parseEntityIdValue(rawId, "id") : undefined,
							description: getSingleFlag(s.flags, "--description"),
						},
					};
				}
				case "list": {
					const s = scanTokens(argv, new Set(), new Set());
					assertExactPositionals(s.positionals, 2, "gtd area list");
					return { global: s.global, command: { kind: "area_list" } };
				}
				default:
					invalidArg(`Unknown area subcommand "${sub}". Expected create|list.`);
			}
		}

		case "dep": {
			if (sub === undefined) {
				missingArg("dep requires a subcommand: add | rm");
			}
			if (sub === "add" || sub === "rm") {
				const s = scanTokens(argv, new Set(), new Set());
				assertExactPositionals(s.positionals, 4, `gtd dep ${sub} <upstreamId> <downstreamId>`);
				return {
					global: s.global,
					command: {
						kind: sub === "add" ? "dep_add" : "dep_rm",
						upstreamTaskId: parseEntityIdValue(s.positionals[2]!, "upstreamId"),
						downstreamTaskId: parseEntityIdValue(s.positionals[3]!, "downstreamId"),
					},
				};
			}
			invalidArg(`Unknown dep subcommand "${sub}". Expected add|rm.`);
		}

		case "recur": {
			if (sub === undefined) {
				missingArg("recur requires a subcommand: create");
			}
			if (sub === "create") {
				const s = scanTokens(
					argv,
					new Set(),
					new Set([
						"--title",
						"--rule-id",
						"--first-task-id",
						"--notes",
						"--mode",
						"--anchor-field",
						"--anchor-date",
						"--every",
						"--unit",
						"--project",
						"--area",
						"--tag",
						"--priority",
						"--alert",
						"--anchor-tz",
						"--warn-days",
						"--timebox",
						"--defer-offset",
						"--scheduled-offset",
						"--deadline-offset",
					]),
				);
				const flagTitle = getSingleFlag(s.flags, "--title");
				if (s.positionals.length > 3) {
					invalidArg(`Unexpected extra argument "${s.positionals[3]!}".`);
				}
				const positionalTitle = s.positionals[2];
				if (positionalTitle !== undefined && flagTitle !== undefined) {
					invalidArg("Specify recurrence title either positionally or with --title, not both.");
				}
				const rawTitle = positionalTitle ?? flagTitle;
				if (rawTitle === undefined) {
					missingArg(
						'recur create requires a title. Usage: gtd recur create "<title>" --mode ... --anchor-field ... --anchor-date YYYY-MM-DD --unit day|week|month|year',
					);
				}

				const rawMode = getSingleFlag(s.flags, "--mode");
				if (rawMode === undefined) {
					missingArg("recur create requires --mode StrictCalendar|CatchUpCalendar|FromCompletion.", "mode");
				}
				const rawField = getSingleFlag(s.flags, "--anchor-field");
				if (rawField === undefined) {
					missingArg("recur create requires --anchor-field scheduled|hardDeadline|deferUntil.", "anchor-field");
				}
				const rawDate = getSingleFlag(s.flags, "--anchor-date");
				if (rawDate === undefined) {
					missingArg("recur create requires --anchor-date YYYY-MM-DD.", "anchor-date");
				}
				const rawUnit = getSingleFlag(s.flags, "--unit");
				if (rawUnit === undefined) {
					missingArg("recur create requires --unit day|week|month|year.", "unit");
				}

				const rawEvery = getSingleFlag(s.flags, "--every");
				const rawRuleId = getSingleFlag(s.flags, "--rule-id");
				const rawFirstId = getSingleFlag(s.flags, "--first-task-id");
				const rawProject = getSingleFlag(s.flags, "--project");
				const rawArea = getSingleFlag(s.flags, "--area");
				const rawPri = getSingleFlag(s.flags, "--priority");
				const rawAlert = getSingleFlag(s.flags, "--alert");
				const rawAnchorTz = getSingleFlag(s.flags, "--anchor-tz");
				const rawWarn = getSingleFlag(s.flags, "--warn-days");
				const rawTimebox = getSingleFlag(s.flags, "--timebox");
				const rawDeferOff = getSingleFlag(s.flags, "--defer-offset");
				const rawSchedOff = getSingleFlag(s.flags, "--scheduled-offset");
				const rawDeadOff = getSingleFlag(s.flags, "--deadline-offset");

				return {
					global: s.global,
					command: {
						kind: "recur_create",
						title: parseNonEmptyText(rawTitle, "title"),
						ruleId: rawRuleId !== undefined ? parseEntityIdValue(rawRuleId, "rule-id") : undefined,
						firstTaskId:
							rawFirstId !== undefined ? parseEntityIdValue(rawFirstId, "first-task-id") : undefined,
						notes: getSingleFlag(s.flags, "--notes"),
						mode: parseEnumValue(rawMode, RECURRENCE_MODES, "mode"),
						anchorField: parseEnumValue(rawField, RECURRENCE_ANCHOR_FIELDS, "anchor-field"),
						anchorDate: parsePlainDateValue(rawDate, "anchor-date"),
						every: rawEvery !== undefined ? parseIntValue(rawEvery, "every", 1) : 1,
						unit: parseEnumValue(rawUnit, RECURRENCE_UNITS, "unit"),
						projectId: rawProject !== undefined ? parseEntityIdValue(rawProject, "project") : undefined,
						areaId: rawArea !== undefined ? parseEntityIdValue(rawArea, "area") : undefined,
						tags: getTagFlags(s.flags),
						priority: rawPri !== undefined ? parseEnumValue(rawPri, PRIORITIES, "priority") : undefined,
						alertLevel:
							rawAlert !== undefined ? parseEnumValue(rawAlert, ALERT_LEVELS, "alert") : undefined,
						anchorTz: rawAnchorTz !== undefined ? validateIanaTimeZone(rawAnchorTz, "anchor-tz") : undefined,
						warningLeadDays: rawWarn !== undefined ? parseIntValue(rawWarn, "warn-days", 0) : undefined,
						timeboxCapMinutes:
							rawTimebox !== undefined ? parsePositiveNumberValue(rawTimebox, "timebox") : undefined,
						deferOffsetDays:
							rawDeferOff !== undefined
								? parseIntValue(rawDeferOff, "defer-offset", Number.MIN_SAFE_INTEGER)
								: undefined,
						scheduledOffsetDays:
							rawSchedOff !== undefined
								? parseIntValue(rawSchedOff, "scheduled-offset", Number.MIN_SAFE_INTEGER)
								: undefined,
						deadlineOffsetDays:
							rawDeadOff !== undefined
								? parseIntValue(rawDeadOff, "deadline-offset", Number.MIN_SAFE_INTEGER)
								: undefined,
					},
				};
			}
			invalidArg(`Unknown recur subcommand "${sub}". Expected create.`);
		}

		default:
			throw new CliError({
				category: "UNKNOWN_COMMAND",
				code: "UNKNOWN_COMMAND",
				message: `Unknown command "${cmd}". Run "gtd --help" to see available commands.`,
			});
	}
}
