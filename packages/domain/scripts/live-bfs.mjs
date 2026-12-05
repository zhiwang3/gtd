import {
	applyAreaCommand,
	applyProjectCommand,
	applyRecurrenceCommand,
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
	isOpenLifecycleStatus,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTaskId,
} from "../dist/index.js";

function must(res) {
	if (!res.ok) {
		throw new Error(`Unexpected failure (${res.error.code}): ${res.error.message}`);
	}
	return res.value;
}

const UTC = must(parseIanaTimeZone("UTC"));
const CLOCK = createClockContext(must(parseIsoUtc("2026-01-15T10:00:00Z")), UTC);
const AREA_1 = must(parseAreaId("a1"));
const PROJ_1 = must(parseProjectId("p1"));
const T1 = must(parseTaskId("t1"));
const T2 = must(parseTaskId("t2"));
const R1 = must(parseRecurrenceRuleId("r1"));
const R_T1 = must(parseTaskId("rt1"));
const C1 = must(parseTaskId("c1"));
const MAX_VISITED_PER_SLICE = 20000;

function canonicalKey(snap) {
	const areas = snap.areas
		.map((a) => `${a.id}:${a.deletedAt !== null ? "D" : "A"}`)
		.sort()
		.join(",");
	const projects = snap.projects
		.map((p) => `${p.id}:${p.status}:${p.areaId ?? "-"}:${p.deletedAt !== null ? "D" : "A"}`)
		.sort()
		.join(",");
	const rules = snap.recurrenceRules
		.map((r) => `${r.id}:${r.active ? "1" : "0"}:${r.projectId ?? "-"}:${r.lastOccurrenceIndex}`)
		.sort()
		.join(",");
	const tasks = snap.tasks
		.map((t) => {
			const hold = t.waitingProjectHoldPaused ? "H" : "";
			const del = t.deletedAt !== null ? "X" : "";
			const conf = t.conflictOf ?? "-";
			return `${t.id}:${t.lifecycle.status}:${t.projectId ?? "-"}:${t.areaId ?? "-"}:${conf}:${hold}${del}`;
		})
		.sort()
		.join(",");
	const deps = snap.dependencies
		.map((d) => `${d.upstreamTaskId}->${d.downstreamTaskId}`)
		.sort()
		.join(",");
	return `${areas}|${projects}|${rules}|${tasks}|${deps}|${snap.settings.activeAreaId ?? "-"}`;
}

function verifyState(snap) {
	const inv = checkDomainInvariants(snap);
	if (!inv.ok) {
		throw new Error(`Invariant violation: ${JSON.stringify(inv.violations)}`);
	}

	const projById = new Map(snap.projects.map((p) => [p.id, p]));
	const taskById = new Map(snap.tasks.map((t) => [t.id, t]));
	const todayWin = buildTodayWindow(snap, CLOCK);
	const lookWin = buildLookaheadWindow(snap, CLOCK);
	const revWin = buildReviewWindow(snap, CLOCK);
	const alerts = evaluateAlertTick(snap, [], CLOCK);

	for (const task of snap.tasks) {
		const proj = task.projectId !== null ? (projById.get(task.projectId) ?? null) : null;
		const ups = snap.dependencies
			.filter((d) => d.downstreamTaskId === task.id)
			.map((d) => taskById.get(d.upstreamTaskId))
			.filter((u) => u !== undefined);
		const avail = computeAvailability(task, proj, ups, CLOCK.localDate);

		if (task.conflictOf !== null) {
			if (avail !== null) {
				throw new Error(`Conflict copy ${task.id} had non-null availability ${avail}`);
			}
			if (todayWin.items.some((i) => i.task.id === task.id)) {
				throw new Error(`Conflict copy ${task.id} leaked into Today window`);
			}
			if (lookWin.scheduledItems.some((i) => i.task.id === task.id)) {
				throw new Error(`Conflict copy ${task.id} leaked into Lookahead window`);
			}
			if (alerts.some((a) => a.taskId === task.id)) {
				throw new Error(`Conflict copy ${task.id} leaked into Alerts`);
			}
			if (task.deletedAt === null && !revWin.unresolvedConflicts.some((t) => t.id === task.id)) {
				throw new Error(`Active conflict copy ${task.id} missing from Review unresolvedConflicts`);
			}
		} else if (task.lifecycle.status === "Active" && task.deletedAt === null) {
			if (avail === null) {
				throw new Error(`Active non-deleted task ${task.id} had null availability`);
			}
		} else {
			if (avail !== null) {
				throw new Error(`Non-active/deleted task ${task.id} had non-null availability ${avail}`);
			}
		}
	}

	const propTarget = snap.tasks.find((t) => t.conflictOf === null);
	if (propTarget !== undefined) {
		const prop = createCommandProposal({
			id: "bfs-prop",
			proposedBy: "ai",
			summary: "No-op check",
			command: {
				target: "task",
				command: { kind: "TransitionTask", taskId: propTarget.id, targetStatus: "Active" },
			},
			clock: CLOCK,
		});
		const unconfirmed = confirmProposal(
			snap,
			prop,
			{ confirmedByUser: false, confirmedAt: CLOCK.nowUtc },
			CLOCK,
		);
		if (unconfirmed.ok || unconfirmed.error.code !== "PROPOSAL_NOT_CONFIRMED") {
			throw new Error("INV-09 proposal confirmation guard failed!");
		}
	}
}

