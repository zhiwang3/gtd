import {
	isOpenLifecycleStatus,
	parseIanaTimeZone,
	parseIsoUtc,
	parseLocalTimeHM,
	parsePlainDate,
	parseTagSlug,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
	type AlertLevel,
	type AnchoredDeadline,
	type AreaId,
	type IanaTimeZone,
	type IsoUtc,
	type LocalTimeHM,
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
	readonly nudgeWindowStart: string;
	readonly nudgeWindowEnd: string;
	readonly defaultAlertLevel: AlertLevel;
	readonly alertTickIntervalMs: string;
}

export type SettingsValidationField =
	| "todayWipCap"
	| "lookaheadHorizonDays"
	| "inProgressAgingDays"
	| "waitingAgingDays"
	| "somedayReviewDays"
	| "nudgeWindowStart"
	| "nudgeWindowEnd"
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
	readonly nudgeWindowStart: LocalTimeHM;
	readonly nudgeWindowEnd: LocalTimeHM;
	readonly defaultAlertLevel: AlertLevel;
	readonly alertTickIntervalMs: number;
}

export type SettingsValidationResult =
	| { readonly ok: true; readonly value: ValidatedSettingsUpdate }
	| { readonly ok: false; readonly errors: Partial<Record<SettingsValidationField, string>> };

export function settingsToDraft(settings: UserSettings): SettingsDraft {
	return {
		activeAreaId: settings.activeAreaId,
		vacationMode: settings.vacationMode,
		todayWipCap: String(settings.todayWipCap),
		lookaheadHorizonDays: String(settings.lookaheadHorizonDays),
		inProgressAgingDays: String(settings.inProgressAgingDays),
		waitingAgingDays: String(settings.waitingAgingDays),
		somedayReviewDays: String(settings.somedayReviewDays),
		nudgeWindowStart: settings.nudgeWindowStart,
		nudgeWindowEnd: settings.nudgeWindowEnd,
		defaultAlertLevel: settings.defaultAlertLevel,
		alertTickIntervalMs: String(settings.alertTickIntervalMs),
	};
}

function parseStrictPositiveInt(raw: string, min: number, label: string): number | string {
	const trimmed = raw.trim();
	if (!/^-?\d+$/.test(trimmed)) {
		return `${label} must be a whole number.`;
	}
	const parsed = Number(trimmed);
	if (!Number.isSafeInteger(parsed) || parsed < min) {
		return `${label} must be an integer >= ${min}.`;
	}
	return parsed;
}

