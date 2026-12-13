import { describe, expect, it } from "vitest";
import {
	DEFAULT_USER_SETTINGS,
	applyAreaCommand,
	applyProjectCommand,
	applyRecurrenceCommand,
	applySettingsCommand,
	applyTaskCommand,
	buildLookaheadWindow,
	buildReviewWindow,
	buildTodayWindow,
	checkDomainInvariants,
	computeNextOccurrence,
	createClockContext,
	createEmptySnapshot,
	evaluateAlertTick,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTaskId,
	type AlertDelivery,
	type AlertState,
} from "../src/index.js";

function must<T>(
	res:
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: { readonly message: string; readonly code: string } },
): T {
	if (!res.ok) {
		throw new Error(`${res.error.code}: ${res.error.message}`);
	}
	return res.value;
}

const UTC = must(parseIanaTimeZone("UTC"));
const NY = must(parseIanaTimeZone("America/New_York"));

describe("Three-mode recurrence & INV-07 series guards", () => {
	it("preserves rule anchorDate day across month-end clamp (Jan 31 -> Feb 28/29 -> Mar 31) in StrictCalendar", () => {
		const jan31Clock = createClockContext(must(parseIsoUtc("2026-01-31T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const ruleId = must(parseRecurrenceRuleId("r-rent"));
		const t1 = must(parseTaskId("rent-1"));

		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId: t1,
					title: "Pay rent",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-01-31")),
					every: 1,
					unit: "month",
				},
				jan31Clock,
			),
		).snapshot;

		// Complete Jan 31 -> Feb 28
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: t1, targetStatus: "Done" }, jan31Clock),
		).snapshot;
		const occ2 = snap.tasks.find((t) => t.occurrenceIndex === 2)!;
		expect(occ2.scheduled).toBe("2026-02-28");

		// Complete Feb 28 -> Mar 31 (NOT Mar 28!)
		const feb28Clock = createClockContext(must(parseIsoUtc("2026-02-28T10:00:00Z")), UTC);
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: occ2.id, targetStatus: "Done" },
				feb28Clock,
			),
		).snapshot;
		const occ3 = snap.tasks.find((t) => t.occurrenceIndex === 3)!;
		expect(occ3.scheduled).toBe("2026-03-31");

		// Leap year 2024: Jan 31 -> Feb 29 -> Mar 31
		const leapRule = {
			...snap.recurrenceRules[0]!,
			anchorDate: must(parsePlainDate("2024-01-31")),
		};
		const leapSpec = computeNextOccurrence(
			leapRule,
			{ ...occ2, scheduled: must(parsePlainDate("2024-01-31")) },
			"Done",
			must(parsePlainDate("2024-01-31")),
		);
		expect(leapSpec.scheduled).toBe("2024-02-29");
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("handles CatchUpCalendar early completion (> max(anchor, today)) and overdue jumps", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-01-08T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const ruleId = must(parseRecurrenceRuleId("r-weekly"));
		const t1 = must(parseTaskId("w-1"));

		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId: t1,
					title: "Weekly sync",
					mode: "CatchUpCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-01-10")),
					every: 1,
					unit: "week",
				},
				clock,
			),
		).snapshot;

		// Early completion on Jan 8 (anchor is Jan 10): next must be Jan 17, NOT Jan 10 again!
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: t1, targetStatus: "Done" }, clock),
		).snapshot;
		const occ2 = snap.tasks.find((t) => t.occurrenceIndex === 2)!;
		expect(occ2.scheduled).toBe("2026-01-17");

		// Overdue completion on Feb 02: skips Jan 24 and Jan 31, lands strictly > Feb 02 on Feb 07!
		const lateClock = createClockContext(must(parseIsoUtc("2026-02-02T10:00:00Z")), UTC);
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: occ2.id, targetStatus: "Done" },
				lateClock,
			),
		).snapshot;
		const occ3 = snap.tasks.find((t) => t.occurrenceIndex === 3)!;
		expect(occ3.scheduled).toBe("2026-02-07");
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("handles FromCompletion on Done (completion local date) vs Skipped (todayLocal) and anchorField variants", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const ruleId = must(parseRecurrenceRuleId("r-filter"));
		const t1 = must(parseTaskId("f-1"));

		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId: t1,
					title: "Replace filter",
					mode: "FromCompletion",
					anchorField: "deferUntil",
					anchorDate: must(parsePlainDate("2026-01-10")),
					every: 10,
					unit: "day",
				},
				clock,
			),
		).snapshot;

		const rule = snap.recurrenceRules[0]!;
		const resolvedDone = {
			...snap.tasks[0]!,
			lifecycle: { status: "Done" as const, completedAt: must(parseIsoUtc("2026-01-12T10:00:00Z")) },
		};
		// Done at Jan 12 with todayLocal Jan 15 -> 2026-01-22
		const doneNext = computeNextOccurrence(
			rule,
			resolvedDone,
			"Done",
			must(parsePlainDate("2026-01-15")),
		);
		expect(doneNext.deferUntil).toBe("2026-01-22");

		// Skipped with todayLocal Jan 15 -> 2026-01-25
		const skippedNext = computeNextOccurrence(
			rule,
			snap.tasks[0]!,
			"Skipped",
			must(parsePlainDate("2026-01-15")),
		);
		expect(skippedNext.deferUntil).toBe("2026-01-25");

		// Live InProgress -> Skipped transition advances series
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: t1, targetStatus: "InProgress" },
				clock,
			),
		).snapshot;
		const skipClock = createClockContext(must(parseIsoUtc("2026-01-15T10:00:00Z")), UTC);
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: t1, targetStatus: "Skipped" },
				skipClock,
			),
		).snapshot;
		const occ2 = snap.tasks.find((t) => t.occurrenceIndex === 2)!;
		expect(occ2.deferUntil).toBe("2026-01-25");

		// HardDeadline anchorField with instant time preserved
		const deadlineSpecRule = {
			...rule,
			mode: "StrictCalendar" as const,
			anchorField: "hardDeadline" as const,
			anchorDate: must(parsePlainDate("2026-03-07")),
			every: 1,
			unit: "day" as const,
			deadlineSpec: { kind: "instant" as const, localTimeHMS: "09:00:00", originTz: NY },
		};
		const nextDeadlineSpec = computeNextOccurrence(
			deadlineSpecRule,
			{
				...occ2,
				hardDeadline: {
					kind: "instant",
					utc: must(parseIsoUtc("2026-03-07T14:00:00Z")),
					originTz: NY,
				},
			},
			"Done",
			must(parsePlainDate("2026-03-07")),
		);
		// 2026-03-08 is NY spring-forward (EDT -04:00 at 09:00 -> 13:00Z, NOT 14:00Z!)
		expect(nextDeadlineSpec.hardDeadline).toEqual({
			kind: "instant",
			utc: "2026-03-08T13:00:00.000Z",
			originTz: NY,
		});
	});

	it("enforces seriesAction on Drop/SoftDelete and supersedeOpenSuccessor on Reopen without reusing occurrenceIndex", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const ruleId = must(parseRecurrenceRuleId("r-guard"));
		const t1 = must(parseTaskId("g-1"));

		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId: t1,
					title: "Series",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-01-10")),
					every: 1,
					unit: "day",
				},
				clock,
			),
		).snapshot;

		// Dropping open recurring task without seriesAction fails
		const dropMissing = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: t1, targetStatus: "Dropped", dropReason: "cancelled" },
			clock,
		);
		expect(dropMissing.ok).toBe(false);
		if (!dropMissing.ok) {
			expect(dropMissing.error.code).toBe("SERIES_ACTION_REQUIRED");
		}

		// Dropping with advance_next spawns occ #2
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: t1,
					targetStatus: "Dropped",
					dropReason: "cancelled",
					seriesAction: "advance_next",
				},
				clock,
			),
		).snapshot;
		const occ2 = snap.tasks.find((t) => t.occurrenceIndex === 2)!;
		expect(occ2.scheduled).toBe("2026-01-11");

		// Reopening occ #1 without supersedeOpenSuccessor fails
		const reopenBlocked = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: t1, targetStatus: "Active" },
			clock,
		);
		expect(reopenBlocked.ok).toBe(false);
		if (!reopenBlocked.ok) {
			expect(reopenBlocked.error.code).toBe("SUCCESSOR_CONFLICT");
		}

		// Reopening with supersedeOpenSuccessor marks occ #2 Dropped(superseded) and activates occ #1
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: t1,
					targetStatus: "Active",
					supersedeOpenSuccessor: true,
				},
				clock,
			),
		).snapshot;
		const occ2After = snap.tasks.find((t) => t.id === occ2.id)!;
		expect(occ2After.lifecycle.status).toBe("Dropped");
		if (occ2After.lifecycle.status === "Dropped") {
			expect(occ2After.lifecycle.dropReason).toBe("superseded");
		}

		// SoftDeleteTask on open recurring task without seriesAction fails, with end_series ends rule
		const delMissing = applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: t1 }, clock);
		expect(delMissing.ok).toBe(false);
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "SoftDeleteTask", taskId: t1, seriesAction: "end_series" },
				clock,
			),
		).snapshot;
		expect(snap.recurrenceRules[0]!.active).toBe(false);

		// RestoreTask restores occ #1 while rule stays at lastOccurrenceIndex === 2 (never reused)
		snap = must(applyTaskCommand(snap, { kind: "RestoreTask", taskId: t1 }, clock)).snapshot;
		expect(snap.recurrenceRules[0]!.lastOccurrenceIndex).toBe(2);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});
});

