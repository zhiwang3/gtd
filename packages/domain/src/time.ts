import {
	daysInMonth,
	isIsoUtc,
	isLocalTimeHM,
	isPlainDate,
	type AnchoredDeadline,
	type ClockContext,
	type IanaTimeZone,
	type IsoUtc,
	type LocalTimeHM,
	type PlainDate,
	type Project,
	type ProjectBuffer,
} from "./types.js";

const dtfCache = new Map<string, Intl.DateTimeFormat>();
const resolvedLocalCache = new Map<string, { readonly utc: IsoUtc; readonly ms: number }>();
const MAX_RESOLVED_CACHE_ENTRIES = 16_384;

const TIME_HMS_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function getFormatter(tz: IanaTimeZone): Intl.DateTimeFormat {
	let fmt = dtfCache.get(tz);
	if (fmt === undefined) {
		fmt = new Intl.DateTimeFormat("en-CA", {
			timeZone: tz,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
		dtfCache.set(tz, fmt);
	}
	return fmt;
}

function twoDigits(n: number): string {
	return n < 10 ? `0${n}` : `${n}`;
}

function fourDigits(n: number): string {
	if (n >= 1000) {
		return `${n}`;
	}
	if (n >= 100) {
		return `0${n}`;
	}
	if (n >= 10) {
		return `00${n}`;
	}
	return `000${n}`;
}

function toBrandedPlainDate(year: number, month: number, day: number): PlainDate {
	const candidate = `${fourDigits(year)}-${twoDigits(month)}-${twoDigits(day)}`;
	if (!isPlainDate(candidate)) {
		throw new Error(`Computed invalid PlainDate: ${candidate}`);
	}
	return candidate;
}

function toBrandedIsoUtc(ms: number): IsoUtc {
	const iso = new Date(ms).toISOString();
	if (!isIsoUtc(iso)) {
		throw new Error(`Computed invalid IsoUtc: ${iso}`);
	}
	return iso;
}

function toBrandedLocalTimeHM(hour: number, minute: number): LocalTimeHM {
	const candidate = `${twoDigits(hour)}:${twoDigits(minute)}`;
	if (!isLocalTimeHM(candidate)) {
		throw new Error(`Computed invalid LocalTimeHM: ${candidate}`);
	}
	return candidate;
}

export function parsePlainDateParts(date: PlainDate): {
	readonly year: number;
	readonly month: number;
	readonly day: number;
} {
	const year = Number(date.slice(0, 4));
	const month = Number(date.slice(5, 7));
	const day = Number(date.slice(8, 10));
	return { year, month, day };
}

// Howard Hinnant's civil-from-days / days-from-civil algorithm: exact proleptic Gregorian day index.
export function plainDateToEpochDay(date: PlainDate): number {
	const { year: rawYear, month, day } = parsePlainDateParts(date);
	const year = rawYear - (month <= 2 ? 1 : 0);
	const era = Math.trunc((year >= 0 ? year : year - 399) / 400);
	const yoe = year - era * 400;
	const doy = Math.trunc((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
	const doe = yoe * 365 + Math.trunc(yoe / 4) - Math.trunc(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}

export function epochDayToPlainDate(epochDay: number): PlainDate {
	const z = epochDay + 719468;
	const era = Math.trunc((z >= 0 ? z : z - 146096) / 146097);
	const doe = z - era * 146097;
	const yoe = Math.trunc(
		(doe - Math.trunc(doe / 1460) + Math.trunc(doe / 36524) - Math.trunc(doe / 146096)) / 365,
	);
	const y = yoe + era * 400;
	const doy = doe - (365 * yoe + Math.trunc(yoe / 4) - Math.trunc(yoe / 100));
	const mp = Math.trunc((5 * doy + 2) / 153);
	const day = doy - Math.trunc((153 * mp + 2) / 5) + 1;
	const month = mp + (mp < 10 ? 3 : -9);
	const year = y + (month <= 2 ? 1 : 0);
	return toBrandedPlainDate(year, month, day);
}

export function addCalendarDays(date: PlainDate, days: number): PlainDate {
	return epochDayToPlainDate(plainDateToEpochDay(date) + Math.trunc(days));
}

export function diffCalendarDays(a: PlainDate, b: PlainDate): number {
	return plainDateToEpochDay(a) - plainDateToEpochDay(b);
}

export function weekdayOfPlainDate(date: PlainDate): number {
	const raw = (plainDateToEpochDay(date) + 4) % 7;
	return raw < 0 ? raw + 7 : raw;
}

export function addCalendarMonths(
	date: PlainDate,
	months: number,
	anchorDayOverride?: number,
): PlainDate {
	const { year, month, day } = parsePlainDateParts(date);
	const zeroBasedMonth = year * 12 + (month - 1) + Math.trunc(months);
	const targetYear = Math.floor(zeroBasedMonth / 12);
	const targetMonth = zeroBasedMonth - targetYear * 12 + 1;
	const desiredDay = anchorDayOverride ?? day;
	const clampedDay = Math.min(desiredDay, daysInMonth(targetYear, targetMonth));
	return toBrandedPlainDate(targetYear, targetMonth, clampedDay);
}

export function addCalendarYears(
	date: PlainDate,
	years: number,
	anchorDayOverride?: number,
): PlainDate {
	const { year, month, day } = parsePlainDateParts(date);
	const targetYear = year + Math.trunc(years);
	const desiredDay = anchorDayOverride ?? day;
	const clampedDay = Math.min(desiredDay, daysInMonth(targetYear, month));
	return toBrandedPlainDate(targetYear, month, clampedDay);
}

export interface LocalDateTimeParts {
	readonly date: PlainDate;
	readonly timeHM: LocalTimeHM;
	readonly timeHMS: string;
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
}

function formatLocalNominalMs(fmt: Intl.DateTimeFormat, utcMs: number): number {
	const str = fmt.format(utcMs);
	// "en-CA" with hourCycle "h23" formats as "YYYY-MM-DD, HH:MM:SS"
	const year = Number(str.slice(0, 4));
	const month = Number(str.slice(5, 7));
	const day = Number(str.slice(8, 10));
	const hour = Number(str.slice(12, 14));
	const minute = Number(str.slice(15, 17));
	const second = Number(str.slice(18, 20));
	return Date.UTC(year, month - 1, day, hour, minute, second);
}

export function utcToLocalDateTimeInTz(utc: IsoUtc, tz: IanaTimeZone): LocalDateTimeParts {
	if (tz === "UTC" || tz === "Etc/UTC") {
		const year = Number(utc.slice(0, 4));
		const month = Number(utc.slice(5, 7));
		const day = Number(utc.slice(8, 10));
		const hour = Number(utc.slice(11, 13));
		const minute = Number(utc.slice(14, 16));
		const second = Number(utc.slice(17, 19));
		const date = toBrandedPlainDate(year, month, day);
		const timeHM = toBrandedLocalTimeHM(hour, minute);
		const timeHMS = `${twoDigits(hour)}:${twoDigits(minute)}:${twoDigits(second)}`;
		return { date, timeHM, timeHMS, year, month, day, hour, minute, second };
	}
	const fmt = getFormatter(tz);
	const str = fmt.format(Date.parse(utc));
	const year = Number(str.slice(0, 4));
	const month = Number(str.slice(5, 7));
	const day = Number(str.slice(8, 10));
	const hour = Number(str.slice(12, 14));
	const minute = Number(str.slice(15, 17));
	const second = Number(str.slice(18, 20));
	const date = toBrandedPlainDate(year, month, day);
	const timeHM = toBrandedLocalTimeHM(hour, minute);
	const timeHMS = `${twoDigits(hour)}:${twoDigits(minute)}:${twoDigits(second)}`;
	return { date, timeHM, timeHMS, year, month, day, hour, minute, second };
}

export function createClockContext(nowUtc: IsoUtc, tz: IanaTimeZone): ClockContext {
	const parts = utcToLocalDateTimeInTz(nowUtc, tz);
	return {
		nowUtc,
		tz,
		localDate: parts.date,
		localTimeHM: parts.timeHM,
	};
}

function normalizeTimeHMS(timeHMS: string): {
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
	readonly canonical: string;
} {
	const match = TIME_HMS_RE.exec(timeHMS);
	if (match === null) {
		throw new Error(`Invalid timeHMS "${timeHMS}". Expected HH:MM:SS or HH:MM.`);
	}
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	const second = match[3] !== undefined ? Number(match[3]) : 0;
	const canonical = `${twoDigits(hour)}:${twoDigits(minute)}:${twoDigits(second)}`;
	return { hour, minute, second, canonical };
}

function resolveLocalDateTimeMs(date: PlainDate, timeHMS: string, tz: IanaTimeZone): {
	readonly utc: IsoUtc;
	readonly ms: number;
} {
	const { hour, minute, second, canonical } = normalizeTimeHMS(timeHMS);
	const cacheKey = `${tz}\0${date}\0${canonical}`;
	const cached = resolvedLocalCache.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}

	if (tz === "UTC" || tz === "Etc/UTC") {
		const { year, month, day } = parsePlainDateParts(date);
		const ms = Date.UTC(year, month - 1, day, hour, minute, second);
		const entry = { utc: toBrandedIsoUtc(ms), ms };
		if (resolvedLocalCache.size >= MAX_RESOLVED_CACHE_ENTRIES) {
			resolvedLocalCache.clear();
		}
		resolvedLocalCache.set(cacheKey, entry);
		return entry;
	}

	const { year, month, day } = parsePlainDateParts(date);
	const targetNominalMs = Date.UTC(year, month - 1, day, hour, minute, second);
	const fmt = getFormatter(tz);

	const o1 = formatLocalNominalMs(fmt, targetNominalMs) - targetNominalMs;
	const u1 = targetNominalMs - o1;
	const l1 = formatLocalNominalMs(fmt, u1);

	let resolvedMs: number;
	if (l1 === targetNominalMs) {
		// Check 4 hours prior to pick the earlier instant in a DST Fold (fall-back).
		const probeEarlyMs = u1 - 4 * 3_600_000;
		const oEarly = formatLocalNominalMs(fmt, probeEarlyMs) - probeEarlyMs;
		const uEarly = targetNominalMs - oEarly;
		if (oEarly !== o1 && uEarly < u1 && formatLocalNominalMs(fmt, uEarly) === targetNominalMs) {
			resolvedMs = uEarly;
		} else {
			resolvedMs = u1;
		}
	} else {
		const o2 = l1 - u1;
		const u2 = targetNominalMs - o2;
		const l2 = formatLocalNominalMs(fmt, u2);
		if (l2 === targetNominalMs) {
			const probeEarlyMs = u2 - 4 * 3_600_000;
			const oEarly = formatLocalNominalMs(fmt, probeEarlyMs) - probeEarlyMs;
			const uEarly = targetNominalMs - oEarly;
			if (oEarly !== o2 && uEarly < u2 && formatLocalNominalMs(fmt, uEarly) === targetNominalMs) {
				resolvedMs = uEarly;
			} else {
				resolvedMs = u2;
			}
		} else {
			// DST Gap: binary search integer seconds for the first valid instant after the gap.
			let loSec = Math.floor((Math.min(u1, u2) - 3_600_000) / 1000);
			let hiSec = Math.ceil((Math.max(u1, u2) + 3_600_000) / 1000);
			while (formatLocalNominalMs(fmt, loSec * 1000) >= targetNominalMs) {
				loSec -= 86_400;
			}
			while (formatLocalNominalMs(fmt, hiSec * 1000) < targetNominalMs) {
				hiSec += 86_400;
			}
			while (loSec + 1 < hiSec) {
				const midSec = loSec + Math.floor((hiSec - loSec) / 2);
				if (formatLocalNominalMs(fmt, midSec * 1000) >= targetNominalMs) {
					hiSec = midSec;
				} else {
					loSec = midSec;
				}
			}
			resolvedMs = hiSec * 1000;
		}
	}

	const entry = { utc: toBrandedIsoUtc(resolvedMs), ms: resolvedMs };
	if (resolvedLocalCache.size >= MAX_RESOLVED_CACHE_ENTRIES) {
		resolvedLocalCache.clear();
	}
	resolvedLocalCache.set(cacheKey, entry);
	return entry;
}

export function resolveLocalDateTimeInTz(
	date: PlainDate,
	timeHMS: string,
	tz: IanaTimeZone,
): IsoUtc {
	return resolveLocalDateTimeMs(date, timeHMS, tz).utc;
}

export function getDeadlineAnchorTz(deadline: AnchoredDeadline): IanaTimeZone {
	return deadline.kind === "date" ? deadline.tz : deadline.originTz;
}

export function getDeadlineAnchorLocalDate(deadline: AnchoredDeadline): PlainDate {
	if (deadline.kind === "date") {
		return deadline.date;
	}
	return utcToLocalDateTimeInTz(deadline.utc, deadline.originTz).date;
}

export interface ResolvedInstantEntry {
	readonly utc: IsoUtc;
	readonly ms: number;
}

export function deadlineBreachEntry(deadline: AnchoredDeadline): ResolvedInstantEntry {
	if (deadline.kind === "instant") {
		return { utc: deadline.utc, ms: Date.parse(deadline.utc) };
	}
	return resolveLocalDateTimeMs(deadline.date, "23:59:59", deadline.tz);
}

export function deadlineBreachMs(deadline: AnchoredDeadline): number {
	return deadlineBreachEntry(deadline).ms;
}

export function deadlineBreachUtc(deadline: AnchoredDeadline): IsoUtc {
	return deadlineBreachEntry(deadline).utc;
}

export function deadlineWarningStartEntry(
	deadline: AnchoredDeadline,
	warningLeadDays: number,
	precomputedBreach?: ResolvedInstantEntry,
): ResolvedInstantEntry {
	const lead = Math.max(0, Math.trunc(warningLeadDays));
	const breach = precomputedBreach ?? deadlineBreachEntry(deadline);
	if (lead === 0) {
		return breach;
	}
	const anchorTz = getDeadlineAnchorTz(deadline);
	const anchorDate = getDeadlineAnchorLocalDate(deadline);
	const warningDate = addCalendarDays(anchorDate, -lead);
	const resolved = resolveLocalDateTimeMs(warningDate, "09:00:00", anchorTz);
	return resolved.ms <= breach.ms ? resolved : breach;
}

export function deadlineWarningStartMs(deadline: AnchoredDeadline, warningLeadDays: number): number {
	return deadlineWarningStartEntry(deadline, warningLeadDays).ms;
}

export function deadlineWarningStartUtc(
	deadline: AnchoredDeadline,
	warningLeadDays: number,
): IsoUtc {
	return deadlineWarningStartEntry(deadline, warningLeadDays).utc;
}

export function computeProjectBuffer(project: Project, clock: ClockContext): ProjectBuffer | null {
	if (project.hardDeadline === null) {
		return null;
	}
	const anchorTz = getDeadlineAnchorTz(project.hardDeadline);
	const anchorDeadlineDate = getDeadlineAnchorLocalDate(project.hardDeadline);
	const referenceDateInAnchorTz = utcToLocalDateTimeInTz(clock.nowUtc, anchorTz).date;
	const breachUtc = deadlineBreachUtc(project.hardDeadline);
	const breachMs = Date.parse(breachUtc);
	const nowMs = Date.parse(clock.nowUtc);
	const remainingMs = breachMs - nowMs;
	const remainingBufferDays = Math.floor(remainingMs / 86_400_000);
	const plannedBufferDays =
		project.internalTargetDate !== null
			? diffCalendarDays(anchorDeadlineDate, project.internalTargetDate)
			: null;
	const isOverdue = remainingMs < 0;
	const isBufferConsumed =
		isOverdue ||
		(plannedBufferDays !== null &&
			project.internalTargetDate !== null &&
			(referenceDateInAnchorTz > project.internalTargetDate ||
				remainingBufferDays < plannedBufferDays));

	return {
		projectId: project.id,
		anchorTz,
		anchorDeadlineDate,
		referenceDateInAnchorTz,
		breachUtc,
		plannedBufferDays,
		remainingBufferDays,
		remainingMs,
		isOverdue,
		isBufferConsumed,
	};
}

export function parseLocalTimeHMToMinutes(timeHM: LocalTimeHM): number {
	const hour = Number(timeHM.slice(0, 2));
	const minute = Number(timeHM.slice(3, 5));
	return hour * 60 + minute;
}

export function isWithinNudgeWindow(
	localTimeHM: LocalTimeHM,
	windowStart: LocalTimeHM,
	windowEnd: LocalTimeHM,
): boolean {
	const current = parseLocalTimeHMToMinutes(localTimeHM);
	const start = parseLocalTimeHMToMinutes(windowStart);
	const end = parseLocalTimeHMToMinutes(windowEnd);
	if (start <= end) {
		return current >= start && current <= end;
	}
	return current >= start || current <= end;
}

export function msToIsoUtc(ms: number): IsoUtc {
	return toBrandedIsoUtc(ms);
}