export function validateSettingsDraft(draft: SettingsDraft): SettingsValidationResult {
	const errors: Partial<Record<SettingsValidationField, string>> = {};

	const todayWipCap = parseStrictPositiveInt(draft.todayWipCap, 1, "Today WIP cap");
	if (typeof todayWipCap === "string") {
		errors.todayWipCap = todayWipCap;
	}

	const lookaheadHorizonDays = parseStrictPositiveInt(
		draft.lookaheadHorizonDays,
		1,
		"Lookahead horizon days",
	);
	if (typeof lookaheadHorizonDays === "string") {
		errors.lookaheadHorizonDays = lookaheadHorizonDays;
	}

	const inProgressAgingDays = parseStrictPositiveInt(
		draft.inProgressAgingDays,
		1,
		"InProgress aging days",
	);
	if (typeof inProgressAgingDays === "string") {
		errors.inProgressAgingDays = inProgressAgingDays;
	}

	const waitingAgingDays = parseStrictPositiveInt(
		draft.waitingAgingDays,
		1,
		"Waiting aging days",
	);
	if (typeof waitingAgingDays === "string") {
		errors.waitingAgingDays = waitingAgingDays;
	}

	const somedayReviewDays = parseStrictPositiveInt(
		draft.somedayReviewDays,
		1,
		"Someday review days",
	);
	if (typeof somedayReviewDays === "string") {
		errors.somedayReviewDays = somedayReviewDays;
	}

	const startRes = parseLocalTimeHM(draft.nudgeWindowStart.trim(), "nudgeWindowStart");
	if (!startRes.ok) {
		errors.nudgeWindowStart = "Nudge start must be HH:MM (00:00 to 23:59).";
	}

	const endRes = parseLocalTimeHM(draft.nudgeWindowEnd.trim(), "nudgeWindowEnd");
	if (!endRes.ok) {
		errors.nudgeWindowEnd = "Nudge end must be HH:MM (00:00 to 23:59).";
	}

	const alertTickIntervalMs = parseStrictPositiveInt(
		draft.alertTickIntervalMs,
		100,
		"Alert tick interval (ms)",
	);
	if (typeof alertTickIntervalMs === "string") {
		errors.alertTickIntervalMs = alertTickIntervalMs;
	}

	if (
		draft.defaultAlertLevel !== "Silent" &&
		draft.defaultAlertLevel !== "Nudge" &&
		draft.defaultAlertLevel !== "Critical"
	) {
		errors.defaultAlertLevel = "Alert level must be Silent, Nudge, or Critical.";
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
		typeof alertTickIntervalMs !== "number" ||
		!startRes.ok ||
		!endRes.ok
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
			nudgeWindowStart: startRes.value,
			nudgeWindowEnd: endRes.value,
			defaultAlertLevel: draft.defaultAlertLevel,
			alertTickIntervalMs,
		},
	};
}

