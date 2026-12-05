import {
	isOpenLifecycleStatus,
	parseTagSlug,
	type AlertLevel,
	type AnchoredDeadline,
	type AreaId,
	type IanaTimeZone,
	type IsoUtc,
	type PlainDate,
	type TagSlug,
	type Task,
	type UserSettings,
} from "@gtd/domain";

export interface SettingsDraft {
	readonly activeAreaId: AreaId | null;
	readonly vacationMode: boolean;
	readonly todayWipCap: string;
	readonly lookaheadHorizonDays: string;
	readonly inProgressAgingDays: string;
	readonly waitingAgingDays: string;
	readonly somedayReviewDays: string;
	readonly defaultAlertLevel: AlertLevel;
	readonly alertTickIntervalMs: string;
}

export type SettingsValidationField =
	| "todayWipCap"
	| "lookaheadHorizonDays"
	| "inProgressAgingDays"
	| "waitingAgingDays"
	| "somedayReviewDays"
	| "defaultAlertLevel"
	| "alertTickIntervalMs";

export interface ValidatedSettingsUpdate {
	readonly activeAreaId: AreaId | null;
	readonly vacationMode: boolean;
	readonly todayWipCap: number;
	readonly lookaheadHorizonDays: number;
	readonly inProgressAgingDays: number;
	readonly waitingAgingDays: number;
	readonly somedayReviewDays: number;
	readonly defaultAlertLevel: AlertLevel;
	readonly alertTickIntervalMs: number;
}

export type SettingsValidationResult =
	| { readonly ok: true; readonly value: ValidatedSettingsUpdate }
	| { readonly ok: false; readonly errors: Partial<Record<SettingsValidationField, string>> };

export interface SettingsValidationMessages {
	readonly labels: Readonly<Record<Exclude<SettingsValidationField, "defaultAlertLevel">, string>>;
	readonly mustBeInt: (label: string) => string;
	readonly minValue: (label: string, min: number) => string;
	readonly invalidAlertLevel: string;
}

const DEFAULT_SETTINGS_MESSAGES: SettingsValidationMessages = {
	labels: {
		todayWipCap: "Today WIP cap",
		lookaheadHorizonDays: "Lookahead horizon days",
		inProgressAgingDays: "InProgress aging days",
		waitingAgingDays: "Waiting aging days",
		somedayReviewDays: "Someday review days",
		alertTickIntervalMs: "Alert tick interval (ms)",
	},
	mustBeInt: (label) => `${label} must be a whole number.`,
	minValue: (label, min) => `${label} must be an integer >= ${min}.`,
	invalidAlertLevel: "Alert level must be Silent, Nudge, or Critical.",
};

export function settingsToDraft(settings: UserSettings): SettingsDraft {
	return {
		activeAreaId: settings.activeAreaId,
		vacationMode: settings.vacationMode,
		todayWipCap: String(settings.todayWipCap),
		lookaheadHorizonDays: String(settings.lookaheadHorizonDays),
		inProgressAgingDays: String(settings.inProgressAgingDays),
		waitingAgingDays: String(settings.waitingAgingDays),
		somedayReviewDays: String(settings.somedayReviewDays),
		defaultAlertLevel: settings.defaultAlertLevel,
		alertTickIntervalMs: String(settings.alertTickIntervalMs),
	};
}

function parseStrictPositiveInt(
	raw: string,
	min: number,
	label: string,
	messages: SettingsValidationMessages,
): number | string {
	const trimmed = raw.trim();
	if (!/^-?\d+$/.test(trimmed)) {
		return messages.mustBeInt(label);
	}
	const parsed = Number(trimmed);
	if (!Number.isSafeInteger(parsed) || parsed < min) {
		return messages.minValue(label, min);
	}
	return parsed;
}

