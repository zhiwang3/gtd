import { describe, expect, it } from "vitest";
import {
	applyAreaCommand,
	applyProjectCommand,
	applySettingsCommand,
	applyTaskCommand,
	buildLookaheadWindow,
	buildReviewWindow,
	buildTodayWindow,
	checkDomainInvariants,
	computeAvailability,
	confirmProposal,
	createClockContext,
	createCommandProposal,
	createEmptySnapshot,
	evaluateAlertTick,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseTaskId,
	rejectProposal,
	type DomainSnapshot,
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
const T0 = createClockContext(must(parseIsoUtc("2026-01-10T10:00:00Z")), UTC);
const T1 = createClockContext(must(parseIsoUtc("2026-01-10T11:00:00Z")), UTC);
const T2 = createClockContext(must(parseIsoUtc("2026-01-10T12:00:00Z")), UTC);

describe("Task state machine, availability tiers, and guards", () => {
	it("captures into Inbox with zero required structural fields and enforces legal transitions", () => {
		let snap = createEmptySnapshot();
		const t1 = must(parseTaskId("t1"));
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: t1, title: "Buy milk" }, T0),
		).snapshot;
		expect(snap.tasks[0]!.lifecycle.status).toBe("Inbox");
		expect(computeAvailability(snap.tasks[0]!, null, [], T0.localDate)).toBeNull();

		// Inbox cannot jump straight to InProgress or Done
		const badInProg = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: t1, targetStatus: "InProgress" },
			T0,
		);
		expect(badInProg.ok).toBe(false);
		const badDone = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: t1, targetStatus: "Done" },
			T0,
		);
		expect(badDone.ok).toBe(false);

		// Triage Inbox -> Active -> InProgress -> Waiting -> InProgress -> Done -> Active
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: t1, targetStatus: "Active" }, T0),
		).snapshot;
		expect(computeAvailability(snap.tasks[0]!, null, [], T0.localDate)).toBe("Ready");

		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: t1, targetStatus: "InProgress" },
				T0,
			),
		).snapshot;
		expect(snap.tasks[0]!.firstStartedAt).toBe(T0.nowUtc);

		// ExtendTimebox refreshes timeboxBaselineAt and alertEpoch without altering firstStartedAt or stateEnteredAt
		snap = must(
			applyTaskCommand(snap, { kind: "UpdateTask", taskId: t1, timeboxCapMinutes: 30 }, T0),
		).snapshot;
		const beforeExtend = snap.tasks[0]!;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "ExtendTimebox", taskId: t1, newTimeboxCapMinutes: 45 },
				T1,
			),
		).snapshot;
		const afterExtend = snap.tasks[0]!;
		expect(afterExtend.firstStartedAt).toBe(T0.nowUtc);
		expect(afterExtend.lifecycle.status).toBe("InProgress");
		if (afterExtend.lifecycle.status === "InProgress" && beforeExtend.lifecycle.status === "InProgress") {
			expect(afterExtend.lifecycle.stateEnteredAt).toBe(beforeExtend.lifecycle.stateEnteredAt);
			expect(afterExtend.lifecycle.timeboxBaselineAt).toBe(T1.nowUtc);
		}
		expect(afterExtend.alertEpoch).toBe(beforeExtend.alertEpoch + 1);
		expect(afterExtend.timeboxCapMinutes).toBe(45);

		// Waiting -> InProgress succeeds when Ready, fails when Deferred
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: t1, targetStatus: "Waiting", waitingOn: "Alex" },
				T1,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "UpdateTask", taskId: t1, deferUntil: must(parsePlainDate("2026-01-12")) },
				T1,
			),
		).snapshot;
		const blockedWaitResume = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: t1, targetStatus: "InProgress" },
			T1,
		);
		expect(blockedWaitResume.ok).toBe(false);

		snap = must(
			applyTaskCommand(snap, { kind: "UpdateTask", taskId: t1, deferUntil: null }, T1),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: t1, targetStatus: "InProgress" },
				T2,
			),
		).snapshot;
		// firstStartedAt remains original T0!
		expect(snap.tasks[0]!.firstStartedAt).toBe(T0.nowUtc);

		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("evaluates computeAvailability in exact 5-tier priority order", () => {
		let snap = createEmptySnapshot();
		const pId = must(parseProjectId("p1"));
		const uId = must(parseTaskId("u1"));
		const dId = must(parseTaskId("d1"));

		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "CreateProject", id: pId, title: "Proj", status: "OnHold" },
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: uId, title: "Upstream" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: uId, targetStatus: "Dropped", dropReason: "cancelled" },
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: dId,
					title: "Downstream",
					projectId: pId,
					deferUntil: must(parsePlainDate("2026-01-20")),
				},
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: dId, targetStatus: "Active" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "AddDependency", upstreamTaskId: uId, downstreamTaskId: dId },
				T0,
			),
		).snapshot;

		// Tier 1: ProjectOnHold beats DependencyBroken & Deferred
		expect(
			computeAvailability(snap.tasks[1]!, snap.projects[0]!, [snap.tasks[0]!], T0.localDate),
		).toBe("ProjectOnHold");

		// Tier 2: DependencyBroken beats Blocked & Deferred
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "TransitionProject", projectId: pId, targetStatus: "Active" },
				T0,
			),
		).snapshot;
		expect(
			computeAvailability(snap.tasks[1]!, snap.projects[0]!, [snap.tasks[0]!], T0.localDate),
		).toBe("DependencyBroken");

		// Tier 3: Blocked beats Deferred
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: uId, targetStatus: "Active" }, T0),
		).snapshot;
		expect(
			computeAvailability(snap.tasks[1]!, snap.projects[0]!, [snap.tasks[0]!], T0.localDate),
		).toBe("Blocked");

		// Tier 4: Deferred beats Ready once upstream Done
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: uId, targetStatus: "Done" }, T0),
		).snapshot;
		expect(
			computeAvailability(snap.tasks[1]!, snap.projects[0]!, [snap.tasks[0]!], T0.localDate),
		).toBe("Deferred");

		// Tier 5: Ready once deferUntil <= todayLocal
		expect(
			computeAvailability(
				snap.tasks[1]!,
				snap.projects[0]!,
				[snap.tasks[0]!],
				must(parsePlainDate("2026-01-20")),
			),
		).toBe("Ready");
	});
});

