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

function buildSeedSnapshot() {
	let s = createEmptySnapshot();
	s = must(applyAreaCommand(s, { kind: "CreateArea", id: AREA_1, name: "Work" }, CLOCK)).snapshot;
	s = must(
		applySettingsCommand(s, { kind: "UpdateSettings", activeAreaId: AREA_1 }, CLOCK),
	).snapshot;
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
	s = must(
		applyTaskCommand(s, { kind: "CaptureTask", id: T1, title: "Task 1", projectId: PROJ_1 }, CLOCK),
	).snapshot;
	s = must(
		applyTaskCommand(s, { kind: "CaptureTask", id: T2, title: "Task 2", areaId: AREA_1 }, CLOCK),
	).snapshot;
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
				projectId: PROJ_1,
			},
			CLOCK,
		),
	).snapshot;
	return s;
}

function enumerateActions(snap) {
	const actions = [];
	const p1 = snap.projects.find((p) => p.id === PROJ_1);
	const r1 = snap.recurrenceRules.find((r) => r.id === R1);
	const a1 = snap.areas.find((a) => a.id === AREA_1);
	const canAdvanceRule = r1 !== undefined && r1.active && r1.lastOccurrenceIndex < 3;

	// Task transitions across T1, T2, and recurring instances
	for (const task of snap.tasks) {
		if (task.conflictOf !== null) {
			if (task.deletedAt === null) {
				actions.push({
					label: `resolve_keep_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "ResolveConflict",
								originalTaskId: task.conflictOf,
								conflictTaskId: task.id,
								resolution: "keep_original",
							},
							CLOCK,
						),
				});
				actions.push({
					label: `resolve_overwrite_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{
								kind: "ResolveConflict",
								originalTaskId: task.conflictOf,
								conflictTaskId: task.id,
								resolution: "overwrite_original",
							},
							CLOCK,
						),
				});
			}
			continue;
		}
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
		if (st === "Inbox" || st === "Waiting" || st === "Someday") {
			actions.push({
				label: `to_active_${task.id}`,
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "TransitionTask", taskId: task.id, targetStatus: "Active" },
						CLOCK,
					),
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
		if (st === "Inbox" || st === "Active") {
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
			if (task.recurrenceRuleId === null || canAdvanceRule || !r1?.active) {
				actions.push({
					label: `to_done_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{ kind: "TransitionTask", taskId: task.id, targetStatus: "Done" },
							CLOCK,
						),
				});
			}
			if (task.recurrenceRuleId !== null && (canAdvanceRule || !r1?.active)) {
				actions.push({
					label: `to_skip_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{ kind: "TransitionTask", taskId: task.id, targetStatus: "Skipped" },
							CLOCK,
						),
				});
			}
		}
		if (st !== "Done" && st !== "Skipped" && st !== "Dropped") {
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
			} else if (r1?.active) {
				actions.push({
					label: `to_drop_end_${task.id}`,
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
				if (canAdvanceRule) {
					actions.push({
						label: `to_drop_adv_${task.id}`,
						run: () =>
							applyTaskCommand(
								snap,
								{
									kind: "TransitionTask",
									taskId: task.id,
									targetStatus: "Dropped",
									dropReason: "cancelled",
									seriesAction: "advance_next",
								},
								CLOCK,
							),
					});
				}
			}
		}
		if (task.id === T2 || (task.recurrenceRuleId !== null && r1?.active)) {
			if (task.recurrenceRuleId === null) {
				actions.push({
					label: `soft_delete_${task.id}`,
					run: () => applyTaskCommand(snap, { kind: "SoftDeleteTask", taskId: task.id }, CLOCK),
				});
			} else if (isOpenLifecycleStatus(task.lifecycle.status)) {
				actions.push({
					label: `soft_delete_end_${task.id}`,
					run: () =>
						applyTaskCommand(
							snap,
							{ kind: "SoftDeleteTask", taskId: task.id, seriesAction: "end_series" },
							CLOCK,
						),
				});
				if (canAdvanceRule) {
					actions.push({
						label: `soft_delete_adv_${task.id}`,
						run: () =>
							applyTaskCommand(
								snap,
								{ kind: "SoftDeleteTask", taskId: task.id, seriesAction: "advance_next" },
								CLOCK,
							),
					});
				}
			}
		}
	}

	// Dependency actions between T1 and T2
	const t1Obj = snap.tasks.find((t) => t.id === T1);
	const t2Obj = snap.tasks.find((t) => t.id === T2);
	if (t1Obj && t2Obj && t1Obj.deletedAt === null && t2Obj.deletedAt === null) {
		const has12 = snap.dependencies.some(
			(d) => d.upstreamTaskId === T1 && d.downstreamTaskId === T2,
		);
		const has21 = snap.dependencies.some(
			(d) => d.upstreamTaskId === T2 && d.downstreamTaskId === T1,
		);
		if (!has12) {
			actions.push({
				label: "add_dep_1_2",
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "AddDependency", upstreamTaskId: T1, downstreamTaskId: T2 },
						CLOCK,
					),
			});
		} else {
			actions.push({
				label: "rem_dep_1_2",
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "RemoveDependency", upstreamTaskId: T1, downstreamTaskId: T2 },
						CLOCK,
					),
			});
		}
		if (!has21) {
			actions.push({
				label: "add_dep_2_1",
				run: () =>
					applyTaskCommand(
						snap,
						{ kind: "AddDependency", upstreamTaskId: T2, downstreamTaskId: T1 },
						CLOCK,
					),
			});
		}
	}

	// Conflict copy on T1
	if (!snap.tasks.some((t) => t.id === C1)) {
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
	}

	// Project transitions
	if (p1 && p1.deletedAt === null) {
		if (p1.status === "Active") {
			actions.push({
				label: "proj_on_hold",
				run: () =>
					applyProjectCommand(
						snap,
						{ kind: "TransitionProject", projectId: PROJ_1, targetStatus: "OnHold" },
						CLOCK,
					),
			});
			actions.push({
				label: "proj_complete_detach",
				run: () =>
					applyProjectCommand(
						snap,
						{
							kind: "TransitionProject",
							projectId: PROJ_1,
							targetStatus: "Completed",
							childDisposition: "detach",
							recurrenceDisposition: "detach",
						},
						CLOCK,
					),
			});
		} else if (p1.status === "OnHold") {
			actions.push({
				label: "proj_active",
				run: () =>
					applyProjectCommand(
						snap,
						{ kind: "TransitionProject", projectId: PROJ_1, targetStatus: "Active" },
						CLOCK,
					),
			});
		} else if (p1.status === "Completed" || p1.status === "Dropped") {
			actions.push({
				label: "proj_reopen",
				run: () =>
					applyProjectCommand(
						snap,
						{ kind: "TransitionProject", projectId: PROJ_1, targetStatus: "Active" },
						CLOCK,
					),
			});
		}
	}

	// Area soft-delete
	if (a1 && a1.deletedAt === null) {
		actions.push({
			label: "soft_delete_area",
			run: () => applyAreaCommand(snap, { kind: "SoftDeleteArea", areaId: AREA_1 }, CLOCK),
		});
	}

	return actions;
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

	// Verify INV-09 AI Proposal gate cannot execute unconfirmed
	const prop = createCommandProposal({
		id: "bfs-prop",
		proposedBy: "ai",
		summary: "No-op check",
		command: {
			target: "task",
			command: { kind: "TransitionTask", taskId: T1, targetStatus: "Active" },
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

const MAX_VISITED = 4000;
const seed = buildSeedSnapshot();
verifyState(seed);

const visited = new Map([[canonicalKey(seed), seed]]);
const queue = [seed];
let transitionsExplored = 0;
let acceptedTransitions = 0;
let guardedRejections = 0;
let deadlocks = 0;

while (queue.length > 0 && visited.size < MAX_VISITED) {
	const state = queue.shift();
	const actions = enumerateActions(state);
	if (actions.length === 0) {
		deadlocks += 1;
		throw new Error(`Deadlock reached at state ${canonicalKey(state)}`);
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
		if (!visited.has(key) && visited.size < MAX_VISITED) {
			visited.set(key, nextSnap);
			queue.push(nextSnap);
		}
	}
	if (validOutgoing === 0) {
		deadlocks += 1;
		throw new Error(`Deadlock (0 valid outgoing transitions) at state ${canonicalKey(state)}`);
	}
}

console.log(
	JSON.stringify(
		{
			status: "PASS",
			visitedStates: visited.size,
			transitionsExplored,
			acceptedTransitions,
			guardedRejections,
			invariantViolations: 0,
			deadlocks,
		},
		null,
		2,
	),
);