export function validateSettingsDraft(
	draft: SettingsDraft,
	messages: SettingsValidationMessages = DEFAULT_SETTINGS_MESSAGES,
): SettingsValidationResult {
	const errors: Partial<Record<SettingsValidationField, string>> = {};

	const todayWipCap = parseStrictPositiveInt(
		draft.todayWipCap,
		1,
		messages.labels.todayWipCap,
		messages,
	);
	if (typeof todayWipCap === "string") {
		errors.todayWipCap = todayWipCap;
	}

	const lookaheadHorizonDays = parseStrictPositiveInt(
		draft.lookaheadHorizonDays,
		1,
		messages.labels.lookaheadHorizonDays,
		messages,
	);
	if (typeof lookaheadHorizonDays === "string") {
		errors.lookaheadHorizonDays = lookaheadHorizonDays;
	}

	const inProgressAgingDays = parseStrictPositiveInt(
		draft.inProgressAgingDays,
		1,
		messages.labels.inProgressAgingDays,
		messages,
	);
	if (typeof inProgressAgingDays === "string") {
		errors.inProgressAgingDays = inProgressAgingDays;
	}

	const waitingAgingDays = parseStrictPositiveInt(
		draft.waitingAgingDays,
		1,
		messages.labels.waitingAgingDays,
		messages,
	);
	if (typeof waitingAgingDays === "string") {
		errors.waitingAgingDays = waitingAgingDays;
	}

	const somedayReviewDays = parseStrictPositiveInt(
		draft.somedayReviewDays,
		1,
		messages.labels.somedayReviewDays,
		messages,
	);
	if (typeof somedayReviewDays === "string") {
		errors.somedayReviewDays = somedayReviewDays;
	}

	const alertTickIntervalMs = parseStrictPositiveInt(
		draft.alertTickIntervalMs,
		100,
		messages.labels.alertTickIntervalMs,
		messages,
	);
	if (typeof alertTickIntervalMs === "string") {
		errors.alertTickIntervalMs = alertTickIntervalMs;
	}

	if (
		draft.defaultAlertLevel !== "Silent" &&
		draft.defaultAlertLevel !== "Nudge" &&
		draft.defaultAlertLevel !== "Critical"
	) {
		errors.defaultAlertLevel = messages.invalidAlertLevel;
	}

	if (Object.keys(errors).length > 0) {
		return { ok: false, errors };
	}

	if (
		typeof todayWipCap !== "number" ||
		typeof lookaheadHorizonDays !== "number" ||
		typeof inProgressAgingDays !== "number" ||
		typeof waitingAgingDays !== "number" ||
		typeof somedayReviewDays !== "number" ||
		typeof alertTickIntervalMs !== "number"
	) {
		return { ok: false, errors };
	}

	return {
		ok: true,
		value: {
			activeAreaId: draft.activeAreaId,
			vacationMode: draft.vacationMode,
			todayWipCap,
			lookaheadHorizonDays,
			inProgressAgingDays,
			waitingAgingDays,
			somedayReviewDays,
			defaultAlertLevel: draft.defaultAlertLevel,
			alertTickIntervalMs,
		},
	};
}

export function parseTagsInput(
	raw: string,
	formatInvalidTag?: (rawTag: string) => string,
): { readonly ok: true; readonly tags: readonly TagSlug[] } | { readonly ok: false; readonly error: string } {
	const parts = raw
		.split(/[\s,]+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	const out: TagSlug[] = [];
	const seen = new Set<TagSlug>();
	for (const part of parts) {
		const res = parseTagSlug(part, "tags");
		if (!res.ok) {
			return {
				ok: false,
				error:
					formatInvalidTag !== undefined
						? formatInvalidTag(part)
						: `Invalid tag "${part}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
			};
		}
		if (!seen.has(res.value)) {
			seen.add(res.value);
			out.push(res.value);
		}
	}
	return { ok: true, tags: out };
}

export function parseOptionalPositiveIntField(
	raw: string,
	min: number,
	label: string,
	messages: Pick<SettingsValidationMessages, "mustBeInt" | "minValue"> = DEFAULT_SETTINGS_MESSAGES,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: true, value: null };
	}
	if (!/^-?\d+$/.test(trimmed)) {
		return { ok: false, error: messages.mustBeInt(label) };
	}
	const parsed = Number(trimmed);
	if (!Number.isSafeInteger(parsed) || parsed < min) {
		return { ok: false, error: messages.minValue(label, min) };
	}
	return { ok: true, value: parsed };
}

export interface DeadlineDraft {
	readonly kind: "none" | "date" | "instant";
	readonly date: PlainDate | "";
	readonly utc: IsoUtc | "";
	readonly tz: IanaTimeZone;
}

export function createEmptyDeadlineDraft(defaultTz: IanaTimeZone): DeadlineDraft {
	return {
		kind: "none",
		date: "",
		utc: "",
		tz: defaultTz,
	};
}

export function deadlineToDraft(
	deadline: AnchoredDeadline | null,
	defaultTz: IanaTimeZone,
): DeadlineDraft {
	if (deadline === null) {
		return createEmptyDeadlineDraft(defaultTz);
	}
	if (deadline.kind === "date") {
		return {
			kind: "date",
			date: deadline.date,
			utc: "",
			tz: deadline.tz,
		};
	}
	return {
		kind: "instant",
		date: "",
		utc: deadline.utc,
		tz: deadline.originTz,
	};
}

export function parseDeadlineDraft(
	draft: DeadlineDraft,
	messages: { readonly dateRequired: string; readonly instantRequired: string } = {
		dateRequired: "Deadline date is required.",
		instantRequired: "Instant deadline date and time are required.",
	},
):
	| { readonly ok: true; readonly value: AnchoredDeadline | null }
	| { readonly ok: false; readonly error: string } {
	if (draft.kind === "none") {
		return { ok: true, value: null };
	}
	if (draft.kind === "date") {
		if (draft.date === "") {
			return { ok: false, error: messages.dateRequired };
		}
		return {
			ok: true,
			value: { kind: "date", date: draft.date, tz: draft.tz },
		};
	}
	if (draft.utc === "") {
		return { ok: false, error: messages.instantRequired };
	}
	return {
		ok: true,
		value: { kind: "instant", utc: draft.utc, originTz: draft.tz },
	};
}

export function isRecurringSeriesEndingCheckNeeded(task: Task): boolean {
	return task.recurrenceRuleId !== null && isOpenLifecycleStatus(task.lifecycle.status);
}