describe("Project transitions & dispositions, INV-01..INV-10", () => {
	it("enforces project OnHold demotion/waiting pause and Completed/Dropped dispositions", () => {
		let snap = createEmptySnapshot();
		const pId = must(parseProjectId("proj-1"));
		const tIp = must(parseTaskId("t-ip"));
		const tWait = must(parseTaskId("t-wait"));

		snap = must(
			applyProjectCommand(snap, { kind: "CreateProject", id: pId, title: "Alpha" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tIp, title: "Work", projectId: pId }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tIp, targetStatus: "Active" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tIp, targetStatus: "InProgress" },
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tWait, title: "Wait", projectId: pId }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tWait, targetStatus: "Waiting", waitingOn: "Vendor" },
				T0,
			),
		).snapshot;

		// Project -> OnHold demotes InProgress -> Active (preserving firstStartedAt) & sets waitingProjectHoldPaused
		snap = must(
			applyProjectCommand(
				snap,
				{ kind: "TransitionProject", projectId: pId, targetStatus: "OnHold" },
				T1,
			),
		).snapshot;
		const ipAfterHold = snap.tasks.find((t) => t.id === tIp)!;
		const waitAfterHold = snap.tasks.find((t) => t.id === tWait)!;
		expect(ipAfterHold.lifecycle.status).toBe("Active");
		expect(ipAfterHold.firstStartedAt).toBe(T0.nowUtc);
		expect(waitAfterHold.waitingProjectHoldPaused).toBe(true);

		// Completing project without childDisposition must fail
		const missingDisp = applyProjectCommand(
			snap,
			{ kind: "TransitionProject", projectId: pId, targetStatus: "Completed" },
			T2,
		);
		expect(missingDisp.ok).toBe(false);
		if (!missingDisp.ok) {
			expect(missingDisp.error.code).toBe("DISPOSITION_REQUIRED");
		}

		// Completing with complete_remaining closes children & forbids assigning new task to Completed project
		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "TransitionProject",
					projectId: pId,
					targetStatus: "Completed",
					childDisposition: "complete_remaining",
				},
				T2,
			),
		).snapshot;
		expect(snap.tasks.every((t) => t.lifecycle.status === "Done")).toBe(true);

		const badAttach = applyTaskCommand(
			snap,
			{ kind: "CaptureTask", id: must(parseTaskId("t-new")), title: "Late", projectId: pId },
			T2,
		);
		expect(badAttach.ok).toBe(false);

		const badReopen = applyTaskCommand(
			snap,
			{ kind: "TransitionTask", taskId: tIp, targetStatus: "Active" },
			T2,
		);
		expect(badReopen.ok).toBe(false);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("enforces INV-01 (Area single source + SoftDeleteArea cleanup) and INV-08 (anchor tz internalTargetDate)", () => {
		let snap = createEmptySnapshot();
		const aId = must(parseAreaId("area-work"));
		const pId = must(parseProjectId("proj-1"));
		const tId = must(parseTaskId("t-standalone"));
		const tInProj = must(parseTaskId("t-proj"));

		snap = must(applyAreaCommand(snap, { kind: "CreateArea", id: aId, name: "Work" }, T0)).snapshot;
		snap = must(
			applySettingsCommand(snap, { kind: "UpdateSettings", activeAreaId: aId }, T0),
		).snapshot;

		// INV-08: internalTargetDate > hardDeadline anchor date fails
		const ny = must(parseIanaTimeZone("America/New_York"));
		const badProj = applyProjectCommand(
			snap,
			{
				kind: "CreateProject",
				id: pId,
				title: "Q1",
				areaId: aId,
				internalTargetDate: must(parsePlainDate("2026-01-15")),
				hardDeadline: {
					kind: "instant",
					// 2026-01-15T03:00:00Z is 2026-01-14 22:00 EST in NY -> anchor local date is 2026-01-14!
					utc: must(parseIsoUtc("2026-01-15T03:00:00Z")),
					originTz: ny,
				},
			},
			T0,
		);
		expect(badProj.ok).toBe(false);

		snap = must(
			applyProjectCommand(
				snap,
				{
					kind: "CreateProject",
					id: pId,
					title: "Q1",
					areaId: aId,
					internalTargetDate: must(parsePlainDate("2026-01-14")),
					hardDeadline: {
						kind: "instant",
						utc: must(parseIsoUtc("2026-01-15T03:00:00Z")),
						originTz: ny,
					},
				},
				T0,
			),
		).snapshot;

		// INV-01: supplying both projectId and areaId forces areaId = null
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tInProj, title: "Child", projectId: pId, areaId: aId },
				T0,
			),
		).snapshot;
		expect(snap.tasks[0]!.areaId).toBeNull();

		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "CaptureTask", id: tId, title: "Standalone", areaId: aId },
				T0,
			),
		).snapshot;

		// SoftDeleteArea clears settings.activeAreaId, standalone task.areaId, and project.areaId
		snap = must(applyAreaCommand(snap, { kind: "SoftDeleteArea", areaId: aId }, T1)).snapshot;
		expect(snap.settings.activeAreaId).toBeNull();
		expect(snap.tasks.find((t) => t.id === tId)!.areaId).toBeNull();
		expect(snap.projects[0]!.areaId).toBeNull();
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("enforces INV-02, INV-03, INV-04, INV-05 (DAG cycle), and INV-06 (reopen demotes downstream InProgress)", () => {
		let snap = createEmptySnapshot();
		const tA = must(parseTaskId("tA"));
		const tB = must(parseTaskId("tB"));
		const tC = must(parseTaskId("tC"));

		for (const [id, title] of [
			[tA, "A"],
			[tB, "B"],
			[tC, "C"],
		] as const) {
			snap = must(applyTaskCommand(snap, { kind: "CaptureTask", id, title }, T0)).snapshot;
			snap = must(
				applyTaskCommand(snap, { kind: "TransitionTask", taskId: id, targetStatus: "Active" }, T0),
			).snapshot;
		}

		// INV-02 blank waitingOn rejected
		expect(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tA, targetStatus: "Waiting", waitingOn: "   " },
				T0,
			).ok,
		).toBe(false);

		// INV-03 Skipped on non-recurring rejected
		expect(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tA, targetStatus: "Skipped" }, T0)
				.ok,
		).toBe(false);

		// INV-05 cycle detection across A -> B -> C -> A
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "AddDependency", upstreamTaskId: tA, downstreamTaskId: tB },
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "AddDependency", upstreamTaskId: tB, downstreamTaskId: tC },
				T0,
			),
		).snapshot;
		const cycleRes = applyTaskCommand(
			snap,
			{ kind: "AddDependency", upstreamTaskId: tC, downstreamTaskId: tA },
			T0,
		);
		expect(cycleRes.ok).toBe(false);
		if (!cycleRes.ok) {
			expect(cycleRes.error.code).toBe("CYCLE_DETECTED");
		}

		// Complete A, start B (InProgress), then reopen A -> B must atomically demote to Active (INV-06)!
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tA, targetStatus: "Done" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(
				snap,
				{ kind: "TransitionTask", taskId: tB, targetStatus: "InProgress" },
				T0,
			),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === tB)!.firstStartedAt).toBe(T0.nowUtc);

		const reopenRes = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tA, targetStatus: "Active" }, T1),
		);
		snap = reopenRes.snapshot;
		const bAfter = snap.tasks.find((t) => t.id === tB)!;
		expect(bAfter.lifecycle.status).toBe("Active");
		expect(bAfter.firstStartedAt).toBe(T0.nowUtc);
		expect(reopenRes.events.some((e) => e.eventType === "TaskDemotedToActive")).toBe(true);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("enforces INV-09 CommandProposal confirmation gate and INV-10 conflict copy isolation & ResolveConflict", () => {
		let snap = createEmptySnapshot();
		const origId = must(parseTaskId("orig"));
		const confId = must(parseTaskId("orig-conflict"));

		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "CaptureTask",
					id: origId,
					title: "Original title",
					alertLevel: "Critical",
					hardDeadline: {
						kind: "date",
						date: must(parsePlainDate("2026-01-10")),
						tz: UTC,
					},
				},
				T0,
			),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: origId, targetStatus: "Active" }, T0),
		).snapshot;

		// INV-09: proposal cannot execute without confirmedByUser: true
		const proposal = createCommandProposal({
			id: "prop-1",
			proposedBy: "ai",
			summary: "Mark done",
			command: {
				target: "task",
				command: { kind: "TransitionTask", taskId: origId, targetStatus: "Done" },
			},
			clock: T0,
		});
		const unconfirmed = confirmProposal(
			snap,
			proposal,
			{ confirmedByUser: false, confirmedAt: T0.nowUtc },
			T0,
		);
		expect(unconfirmed.ok).toBe(false);
		if (!unconfirmed.ok) {
			expect(unconfirmed.error.code).toBe("PROPOSAL_NOT_CONFIRMED");
		}
		expect(rejectProposal(proposal).status).toBe("rejected");

		// Confirming executes command cleanly
		const confirmed = must(
			confirmProposal(snap, proposal, { confirmedByUser: true, confirmedAt: T1.nowUtc }, T1),
		);
		expect(confirmed.proposal.status).toBe("confirmed");
		expect(confirmed.bundle.snapshot.tasks[0]!.lifecycle.status).toBe("Done");

		// INV-10: Record conflict copy with open Critical overdue deadline & committedForDate
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "RecordTaskConflict",
					originalTaskId: origId,
					conflictTaskId: confId,
					incoming: {
						title: "Incoming conflict edit",
						committedForDate: T0.localDate,
						scheduled: T0.localDate,
					},
				},
				T1,
			),
		).snapshot;

		const conflictTask = snap.tasks.find((t) => t.id === confId)!;
		expect(computeAvailability(conflictTask, null, [], T0.localDate)).toBeNull();
		// Conflict copy isolated from Today, Lookahead, and AlertTick (even Critical!)
		const afterBreach = createClockContext(must(parseIsoUtc("2026-01-11T01:00:00Z")), UTC);
		expect(buildTodayWindow(snap, afterBreach).items.some((i) => i.task.id === confId)).toBe(false);
		expect(
			buildLookaheadWindow(snap, afterBreach).hardDeadlineItems.some((i) => i.task.id === confId),
		).toBe(false);
		expect(evaluateAlertTick(snap, [], afterBreach).some((d) => d.taskId === confId)).toBe(false);
		// Surfaced exclusively in Review unresolvedConflicts
		const review = buildReviewWindow(snap, afterBreach);
		expect(review.unresolvedConflicts.map((t) => t.id)).toEqual([confId]);

		// ResolveConflict overwrite_original applies incoming fields and soft-deletes conflict copy
		snap = must(
			applyTaskCommand(
				snap,
				{
					kind: "ResolveConflict",
					originalTaskId: origId,
					conflictTaskId: confId,
					resolution: "overwrite_original",
				},
				T2,
			),
		).snapshot;
		expect(snap.tasks.find((t) => t.id === origId)!.title).toBe("Incoming conflict edit");
		expect(snap.tasks.find((t) => t.id === confId)!.deletedAt).toBe(T2.nowUtc);
		expect(buildReviewWindow(snap, afterBreach).unresolvedConflicts).toHaveLength(0);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});

	it("detects synthetic invariant violations across INV-01..INV-10", () => {
		const validSnap = createEmptySnapshot();
		expect(checkDomainInvariants(validSnap).ok).toBe(true);

		const aId = must(parseAreaId("a-missing"));
		const t1 = must(parseTaskId("t1"));
		const t2 = must(parseTaskId("t2"));
		const pId = must(parseProjectId("p1"));
		const broken: DomainSnapshot = {
			...validSnap,
			projects: [
				{
					id: pId,
					title: "P",
					notes: "",
					status: "Active",
					areaId: null,
					internalTargetDate: must(parsePlainDate("2026-02-01")),
					hardDeadline: { kind: "date", date: must(parsePlainDate("2026-01-31")), tz: UTC },
					warningLeadDays: null,
					alertLevel: "Silent",
					completedAt: null,
					droppedAt: null,
					version: 1,
					conflictOf: null,
					deletedAt: null,
					createdAt: T0.nowUtc,
					updatedAt: T0.nowUtc,
				},
			],
			tasks: [
				{
					id: t1,
					title: "T1",
					notes: "",
					lifecycle: { status: "Waiting", waitingOn: "   ", waitingSince: T0.nowUtc, followUpAt: null },
					projectId: pId,
					areaId: aId,
					tags: [],
					priority: "P2",
					estimatedMinutes: null,
					timeboxCapMinutes: null,
					deferUntil: null,
					scheduled: null,
					committedForDate: null,
					hardDeadline: null,
					warningLeadDays: null,
					alertLevel: "Nudge",
					alertEpoch: 0,
					firstStartedAt: null,
					recurrenceRuleId: null,
					occurrenceIndex: null,
					waitingProjectHoldPaused: false,
					version: 1,
					conflictOf: null,
					deletedAt: null,
					createdAt: T0.nowUtc,
					updatedAt: T0.nowUtc,
				},
				{
					id: t2,
					title: "T2",
					notes: "",
					lifecycle: { status: "Skipped", skippedAt: T0.nowUtc },
					projectId: null,
					areaId: null,
					tags: [],
					priority: "P2",
					estimatedMinutes: null,
					timeboxCapMinutes: null,
					deferUntil: null,
					scheduled: null,
					committedForDate: null,
					hardDeadline: null,
					warningLeadDays: null,
					alertLevel: "Nudge",
					alertEpoch: 0,
					firstStartedAt: null,
					recurrenceRuleId: null,
					occurrenceIndex: null,
					waitingProjectHoldPaused: false,
					version: 1,
					conflictOf: null,
					deletedAt: null,
					createdAt: T0.nowUtc,
					updatedAt: T0.nowUtc,
				},
			],
			dependencies: [
				{ upstreamTaskId: t1, downstreamTaskId: t2 },
				{ upstreamTaskId: t2, downstreamTaskId: t1 },
			],
		};

		const invRes = checkDomainInvariants(broken);
		expect(invRes.ok).toBe(false);
		const codes = new Set(invRes.violations.map((v) => v.invariant));
		expect(codes.has("INV-01")).toBe(true);
		expect(codes.has("INV-02")).toBe(true);
		expect(codes.has("INV-03")).toBe(true);
		expect(codes.has("INV-05")).toBe(true);
		expect(codes.has("INV-08")).toBe(true);
	});

	it("demotes restored InProgress task to Active if upstream reopened or deferUntil is future (INV-06)", () => {
		let snap = createEmptySnapshot();
		const tUp = must(parseTaskId("t-restore-up"));
		const tDown = must(parseTaskId("t-restore-down"));

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tUp, title: "Upstream" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tUp, targetStatus: "Active" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tUp, targetStatus: "Done" }, T0),
		).snapshot;

		snap = must(
			applyTaskCommand(snap, { kind: "CaptureTask", id: tDown, title: "Downstream" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDown, targetStatus: "Active" }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "AddDependency", upstreamTaskId: tUp, downstreamTaskId: tDown }, T0),
		).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tDown, targetStatus: "InProgress" }, T0),
		).snapshot;

		// Soft-delete downstream while InProgress, then reopen upstream while downstream is deleted.
		snap = must(applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: tDown }, T1)).snapshot;
		snap = must(
			applyTaskCommand(snap, { kind: "TransitionTask", taskId: tUp, targetStatus: "Active" }, T1),
		).snapshot;

		// Restoring downstream must demote InProgress -> Active (preserving firstStartedAt) so INV-06 holds.
		snap = must(applyTaskCommand(snap, { kind: "RestoreTask", taskId: tDown }, T2)).snapshot;
		const restoredDown = snap.tasks.find((t) => t.id === tDown)!;
		expect(restoredDown.lifecycle.status).toBe("Active");
		expect(restoredDown.firstStartedAt).toBe(T0.nowUtc);
		expect(checkDomainInvariants(snap).ok).toBe(true);
	});
});