describe("Attention windows (Today, Lookahead, Review) & BatchOverdueTriage", () => {
	it("computes Today WIP warning, scheduled suggestions, overdue triage, Lookahead, and all 8 Review lists", () => {
		const d0 = createClockContext(must(parseIsoUtc("2026-01-01T10:00:00Z")), UTC);
		const d10 = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
		const d40 = createClockContext(must(parseIsoUtc("2026-02-15T10:00:00Z")), UTC);

		let snap = createEmptySnapshot();
		const pStalled = must(parseProjectId("p-stalled"));
		const pWaitOnly = must(parseProjectId("p-wait-only"));
		const pHold = must(parseProjectId("p-hold"));
		const tInbox = must(parseTaskId("t-inbox"));
		const tBrokenUp = must(parseTaskId("t-broken-up"));
		const tBrokenDown = must(parseTaskId("t-broken-down"));
		const tSomedayUp = must(parseTaskId("t-someday-up"));
		const tBlockedBySomeday = must(parseTaskId("t-blocked-someday"));
		const tAgingIp = must(parseTaskId("t-aging-ip"));
		const tAgingWait = must(parseTaskId("t-aging-wait"));
		const tHoldWait = must(parseTaskId("t-hold-wait"));
		const tWaitProj = must(parseTaskId("t-wait-proj"));
		const tWarn = must(parseTaskId("t-warn"));
		const tSched = must(parseTaskId("t-sched"));
		const tOverdue = must(parseTaskId("t-overdue"));

		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pStalled, title: "Stalled" }, d0),
		).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "CreateProject",
					id: pWaitOnly,
					title: "WaitOnly",
					internalTargetDate: must(parsePlainDate("2026-02-18")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-02-22")), tz: UTC },
				},
				d0,
			),
		).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: pHold, title: "Held", status: "OnHold" },
				d0,
			),
		).snapshot;

		// Inbox count
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tInbox, title: "Inbox item" }, d0),
		).snapshot;

		// DependencyBroken
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tBrokenUp, title: "Dropped up" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tBrokenUp, targetStatus: "Dropped", dropReason: "cancelled" },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tBrokenDown, title: "Broken down" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tBrokenDown, targetStatus: "Active" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "AddDependency", upstreamTaskId: tBrokenUp, downstreamTaskId: tBrokenDown },
				d0,
			),
		).snapshot;

		// Blocked by Someday (and Someday aging >= 14d)
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tSomedayUp, title: "Someday up" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tSomedayUp, targetStatus: "Someday" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tBlockedBySomeday, title: "Blocked by someday" },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tBlockedBySomeday, targetStatus: "Active" },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "AddDependency", upstreamTaskId: tSomedayUp, downstreamTaskId: tBlockedBySomeday },
				d0,
			),
		).snapshot;

		// Aging InProgress
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tAgingIp, title: "Aging IP" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tAgingIp, targetStatus: "Active" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tAgingIp, targetStatus: "InProgress" },
				d0,
			),
		).snapshot;

		// Aging Waiting (standalone) + OnHold Waiting (suppressed from aging!) + WaitOnly project Waiting
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tAgingWait, title: "Aging wait" }, d0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tAgingWait, targetStatus: "Waiting", waitingOn: "Bob" },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tHoldWait, title: "Hold wait", projectId: pHold },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tHoldWait, targetStatus: "Waiting", waitingOn: "Legal" },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tWaitProj, title: "Proj wait", projectId: pWaitOnly },
				d0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tWaitProj,
					targetStatus: "Waiting",
					waitingOn: "Alice",
					followUpAt: must(parseIsoUtc("2026-02-20T12:00:00Z")),
				},
				d0,
			),
		).snapshot;

		// Lookahead warningLead & scheduled & overdue committed
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tWarn,
					title: "Tax prep",
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-02-25")), tz: UTC },
					warningLeadDays: 12,
				},
				d10,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tWarn, targetStatus: "Active" }, d10),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tSched, title: "Sched today", scheduled: d40.localDate },
				d10,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tSched, targetStatus: "Active" }, d10),
		).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tOverdue, title: "Overdue" }, d10),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tOverdue, targetStatus: "Active" }, d10),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CommitForToday", taskId: tOverdue, committedForDate: d10.localDate },
				d10,
			),
		).snapshot;

		const review = buildReviewWindow(snap, d40);
		expect(review.stalledProjects.map((p) => p.id)).toEqual([pStalled]);
		expect(review.waitingOnlyProjects.map((w) => w.project.id)).toEqual([pWaitOnly]);
		expect(review.waitingOnlyProjects[0]!.earliestFollowUpAt).toBe("2026-02-20T12:00:00Z");
		expect(review.dependencyBrokenTasks.map((t) => t.id)).toEqual([tBrokenDown]);
		expect(review.blockedBySomedayTasks.map((t) => t.id)).toEqual([tBlockedBySomeday]);
		expect(review.agingInProgressTasks.map((a) => a.task.id)).toEqual([tAgingIp]);
		expect(review.agingWaitingTasks.map((a) => a.task.id)).toContain(tAgingWait);
		expect(review.agingWaitingTasks.map((a) => a.task.id)).not.toContain(tHoldWait);
		expect(review.dueSomedayTasks.map((a) => a.task.id)).toEqual([tSomedayUp]);
		expect(review.inboxCount).toBe(1);

		const lookahead = buildLookaheadWindow(snap, d40);
		expect(lookahead.warningLeadItems.map((w) => w.task.id)).toEqual([tWarn]);
		expect(lookahead.warningLeadItems[0]!.isActiveNow).toBe(true);
		expect(lookahead.hardDeadlineItems.map((h) => h.task.id)).toEqual([tWarn]);
		// Today's scheduled task tSched stays in Today Due Today, excluded from Lookahead
		expect(lookahead.scheduledItems).toHaveLength(0);
		expect(lookahead.waitingFollowUpItems.map((f) => f.task.id)).toEqual([tWaitProj]);
		expect(lookahead.projectBuffers).toHaveLength(1);
		expect(lookahead.projectBuffers[0]!.projectId).toBe(pWaitOnly);

		const todayWin = buildTodayWindow(snap, d40);
		expect(todayWin.scheduledDueItems.map((s) => s.task.id)).toEqual([tSched]);
		expect(todayWin.scheduledDueItems[0]!.dueKind).toBe("scheduled");
		expect(todayWin.overdueTriageItems.map((o) => o.task.id)).toEqual([tOverdue]);
		expect(todayWin.overdueTriageItems[0]!.overdueKind).toBe("scheduled");

		// BatchOverdueTriage clears overdue commit
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "BatchOverdueTriage",
					items: [{ taskId: tOverdue, action: { kind: "reschedule", committedForDate: d40.localDate } }],
				},
				d40,
			),
		).snapshot;
		expect(buildTodayWindow(snap, d40).overdueTriageItems).toHaveLength(0);

		// Soft WIP warning when Today count > todayWipCap
		snap = must(applySettingsCommand(snap, { kind: "UpdateSettings", todayWipCap: 1 }, d40)).snapshot;
		const wipWin = buildTodayWindow(snap, d40);
		expect(wipWin.wipCount).toBe(2);
		expect(wipWin.wipExceeded).toBe(true);
	});

	it("excludes Inbox from Today & Lookahead, separates Due Today / Overdue Triage by dueKind/overdueKind, and isolates Waiting in Lookahead", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-03-10T12:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const pHold = must(parseProjectId("p-hold-w"));
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pHold, title: "Held", status: "OnHold" }, clock),
		).snapshot;

		// 1. Inbox tasks with scheduled/hardDeadline/committedForDate (past, today, future) must NEVER leak into Today or Lookahead
		const tInboxToday = must(parseTaskId("t-inbox-today"));
		const tInboxFuture = must(parseTaskId("t-inbox-future"));
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tInboxToday,
					title: "Inbox today",
					scheduled: must(parsePlainDate("2026-03-10")),
					committedForDate: must(parsePlainDate("2026-03-09")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-10")), tz: UTC },
				},
				clock,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tInboxFuture,
					title: "Inbox future",
					scheduled: must(parsePlainDate("2026-03-12")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-14")), tz: UTC },
					warningLeadDays: 3,
				},
				clock,
			),
		).snapshot;

		// 2. Due Today items: scheduled, hardDeadline (instant later today), waitingFollowUp (later today), plus deduplication
		const tDueSched = must(parseTaskId("t-due-sched"));
		const tDueDeadline = must(parseTaskId("t-due-dl"));
		const tDueBoth = must(parseTaskId("t-due-both"));
		const tDueWait = must(parseTaskId("t-due-wait"));

		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tDueSched, title: "Due sched", scheduled: must(parsePlainDate("2026-03-10")) },
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDueSched, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tDueDeadline,
					title: "Due deadline",
					hardDeadline: { kind: "instant", utc: must(parseIsoUtc("2026-03-10T18:00:00Z")), originTz: UTC },
				},
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDueDeadline, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tDueBoth,
					title: "Due both",
					scheduled: must(parsePlainDate("2026-03-10")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-10")), tz: UTC },
				},
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDueBoth, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tDueWait, title: "Due wait" }, clock),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tDueWait,
					targetStatus: "Waiting",
					waitingOn: "Vendor",
					followUpAt: must(parseIsoUtc("2026-03-10T17:00:00Z")),
				},
				clock,
			),
		).snapshot;

		// 3. Overdue items: waitingFollowUp (earlier today), hardDeadline (instant earlier today), scheduled (past)
		const tOvWait = must(parseTaskId("t-ov-wait"));
		const tOvDeadline = must(parseTaskId("t-ov-dl"));
		const tOvSched = must(parseTaskId("t-ov-sched"));
		const tPausedWait = must(parseTaskId("t-paused-wait"));

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tOvWait, title: "Ov wait" }, clock)).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tOvWait,
					targetStatus: "Waiting",
					waitingOn: "Bob",
					followUpAt: must(parseIsoUtc("2026-03-10T09:00:00Z")),
				},
				clock,
			),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tOvDeadline,
					title: "Ov deadline",
					scheduled: must(parsePlainDate("2026-03-10")),
					hardDeadline: { kind: "instant", utc: must(parseIsoUtc("2026-03-10T10:00:00Z")), originTz: UTC },
				},
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tOvDeadline, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tOvSched, title: "Ov sched", scheduled: must(parsePlainDate("2026-03-08")) },
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tOvSched, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tPausedWait, title: "Paused wait", projectId: pHold }, clock),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tPausedWait,
					targetStatus: "Waiting",
					waitingOn: "Paused",
					followUpAt: must(parseIsoUtc("2026-03-08T10:00:00Z")),
				},
				clock,
			),
		).snapshot;

		// 4. Future items & Waiting isolation in Lookahead
		const tFutActive = must(parseTaskId("t-fut-active"));
		const tFutWait = must(parseTaskId("t-fut-wait"));
		const tTodayCommitWithFutDl = must(parseTaskId("t-commit-today-fut-dl"));

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tFutActive,
					title: "Fut active",
					scheduled: must(parsePlainDate("2026-03-12")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-14")), tz: UTC },
					warningLeadDays: 5,
				},
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tFutActive, targetStatus: "Active" }, clock)).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tFutWait,
					title: "Fut wait",
					scheduled: must(parsePlainDate("2026-03-12")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-14")), tz: UTC },
					warningLeadDays: 5,
				},
				clock,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tFutWait,
					targetStatus: "Waiting",
					waitingOn: "Alice",
					followUpAt: must(parseIsoUtc("2026-03-13T10:00:00Z")),
				},
				clock,
			),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tTodayCommitWithFutDl,
					title: "Committed today",
					committedForDate: clock.localDate,
					scheduled: must(parsePlainDate("2026-03-12")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-14")), tz: UTC },
				},
				clock,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayCommitWithFutDl, targetStatus: "Active" }, clock)).snapshot;

		const today = buildTodayWindow(snap, clock);
		// Inbox never appears anywhere in Today
		const allTodayIds = [
			...today.items.map((x) => x.task.id),
			...today.scheduledDueItems.map((x) => x.task.id),
			...today.overdueTriageItems.map((x) => x.task.id),
		];
		expect(allTodayIds).not.toContain(tInboxToday);
		expect(allTodayIds).not.toContain(tInboxFuture);
		expect(allTodayIds).not.toContain(tPausedWait);

		expect(today.items.map((x) => x.task.id)).toEqual([tTodayCommitWithFutDl]);

		const dueById = new Map(today.scheduledDueItems.map((x) => [x.task.id, x]));
		expect(dueById.size).toBe(4);
		expect(dueById.get(tDueSched)?.dueKind).toBe("scheduled");
		expect(dueById.get(tDueDeadline)?.dueKind).toBe("hardDeadline");
		expect(dueById.get(tDueBoth)?.dueKind).toBe("hardDeadline");
		expect(dueById.get(tDueWait)?.dueKind).toBe("waitingFollowUp");
		// Overdue task tOvDeadline (with scheduled=today too) must NOT duplicate into scheduledDueItems
		expect(dueById.has(tOvDeadline)).toBe(false);

		const ovById = new Map(today.overdueTriageItems.map((x) => [x.task.id, x]));
		expect(ovById.size).toBe(3);
		expect(ovById.get(tOvWait)?.overdueKind).toBe("waitingFollowUp");
		expect(ovById.get(tOvWait)?.daysOverdue).toBe(1);
		expect(ovById.get(tOvDeadline)?.overdueKind).toBe("hardDeadline");
		expect(ovById.get(tOvDeadline)?.daysOverdue).toBe(1);
		expect(ovById.get(tOvSched)?.overdueKind).toBe("scheduled");
		expect(ovById.get(tOvSched)?.daysOverdue).toBe(2);

		const look = buildLookaheadWindow(snap, clock);
		// Future only: no Inbox, no Today, no Overdue, and Waiting ONLY in waitingFollowUpItems
		expect(look.scheduledItems.map((x) => x.task.id)).toEqual([tFutActive]);
		expect(look.hardDeadlineItems.map((x) => x.task.id)).toEqual([tFutActive]);
		expect(look.warningLeadItems.map((x) => x.task.id)).toEqual([tFutActive]);
		expect(look.waitingFollowUpItems.map((x) => x.task.id)).toEqual([tFutWait]);

		// BatchOverdueTriage reschedule extensions:
		// - tOvWait -> committedForDate today activates Waiting -> Active & moves to today.items
		// - tOvDeadline -> reschedule hardDeadline to future removes from overdue and moves to Lookahead
		// - tOvSched -> committedForDate today clears stale past scheduled date
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "BatchOverdueTriage",
					items: [
						{ taskId: tOvWait, action: { kind: "reschedule", committedForDate: clock.localDate } },
						{
							taskId: tOvDeadline,
							action: {
								kind: "reschedule",
								committedForDate: null,
								scheduled: null,
								hardDeadline: { kind: "date", date: must(parsePlainDate("2026-03-15")), tz: UTC },
							},
						},
						{ taskId: tOvSched, action: { kind: "reschedule", committedForDate: clock.localDate } },
					],
				},
				clock,
			),
		).snapshot;

		const updatedOvWait = snap.tasks.find((t) => t.id === tOvWait)!;
		expect(updatedOvWait.lifecycle.status).toBe("Active");
		expect(updatedOvWait.committedForDate).toBe("2026-03-10");
		const updatedOvSched = snap.tasks.find((t) => t.id === tOvSched)!;
		expect(updatedOvSched.scheduled).toBeNull();
		expect(buildTodayWindow(snap, clock).overdueTriageItems).toHaveLength(0);
		expect(buildLookaheadWindow(snap, clock).hardDeadlineItems.map((h) => h.task.id)).toContain(tOvDeadline);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("supports RestoreTask restoreToInbox (including closed projects & recurrence INV-07) and RecurrenceRule Update/SoftDelete", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-03-10T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const pClosed = must(parseProjectId("p-closed"));
		const tInClosed = must(parseTaskId("t-in-closed"));

		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pClosed, title: "Closed Proj" }, clock),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tInClosed,
					title: "Recalled item",
					projectId: pClosed,
					committedForDate: clock.localDate,
				},
				clock,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tInClosed, targetStatus: "Active" }, clock),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tInClosed, targetStatus: "Done" }, clock),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "TransitionProject", projectId: pClosed, targetStatus: "Completed" }, clock),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: tInClosed }, clock)).snapshot;

		// Recall to Inbox detaches closed project, clears committedForDate, and enters Inbox
		const recallRes = must(
			applyTaskCommand(snap, { kind: "RestoreTask", taskId: tInClosed, restoreToInbox: true }, clock),
		);
		snap = recallRes.snapshot;
		const recalled = snap.tasks.find((t) => t.id === tInClosed)!;
		expect(recalled.deletedAt).toBeNull();
		expect(recalled.lifecycle.status).toBe("Inbox");
		expect(recalled.projectId).toBeNull();
		expect(recalled.committedForDate).toBeNull();
		expect(recalled.alertEpoch).toBe(1);
		expect(checkDomainInvariants(snap).ok).toBe(true);

		// Recurrence rule toggle & soft delete
		const rId = must(parseRecurrenceRuleId("r-toggle"));
		const rT1 = must(parseTaskId("rt-1"));
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rId,
					firstTaskId: rT1,
					title: "Toggleable",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: clock.localDate,
					every: 1,
					unit: "day",
				},
				clock,
			),
		).snapshot;

		const pausedRes = must(
			applyRecurrenceCommand(snap, { kind: "UpdateRecurrenceRule", ruleId: rId, active: false }, clock),
		);
		snap = pausedRes.snapshot;
		expect(snap.recurrenceRules[0]!.active).toBe(false);
		expect(pausedRes.events[0]!.eventType).toBe("RecurrenceRuleUpdated");

		const resumedRes = must(
			applyRecurrenceCommand(snap, { kind: "UpdateRecurrenceRule", ruleId: rId, active: true }, clock),
		);
		snap = resumedRes.snapshot;
		expect(snap.recurrenceRules[0]!.active).toBe(true);

		const delRuleRes = must(
			applyRecurrenceCommand(snap, { kind: "SoftDeleteRecurrenceRule", ruleId: rId }, clock),
		);
		snap = delRuleRes.snapshot;
		expect(snap.recurrenceRules[0]!.active).toBe(false);
		expect(snap.recurrenceRules[0]!.deletedAt).toBe(clock.nowUtc);
		expect(delRuleRes.events[0]!.eventType).toBe("RecurrenceRuleSoftDeleted");

		// Completing existing occurrence after rule soft-delete does NOT spawn occ #2
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: rT1, targetStatus: "Done" }, clock),
		).snapshot;
		expect(snap.tasks.filter((t) => t.recurrenceRuleId === rId)).toHaveLength(1);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("supports full UpdateRecurrenceRule editing, validation, and INV-01 areaId with projectId", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-03-10T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const areaId = must(parseAreaId("a-edit"));
		const projId = must(parseProjectId("p-edit"));
		const standaloneRuleId = must(parseRecurrenceRuleId("r-edit-standalone"));
		const standaloneTaskId = must(parseTaskId("t-edit-1"));
		const projRuleId = must(parseRecurrenceRuleId("r-edit-proj"));
		const projTaskId = must(parseTaskId("t-edit-proj-1"));

		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaId, name: "Health" }, clock)).snapshot;
		snap = must(applyProjectCommand(snap, { kind: "CreateProject", id: projId, title: "Ops" }, clock)).snapshot;
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: standaloneRuleId,
					firstTaskId: standaloneTaskId,
					title: "Old title",
					notes: "Old notes",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-03-10")),
					every: 1,
					unit: "day",
				},
				clock,
			),
		).snapshot;

		// No-op update leaves version unchanged and emits no events
		const noopRes = must(
			applyRecurrenceCommand(snap, { kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId }, clock),
		);
		expect(noopRes.events).toHaveLength(0);
		expect(noopRes.snapshot.recurrenceRules[0]!.version).toBe(1);

		// Validation checks
		const emptyTitleRes = applyRecurrenceCommand(
			snap,
			{ kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId, title: "   " },
			clock,
		);
		expect(emptyTitleRes.ok).toBe(false);
		if (!emptyTitleRes.ok) {
			expect(emptyTitleRes.error.code).toBe("INVALID_INPUT");
			expect(emptyTitleRes.error.field).toBe("title");
		}

		const ctrlTitleRes = applyRecurrenceCommand(
			snap,
			{ kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId, title: "Bad\nTitle" },
			clock,
		);
		expect(ctrlTitleRes.ok).toBe(false);
		if (!ctrlTitleRes.ok) {
			expect(ctrlTitleRes.error.code).toBe("INVALID_INPUT");
			expect(ctrlTitleRes.error.field).toBe("title");
		}

		const badEveryRes = applyRecurrenceCommand(
			snap,
			{ kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId, every: 0 },
			clock,
		);
		expect(badEveryRes.ok).toBe(false);
		if (!badEveryRes.ok) {
			expect(badEveryRes.error.code).toBe("INVALID_INPUT");
			expect(badEveryRes.error.field).toBe("every");
		}

		const missingAreaRes = applyRecurrenceCommand(
			snap,
			{ kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId, areaId: must(parseAreaId("a-missing")) },
			clock,
		);
		expect(missingAreaRes.ok).toBe(false);
		if (!missingAreaRes.ok) {
			expect(missingAreaRes.error.code).toBe("NOT_FOUND");
			expect(missingAreaRes.error.field).toBe("areaId");
		}

		// Full field edit on standalone rule
		const nextAnchorDate = must(parsePlainDate("2026-03-15"));
		const editedRes = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "UpdateRecurrenceRule",
					ruleId: standaloneRuleId,
					title: "  Evening walk  ",
					notes: "30 min brisk pace\noutside",
					mode: "FromCompletion",
					anchorField: "deferUntil",
					anchorDate: nextAnchorDate,
					every: 2,
					unit: "week",
					areaId,
					alertLevel: "Nudge",
					active: true,
				},
				clock,
			),
		);
		snap = editedRes.snapshot;
		const editedRule = snap.recurrenceRules.find((r) => r.id === standaloneRuleId)!;
		expect(editedRule.title).toBe("Evening walk");
		expect(editedRule.notes).toBe("30 min brisk pace\noutside");
		expect(editedRule.mode).toBe("FromCompletion");
		expect(editedRule.anchorField).toBe("deferUntil");
		expect(editedRule.anchorDate).toBe(nextAnchorDate);
		expect(editedRule.every).toBe(2);
		expect(editedRule.unit).toBe("week");
		expect(editedRule.areaId).toBe(areaId);
		expect(editedRule.alertLevel).toBe("Nudge");
		expect(editedRule.active).toBe(true);
		expect(editedRule.version).toBe(2);
		expect(editedRes.events[0]!.eventType).toBe("RecurrenceRuleUpdated");

		// Next occurrence inherits updated rule properties
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: standaloneTaskId, targetStatus: "Done" }, clock),
		).snapshot;
		const occ2 = snap.tasks.find((t) => t.recurrenceRuleId === standaloneRuleId && t.occurrenceIndex === 2)!;
		expect(occ2.title).toBe("Evening walk");
		expect(occ2.notes).toBe("30 min brisk pace\noutside");
		expect(occ2.areaId).toBe(areaId);
		expect(occ2.alertLevel).toBe("Nudge");
		expect(occ2.deferUntil).toBe(must(parsePlainDate("2026-03-24")));

		// Clearing areaId back to null works
		snap = must(
			applyRecurrenceCommand(
				snap,
				{ kind: "UpdateRecurrenceRule", ruleId: standaloneRuleId, areaId: null },
				clock,
			),
		).snapshot;
		expect(snap.recurrenceRules.find((r) => r.id === standaloneRuleId)!.areaId).toBeNull();

		// INV-01: rule attached to a project forces areaId = null (mirroring UpdateTask)
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: projRuleId,
					firstTaskId: projTaskId,
					title: "Project rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: clock.localDate,
					every: 1,
					unit: "week",
					projectId: projId,
				},
				clock,
			),
		).snapshot;
		const projEdited = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "UpdateRecurrenceRule",
					ruleId: projRuleId,
					title: "Project rule v2",
					areaId,
				},
				clock,
			),
		);
		snap = projEdited.snapshot;
		const updatedProjRule = snap.recurrenceRules.find((r) => r.id === projRuleId)!;
		expect(updatedProjRule.title).toBe("Project rule v2");
		expect(updatedProjRule.projectId).toBe(projId);
		expect(updatedProjRule.areaId).toBeNull();
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});
});