export function parseTagsInput(
	raw: string,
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
				error: `Invalid tag "${part}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
			};
		}
		if (!seen.has(res.value)) {
			seen.add(res.value);
			out.push(res.value);
		}
	}
	return { ok: true, tags: out };
}

export function parseOptionalPlainDateField(
	raw: string,
	label: string,
): { readonly ok: true; readonly value: PlainDate | null } | { readonly ok: false; readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: true, value: null };
	}
	const res = parsePlainDate(trimmed, label);
	if (!res.ok) {
		return { ok: false, error: `${label} must be YYYY-MM-DD.` };
	}
	return { ok: true, value: res.value };
}

export function parseOptionalPositiveIntField(
	raw: string,
	min: number,
	label: string,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: true, value: null };
	}
	const parsed = parseStrictPositiveInt(trimmed, min, label);
	if (typeof parsed === "string") {
		return { ok: false, error: parsed };
	}
	return { ok: true, value: parsed };
}

export interface DeadlineDraft {
	readonly kind: "none" | "date" | "instant";
	readonly date: string;
	readonly dateTimeLocal: string;
	readonly tz: string;
}

export function createEmptyDeadlineDraft(defaultTz: string): DeadlineDraft {
	return {
		kind: "none",
		date: "",
		dateTimeLocal: "",
		tz: defaultTz,
	};
}

export function deadlineToDraft(
	deadline: AnchoredDeadline | null,
	defaultTz: string,
): DeadlineDraft {
	if (deadline === null) {
		return createEmptyDeadlineDraft(defaultTz);
	}
	if (deadline.kind === "date") {
		return {
			kind: "date",
			date: deadline.date,
			dateTimeLocal: "",
			tz: deadline.tz,
		};
	}
	const localParts = utcToLocalDateTimeInTz(deadline.utc, deadline.originTz);
	return {
		kind: "instant",
		date: localParts.date,
		dateTimeLocal: `${localParts.date}T${localParts.timeHM}`,
		tz: deadline.originTz,
	};
}

export function parseDeadlineDraft(
	draft: DeadlineDraft,
):
	| { readonly ok: true; readonly value: AnchoredDeadline | null }
	| { readonly ok: false; readonly error: string } {
	if (draft.kind === "none") {
		return { ok: true, value: null };
	}
	const tzRes = parseIanaTimeZone(draft.tz.trim(), "tz");
	if (!tzRes.ok) {
		return { ok: false, error: `Invalid IANA time zone "${draft.tz}".` };
	}
	if (draft.kind === "date") {
		const dRes = parsePlainDate(draft.date.trim(), "hardDeadline.date");
		if (!dRes.ok) {
			return { ok: false, error: "Deadline date must be YYYY-MM-DD." };
		}
		return {
			ok: true,
			value: { kind: "date", date: dRes.value, tz: tzRes.value },
		};
	}
	const rawDt = draft.dateTimeLocal.trim();
	if (rawDt.length === 0) {
		return { ok: false, error: "Instant deadline date/time is required." };
	}
	if (rawDt.endsWith("Z")) {
		const isoRes = parseIsoUtc(rawDt, "hardDeadline.utc");
		if (!isoRes.ok) {
			return { ok: false, error: "Instant UTC timestamp is invalid." };
		}
		return {
			ok: true,
			value: { kind: "instant", utc: isoRes.value, originTz: tzRes.value },
		};
	}
	const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(rawDt);
	if (match === null) {
		return { ok: false, error: "Instant deadline must be YYYY-MM-DDTHH:MM (or ISO UTC ending in Z)." };
	}
	const dRes = parsePlainDate(match[1], "hardDeadline.date");
	if (!dRes.ok) {
		return { ok: false, error: "Instant deadline calendar date is invalid." };
	}
	const timePart = match[2]!;
	const timeHms = timePart.length === 5 ? `${timePart}:00` : timePart;
	const utc = resolveLocalDateTimeInTz(dRes.value, timeHms, tzRes.value);
	return {
		ok: true,
		value: { kind: "instant", utc, originTz: tzRes.value },
	};
}

export function parseLocalDateTimeToIsoUtc(
	raw: string,
	tz: IanaTimeZone,
	label: string,
): { readonly ok: true; readonly value: IsoUtc | null } | { readonly ok: false; readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: true, value: null };
	}
	if (trimmed.endsWith("Z")) {
		const res = parseIsoUtc(trimmed, label);
		if (!res.ok) {
			return { ok: false, error: `${label} must be valid ISO UTC or YYYY-MM-DDTHH:MM.` };
		}
		return { ok: true, value: res.value };
	}
	const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(trimmed);
	if (match === null) {
		return { ok: false, error: `${label} must be YYYY-MM-DDTHH:MM or ISO UTC.` };
	}
	const dRes = parsePlainDate(match[1], label);
	if (!dRes.ok) {
		return { ok: false, error: `${label} date is invalid.` };
	}
	const timePart = match[2]!;
	const timeHms = timePart.length === 5 ? `${timePart}:00` : timePart;
	return { ok: true, value: resolveLocalDateTimeInTz(dRes.value, timeHms, tz) };
}

export function formatWorkItemAge(
	firstStartedAt: IsoUtc | null,
	stateEnteredAt: IsoUtc,
	nowUtc: IsoUtc,
): string {
	const baseline = firstStartedAt ?? stateEnteredAt;
	const elapsedMs = Math.max(0, Date.parse(nowUtc) - Date.parse(baseline));
	const totalMinutes = Math.floor(elapsedMs / 60_000);
	if (totalMinutes < 60) {
		return `${totalMinutes}m`;
	}
	const totalHours = Math.floor(totalMinutes / 60);
	if (totalHours < 24) {
		return `${totalHours}h ${totalMinutes % 60}m`;
	}
	const days = Math.floor(totalHours / 24);
	return `${days}d ${totalHours % 24}h`;
}

export function formatUtcInTz(utc: IsoUtc, tz: IanaTimeZone): string {
	const parts = utcToLocalDateTimeInTz(utc, tz);
	return `${parts.date} ${parts.timeHM} (${tz})`;
}

export function isRecurringSeriesEndingCheckNeeded(task: Task): boolean {
	return task.recurrenceRuleId !== null && isOpenLifecycleStatus(task.lifecycle.status);
}