function enumerateTaskLifecycleActions(snap, task, options = {}) {
	const actions = [];
	const st = task.lifecycle.status;

	if (task.deletedAt !== null) {
		if (options.allowRestore) {
			actions.push({
				label: `restore_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "RestoreTask", taskId: task.id, supersedeOpenSuccessor: true },
						CLOCK,
					),
			});
		}
		return actions;
	}

	if (st === "Inbox" || st === "Waiting" || st === "Someday") {
		actions.push({
			label: `to_active_${task.id}`,
			run: () =>
				applyTaskCommand(snap, { kind: "TransitionTask", taskId: task.id, targetStatus: "Active" }, CLOCK),
		});
	}
	if (st === "Done" || st === "Skipped" || st === "Dropped") {
		actions.push({
			label: `reopen_${task.id}`,
			run: () =>
				applyTaskCommand(
					snap,
					{
						kind: "TransitionTask",
						taskId: task.id,
						targetStatus: "Active",
						supersedeOpenSuccessor: true,
					},
					CLOCK,
				),
		});
	}
	if (st === "Active" || st === "Waiting") {
		actions.push({
			label: `to_ip_${task.id}`,
			run: () =>
				applyTaskCommand(
					snap,
					{ kind: "TransitionTask", taskId: task.id, targetStatus: "InProgress" },
					CLOCK,
				),
		});
	}
	if (st === "Inbox" || st === "Active" || st === "InProgress") {
		actions.push({
			label: `to_wait_${task.id}`,
			run: () =>
				applyTaskCommand(
					snap,
					{
						kind: "TransitionTask",
						taskId: task.id,
						targetStatus: "Waiting",
						waitingOn: "External",
					},
					CLOCK,
				),
		});
	}
	if ((options.allowSomeday ?? true) && (st === "Inbox" || st === "Active")) {
		actions.push({
			label: `to_someday_${task.id}`,
			run: () =>
				applyTaskCommand(
					snap,
					{ kind: "TransitionTask", taskId: task.id, targetStatus: "Someday" },
					CLOCK,
				),
		});
	}
	if (st === "Active" || st === "InProgress" || st === "Waiting") {
		actions.push({
			label: `to_done_${task.id}`,
			run: () =>
				applyTaskCommand(
					snap,
					{
						kind: "TransitionTask",
						taskId: task.id,
						targetStatus: "Done",
						...(options.nextOccurrenceTaskId ? { nextOccurrenceTaskId: options.nextOccurrenceTaskId } : {}),
					},
					CLOCK,
				),
		});
		if (task.recurrenceRuleId !== null) {
			actions.push({
				label: `to_skip_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "TransitionTask",
							taskId: task.id,
							targetStatus: "Skipped",
							...(options.nextOccurrenceTaskId ? { nextOccurrenceTaskId: options.nextOccurrenceTaskId } : {}),
						},
						CLOCK,
					),
			});
		}
	}
	if (isOpenLifecycleStatus(st) && (options.allowDrop ?? true)) {
		if (task.recurrenceRuleId === null) {
			actions.push({
				label: `to_drop_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "TransitionTask",
							taskId: task.id,
							targetStatus: "Dropped",
							dropReason: "handed_off",
						},
						CLOCK,
					),
			});
		}
	}
	if (options.allowSoftDelete && task.recurrenceRuleId === null) {
		actions.push({
			label: `soft_delete_${task.id}`,
			run: () => applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: task.id }, CLOCK),
		});
	}
	return actions;
}

function runSliceBfs(name, seed, enumerateActions) {
	const t0 = performance.now();
	verifyState(seed);
	const visited = new Map([[canonicalKey(seed), seed]]);
	const queue = [seed];
	let transitionsExplored = 0;
	let acceptedTransitions = 0;
	let guardedRejections = 0;
	let deadlocks = 0;

	while (queue.length > 0) {
		if (visited.size > MAX_VISITED_PER_SLICE) {
			throw new Error(`Slice ${name} exceeded MAX_VISITED_PER_SLICE=${MAX_VISITED_PER_SLICE} with queueRemaining=${queue.length}`);
		}
		const state = queue.shift();
		const actions = enumerateActions(state);
		if (actions.length === 0) {
			deadlocks += 1;
			throw new Error(`Deadlock in slice ${name} at state ${canonicalKey(state)}`);
		}
		let validOutgoing = 0;
		for (const action of actions) {
			transitionsExplored += 1;
			const res = action.run();
			if (!res.ok) {
				guardedRejections += 1;
				continue;
			}
			validOutgoing += 1;
			acceptedTransitions += 1;
			const nextSnap = res.value.snapshot;
			verifyState(nextSnap);
			const key = canonicalKey(nextSnap);
			if (!visited.has(key)) {
				if (visited.size >= MAX_VISITED_PER_SLICE) {
					throw new Error(
						`Slice ${name} reached MAX_VISITED_PER_SLICE=${MAX_VISITED_PER_SLICE} before draining queue (queueRemaining=${queue.length + 1})`,
					);
				}
				visited.set(key, nextSnap);
				queue.push(nextSnap);
			}
		}
		if (validOutgoing === 0) {
			deadlocks += 1;
			throw new Error(`Deadlock (0 valid outgoing transitions) in slice ${name} at state ${canonicalKey(state)}`);
		}
	}

	return {
		name,
		visitedStates: visited.size,
		queueRemaining: queue.length,
		transitionsExplored,
		acceptedTransitions,
		guardedRejections,
		invariantViolations: 0,
		deadlocks,
		durationMs: Number((performance.now() - t0).toFixed(2)),
	};
}

// Slice 1: Task 8-state lifecycle + SoftDelete/Restore + Dependency DAG cycle & INV-06 reopen guard
function buildTaskDepSliceSeed() {
	let s = createEmptySnapshot();
	s = must(applyAreaCommand(s, { kind: "CreateArea", id: AREA_1, name: "Work" }, CLOCK)).snapshot;
	s = must(applyTaskCommand(s, { kind: "CaptureTask", id: T1, title: "Upstream", areaId: AREA_1 }, CLOCK)).snapshot;
	s = must(applyTaskCommand(s, { kind: "CaptureTask", id: T2, title: "Downstream", areaId: AREA_1 }, CLOCK)).snapshot;
	return s;
}

function enumerateTaskDepActions(snap) {
	const actions = [];
	const t1Obj = snap.tasks.find((t) => t.id === T1);
	const t2Obj = snap.tasks.find((t) => t.id === T2);
	if (t1Obj !== undefined) {
		actions.push(...enumerateTaskLifecycleActions(snap, t1Obj));
	}
	if (t2Obj !== undefined) {
		actions.push(...enumerateTaskLifecycleActions(snap, t2Obj, { allowSoftDelete: true, allowRestore: true }));
	}
	if (t1Obj && t2Obj && t1Obj.deletedAt === null && t2Obj.deletedAt === null) {
		const has12 = snap.dependencies.some((d) => d.upstreamTaskId === T1 && d.downstreamTaskId === T2);
		const has21 = snap.dependencies.some((d) => d.upstreamTaskId === T2 && d.downstreamTaskId === T1);
		if (!has12) {
			actions.push({
				label: "add_dep_1_2",
				run: () => applyTaskCommand(snap, { kind: "AddDependency", upstreamTaskId: T1, downstreamTaskId: T2 }, CLOCK),
			});
		} else {
			actions.push({
				label: "rem_dep_1_2",
				run: () => applyTaskCommand(snap, { kind: "RemoveDependency", upstreamTaskId: T1, downstreamTaskId: T2 }, CLOCK),
			});
		}
		if (!has21) {
			actions.push({
				label: "add_dep_2_1",
				run: () => applyTaskCommand(snap, { kind: "AddDependency", upstreamTaskId: T2, downstreamTaskId: T1 }, CLOCK),
			});
		} else {
			actions.push({
				label: "rem_dep_2_1",
				run: () => applyTaskCommand(snap, { kind: "RemoveDependency", upstreamTaskId: T2, downstreamTaskId: T1 }, CLOCK),
			});
		}
	}
	return actions;
}

// Slice 2: Project Active/OnHold/Completed/Dropped + dispositions + Area soft-delete INV-01
function buildProjectAreaSliceSeed() {
	let s = createEmptySnapshot();
	s = must(applyAreaCommand(s, { kind: "CreateArea", id: AREA_1, name: "Work" }, CLOCK)).snapshot;
	s = must(applySettingsCommand(s, { kind: "UpdateSettings", activeAreaId: AREA_1 }, CLOCK)).snapshot;
	s = must(
		applyProjectCommand(
			s,
			{
				kind: "CreateProject",
				id: PROJ_1,
				title: "Core",
				areaId: AREA_1,
				internalTargetDate: must(parsePlainDate("2026-01-20")),
				hardDeadline: { kind: "date", date: must(parsePlainDate("2026-01-25")), tz: UTC },
			},
			CLOCK,
		),
	).snapshot;
	s = must(applyTaskCommand(s, { kind: "CaptureTask", id: T1, title: "Proj Child", projectId: PROJ_1 }, CLOCK)).snapshot;
	s = must(applyTaskCommand(s, { kind: "CaptureTask", id: T2, title: "Standalone", areaId: AREA_1 }, CLOCK)).snapshot;
	return s;
}

function enumerateProjectAreaActions(snap) {
	const actions = [];
	const p1 = snap.projects.find((p) => p.id === PROJ_1);
	const a1 = snap.areas.find((a) => a.id === AREA_1);
	const t1Obj = snap.tasks.find((t) => t.id === T1);
	const t2Obj = snap.tasks.find((t) => t.id === T2);

	if (t1Obj !== undefined) {
		actions.push(
			...enumerateTaskLifecycleActions(snap, t1Obj, { allowSomeday: false, allowDrop: false }),
		);
	}
	if (t2Obj !== undefined) {
		const st = t2Obj.lifecycle.status;
		if (st === "Inbox" || st === "Done") {
			actions.push({
				label: "t2_active",
				run: () => applyTaskCommand(snap, { kind: "TransitionTask", taskId: T2, targetStatus: "Active" }, CLOCK),
			});
		}
		if (st === "Active") {
			actions.push({
				label: "t2_done",
				run: () => applyTaskCommand(snap, { kind: "TransitionTask", taskId: T2, targetStatus: "Done" }, CLOCK),
			});
		}
	}
	if (p1 && p1.deletedAt === null) {
		if (p1.status === "Active") {
			actions.push({
				label: "proj_on_hold",
				run: () => applyProjectCommand(snap, { kind: "TransitionProject", projectId: PROJ_1, targetStatus: "OnHold" }, CLOCK),
			});
			for (const targetStatus of ["Completed", "Dropped"]) {
				for (const childDisposition of ["complete_remaining", "drop_remaining", "detach"]) {
					actions.push({
						label: `proj_${targetStatus}_${childDisposition}`,
						run: () =>
							applyProjectCommand(
								snap,
								{
									kind: "TransitionProject",
									projectId: PROJ_1,
									targetStatus,
									childDisposition,
									recurrenceDisposition: "detach",
								},
								CLOCK,
							),
					});
				}
			}
		} else if (p1.status === "OnHold") {
			actions.push({
				label: "proj_active",
				run: () => applyProjectCommand(snap, { kind: "TransitionProject", projectId: PROJ_1, targetStatus: "Active" }, CLOCK),
			});
		} else {
			actions.push({
				label: "proj_reopen",
				run: () => applyProjectCommand(snap, { kind: "TransitionProject", projectId: PROJ_1, targetStatus: "Active" }, CLOCK),
			});
		}
	}
	if (a1 && a1.deletedAt === null) {
		actions.push({
			label: "soft_delete_area",
			run: () => applyAreaCommand(snap, { kind: "SoftDeleteArea", areaId: AREA_1 }, CLOCK),
		});
	}
	return actions;
}

// Slice 3: Recurrence series advance, skip, drop, soft-delete, restore, and reopen superseding (INV-07)
function buildRecurrenceSliceSeed() {
	let s = createEmptySnapshot();
	s = must(
		applyRecurrenceCommand(
			s,
			{
				kind: "CreateRecurrenceSeries",
				ruleId: R1,
				firstTaskId: R_T1,
				title: "Recurring",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: must(parsePlainDate("2026-01-15")),
				every: 1,
				unit: "day",
			},
			CLOCK,
		),
	).snapshot;
	return s;
}

function enumerateRecurrenceActions(snap) {
	const actions = [];
	const r1 = snap.recurrenceRules.find((r) => r.id === R1);
	const canAdvance = r1 !== undefined && r1.active && r1.lastOccurrenceIndex < 2;
	const nextId = r1 !== undefined ? must(parseTaskId(`rt${r1.lastOccurrenceIndex + 1}`)) : undefined;

	for (const task of snap.tasks) {
		if (task.deletedAt !== null) {
			actions.push({
				label: `restore_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "RestoreTask", taskId: task.id, supersedeOpenSuccessor: true },
						CLOCK,
					),
			});
			continue;
		}
		const st = task.lifecycle.status;
		if (st === "Inbox" || st === "Waiting") {
			actions.push({
				label: `to_active_${task.id}`,
				run: () =>
					applyTaskCommand(snap, { kind: "TransitionTask", taskId: task.id, targetStatus: "Active" }, CLOCK),
			});
		}
		if (st === "Active") {
			actions.push({
				label: `to_ip_${task.id}`,
				run: () =>
					applyTaskCommand(snap, { kind: "TransitionTask", taskId: task.id, targetStatus: "InProgress" }, CLOCK),
			});
		}
		if (st === "Active" || st === "InProgress") {
			actions.push({
				label: `to_wait_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "TransitionTask", taskId: task.id, targetStatus: "Waiting", waitingOn: "External" },
						CLOCK,
					),
			});
		}
		if (st === "Active" || st === "InProgress" || st === "Waiting") {
			if (canAdvance || !r1?.active) {
				actions.push({
					label: `to_done_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "TransitionTask",
								taskId: task.id,
								targetStatus: "Done",
								...(nextId ? { nextOccurrenceTaskId: nextId } : {}),
							},
							CLOCK,
						),
				});
				actions.push({
					label: `to_skip_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "TransitionTask",
								taskId: task.id,
								targetStatus: "Skipped",
								...(nextId ? { nextOccurrenceTaskId: nextId } : {}),
							},
							CLOCK,
						),
				});
			}
		}
		if (st === "Done" || st === "Skipped" || st === "Dropped") {
			actions.push({
				label: `reopen_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "TransitionTask",
							taskId: task.id,
							targetStatus: "Active",
							supersedeOpenSuccessor: true,
						},
						CLOCK,
					),
			});
		}
		if (isOpenLifecycleStatus(st) && r1?.active) {
			actions.push({
				label: `drop_end_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "TransitionTask",
							taskId: task.id,
							targetStatus: "Dropped",
							dropReason: "cancelled",
							seriesAction: "end_series",
						},
						CLOCK,
					),
			});
			actions.push({
				label: `soft_delete_end_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "SoftDeleteTask", taskId: task.id, seriesAction: "end_series" },
						CLOCK,
					),
			});
			if (canAdvance) {
				actions.push({
					label: `drop_adv_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "TransitionTask",
								taskId: task.id,
								targetStatus: "Dropped",
								dropReason: "cancelled",
								seriesAction: "advance_next",
								...(nextId ? { nextOccurrenceTaskId: nextId } : {}),
							},
							CLOCK,
						),
				});
				actions.push({
					label: `soft_delete_adv_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "SoftDeleteTask",
								taskId: task.id,
								seriesAction: "advance_next",
								...(nextId ? { nextOccurrenceTaskId: nextId } : {}),
							},
							CLOCK,
						),
				});
			}
		} else if (isOpenLifecycleStatus(st) && !r1?.active) {
			actions.push({
				label: `drop_inactive_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "TransitionTask",
							taskId: task.id,
							targetStatus: "Dropped",
							dropReason: "cancelled",
							seriesAction: "end_series",
						},
						CLOCK,
					),
			});
		}
	}
	return actions;
}

// Slice 4: Conflict copy isolation and ResolveConflict modes (INV-10)
function buildConflictSliceSeed() {
	let s = createEmptySnapshot();
	s = must(applyTaskCommand(s, { kind: "CaptureTask", id: T1, title: "Original" }, CLOCK)).snapshot;
	return s;
}

function enumerateConflictActions(snap) {
	const actions = [];
	const t1Obj = snap.tasks.find((t) => t.id === T1);
	const c1Obj = snap.tasks.find((t) => t.id === C1);
	if (t1Obj !== undefined) {
		actions.push(...enumerateTaskLifecycleActions(snap, t1Obj, { allowSoftDelete: true, allowRestore: true }));
	}
	if (c1Obj === undefined) {
		actions.push({
			label: "record_conflict_c1",
			run: () =>
				applyTaskCommand(
					snap,
					{
						kind: "RecordTaskConflict",
						originalTaskId: T1,
						conflictTaskId: C1,
						incoming: { title: "Conflict T1", scheduled: CLOCK.localDate },
					},
					CLOCK,
				),
		});
	} else if (c1Obj.deletedAt === null) {
		for (const resolution of ["keep_original", "overwrite_original", "merge"]) {
			actions.push({
				label: `resolve_${resolution}`,
				run: () =>
					applyTaskCommand(
						snap,
						{
							kind: "ResolveConflict",
							originalTaskId: T1,
							conflictTaskId: C1,
							resolution,
							...(resolution === "merge" ? { mergedFields: { title: "Merged T1" } } : {}),
						},
						CLOCK,
					),
			});
		}
	}
	return actions;
}

const slices = [
	runSliceBfs("task-lifecycle-and-dependencies", buildTaskDepSliceSeed(), enumerateTaskDepActions),
	runSliceBfs("project-area-and-dispositions", buildProjectAreaSliceSeed(), enumerateProjectAreaActions),
	runSliceBfs("recurrence-series-lifecycle", buildRecurrenceSliceSeed(), enumerateRecurrenceActions),
	runSliceBfs("conflict-isolation-and-resolution", buildConflictSliceSeed(), enumerateConflictActions),
];

const totals = slices.reduce(
	(acc, s) => ({
		visitedStates: acc.visitedStates + s.visitedStates,
		queueRemaining: acc.queueRemaining + s.queueRemaining,
		transitionsExplored: acc.transitionsExplored + s.transitionsExplored,
		acceptedTransitions: acc.acceptedTransitions + s.acceptedTransitions,
		guardedRejections: acc.guardedRejections + s.guardedRejections,
		invariantViolations: acc.invariantViolations + s.invariantViolations,
		deadlocks: acc.deadlocks + s.deadlocks,
		durationMs: Number((acc.durationMs + s.durationMs).toFixed(2)),
	}),
	{
		visitedStates: 0,
		queueRemaining: 0,
		transitionsExplored: 0,
		acceptedTransitions: 0,
		guardedRejections: 0,
		invariantViolations: 0,
		deadlocks: 0,
		durationMs: 0,
	},
);

if (totals.queueRemaining !== 0 || totals.deadlocks !== 0 || totals.invariantViolations !== 0) {
	throw new Error(`Exhaustive check failed: ${JSON.stringify(totals)}`);
}

console.log(
	JSON.stringify(
		{
			status: "PASS",
			exhaustive: true,
			slices,
			totals,
		},
		null,
		2,
	),
);