describe("Deterministic alert tick, alertEpoch, and Wake Coalescing", () => {
	it("fires Critical ladder, coalesces missed steps after sleep, and resets on Ack / alertEpoch bump", () => {
		const aWork = must(parseAreaId("a-work"));
		const aLife = must(parseAreaId("a-life"));
		const tCrit = must(parseTaskId("t-crit"));
		const tNudge = must(parseTaskId("t-nudge"));
		const tSomeday = must(parseTaskId("t-someday"));

		const tStart = createClockContext(must(parseIsoUtc("2026-01-10T08:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: aWork, name: "Work" }, tStart)).snapshot;
		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: aLife, name: "Life" }, tStart)).snapshot;
		// Enable vacationMode AND focus on aWork while Critical task is in aLife -> Critical must STILL pierce!
		snap = must(
			applySettingsCommand(
				snap,
				{ kind: "UpdateSettings", activeAreaId: aWork, vacationMode: true },
				tStart,
			),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tCrit,
					title: "Critical Server Cert",
					areaId: aLife,
					alertLevel: "Critical",
					hardDeadline: {
						kind: "instant",
						utc: must(parseIsoUtc("2026-01-10T10:00:00Z")),
						originTz: UTC,
					},
				},
				tStart,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tCrit, targetStatus: "Active" }, tStart),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tNudge,
					title: "Call dentist",
					areaId: aWork,
					alertLevel: "Nudge",
					scheduled: must(parsePlainDate("2026-01-10")),
				},
				tStart,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tNudge, targetStatus: "Active" }, tStart),
		).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tSomeday,
					title: "Someday nudge suppressed",
					areaId: aWork,
					alertLevel: "Nudge",
					scheduled: must(parsePlainDate("2026-01-10")),
				},
				tStart,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tSomeday, targetStatus: "Someday" },
				tStart,
			),
		).snapshot;

		// At 10:00:00Z -> step 0 Critical pierces vacationMode & activeAreaId! Nudge suppressed by vacationMode.
		const c1000 = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
		const d0 = evaluateAlertTick(snap, [], c1000);
		expect(d0).toHaveLength(1);
		expect(d0[0]!.taskId).toBe(tCrit);
		expect(d0[0]!.escalationStep).toBe(0);
		expect(d0[0]!.piercesSuppression).toBe(true);

		const deliveries: AlertDelivery[] = [
			{
				taskId: tCrit,
				triggerKind: "HardDeadline",
				alertEpoch: 0,
				anchorKey: d0[0]!.anchorKey,
				snoozeCount: 0,
				escalationStep: 0,
				deliveryStatus: "sent",
				attemptCount: 1,
				sentAt: must(parseIsoUtc("2026-01-10T10:00:00Z")),
				lastError: null,
			},
		];

		// Simulate device sleep until 10:45:00Z (steps 1 (+5m), 2 (+15m), 3 (+30m) all missed!):
		// Wake Coalescing collapses [1, 2, 3] into a SINGLE step 3 dispatch with coalescedSteps=[1,2],
		// and schedules next step 4 (+30m delta from 10:45 -> 11:15:00Z)!
		const c1045 = createClockContext(must(parseIsoUtc("2026-01-10T10:45:00Z")), UTC);
		const dWake = evaluateAlertTick(snap, [], c1045, deliveries);
		expect(dWake).toHaveLength(1);
		expect(dWake[0]!.escalationStep).toBe(3);
		expect(dWake[0]!.coalescedSteps).toEqual([1, 2]);
		expect(dWake[0]!.nextStepDueAtUtc).toBe("2026-01-10T11:15:00.000Z");

		// Record step 3 sent at 10:45 -> at 11:00 (only 15m after wake), step 4 is NOT yet due!
		deliveries.push({
			taskId: tCrit,
			triggerKind: "HardDeadline",
			alertEpoch: 0,
			anchorKey: dWake[0]!.anchorKey,
			snoozeCount: 0,
			escalationStep: 3,
			deliveryStatus: "sent",
			attemptCount: 1,
			sentAt: must(parseIsoUtc("2026-01-10T10:45:00Z")),
			lastError: null,
		});
		const c1100 = createClockContext(must(parseIsoUtc("2026-01-10T11:00:00Z")), UTC);
		expect(evaluateAlertTick(snap, [], c1100, deliveries)).toHaveLength(0);

		// At 11:15:00Z -> step 4 fires; Ack silences epoch 0; Done -> Active bumps alertEpoch to 1 -> fires again!
		const c1115 = createClockContext(must(parseIsoUtc("2026-01-10T11:15:00Z")), UTC);
		const dStep4 = evaluateAlertTick(snap, [], c1115, deliveries);
		expect(dStep4).toHaveLength(1);
		expect(dStep4[0]!.escalationStep).toBe(4);

		const ackedStates: AlertState[] = [
			{
				taskId: tCrit,
				triggerKind: "HardDeadline",
				alertEpoch: 0,
				anchorKey: dStep4[0]!.anchorKey,
				ackedAt: must(parseIsoUtc("2026-01-10T11:16:00Z")),
				snoozedUntil: null,
				snoozeCount: 0,
			},
		];
		expect(evaluateAlertTick(snap, ackedStates, c1115, deliveries)).toHaveLength(0);

		// Complete and reopen -> alertEpoch increments from 0 to 1 -> old Ack no longer silences!
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tCrit, targetStatus: "Done" }, c1115),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tCrit, targetStatus: "Active" }, c1115),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === tCrit)!.alertEpoch).toBe(1);
		const dReopened = evaluateAlertTick(snap, ackedStates, c1115, deliveries);
		expect(dReopened).toHaveLength(1);
		expect(dReopened[0]!.alertEpoch).toBe(1);

		// Turn off vacationMode -> Nudge fires regardless of local clock (no quiet-hours restriction), Someday still suppressed
		snap = must(
			applySettingsCommand(snap, { kind: "UpdateSettings", vacationMode: false }, c1115),
		).snapshot;
		const dNudgeIn = evaluateAlertTick(snap, ackedStates, c1115, deliveries);
		expect(dNudgeIn.some((d) => d.taskId === tNudge && d.triggerKind === "ScheduledDue")).toBe(true);
		expect(dNudgeIn.some((d) => d.taskId === tSomeday)).toBe(false);

		const c2200 = createClockContext(must(parseIsoUtc("2026-01-10T22:00:00Z")), UTC);
		const dNudgeOut = evaluateAlertTick(snap, ackedStates, c2200, deliveries);
		expect(dNudgeOut.some((d) => d.taskId === tNudge && d.triggerKind === "ScheduledDue")).toBe(true);
		expect(dNudgeOut.some((d) => d.taskId === tSomeday)).toBe(false);

		// Snooze silences until snoozedUntil, then restarts escalation cleanly under snoozeCount=1
		const snoozeState: AlertState[] = [
			{
				taskId: tCrit,
				triggerKind: "HardDeadline",
				alertEpoch: 1,
				anchorKey: dReopened[0]!.anchorKey,
				ackedAt: null,
				snoozedUntil: must(parseIsoUtc("2026-01-10T12:00:00Z")),
				snoozeCount: 1,
			},
		];
		expect(evaluateAlertTick(snap, snoozeState, c1115, deliveries).some((d) => d.taskId === tCrit)).toBe(false);
		const c1200 = createClockContext(must(parseIsoUtc("2026-01-10T12:00:00Z")), UTC);
		const dAfterSnooze = evaluateAlertTick(snap, snoozeState, c1200, deliveries).filter(
			(d) => d.taskId === tCrit,
		);
		expect(dAfterSnooze).toHaveLength(1);
		expect(dAfterSnooze[0]!.snoozeCount).toBe(1);
		expect(dAfterSnooze[0]!.escalationStep).toBe(0);
	});

	it("handles Project closing recurrenceDisposition detach & end_series", () => {
		const clock = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();
		const pId = must(parseProjectId("proj-rec"));
		const rId = must(parseRecurrenceRuleId("rule-proj"));
		const t1 = must(parseTaskId("t-rec-1"));

		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pId, title: "Ops" }, clock),
		).snapshot;
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rId,
					firstTaskId: t1,
					title: "Ops audit",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-01-10")),
					every: 1,
					unit: "week",
					projectId: pId,
				},
				clock,
			),
		).snapshot;

		// Closing project without recurrenceDisposition must fail
		const missingRec = applyProjectCommand(
			snap,
			{
				kind: "TransitionProject",
				projectId: pId,
				targetStatus: "Completed",
				childDisposition: "complete_remaining",
			},
			clock,
		);
		expect(missingRec.ok).toBe(false);

		// Detaching rule while completing project leaves rule active standalone & next occurrence detached
		const detachedRes = must(
			applyProjectCommand(
				snap,
				{
					kind: "TransitionProject",
					projectId: pId,
					targetStatus: "Completed",
					childDisposition: "complete_remaining",
					recurrenceDisposition: "detach",
				},
				clock,
			),
		);
		expect(detachedRes.snapshot.recurrenceRules[0]!.projectId).toBeNull();
		const occ2 = detachedRes.snapshot.tasks.find((t) => t.occurrenceIndex === 2)!;
		expect(occ2.projectId).toBeNull();
		expect(checkDomainInvariants(detachedRes.snapshot).ok).toBe(true);
	});

	it("defaults defaultAlertLevel to Silent and fires Nudge alerts outside 09:00-21:00 without quiet-hours suppression", () => {
		expect(DEFAULT_USER_SETTINGS.defaultAlertLevel).toBe("Silent");

		const c0300 = createClockContext(must(parseIsoUtc("2026-01-10T03:00:00Z")), UTC);
		const c2330 = createClockContext(must(parseIsoUtc("2026-01-10T23:30:00Z")), UTC);
		let snap = createEmptySnapshot();
		const tDefault = must(parseTaskId("t-default-alert"));
		const tNightNudge = must(parseTaskId("t-night-nudge"));
		const tHoldProj = must(parseProjectId("p-hold-nudge"));
		const tHeldNudge = must(parseTaskId("t-held-nudge"));

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tDefault,
					title: "Default alert task",
					scheduled: must(parsePlainDate("2026-01-10")),
				},
				c0300,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDefault, targetStatus: "Active" }, c0300),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === tDefault)!.alertLevel).toBe("Silent");

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tNightNudge,
					title: "Late night nudge",
					alertLevel: "Nudge",
					scheduled: must(parsePlainDate("2026-01-10")),
				},
				c0300,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tNightNudge, targetStatus: "Active" }, c0300),
		).snapshot;

		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: tHoldProj, title: "Held project", status: "OnHold" },
				c0300,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tHeldNudge,
					title: "Held project nudge",
					projectId: tHoldProj,
					alertLevel: "Nudge",
					scheduled: must(parsePlainDate("2026-01-10")),
				},
				c0300,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tHeldNudge, targetStatus: "Active" }, c0300),
		).snapshot;

		const d0300 = evaluateAlertTick(snap, [], c0300);
		expect(d0300.map((d) => d.taskId)).toEqual([tNightNudge]);

		const d2330 = evaluateAlertTick(snap, [], c2330);
		expect(d2330.map((d) => d.taskId)).toEqual([tNightNudge]);
	});
});

