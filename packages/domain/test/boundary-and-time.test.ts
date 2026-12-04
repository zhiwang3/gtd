import { describe, expect, it } from "vitest";
import {
	addCalendarDays,
	addCalendarMonths,
	addCalendarYears,
	applyProjectCommand,
	applyTaskCommand,
	asAreaId,
	asIanaTimeZone,
	asIsoUtc,
	asLocalTimeHM,
	asPlainDate,
	asProjectId,
	asRecurrenceRuleId,
	asTagSlug,
	asTaskId,
	buildTodayWindow,
	computeProjectBuffer,
	createClockContext,
	createEmptySnapshot,
	deadlineBreachUtc,
	deadlineWarningStartUtc,
	diffCalendarDays,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parseLocalTimeHM,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTagSlug,
	parseTaskId,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
} from "../src/index.js";

function must<T>(res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string } }): T {
	if (!res.ok) {
		throw new Error(res.error.message);
	}
	return res.value;
}

describe("Boundary validators & branded primitives", () => {
	it("validates all ID and tag boundaries", () => {
		expect(parseTaskId("task-1").ok).toBe(true);
		expect(asTaskId("  task-1").ok).toBe(false);
		expect(parseTaskId("").ok).toBe(false);
		expect(asProjectId("proj-1").ok).toBe(true);
		expect(parseProjectId("proj\n1").ok).toBe(false);
		expect(asAreaId("area-work").ok).toBe(true);
		expect(parseAreaId(" ").ok).toBe(false);
		expect(asRecurrenceRuleId("rule-1").ok).toBe(true);
		expect(parseRecurrenceRuleId("").ok).toBe(false);

		expect(parseTagSlug("@5min").ok).toBe(true);
		expect(asTagSlug("deep_work-1").ok).toBe(true);
		expect(parseTagSlug("UpperCase").ok).toBe(false);
		expect(parseTagSlug("has space").ok).toBe(false);
		expect(parseTagSlug("@").ok).toBe(false);
	});

	it("validates PlainDate against real Gregorian leap years and month lengths", () => {
		expect(parsePlainDate("2024-02-29").ok).toBe(true);
		expect(asPlainDate("2000-02-29").ok).toBe(true);
		expect(parsePlainDate("2023-02-29").ok).toBe(false);
		expect(parsePlainDate("1900-02-29").ok).toBe(false);
		expect(parsePlainDate("2024-04-31").ok).toBe(false);
		expect(parsePlainDate("2024-13-01").ok).toBe(false);
		expect(parsePlainDate("2024-00-10").ok).toBe(false);
		expect(parsePlainDate("2024-2-9").ok).toBe(false);
	});

	it("validates IsoUtc, IanaTimeZone, and LocalTimeHM", () => {
		expect(parseIsoUtc("2026-03-10T07:00:00Z").ok).toBe(true);
		expect(asIsoUtc("2026-03-10T07:00:00.123Z").ok).toBe(true);
		expect(parseIsoUtc("2026-03-10T07:00:00+00:00").ok).toBe(false);
		expect(parseIsoUtc("2026-02-30T00:00:00Z").ok).toBe(false);
		expect(parseIsoUtc("2026-03-10T24:00:00Z").ok).toBe(false);

		expect(parseIanaTimeZone("UTC").ok).toBe(true);
		expect(asIanaTimeZone("America/New_York").ok).toBe(true);
		expect(parseIanaTimeZone("America/Havana").ok).toBe(true);
		expect(parseIanaTimeZone("America/Argentina/Buenos_Aires").ok).toBe(true);
		expect(parseIanaTimeZone("+08:00").ok).toBe(false);
		expect(parseIanaTimeZone("EST").ok).toBe(false);
		expect(parseIanaTimeZone("Invalid/Zone").ok).toBe(false);

		expect(parseLocalTimeHM("00:00").ok).toBe(true);
		expect(asLocalTimeHM("23:59").ok).toBe(true);
		expect(parseLocalTimeHM("24:00").ok).toBe(false);
		expect(parseLocalTimeHM("9:00").ok).toBe(false);
	});
});

