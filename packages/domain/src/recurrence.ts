import {
	addCalendarDays,
	addCalendarMonths,
	addCalendarYears,
	diffCalendarDays,
	getDeadlineAnchorLocalDate,
	getDeadlineAnchorTz,
	parsePlainDateParts,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
} from "./time.js";
import {
	parseIanaTimeZone,
	type AnchoredDeadline,
	type IanaTimeZone,
	type NextOccurrenceSpec,
	type PlainDate,
	type RecurrenceRule,
	type Task,
} from "./types.js";

const UTC_TZ: IanaTimeZone = (() => {
	const parsed = parseIanaTimeZone("UTC");
	if (!parsed.ok) {
		throw new Error("Failed to initialize UTC time zone.");
	}
	return parsed.value;
})();

function stepFromAnchor(
	baseDate: PlainDate,
	steps: number,
	rule: RecurrenceRule,
	preserveDay: number | undefined,
): PlainDate {
	const totalUnits = steps * rule.every;
	switch (rule.unit) {
		case "day":
			return addCalendarDays(baseDate, totalUnits);
		case "week":
			return addCalendarDays(baseDate, totalUnits * 7);
		case "month":
			return addCalendarMonths(baseDate, totalUnits, preserveDay);
		case "year":
			return addCalendarYears(baseDate, totalUnits, preserveDay);
	}
}

function getCurrentAnchorDate(rule: RecurrenceRule, resolved: Task): PlainDate {
	switch (rule.anchorField) {
		case "scheduled":
			return resolved.scheduled ?? rule.anchorDate;
		case "deferUntil":
			return resolved.deferUntil ?? rule.anchorDate;
		case "hardDeadline":
			return resolved.hardDeadline !== null
				? getDeadlineAnchorLocalDate(resolved.hardDeadline)
				: rule.anchorDate;
	}
}

function buildDeadlineForDate(
	date: PlainDate,
	rule: RecurrenceRule,
	resolved: Task,
): AnchoredDeadline {
	if (rule.deadlineSpec !== null) {
		if (rule.deadlineSpec.kind === "date") {
			return { kind: "date", date, tz: rule.deadlineSpec.tz };
		}
		return {
			kind: "instant",
			utc: resolveLocalDateTimeInTz(
				date,
				rule.deadlineSpec.localTimeHMS,
				rule.deadlineSpec.originTz,
			),
			originTz: rule.deadlineSpec.originTz,
		};
	}
	if (resolved.hardDeadline !== null) {
		if (resolved.hardDeadline.kind === "date") {
			return { kind: "date", date, tz: resolved.hardDeadline.tz };
		}
		const localParts = utcToLocalDateTimeInTz(
			resolved.hardDeadline.utc,
			resolved.hardDeadline.originTz,
		);
		return {
			kind: "instant",
			utc: resolveLocalDateTimeInTz(date, localParts.timeHMS, resolved.hardDeadline.originTz),
			originTz: resolved.hardDeadline.originTz,
		};
	}
	return { kind: "date", date, tz: rule.anchorTz ?? UTC_TZ };
}

export interface ComputeNextOccurrenceOptions {
	readonly completionLocalDate?: PlainDate | undefined;
}

export function computeNextOccurrence(
	rule: RecurrenceRule,
	resolved: Task,
	resolution: "Done" | "Skipped",
	todayLocal: PlainDate,
	options?: ComputeNextOccurrenceOptions,
): NextOccurrenceSpec {
	const currentAnchorDate = getCurrentAnchorDate(rule, resolved);
	const anchorParts = parsePlainDateParts(rule.anchorDate);
	let nextAnchorDate: PlainDate;

	switch (rule.mode) {
		case "StrictCalendar": {
			nextAnchorDate = stepFromAnchor(currentAnchorDate, 1, rule, anchorParts.day);
			break;
		}
		case "CatchUpCalendar": {
			const floorDate = currentAnchorDate > todayLocal ? currentAnchorDate : todayLocal;
			if (rule.unit === "day" || rule.unit === "week") {
				const stepDays = rule.unit === "day" ? rule.every : rule.every * 7;
				const gap = diffCalendarDays(floorDate, currentAnchorDate);
				const steps = gap >= 0 ? Math.floor(gap / stepDays) + 1 : 1;
				nextAnchorDate = addCalendarDays(currentAnchorDate, steps * stepDays);
			} else {
				const currentParts = parsePlainDateParts(currentAnchorDate);
				const floorParts = parsePlainDateParts(floorDate);
				let steps = 1;
				if (rule.unit === "month") {
					const monthDiff =
						(floorParts.year - currentParts.year) * 12 +
						(floorParts.month - currentParts.month);
					steps = Math.max(1, Math.floor(monthDiff / rule.every));
				} else {
					const yearDiff = floorParts.year - currentParts.year;
					steps = Math.max(1, Math.floor(yearDiff / rule.every));
				}
				let candidate = stepFromAnchor(currentAnchorDate, steps, rule, anchorParts.day);
				while (candidate <= floorDate) {
					steps += 1;
					candidate = stepFromAnchor(currentAnchorDate, steps, rule, anchorParts.day);
				}
				nextAnchorDate = candidate;
			}
			break;
		}
		case "FromCompletion": {
			let baseDate: PlainDate;
			if (resolution === "Skipped") {
				baseDate = todayLocal;
			} else if (options?.completionLocalDate !== undefined) {
				baseDate = options.completionLocalDate;
			} else if (resolved.lifecycle.status === "Done") {
				const tz =
					rule.anchorTz ??
					(resolved.hardDeadline !== null ? getDeadlineAnchorTz(resolved.hardDeadline) : UTC_TZ);
				baseDate = utcToLocalDateTimeInTz(resolved.lifecycle.completedAt, tz).date;
			} else {
				baseDate = todayLocal;
			}
			nextAnchorDate = stepFromAnchor(baseDate, 1, rule, undefined);
			break;
		}
	}

	const deferUntil =
		rule.anchorField === "deferUntil"
			? nextAnchorDate
			: rule.relativeOffsets.deferOffsetDays !== null
				? addCalendarDays(nextAnchorDate, rule.relativeOffsets.deferOffsetDays)
				: null;

	const scheduled =
		rule.anchorField === "scheduled"
			? nextAnchorDate
			: rule.relativeOffsets.scheduledOffsetDays !== null
				? addCalendarDays(nextAnchorDate, rule.relativeOffsets.scheduledOffsetDays)
				: null;

	const hardDeadline =
		rule.anchorField === "hardDeadline"
			? buildDeadlineForDate(nextAnchorDate, rule, resolved)
			: rule.relativeOffsets.deadlineOffsetDays !== null
				? buildDeadlineForDate(
						addCalendarDays(nextAnchorDate, rule.relativeOffsets.deadlineOffsetDays),
						rule,
						resolved,
					)
				: null;

	return {
		ruleId: rule.id,
		occurrenceIndex: rule.lastOccurrenceIndex + 1,
		anchorField: rule.anchorField,
		anchorDate: nextAnchorDate,
		deferUntil,
		scheduled,
		hardDeadline,
		projectId: rule.projectId,
		areaId: rule.projectId !== null ? null : rule.areaId,
		title: rule.title,
		notes: rule.notes,
		tags: rule.tags,
		priority: rule.priority,
		estimatedMinutes: rule.estimatedMinutes,
		timeboxCapMinutes: rule.timeboxCapMinutes,
		warningLeadDays: rule.warningLeadDays,
		alertLevel: rule.alertLevel,
	};
}