describe("MECE Review pools, 14d somedayReviewDays, & resetWaitingSince", () => {
	it("defaults somedayReviewDays to 14 and computes MECE Review pools, project activity aging, and resetWaitingSince", () => {
		expect(DEFAULT_USER_SETTINGS.somedayReviewDays).toBe(14);
		expect(DEFAULT_USER_SETTINGS.inProgressAgingDays).toBe(7);
		expect(DEFAULT_USER_SETTINGS.waitingAgingDays).toBe(7);

		const d0 = createClockContext(must(parseIsoUtc("2026-01-01T10:00:00Z")), UTC);
		const d5 = createClockContext(must(parseIsoUtc("2026-01-06T10:00:00Z")), UTC);
		const d8 = createClockContext(must(parseIsoUtc("2026-01-09T10:00:00Z")), UTC);
		const d13 = createClockContext(must(parseIsoUtc("2026-01-14T10:00:00Z")), UTC);
		const d14 = createClockContext(must(parseIsoUtc("2026-01-15T10:00:00Z")), UTC);

		let snap = createEmptySnapshot();

		// Timeline tasks that MUST be excluded from activePoolTasks / waitingPoolTasks (MECE)
		const tTodayCommit = must(parseTaskId("t-today-commit"));
		const tTodayDue = must(parseTaskId("t-today-due"));
		const tTodayOverdue = must(parseTaskId("t-today-overdue"));
		const tTodayIp = must(parseTaskId("t-today-ip"));
		const tLookSched = must(parseTaskId("t-look-sched"));
		const tLookWarn = must(parseTaskId("t-look-warn"));
		const tLookWait = must(parseTaskId("t-look-wait"));

		// Standalone Active pool tasks (not in Today or Lookahead)
		const tPoolActAgingP2 = must(parseTaskId("t-pool-act-aging-p2"));
		const tPoolActAgingP1 = must(parseTaskId("t-pool-act-aging-p1"));
		const tPoolActFresh = must(parseTaskId("t-pool-act-fresh"));
		const tPoolActFarSched = must(parseTaskId("t-pool-act-far"));

		// Standalone Waiting pool tasks
		const tPoolWaitAging = must(parseTaskId("t-pool-wait-aging"));
		const tPoolWaitFresh = must(parseTaskId("t-pool-wait-fresh"));

		// Projects:
		// 1) Active project whose project.updatedAt is old (d0), but child updated at d13 (1d old -> NOT aging)
		// 2) Active project whose project.updatedAt and child.updatedAt are old (d0 -> 14d old -> aging)
		// 3) Waiting-only project (aging >= 7d)
		// 4) OnHold project with an Active Ready child (must NOT enter activePoolTasks or activePoolProjects; enters inactivePoolProjects)
		const pActiveFreshChild = must(parseProjectId("p-act-fresh-child"));
		const pActiveAging = must(parseProjectId("p-act-aging"));
		const pWaitOnly = must(parseProjectId("p-wait-only-mece"));
		const pOnHold = must(parseProjectId("p-on-hold-mece"));

		// Someday tasks & inactive recurrence rule
		const tSomedayNew = must(parseTaskId("t-someday-new"));
		const tSomedayReviewed = must(parseTaskId("t-someday-reviewed"));
		const rPaused = must(parseRecurrenceRuleId("r-paused"));
		const rPausedTask = must(parseTaskId("t-rpaused-1"));
		const rActive = must(parseRecurrenceRuleId("r-active"));
		const rActiveTask = must(parseTaskId("t-ractive-1"));

		// Create projects at d0
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pActiveFreshChild, title: "Active Fresh Child" }, d0),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pActiveAging, title: "Active Aging" }, d0),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pWaitOnly, title: "Waiting Only" }, d0),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pOnHold, title: "Held Proj", status: "OnHold" }, d0),
		).snapshot;

		// Timeline tasks
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tTodayCommit, title: "Committed", committedForDate: d14.localDate }, d0),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayCommit, targetStatus: "Active" }, d0)).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tTodayDue, title: "Due today", scheduled: d14.localDate }, d0),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayDue, targetStatus: "Active" }, d0)).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tTodayOverdue, title: "Overdue", scheduled: d5.localDate }, d0),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayOverdue, targetStatus: "Active" }, d0)).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tTodayIp, title: "IP" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayIp, targetStatus: "Active" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tTodayIp, targetStatus: "InProgress" }, d0)).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tLookSched, title: "Look sched", scheduled: must(parsePlainDate("2026-01-20")) }, d0),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tLookSched, targetStatus: "Active" }, d0)).snapshot;

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: tLookWarn,
					title: "Look warn",
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-02-01")), tz: UTC },
					warningLeadDays: 20,
				},
				d0,
			),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tLookWarn, targetStatus: "Active" }, d0)).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tLookWait, title: "Look wait" }, d0)).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tLookWait,
					targetStatus: "Waiting",
					waitingOn: "Vendor",
					followUpAt: must(parseIsoUtc("2026-01-20T10:00:00Z")),
				},
				d0,
			),
		).snapshot;

		// Standalone Active pool tasks
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolActAgingP2, title: "Aging P2", priority: "P2" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tPoolActAgingP2, targetStatus: "Active" }, d0)).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolActAgingP1, title: "Aging P1", priority: "P1" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tPoolActAgingP1, targetStatus: "Active" }, d0)).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolActFresh, title: "Fresh Active" }, d8)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tPoolActFresh, targetStatus: "Active" }, d8)).snapshot;

		// Scheduled beyond lookaheadHorizonDays (14d from Jan 15 -> Jan 29; Feb 15 is outside Lookahead)
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolActFarSched, title: "Far Sched", priority: "P3", scheduled: must(parsePlainDate("2026-02-15")) }, d5),
		).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tPoolActFarSched, targetStatus: "Active" }, d5)).snapshot;

		// Standalone Waiting pool tasks
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolWaitAging, title: "Wait aging" }, d0)).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tPoolWaitAging, targetStatus: "Waiting", waitingOn: "Alice" }, d0),
		).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tPoolWaitFresh, title: "Wait fresh" }, d8)).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: tPoolWaitFresh,
					targetStatus: "Waiting",
					waitingOn: "Bob",
					followUpAt: must(parseIsoUtc("2026-02-20T10:00:00Z")), // outside 14d Lookahead
				},
				d8,
			),
		).snapshot;

		// Project children
		const tProjFreshChild1 = must(parseTaskId("t-pfc-1"));
		const tProjFreshChild2 = must(parseTaskId("t-pfc-2"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tProjFreshChild1, title: "Ready child", projectId: pActiveFreshChild }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tProjFreshChild1, targetStatus: "Active" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tProjFreshChild2, title: "Done child", projectId: pActiveFreshChild }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tProjFreshChild2, targetStatus: "Active" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tProjFreshChild2, targetStatus: "Done" }, d13)).snapshot;

		const tProjAgingChild = must(parseTaskId("t-pac-1"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tProjAgingChild, title: "Aging proj child", projectId: pActiveAging }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tProjAgingChild, targetStatus: "Active" }, d0)).snapshot;

		const tWaitProjChild = must(parseTaskId("t-wpc-1"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tWaitProjChild, title: "Wait proj child", projectId: pWaitOnly }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tWaitProjChild, targetStatus: "Waiting", waitingOn: "Legal" }, d0)).snapshot;

		const tOnHoldChild = must(parseTaskId("t-ohc-1"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tOnHoldChild, title: "Held child", projectId: pOnHold }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tOnHoldChild, targetStatus: "Active" }, d0)).snapshot;

		// Someday tasks (one parked at d0 -> 13d at d13, 14d at d14; one reviewed at d8)
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tSomedayNew, title: "Someday boundary" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tSomedayNew, targetStatus: "Someday" }, d0)).snapshot;

		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tSomedayReviewed, title: "Someday reviewed" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "TransitionTask", taskId: tSomedayReviewed, targetStatus: "Someday" }, d0)).snapshot;
		snap = must(applyTaskCommand(snap, { kind: "ReviewSomedayTask", taskId: tSomedayReviewed }, d8)).snapshot;

		// Recurrence rules (one paused, one active)
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rPaused,
					firstTaskId: rPausedTask,
					title: "Paused habit",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: d0.localDate,
					every: 1,
					unit: "week",
				},
				d0,
			),
		).snapshot;
		snap = must(applyRecurrenceCommand(snap, { kind: "UpdateRecurrenceRule", ruleId: rPaused, active: false }, d0)).snapshot;
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rActive,
					firstTaskId: rActiveTask,
					title: "Active habit",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-01-25")),
					every: 1,
					unit: "week",
				},
				d0,
			),
		).snapshot;

		// At d13 (13 days since d0): Someday boundary task is NOT due yet under 14d default, still in inactivePoolTasks
		const revD13 = buildReviewWindow(snap, d13);
		expect(revD13.dueSomedayTasks).toHaveLength(0);
		expect(revD13.inactivePoolTasks.map((t) => t.id)).toEqual([tSomedayReviewed, tSomedayNew]);

		// At d14 (14 days since d0): Someday boundary task IS due with thresholdDays === 14
		const revD14 = buildReviewWindow(snap, d14);
		expect(revD14.dueSomedayTasks.map((e) => e.task.id)).toEqual([tSomedayNew]);
		expect(revD14.dueSomedayTasks[0]!.thresholdDays).toBe(14);
		expect(revD14.dueSomedayTasks[0]!.ageDays).toBe(14);

		// Verify MECE exclusion & activePoolTasks sorting:
		// Aging first, higher ageDays first, P1 before P2, then fresh (9d P3 before 6d P2)
		const activeIds = revD14.activePoolTasks.map((e) => e.task.id);
		expect(activeIds).toEqual([
			tPoolActAgingP1,
			tPoolActAgingP2,
			tPoolActFarSched,
			tPoolActFresh,
		]);
		expect(revD14.activePoolTasks[0]!.isAging).toBe(true);
		expect(revD14.activePoolTasks[0]!.ageDays).toBe(14);
		expect(revD14.activePoolTasks[0]!.thresholdDays).toBe(7);
		expect(revD14.activePoolTasks[2]!.isAging).toBe(true);
		expect(revD14.activePoolTasks[2]!.ageDays).toBe(9);
		expect(revD14.activePoolTasks[3]!.isAging).toBe(false);
		expect(revD14.activePoolTasks[3]!.ageDays).toBe(6);

		// Verify timeline and OnHold exclusions
		for (const excluded of [
			tTodayCommit,
			tTodayDue,
			tTodayOverdue,
			tTodayIp,
			tLookSched,
			tLookWarn,
			tLookWait,
			tOnHoldChild,
		]) {
			expect(activeIds).not.toContain(excluded);
		}

		// Verify activePoolProjects: pActiveAging (14d, isAging: true) before pActiveFreshChild (latestActivityAt = d13, 1d, isAging: false)
		expect(revD14.activePoolProjects.map((p) => p.project.id)).toEqual([
			pActiveAging,
			pActiveFreshChild,
		]);
		expect(revD14.activePoolProjects[0]!.isAging).toBe(true);
		expect(revD14.activePoolProjects[0]!.ageDays).toBe(14);
		expect(revD14.activePoolProjects[0]!.latestActivityAt).toBe(d0.nowUtc);
		expect(revD14.activePoolProjects[1]!.isAging).toBe(false);
		expect(revD14.activePoolProjects[1]!.ageDays).toBe(1);
		expect(revD14.activePoolProjects[1]!.latestActivityAt).toBe(d13.nowUtc);

		// Verify waitingOnlyProjects aging
		expect(revD14.waitingOnlyProjects).toHaveLength(1);
		expect(revD14.waitingOnlyProjects[0]!.project.id).toBe(pWaitOnly);
		expect(revD14.waitingOnlyProjects[0]!.ageDays).toBe(14);
		expect(revD14.waitingOnlyProjects[0]!.thresholdDays).toBe(7);
		expect(revD14.waitingOnlyProjects[0]!.isAging).toBe(true);

		// Verify waitingPoolTasks (MECE excludes tLookWait and project-bound tWaitProjChild)
		expect(revD14.waitingPoolTasks.map((w) => w.task.id)).toEqual([
			tPoolWaitAging,
			tPoolWaitFresh,
		]);
		expect(revD14.waitingPoolTasks[0]!.isAging).toBe(true);
		expect(revD14.waitingPoolTasks[0]!.ageDays).toBe(14);
		expect(revD14.waitingPoolTasks[1]!.isAging).toBe(false);
		expect(revD14.waitingPoolTasks[1]!.ageDays).toBe(6);

		// Verify inactive pools
		expect(revD14.inactivePoolTasks.map((t) => t.id)).toEqual([tSomedayReviewed, tSomedayNew]);
		expect(revD14.inactivePoolProjects.map((p) => p.id)).toEqual([pOnHold]);
		expect(revD14.inactivePoolRecurrences.map((r) => r.id)).toEqual([rPaused]);

		// Reset waitingSince via UpdateTask { resetWaitingSince: true } on standalone & project-bound Waiting tasks
		const resetStandaloneRes = must(
			applyTaskCommand(
				snap,
				{ kind: "UpdateTask", taskId: tPoolWaitAging, resetWaitingSince: true },
				d14,
			),
		);
		expect(resetStandaloneRes.events[0]!.eventType).toBe("TaskUpdated");
		const updatedWait = resetStandaloneRes.changedTasks[0]!;
		expect(updatedWait.version).toBe(snap.tasks.find((t) => t.id === tPoolWaitAging)!.version + 1);
		expect(updatedWait.updatedAt).toBe(d14.nowUtc);
		expect(updatedWait.lifecycle.status).toBe("Waiting");
		if (updatedWait.lifecycle.status === "Waiting") {
			expect(updatedWait.lifecycle.waitingSince).toBe(d14.nowUtc);
		}
		snap = resetStandaloneRes.snapshot;

		const resetProjWaitRes = must(
			applyTaskCommand(
				snap,
				{ kind: "UpdateTask", taskId: tWaitProjChild, resetWaitingSince: true },
				d14,
			),
		);
		snap = resetProjWaitRes.snapshot;

		const revAfterReset = buildReviewWindow(snap, d14);
		const resetStandaloneEntry = revAfterReset.waitingPoolTasks.find((w) => w.task.id === tPoolWaitAging)!;
		expect(resetStandaloneEntry.isAging).toBe(false);
		expect(resetStandaloneEntry.ageDays).toBe(0);
		expect(revAfterReset.waitingPoolTasks.map((w) => w.task.id)).toEqual([
			tPoolWaitFresh,
			tPoolWaitAging,
		]);
		expect(revAfterReset.waitingOnlyProjects[0]!.isAging).toBe(false);
		expect(revAfterReset.waitingOnlyProjects[0]!.ageDays).toBe(0);
		expect(revD14.agingWaitingTasks.map((w) => w.task.id)).toEqual([
			tLookWait,
			tPoolWaitAging,
			tWaitProjChild,
		]);
		expect(revAfterReset.agingWaitingTasks.map((w) => w.task.id)).toEqual([tLookWait]);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});
});