describe("Calendar arithmetic & DST resolution", () => {
	it("computes calendar day, month-end clamp, and leap-year additions accurately", () => {
		const jan31 = must(parsePlainDate("2026-01-31"));
		expect(addCalendarDays(jan31, 1)).toBe("2026-02-01");
		expect(addCalendarDays(jan31, -31)).toBe("2025-12-31");
		expect(addCalendarMonths(jan31, 1)).toBe("2026-02-28");
		expect(addCalendarMonths(must(parsePlainDate("2026-02-28")), 1, 31)).toBe("2026-03-31");
		expect(addCalendarMonths(must(parsePlainDate("2024-01-31")), 1, 31)).toBe("2024-02-29");
		expect(addCalendarYears(must(parsePlainDate("2024-02-29")), 1)).toBe("2025-02-28");
		expect(addCalendarYears(must(parsePlainDate("2025-02-28")), 3, 29)).toBe("2028-02-29");
		expect(diffCalendarDays(must(parsePlainDate("2026-03-01")), jan31)).toBe(29);
	});

	it("handles America/New_York spring-forward DST Gap and fall-back DST Fold", () => {
		const ny = must(parseIanaTimeZone("America/New_York"));

		// 2024-03-10 spring forward: 01:59:59 EST (-05) -> 03:00:00 EDT (-04) at 07:00:00Z.
		// Non-existent 02:30:00 must resolve to the first valid instant after the gap (03:00:00 EDT = 07:00:00Z).
		const springGap = resolveLocalDateTimeInTz(must(parsePlainDate("2024-03-10")), "02:30:00", ny);
		expect(springGap).toBe("2024-03-10T07:00:00.000Z");

		// 2024-11-03 fall back: 01:30:00 occurs twice (05:30Z EDT -04, then 06:30Z EST -05).
		// Must pick the earlier offset instant (05:30:00Z).
		const fallFold = resolveLocalDateTimeInTz(must(parsePlainDate("2024-11-03")), "01:30:00", ny);
		expect(fallFold).toBe("2024-11-03T05:30:00.000Z");

		// Positive offset DST Fold: Pacific/Auckland 2024-04-07 02:30:00 occurs at 13:30Z (+13) then 14:30Z (+12).
		const auckland = must(parseIanaTimeZone("Pacific/Auckland"));
		const aucklandFold = resolveLocalDateTimeInTz(
			must(parsePlainDate("2024-04-07")),
			"02:30:00",
			auckland,
		);
		expect(aucklandFold).toBe("2024-04-06T13:30:00.000Z");
	});

	it("handles midnight DST gap (America/Havana 2024-03-10)", () => {
		const havana = must(parseIanaTimeZone("America/Havana"));
		// On 2024-03-10, Cuba jumped 00:00 -> 01:00 (05:00:00Z).
		const resolved = resolveLocalDateTimeInTz(
			must(parsePlainDate("2024-03-10")),
			"00:00:00",
			havana,
		);
		expect(resolved).toBe("2024-03-10T05:00:00.000Z");
		const parts = utcToLocalDateTimeInTz(resolved, havana);
		expect(parts.date).toBe("2024-03-10");
		expect(parts.timeHM).toBe("01:00");
	});

	it("computes deadlineBreachUtc and deadlineWarningStartUtc in anchor tz across DST", () => {
		const ny = must(parseIanaTimeZone("America/New_York"));
		// Deadline on 2024-03-10 (EDT -04:00 at end of day -> 2024-03-11T03:59:59Z)
		const deadline = {
			kind: "date" as const,
			date: must(parsePlainDate("2024-03-10")),
			tz: ny,
		};
		expect(deadlineBreachUtc(deadline)).toBe("2024-03-11T03:59:59.000Z");
		// Warning lead 2 days -> 2024-03-08 09:00:00 EST (-05:00 -> 14:00:00Z)
		expect(deadlineWarningStartUtc(deadline, 2)).toBe("2024-03-08T14:00:00.000Z");

		// Instant deadline anchored in NY: 2024-03-10T18:00:00Z (14:00 EDT), lead 1 day -> 2024-03-09 09:00 EST (14:00Z)
		const instantDeadline = {
			kind: "instant" as const,
			utc: must(parseIsoUtc("2024-03-10T18:00:00.000Z")),
			originTz: ny,
		};
		expect(deadlineBreachUtc(instantDeadline)).toBe("2024-03-10T18:00:00.000Z");
		expect(deadlineWarningStartUtc(instantDeadline, 1)).toBe("2024-03-09T14:00:00.000Z");
	});

	it("handles westbound and eastbound dateline travel without negative buffer false positives", () => {
		const la = must(parseIanaTimeZone("America/Los_Angeles"));
		const tokyo = must(parseIanaTimeZone("Asia/Tokyo"));
		const snap = createEmptySnapshot();

		const createClock = createClockContext(must(parseIsoUtc("2026-03-01T12:00:00Z")), la);
		const projRes = applyProjectCommand(
			snap,
			{
				kind: "CreateProject",
				id: must(parseProjectId("proj-1")),
				title: "Launch",
				internalTargetDate: must(parsePlainDate("2026-03-10")),
				hardDeadline: {
					kind: "date",
					date: must(parsePlainDate("2026-03-10")),
					tz: la,
				},
			},
			createClock,
		);
		const projSnap = must(projRes).snapshot;
		const project = projSnap.projects[0]!;

		// Traveler flies west across dateline to Tokyo:
		// At 2026-03-10T16:00:00Z, Tokyo local date is 2026-03-11 (01:00 JST),
		// while LA anchor date is still 2026-03-10 (09:00 PDT) with ~15h left until breach (2026-03-11T06:59:59Z).
		const tokyoClock = createClockContext(must(parseIsoUtc("2026-03-10T16:00:00Z")), tokyo);
		expect(tokyoClock.localDate).toBe("2026-03-11");
		const buffer = computeProjectBuffer(project, tokyoClock)!;
		expect(buffer.anchorTz).toBe("America/Los_Angeles");
		expect(buffer.referenceDateInAnchorTz).toBe("2026-03-10");
		expect(buffer.remainingBufferDays).toBe(0);
		expect(buffer.isOverdue).toBe(false);

		// Commit a task in Tokyo for 2026-03-11, then fly east back to LA where localDate is 2026-03-10:
		// committedForDate (2026-03-11) > clock.localDate (2026-03-10) must surface as isAdvanceCommitment!
		const tId = must(parseTaskId("t-travel"));
		let s = must(
			applyTaskCommand(
				projSnap,
				{ kind: "CaptureTask", id: tId, title: "Travel task" },
				tokyoClock,
			),
		).snapshot;
		s = must(
			applyTaskCommand(s, { kind: "TransitionTask", taskId: tId, targetStatus: "Active" }, tokyoClock),
		).snapshot;
		s = must(
			applyTaskCommand(
				s,
				{ kind: "CommitForToday", taskId: tId, committedForDate: must(parsePlainDate("2026-03-11")) },
				tokyoClock,
			),
		).snapshot;

		const laClockSameInstant = createClockContext(must(parseIsoUtc("2026-03-10T16:00:00Z")), la);
		expect(laClockSameInstant.localDate).toBe("2026-03-10");
		const todayWin = buildTodayWindow(s, laClockSameInstant);
		expect(todayWin.items).toHaveLength(1);
		expect(todayWin.items[0]!.isAdvanceCommitment).toBe(true);
		expect(todayWin.overdueTriageItems).toHaveLength(0);
	});
});