describe("Project alert properties, inheritance, propagation, and recurrence projectId", () => {
	it("validates project alertLevel & warningLeadDays and inherits/propagates alertLevel to open tasks and rules", () => {
		const t0 = createClockContext(must(parseIsoUtc("2026-04-01T09:00:00Z")), UTC);
		const t1 = createClockContext(must(parseIsoUtc("2026-04-01T10:00:00Z")), UTC);
		const t2 = createClockContext(must(parseIsoUtc("2026-04-01T11:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const areaId = must(parseAreaId("area-work"));
		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaId, name: "Work" }, t0)).snapshot;

		const projDefaultId = must(parseProjectId("p-default"));
		const projDefaultRes = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: projDefaultId, title: "Default Proj" }, t0),
		);
		expect(projDefaultRes.changedProjects[0]!.alertLevel).toBe("Silent");
		expect(projDefaultRes.changedProjects[0]!.warningLeadDays).toBeNull();
		snap = projDefaultRes.snapshot;

		const badLeadNeg = applyProjectCommand(
			snap,
			{ kind: "CreateProject", id: must(parseProjectId("p-bad")), title: "Bad", warningLeadDays: -1 },
			t0,
		);
		expect(badLeadNeg.ok).toBe(false);
		if (!badLeadNeg.ok) {
			expect(badLeadNeg.error.code).toBe("INVALID_INPUT");
			expect(badLeadNeg.error.field).toBe("warningLeadDays");
		}

		const badLeadFloat = applyProjectCommand(
			snap,
			{ kind: "CreateProject", id: must(parseProjectId("p-bad")), title: "Bad", warningLeadDays: 1.5 },
			t0,
		);
		expect(badLeadFloat.ok).toBe(false);
		if (!badLeadFloat.ok) {
			expect(badLeadFloat.error.code).toBe("INVALID_INPUT");
			expect(badLeadFloat.error.field).toBe("warningLeadDays");
		}

		const projNudgeId = must(parseProjectId("p-nudge"));
		const projNudgeRes = must(
			applyProjectCommand(
				snap,
				{
					kind: "CreateProject",
					id: projNudgeId,
					title: "Nudge Proj",
					alertLevel: "Nudge",
					warningLeadDays: 5,
				},
				t0,
			),
		);
		expect(projNudgeRes.changedProjects[0]!.alertLevel).toBe("Nudge");
		expect(projNudgeRes.changedProjects[0]!.warningLeadDays).toBe(5);
		snap = projNudgeRes.snapshot;

		// CaptureTask inside p-nudge inherits Nudge
		const tInherited = must(parseTaskId("t-inh"));
		const capRes = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tInherited, title: "Inherited", projectId: projNudgeId }, t0),
		);
		expect(capRes.changedTasks[0]!.alertLevel).toBe("Nudge");
		snap = capRes.snapshot;

		// Standalone task attached via UpdateTask inherits p-nudge's alertLevel and clears areaId
		const tAttach = must(parseTaskId("t-attach"));
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tAttach, title: "Stand", areaId, alertLevel: "Silent" }, t0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "UpdateTask", taskId: tAttach, projectId: projNudgeId },
				t0,
			),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === tAttach)!.alertLevel).toBe("Nudge");
		expect(snap.tasks.find((t) => t.id === tAttach)!.areaId).toBeNull();

		// Closed task in p-nudge should NOT be modified during later UpdateProject propagation
		const tDone = must(parseTaskId("t-done"));
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tDone, title: "Done child", projectId: projNudgeId }, t0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDone, targetStatus: "Active" }, t0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDone, targetStatus: "Done" }, t0),
		).snapshot;

		// CreateRecurrenceSeries inside p-nudge inherits Nudge on rule + firstTask
		const rProjId = must(parseRecurrenceRuleId("r-proj"));
		const rProjFirstId = must(parseTaskId("r-proj-1"));
		const rCreateRes = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rProjId,
					firstTaskId: rProjFirstId,
					title: "Weekly",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-04-02")),
					every: 1,
					unit: "week",
					projectId: projNudgeId,
				},
				t0,
			),
		);
		expect(rCreateRes.changedRecurrenceRules[0]!.alertLevel).toBe("Nudge");
		expect(rCreateRes.changedTasks[0]!.alertLevel).toBe("Nudge");
		snap = rCreateRes.snapshot;

		// Unrelated task outside project stays Silent
		const tOther = must(parseTaskId("t-other"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: tOther, title: "Other" }, t0)).snapshot;

		// UpdateProject to Critical propagates to open child tasks and non-deleted non-conflict rules
		const updProjRes = must(
			applyProjectCommand(
				snap,
				{
					kind: "UpdateProject",
					projectId: projNudgeId,
					alertLevel: "Critical",
					warningLeadDays: 2,
				},
				t1,
			),
		);
		expect(updProjRes.changedProjects[0]!.alertLevel).toBe("Critical");
		expect(updProjRes.changedProjects[0]!.warningLeadDays).toBe(2);
		expect(updProjRes.changedTasks.map((t) => t.id).sort()).toEqual(
			[rProjFirstId, tAttach, tInherited].sort(),
		);
		for (const ct of updProjRes.changedTasks) {
			expect(ct.alertLevel).toBe("Critical");
			expect(ct.updatedAt).toBe(t1.nowUtc);
		}
		expect(updProjRes.changedRecurrenceRules.map((r) => r.id)).toEqual([rProjId]);
		expect(updProjRes.changedRecurrenceRules[0]!.alertLevel).toBe("Critical");
		expect(updProjRes.changedRecurrenceRules[0]!.version).toBe(2);
		expect(updProjRes.changedRecurrenceRules[0]!.updatedAt).toBe(t1.nowUtc);
		snap = updProjRes.snapshot;
		expect(snap.tasks.find((t) => t.id === tDone)!.alertLevel).toBe("Nudge");
		expect(snap.tasks.find((t) => t.id === tOther)!.alertLevel).toBe("Silent");

		// UpdateRecurrenceRule attaching standalone rule to p-nudge forces INV-01 & inherits Critical
		const rStandaloneId = must(parseRecurrenceRuleId("r-standalone"));
		const rStandalone1 = must(parseTaskId("r-standalone-1"));
		const rStandalone2 = must(parseTaskId("r-standalone-2"));
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: rStandaloneId,
					firstTaskId: rStandalone1,
					title: "Standalone",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-04-05")),
					every: 1,
					unit: "week",
					areaId,
					alertLevel: "Silent",
				},
				t1,
			),
		).snapshot;

		const attachRuleRes = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "UpdateRecurrenceRule",
					ruleId: rStandaloneId,
					projectId: projNudgeId,
					areaId,
				},
				t2,
			),
		);
		expect(attachRuleRes.changedRecurrenceRules[0]!.projectId).toBe(projNudgeId);
		expect(attachRuleRes.changedRecurrenceRules[0]!.areaId).toBeNull();
		expect(attachRuleRes.changedRecurrenceRules[0]!.alertLevel).toBe("Critical");
		snap = attachRuleRes.snapshot;

		// Completing occurrence #1 generates occurrence #2 carrying rule's new projectId, null areaId, Critical alertLevel
		const completeRes = must(
			applyTaskCommand(
				snap,
				{
					kind: "TransitionTask",
					taskId: rStandalone1,
					targetStatus: "Done",
					nextOccurrenceTaskId: rStandalone2,
				},
				t2,
			),
		);
		const occ2 = completeRes.changedTasks.find((t) => t.id === rStandalone2)!;
		expect(occ2.projectId).toBe(projNudgeId);
		expect(occ2.areaId).toBeNull();
		expect(occ2.alertLevel).toBe("Critical");
		snap = completeRes.snapshot;

		// Detaching projectId: null restores independent areaId and alertLevel edits
		const detachRes = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "UpdateRecurrenceRule",
					ruleId: rStandaloneId,
					projectId: null,
					areaId,
					alertLevel: "Silent",
				},
				t2,
			),
		);
		expect(detachRes.changedRecurrenceRules[0]!.projectId).toBeNull();
		expect(detachRes.changedRecurrenceRules[0]!.areaId).toBe(areaId);
		expect(detachRes.changedRecurrenceRules[0]!.alertLevel).toBe("Silent");
		expect(checkDomainInvariants(detachRes.snapshot).ok).toBe(true);
	});
});

describe("RestoreProject & RestoreRecurrenceRule domain commands", () => {
	it("cascade soft-deletes project children & rules and restores them on RestoreProject, handles idempotency, and detaches deleted area", () => {
		const t0 = createClockContext(must(parseIsoUtc("2026-05-01T09:00:00Z")), UTC);
		const t1 = createClockContext(must(parseIsoUtc("2026-05-01T10:00:00Z")), UTC);
		const t2 = createClockContext(must(parseIsoUtc("2026-05-01T11:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const areaId = must(parseAreaId("area-restore"));
		const projId = must(parseProjectId("proj-restore"));
		const taskId = must(parseTaskId("t-restore-child"));
		const ruleId = must(parseRecurrenceRuleId("r-restore-child"));
		const ruleTaskId = must(parseTaskId("r-restore-child-1"));

		// Missing project -> NOT_FOUND
		const missingRes = applyProjectCommand(
			snap,
			{ kind: "RestoreProject", projectId: projId },
			t0,
		);
		expect(missingRes.ok).toBe(false);
		if (!missingRes.ok) {
			expect(missingRes.error.code).toBe("NOT_FOUND");
		}

		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaId, name: "Focus" }, t0)).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: projId, title: "Launch", areaId },
				t0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: taskId, title: "Ship", projectId: projId }, t0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId, targetStatus: "Active" }, t0),
		).snapshot;
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId: ruleTaskId,
					title: "Check metrics",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-05-02")),
					every: 1,
					unit: "week",
					projectId: projId,
				},
				t0,
			),
		).snapshot;

		// Cascade soft-delete project -> project, child task & child rule all soft-deleted with deletedByProjectId
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "SoftDeleteProject",
					projectId: projId,
				},
				t1,
			),
		).snapshot;
		expect(snap.projects.find((p) => p.id === projId)!.deletedAt).toBe(t1.nowUtc);
		expect(snap.tasks.find((t) => t.id === taskId)!.deletedAt).toBe(t1.nowUtc);
		expect(snap.tasks.find((t) => t.id === taskId)!.deletedByProjectId).toBe(projId);
		expect(snap.tasks.find((t) => t.id === ruleTaskId)!.deletedAt).toBe(t1.nowUtc);
		expect(snap.recurrenceRules.find((r) => r.id === ruleId)!.deletedAt).toBe(t1.nowUtc);
		expect(snap.recurrenceRules.find((r) => r.id === ruleId)!.deletedByProjectId).toBe(projId);

		// Soft-delete the area while the project is soft-deleted
		snap = must(applyAreaCommand(snap, { kind: "SoftDeleteArea", areaId }, t1)).snapshot;

		// Restore project -> Active, cleared deletedAt, detached deleted areaId, cascade-restores children & rules
		const restoredRes = must(
			applyProjectCommand(snap, { kind: "RestoreProject", projectId: projId }, t2),
		);
		expect(restoredRes.changedProjects).toHaveLength(1);
		expect(restoredRes.changedTasks).toHaveLength(2);
		expect(restoredRes.changedRecurrenceRules).toHaveLength(1);
		expect(restoredRes.events.some((e) => e.eventType === "ProjectRestored" && e.entityId === projId)).toBe(true);
		const restoredProj = restoredRes.changedProjects[0]!;
		expect(restoredProj.deletedAt).toBeNull();
		expect(restoredProj.status).toBe("Active");
		expect(restoredProj.completedAt).toBeNull();
		expect(restoredProj.droppedAt).toBeNull();
		expect(restoredProj.areaId).toBeNull();
		expect(restoredProj.version).toBe(3);
		expect(restoredProj.updatedAt).toBe(t2.nowUtc);
		snap = restoredRes.snapshot;

		// Child tasks stay restored in Active status and child rule stays active
		expect(snap.tasks.find((t) => t.id === taskId)!.lifecycle.status).toBe("Active");
		expect(snap.tasks.find((t) => t.id === taskId)!.deletedAt).toBeNull();
		expect(snap.tasks.find((t) => t.id === taskId)!.deletedByProjectId).toBeNull();
		expect(snap.tasks.find((t) => t.id === ruleTaskId)!.lifecycle.status).toBe("Active");
		expect(snap.recurrenceRules.find((r) => r.id === ruleId)!.active).toBe(true);
		expect(snap.recurrenceRules.find((r) => r.id === ruleId)!.deletedAt).toBeNull();
		expect(checkDomainInvariants(snap).ok).toBe(true);

		// Idempotent restore on already-active project returns empty bundle
		const idemRes = must(
			applyProjectCommand(snap, { kind: "RestoreProject", projectId: projId }, t2),
		);
		expect(idemRes.changedProjects).toHaveLength(0);
		expect(idemRes.events).toHaveLength(0);
		expect(idemRes.snapshot.projects.find((p) => p.id === projId)!.version).toBe(3);
	});

	it("restores soft-deleted recurrence rules, enforces idempotency, detaches deleted area/closed or deleted project, and aligns alertLevel", () => {
		const t0 = createClockContext(must(parseIsoUtc("2026-05-01T09:00:00Z")), UTC);
		const t1 = createClockContext(must(parseIsoUtc("2026-05-01T10:00:00Z")), UTC);
		const t2 = createClockContext(must(parseIsoUtc("2026-05-01T11:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const areaAlive = must(parseAreaId("area-alive"));
		const areaDead = must(parseAreaId("area-dead"));
		const projOpen = must(parseProjectId("proj-open"));
		const projClosed = must(parseProjectId("proj-closed"));
		const projDeleted = must(parseProjectId("proj-deleted"));

		const rMissing = must(parseRecurrenceRuleId("r-missing"));
		const rAreaAlive = must(parseRecurrenceRuleId("r-area-alive"));
		const rAreaDead = must(parseRecurrenceRuleId("r-area-dead"));
		const rProjOpen = must(parseRecurrenceRuleId("r-proj-open"));
		const rProjClosed = must(parseRecurrenceRuleId("r-proj-closed"));
		const rProjDeleted = must(parseRecurrenceRuleId("r-proj-deleted"));

		// Missing rule -> NOT_FOUND with field ruleId
		const missingRes = applyRecurrenceCommand(
			snap,
			{ kind: "RestoreRecurrenceRule", ruleId: rMissing },
			t0,
		);
		expect(missingRes.ok).toBe(false);
		if (!missingRes.ok) {
			expect(missingRes.error.code).toBe("NOT_FOUND");
			expect(missingRes.error.field).toBe("ruleId");
		}

		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaAlive, name: "Alive" }, t0)).snapshot;
		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaDead, name: "Dead" }, t0)).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: projOpen, title: "Open", alertLevel: "Nudge" },
				t0,
			),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: projClosed, title: "Closed" }, t0),
		).snapshot;
		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: projDeleted, title: "Deleted" }, t0),
		).snapshot;

		const mkRule = (ruleId: typeof rAreaAlive, firstTaskId: string, extra: { areaId?: typeof areaAlive; projectId?: typeof projOpen }) => {
			snap = must(
				applyRecurrenceCommand(
					snap,
					{
						kind: "CreateRecurrenceSeries",
						ruleId,
						firstTaskId: must(parseTaskId(firstTaskId)),
						title: ruleId,
						mode: "StrictCalendar",
						anchorField: "scheduled",
						anchorDate: must(parsePlainDate("2026-05-05")),
						every: 1,
						unit: "week",
						...extra,
					},
					t0,
				),
			).snapshot;
		};

		mkRule(rAreaAlive, "r-aa-1", { areaId: areaAlive });
		mkRule(rAreaDead, "r-ad-1", { areaId: areaDead });
		mkRule(rProjOpen, "r-po-1", { projectId: projOpen });
		mkRule(rProjClosed, "r-pc-1", { projectId: projClosed });
		mkRule(rProjDeleted, "r-pd-1", { projectId: projDeleted });

		// Soft-delete all 5 rules
		for (const ruleId of [rAreaAlive, rAreaDead, rProjOpen, rProjClosed, rProjDeleted]) {
			snap = must(applyRecurrenceCommand(snap, { kind: "SoftDeleteRecurrenceRule", ruleId }, t1)).snapshot;
		}

		// Mutate environment while rules are deleted:
		// 1. Delete areaDead
		snap = must(applyAreaCommand(snap, { kind: "SoftDeleteArea", areaId: areaDead }, t1)).snapshot;
		// 2. Update projOpen alertLevel to Critical
		snap = must(
			applyProjectCommand(snap, { kind: "UpdateProject", projectId: projOpen, alertLevel: "Critical" }, t1),
		).snapshot;
		// 3. Complete projClosed (detaching/dropping children)
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "TransitionProject",
					projectId: projClosed,
					targetStatus: "Completed",
					childDisposition: "drop_remaining",
				},
				t1,
			),
		).snapshot;
		// 4. Soft-delete projDeleted (detach children so deleted project retains no non-deleted child task refs)
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "SoftDeleteProject",
					projectId: projDeleted,
					childDisposition: "detach",
				},
				t1,
			),
		).snapshot;

		// Restore rAreaAlive -> preserves areaAlive
		const resAlive = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rAreaAlive }, t2),
		);
		expect(resAlive.changedRecurrenceRules).toHaveLength(1);
		expect(resAlive.events).toEqual([
			{
				entityType: "recurrence_rule",
				entityId: rAreaAlive,
				eventType: "RecurrenceRuleRestored",
				payload: {},
				occurredAt: t2.nowUtc,
			},
		]);
		expect(resAlive.changedRecurrenceRules[0]!.deletedAt).toBeNull();
		expect(resAlive.changedRecurrenceRules[0]!.active).toBe(true);
		expect(resAlive.changedRecurrenceRules[0]!.areaId).toBe(areaAlive);
		expect(resAlive.changedRecurrenceRules[0]!.version).toBe(3);
		snap = resAlive.snapshot;

		// Idempotent second restore on rAreaAlive
		const idemRes = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rAreaAlive }, t2),
		);
		expect(idemRes.changedRecurrenceRules).toHaveLength(0);
		expect(idemRes.events).toHaveLength(0);

		// Restore rAreaDead -> clears deleted areaId to null
		const resDeadArea = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rAreaDead }, t2),
		);
		expect(resDeadArea.changedRecurrenceRules[0]!.areaId).toBeNull();
		expect(resDeadArea.changedRecurrenceRules[0]!.active).toBe(true);
		snap = resDeadArea.snapshot;

		// Restore rProjOpen -> keeps projectId, areaId null (INV-01), aligns alertLevel to Critical
		const resProjOpen = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rProjOpen }, t2),
		);
		expect(resProjOpen.changedRecurrenceRules[0]!.projectId).toBe(projOpen);
		expect(resProjOpen.changedRecurrenceRules[0]!.areaId).toBeNull();
		expect(resProjOpen.changedRecurrenceRules[0]!.alertLevel).toBe("Critical");
		snap = resProjOpen.snapshot;

		// Restore rProjClosed & rProjDeleted -> detaches projectId to null
		const resProjClosed = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rProjClosed }, t2),
		);
		expect(resProjClosed.changedRecurrenceRules[0]!.projectId).toBeNull();
		expect(resProjClosed.changedRecurrenceRules[0]!.areaId).toBeNull();
		expect(resProjClosed.changedRecurrenceRules[0]!.active).toBe(true);
		snap = resProjClosed.snapshot;

		const resProjDeleted = must(
			applyRecurrenceCommand(snap, { kind: "RestoreRecurrenceRule", ruleId: rProjDeleted }, t2),
		);
		expect(resProjDeleted.changedRecurrenceRules[0]!.projectId).toBeNull();
		expect(resProjDeleted.changedRecurrenceRules[0]!.areaId).toBeNull();
		expect(resProjDeleted.changedRecurrenceRules[0]!.active).toBe(true);
		snap = resProjDeleted.snapshot;

		// UpdateRecurrenceRule supports updating priority ("P1" <-> "P2") and rejects invalid priority
		const prioRes = must(
			applyRecurrenceCommand(
				snap,
				{ kind: "UpdateRecurrenceRule", ruleId: rAreaAlive, priority: "P1" },
				t2,
			),
		);
		expect(prioRes.changedRecurrenceRules[0]!.priority).toBe("P1");
		snap = prioRes.snapshot;

		const badPrio = applyRecurrenceCommand(
			snap,
			{ kind: "UpdateRecurrenceRule", ruleId: rAreaAlive, priority: "INVALID" as Priority },
			t2,
		);
		expect(badPrio.ok).toBe(false);
		if (!badPrio.ok) {
			expect(badPrio.error.code).toBe("INVALID_INPUT");
			expect(badPrio.error.field).toBe("priority");
		}

		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("UpdateRecurrenceRule syncs open derived tasks, preserves INV-01/INV-06, and allows Waiting -> Someday", () => {
		const t0 = createClockContext(must(parseIsoUtc("2026-05-01T09:00:00Z")), UTC);
		const t1 = createClockContext(must(parseIsoUtc("2026-05-01T10:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const areaA = must(parseAreaId("area-a"));
		const projA = must(parseProjectId("proj-sync"));
		const ruleId = must(parseRecurrenceRuleId("r-sync"));
		const firstTaskId = must(parseTaskId("r-sync-1"));

		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: areaA, name: "Work" }, t0)).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: projA, title: "Parent Sync", areaId: areaA, alertLevel: "Critical" },
				t0,
			),
		).snapshot;
		snap = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "CreateRecurrenceSeries",
					ruleId,
					firstTaskId,
					title: "Original Series",
					notes: "Initial notes",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: must(parsePlainDate("2026-05-05")),
					every: 1,
					unit: "week",
					areaId: areaA,
					priority: "P2",
					alertLevel: "Nudge",
				},
				t0,
			),
		).snapshot;

		// Editing rule syncs title, notes, projectId (clearing areaId for INV-01), priority, alertLevel, and anchorDate
		const syncRes = must(
			applyRecurrenceCommand(
				snap,
				{
					kind: "UpdateRecurrenceRule",
					ruleId,
					title: "Synced Series",
					notes: "Updated notes",
					projectId: projA,
					priority: "P1",
					anchorField: "hardDeadline",
					anchorDate: must(parsePlainDate("2026-05-12")),
					alertLevel: "Critical",
				},
				t1,
			),
		);
		snap = syncRes.snapshot;
		expect(syncRes.changedRecurrenceRules).toHaveLength(1);
		expect(syncRes.changedTasks).toHaveLength(1);
		const syncedTask = snap.tasks.find((t) => t.id === firstTaskId)!;
		expect(syncedTask.title).toBe("Synced Series");
		expect(syncedTask.notes).toBe("Updated notes");
		expect(syncedTask.projectId).toBe(projA);
		expect(syncedTask.areaId).toBeNull();
		expect(syncedTask.priority).toBe("P1");
		expect(syncedTask.alertLevel).toBe("Critical");
		expect(syncedTask.scheduled).toBeNull();
		expect(syncedTask.hardDeadline).toEqual({ kind: "date", date: "2026-05-12", tz: UTC });
		expect(checkDomainInvariants(snap).ok).toBe(true);

		// Standalone Waiting task can transition directly to Someday
		const waitId = must(parseTaskId("t-wait-someday"));
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: waitId, title: "Waiting Item" }, t0)).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: waitId, targetStatus: "Waiting", waitingOn: "Alice" },
				t0,
			),
		).snapshot;
		const toSomeday = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: waitId, targetStatus: "Someday" }, t1),
		);
		expect(toSomeday.changedTasks[0]!.lifecycle.status).toBe("Someday");
	});

	it("RestoreProject keeps earlier independently deleted children in Trash, HardDelete guards live items, and Lookahead shields OnHold children", () => {
		const t0 = createClockContext(must(parseIsoUtc("2026-05-01T09:00:00Z")), UTC);
		const t1 = createClockContext(must(parseIsoUtc("2026-05-01T10:00:00Z")), UTC);
		const t2 = createClockContext(must(parseIsoUtc("2026-05-01T11:00:00Z")), UTC);
		let snap = createEmptySnapshot();

		const projId = must(parseProjectId("proj-shield"));
		const earlyDelId = must(parseTaskId("t-early-del"));
		const cascadeId = must(parseTaskId("t-cascade"));
		const holdChildId = must(parseTaskId("t-hold-child"));
		const standTrashId = must(parseTaskId("t-stand-trash"));

		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "CreateProject",
					id: projId,
					title: "Shield Parent",
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-05-04")), tz: UTC },
				},
				t0,
			),
		).snapshot;
		for (const [id, title] of [
			[earlyDelId, "Deleted Earlier"],
			[cascadeId, "Cascade Child"],
			[holdChildId, "Hold Child"],
		] as const) {
			snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id, title, projectId: projId }, t0)).snapshot;
			snap = must(
				applyTaskCommand(
					snap,
					{
						kind: "TransitionTask",
						taskId: id,
						targetStatus: "Active",
					},
					t0,
				),
			).snapshot;
			snap = must(
				applyTaskCommand(
					snap,
					{
						kind: "UpdateTask",
						taskId: id,
						scheduled: must(parsePlainDate("2026-05-03")),
						hardDeadline: { kind: "date", date: must(parsePlainDate("2026-05-04")), tz: UTC },
					},
					t0,
				),
			).snapshot;
		}
		snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id: standTrashId, title: "Live Task" }, t0)).snapshot;

		// Soft-delete earlyDelId BEFORE deleting parent project
		snap = must(applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: earlyDelId }, t0)).snapshot;
		expect(snap.tasks.find((t) => t.id === earlyDelId)!.deletedByProjectId ?? null).toBeNull();

		// Move project to OnHold -> Lookahead must shield holdChildId and exclude projId from projectBuffers
		const holdSnap = must(
			applyProjectCommand(snap, { kind: "TransitionProject", projectId: projId, targetStatus: "OnHold" }, t1),
		).snapshot;
		const lookahead = buildLookaheadWindow(holdSnap, t1);
		expect(lookahead.projectBuffers.some((b) => b.project.id === projId)).toBe(false);
		expect(lookahead.scheduledItems.some((x) => x.task.id === holdChildId)).toBe(false);
		expect(lookahead.hardDeadlineItems.some((x) => x.task.id === holdChildId)).toBe(false);
		expect(lookahead.warningLeadItems.some((x) => x.task.id === holdChildId)).toBe(false);
		expect(lookahead.waitingFollowUpItems.some((x) => x.task.id === holdChildId)).toBe(false);

		// Resume Active then soft-delete parent -> only non-deleted children get deletedByProjectId = projId
		snap = must(
			applyProjectCommand(holdSnap, { kind: "TransitionProject", projectId: projId, targetStatus: "Active" }, t1),
		).snapshot;
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "SoftDeleteProject",
					projectId: projId,
					childDisposition: "drop_remaining",
					recurrenceDisposition: "end_series",
				},
				t1,
			),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === cascadeId)!.deletedByProjectId).toBe(projId);
		expect(snap.tasks.find((t) => t.id === earlyDelId)!.deletedByProjectId ?? null).toBeNull();

		// RestoreProject restores cascade children, keeps earlyDelId soft-deleted
		snap = must(applyProjectCommand(snap, { kind: "RestoreProject", projectId: projId }, t2)).snapshot;
		expect(snap.tasks.find((t) => t.id === cascadeId)!.deletedAt).toBeNull();
		expect(snap.tasks.find((t) => t.id === earlyDelId)!.deletedAt).not.toBeNull();

		// HardDelete guards live items with ILLEGAL_TRANSITION and removes deleted items
		const liveHardErr = applyTaskCommand(snap, { kind: "HardDeleteTask", taskId: standTrashId }, t2);
		expect(liveHardErr.ok).toBe(false);
		if (!liveHardErr.ok) {
			expect(liveHardErr.error.code).toBe("ILLEGAL_TRANSITION");
		}
		const hardEarly = must(applyTaskCommand(snap, { kind: "HardDeleteTask", taskId: earlyDelId }, t2));
		expect(hardEarly.hardDeletedTaskIds).toEqual([earlyDelId]);
		expect(hardEarly.snapshot.tasks.some((t) => t.id === earlyDelId)).toBe(false);

		// HardDeleteProject removes project & cascade-deleted children cleanly
		snap = must(
			applyProjectCommand(
				hardEarly.snapshot,
				{
					kind: "SoftDeleteProject",
					projectId: projId,
					childDisposition: "drop_remaining",
					recurrenceDisposition: "end_series",
				},
				t2,
			),
		).snapshot;
		const hardProj = must(applyProjectCommand(snap, { kind: "HardDeleteProject", projectId: projId }, t2));
		expect(hardProj.hardDeletedProjectIds).toEqual([projId]);
		expect(hardProj.snapshot.projects.some((p) => p.id === projId)).toBe(false);
		expect(hardProj.snapshot.tasks.some((t) => t.id === cascadeId || t.id === holdChildId)).toBe(false);
		expect(checkDomainInvariants(hardProj.snapshot).ok).toBe(true);
	});
});
