import { getDeadlineAnchorLocalDate } from "./time.js";
import type {
	Area,
	AreaId,
	DerivedAvailability,
	DomainSnapshot,
	InvariantCheckResult,
	InvariantViolation,
	PlainDate,
	Project,
	ProjectId,
	RecurrenceRule,
	RecurrenceRuleId,
	Task,
	TaskDependency,
	TaskId,
	TaskStatus,
} from "./types.js";

export function isTerminalLifecycleStatus(status: TaskStatus): boolean {
	return status === "Done" || status === "Skipped" || status === "Dropped";
}

export function isOpenLifecycleStatus(status: TaskStatus): boolean {
	return status !== "Done" && status !== "Skipped" && status !== "Dropped";
}

export function getEffectiveAreaId(task: Task, project: Project | null): AreaId | null {
	if (task.projectId !== null) {
		return project !== null ? project.areaId : null;
	}
	return task.areaId;
}

export function evaluateActiveAvailability(
	task: Task,
	project: Project | null,
	upstreams: readonly Task[],
	todayLocal: PlainDate,
): DerivedAvailability {
	// 1. ProjectOnHold
	if (task.projectId !== null) {
		if (
			project === null ||
			project.deletedAt !== null ||
			project.status === "OnHold" ||
			project.status === "Completed" ||
			project.status === "Dropped"
		) {
			return "ProjectOnHold";
		}
	}

	// 2. DependencyBroken (checked before Blocked so broken dependencies surface first)
	let hasBlockingUpstream = false;
	for (let i = 0; i < upstreams.length; i += 1) {
		const upstream = upstreams[i];
		if (upstream === undefined) {
			continue;
		}
		if (
			upstream.deletedAt !== null ||
			upstream.lifecycle.status === "Dropped" ||
			upstream.lifecycle.status === "Skipped"
		) {
			return "DependencyBroken";
		}
		if (upstream.lifecycle.status !== "Done") {
			hasBlockingUpstream = true;
		}
	}

	// 3. Blocked
	if (hasBlockingUpstream) {
		return "Blocked";
	}

	// 4. Deferred
	if (task.deferUntil !== null && task.deferUntil > todayLocal) {
		return "Deferred";
	}

	// 5. Ready
	return "Ready";
}

export function computeAvailability(
	task: Task,
	project: Project | null,
	upstreams: readonly Task[],
	todayLocal: PlainDate,
): DerivedAvailability | null {
	if (task.lifecycle.status !== "Active" || task.deletedAt !== null || task.conflictOf !== null) {
		return null;
	}
	return evaluateActiveAvailability(task, project, upstreams, todayLocal);
}

export function wouldCreateDependencyCycle(
	dependencies: readonly TaskDependency[],
	upstreamTaskId: TaskId,
	downstreamTaskId: TaskId,
): boolean {
	if (upstreamTaskId === downstreamTaskId) {
		return true;
	}
	const adj = new Map<TaskId, TaskId[]>();
	for (let i = 0; i < dependencies.length; i += 1) {
		const dep = dependencies[i];
		if (dep === undefined) {
			continue;
		}
		let list = adj.get(dep.upstreamTaskId);
		if (list === undefined) {
			list = [];
			adj.set(dep.upstreamTaskId, list);
		}
		list.push(dep.downstreamTaskId);
	}

	// Adding edge upstream -> downstream creates a cycle iff upstream is reachable from downstream.
	const visited = new Set<TaskId>();
	const stack: TaskId[] = [downstreamTaskId];
	while (stack.length > 0) {
		const current = stack.pop();
		if (current === undefined) {
			continue;
		}
		if (current === upstreamTaskId) {
			return true;
		}
		if (visited.has(current)) {
			continue;
		}
		visited.add(current);
		const nexts = adj.get(current);
		if (nexts !== undefined) {
			for (let i = 0; i < nexts.length; i += 1) {
				const next = nexts[i];
				if (next !== undefined && !visited.has(next)) {
					stack.push(next);
				}
			}
		}
	}
	return false;
}

export function hasDependencyCycle(dependencies: readonly TaskDependency[]): boolean {
	const adj = new Map<TaskId, TaskId[]>();
	const nodes = new Set<TaskId>();
	for (let i = 0; i < dependencies.length; i += 1) {
		const dep = dependencies[i];
		if (dep === undefined) {
			continue;
		}
		if (dep.upstreamTaskId === dep.downstreamTaskId) {
			return true;
		}
		nodes.add(dep.upstreamTaskId);
		nodes.add(dep.downstreamTaskId);
		let list = adj.get(dep.upstreamTaskId);
		if (list === undefined) {
			list = [];
			adj.set(dep.upstreamTaskId, list);
		}
		list.push(dep.downstreamTaskId);
	}

	// 0 = unvisited, 1 = visiting, 2 = visited
	const state = new Map<TaskId, number>();
	for (const start of nodes) {
		if ((state.get(start) ?? 0) !== 0) {
			continue;
		}
		const stack: Array<{ readonly node: TaskId; readonly exit: boolean }> = [
			{ node: start, exit: false },
		];
		while (stack.length > 0) {
			const frame = stack.pop();
			if (frame === undefined) {
				continue;
			}
			const { node, exit } = frame;
			if (exit) {
				state.set(node, 2);
				continue;
			}
			const currentState = state.get(node) ?? 0;
			if (currentState === 2) {
				continue;
			}
			if (currentState === 1) {
				return true;
			}
			state.set(node, 1);
			stack.push({ node, exit: true });
			const nexts = adj.get(node);
			if (nexts !== undefined) {
				for (let i = 0; i < nexts.length; i += 1) {
					const next = nexts[i];
					if (next === undefined) {
						continue;
					}
					const nextState = state.get(next) ?? 0;
					if (nextState === 1) {
						return true;
					}
					if (nextState === 0) {
						stack.push({ node: next, exit: false });
					}
				}
			}
		}
	}
	return false;
}

export function checkDomainInvariants(snapshot: DomainSnapshot): InvariantCheckResult {
	const violations: InvariantViolation[] = [];

	const areaById = new Map<AreaId, Area>();
	for (let i = 0; i < snapshot.areas.length; i += 1) {
		const area = snapshot.areas[i];
		if (area !== undefined) {
			areaById.set(area.id, area);
		}
	}

	const projectById = new Map<ProjectId, Project>();
	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const project = snapshot.projects[i];
		if (project !== undefined) {
			projectById.set(project.id, project);
		}
	}

	const ruleById = new Map<RecurrenceRuleId, RecurrenceRule>();
	for (let i = 0; i < snapshot.recurrenceRules.length; i += 1) {
		const rule = snapshot.recurrenceRules[i];
		if (rule !== undefined) {
			ruleById.set(rule.id, rule);
		}
	}

	const taskById = new Map<TaskId, Task>();
	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const task = snapshot.tasks[i];
		if (task !== undefined) {
			taskById.set(task.id, task);
		}
	}

	// INV-01: settings.activeAreaId must reference an active, non-deleted area if set
	if (snapshot.settings.activeAreaId !== null) {
		const activeArea = areaById.get(snapshot.settings.activeAreaId);
		if (activeArea === undefined || activeArea.deletedAt !== null || activeArea.conflictOf !== null) {
			violations.push({
				invariant: "INV-01",
				message: "settings.activeAreaId references missing, deleted, or conflict Area.",
				entityId: snapshot.settings.activeAreaId,
			});
		}
	}

	// Project checks (INV-01, INV-08)
	for (const project of snapshot.projects) {
		if (project.deletedAt !== null || project.conflictOf !== null) {
			continue;
		}
		if (project.areaId !== null) {
			const area = areaById.get(project.areaId);
			if (area === undefined || area.deletedAt !== null || area.conflictOf !== null) {
				violations.push({
					invariant: "INV-01",
					message: "Project areaId references missing or deleted Area.",
					entityId: project.id,
				});
			}
		}
		if (project.internalTargetDate !== null && project.hardDeadline !== null) {
			const anchorDeadlineDate = getDeadlineAnchorLocalDate(project.hardDeadline);
			if (project.internalTargetDate > anchorDeadlineDate) {
				violations.push({
					invariant: "INV-08",
					message: `Project internalTargetDate (${project.internalTargetDate}) is later than hardDeadline anchor date (${anchorDeadlineDate}).`,
					entityId: project.id,
				});
			}
		}
	}

	// Build upstream map and check INV-05 (acyclic, no self-edge, no duplicate edges) + INV-10 (no deps on conflicts)
	const upstreamsByTaskId = new Map<TaskId, Task[]>();
	const edgeKeys = new Set<string>();
	for (let i = 0; i < snapshot.dependencies.length; i += 1) {
		const dep = snapshot.dependencies[i];
		if (dep === undefined) {
			continue;
		}
		if (dep.upstreamTaskId === dep.downstreamTaskId) {
			violations.push({
				invariant: "INV-05",
				message: `Self-dependency on task ${dep.upstreamTaskId}.`,
				entityId: dep.upstreamTaskId,
			});
		}
		const edgeKey = `${dep.upstreamTaskId}\0${dep.downstreamTaskId}`;
		if (edgeKeys.has(edgeKey)) {
			violations.push({
				invariant: "INV-05",
				message: `Duplicate dependency edge ${dep.upstreamTaskId} -> ${dep.downstreamTaskId}.`,
				entityId: dep.downstreamTaskId,
			});
		}
		edgeKeys.add(edgeKey);

		const up = taskById.get(dep.upstreamTaskId);
		const down = taskById.get(dep.downstreamTaskId);
		if (up !== undefined) {
			if (up.conflictOf !== null) {
				violations.push({
					invariant: "INV-10",
					message: `Conflict copy ${up.id} must not participate in dependencies.`,
					entityId: up.id,
				});
			}
			let list = upstreamsByTaskId.get(dep.downstreamTaskId);
			if (list === undefined) {
				list = [];
				upstreamsByTaskId.set(dep.downstreamTaskId, list);
			}
			list.push(up);
		} else {
			violations.push({
				invariant: "INV-05",
				message: `Missing upstream task ${dep.upstreamTaskId} in dependency.`,
				entityId: dep.downstreamTaskId,
			});
		}
		if (down === undefined) {
			violations.push({
				invariant: "INV-05",
				message: `Missing downstream task ${dep.downstreamTaskId} in dependency.`,
				entityId: dep.upstreamTaskId,
			});
		} else if (down.conflictOf !== null) {
			violations.push({
				invariant: "INV-10",
				message: `Conflict copy ${down.id} must not participate in dependencies.`,
				entityId: down.id,
			});
		}
	}

	if (hasDependencyCycle(snapshot.dependencies)) {
		violations.push({
			invariant: "INV-05",
			message: "TaskDependency graph contains a cycle.",
		});
	}

	const openCountByRule = new Map<RecurrenceRuleId, number>();
	const seenOccurrencesByRule = new Map<RecurrenceRuleId, Set<number>>();

	for (const task of snapshot.tasks) {
		// INV-10 checks on conflict copies
		if (task.conflictOf !== null) {
			if (task.conflictOf === task.id) {
				violations.push({
					invariant: "INV-10",
					message: "Task conflictOf cannot reference itself.",
					entityId: task.id,
				});
			} else if (!taskById.has(task.conflictOf)) {
				violations.push({
					invariant: "INV-10",
					message: `Conflict copy references missing original task ${task.conflictOf}.`,
					entityId: task.id,
				});
			}
			continue;
		}

		// INV-07 pair & monotonic index checks across non-conflict tasks (including deleted/closed)
		if ((task.recurrenceRuleId === null) !== (task.occurrenceIndex === null)) {
			violations.push({
				invariant: "INV-07",
				message: "recurrenceRuleId and occurrenceIndex must either both be null or both non-null.",
				entityId: task.id,
			});
		} else if (task.recurrenceRuleId !== null && task.occurrenceIndex !== null) {
			const rule = ruleById.get(task.recurrenceRuleId);
			if (rule === undefined) {
				violations.push({
					invariant: "INV-07",
					message: `Task references missing RecurrenceRule ${task.recurrenceRuleId}.`,
					entityId: task.id,
				});
			} else {
				if (!Number.isInteger(task.occurrenceIndex) || task.occurrenceIndex < 1) {
					violations.push({
						invariant: "INV-07",
						message: `Invalid occurrenceIndex ${task.occurrenceIndex}.`,
						entityId: task.id,
					});
				}
				if (task.occurrenceIndex > rule.lastOccurrenceIndex) {
					violations.push({
						invariant: "INV-07",
						message: `occurrenceIndex ${task.occurrenceIndex} exceeds rule.lastOccurrenceIndex ${rule.lastOccurrenceIndex}.`,
						entityId: task.id,
					});
				}
				let seen = seenOccurrencesByRule.get(rule.id);
				if (seen === undefined) {
					seen = new Set();
					seenOccurrencesByRule.set(rule.id, seen);
				}
				if (seen.has(task.occurrenceIndex)) {
					violations.push({
						invariant: "INV-07",
						message: `Duplicate occurrenceIndex ${task.occurrenceIndex} on rule ${rule.id}.`,
						entityId: task.id,
					});
				}
				seen.add(task.occurrenceIndex);
			}
		}

		if (task.deletedAt !== null) {
			continue;
		}

		// INV-01: projectId !== null => areaId === null; standalone areaId must reference active area
		if (task.projectId !== null) {
			if (task.areaId !== null) {
				violations.push({
					invariant: "INV-01",
					message: "Task with non-null projectId must have areaId === null.",
					entityId: task.id,
				});
			}
			const proj = projectById.get(task.projectId);
			if (proj === undefined || proj.deletedAt !== null || proj.conflictOf !== null) {
				violations.push({
					invariant: "INV-01",
					message: `Task references missing or deleted Project ${task.projectId}.`,
					entityId: task.id,
				});
			} else if (
				(proj.status === "Completed" || proj.status === "Dropped") &&
				isOpenLifecycleStatus(task.lifecycle.status)
			) {
				violations.push({
					invariant: "INV-06",
					message: `Open task ${task.id} cannot belong to ${proj.status} project ${proj.id}.`,
					entityId: task.id,
				});
			}
		} else if (task.areaId !== null) {
			const area = areaById.get(task.areaId);
			if (area === undefined || area.deletedAt !== null || area.conflictOf !== null) {
				violations.push({
					invariant: "INV-01",
					message: `Standalone task references missing or deleted Area ${task.areaId}.`,
					entityId: task.id,
				});
			}
		}

		// INV-02: Waiting requires non-blank waitingOn
		if (task.lifecycle.status === "Waiting" && task.lifecycle.waitingOn.trim().length === 0) {
			violations.push({
				invariant: "INV-02",
				message: "Waiting task must have non-empty waitingOn.",
				entityId: task.id,
			});
		}

		// INV-03: Skipped requires recurrenceRuleId !== null
		if (task.lifecycle.status === "Skipped" && task.recurrenceRuleId === null) {
			violations.push({
				invariant: "INV-03",
				message: "Non-recurring task cannot enter Skipped state.",
				entityId: task.id,
			});
		}

		// INV-04: Dropped requires valid dropReason
		if (
			task.lifecycle.status === "Dropped" &&
			task.lifecycle.dropReason !== "cancelled" &&
			task.lifecycle.dropReason !== "handed_off" &&
			task.lifecycle.dropReason !== "superseded"
		) {
			violations.push({
				invariant: "INV-04",
				message: "Dropped task must carry a valid dropReason.",
				entityId: task.id,
			});
		}

		// INV-06: InProgress tasks must have firstStartedAt, active project, and all upstreams Done
		if (task.lifecycle.status === "InProgress") {
			if (task.firstStartedAt === null) {
				violations.push({
					invariant: "INV-06",
					message: "InProgress task must have firstStartedAt populated.",
					entityId: task.id,
				});
			}
			if (task.projectId !== null) {
				const proj = projectById.get(task.projectId);
				if (proj === undefined || proj.deletedAt !== null || proj.status !== "Active") {
					violations.push({
						invariant: "INV-06",
						message: "InProgress task cannot belong to non-Active project.",
						entityId: task.id,
					});
				}
			}
			const upstreams = upstreamsByTaskId.get(task.id);
			if (upstreams !== undefined) {
				for (const up of upstreams) {
					if (up.deletedAt !== null || up.lifecycle.status !== "Done") {
						violations.push({
							invariant: "INV-06",
							message: `InProgress task ${task.id} has non-Done upstream ${up.id}.`,
							entityId: task.id,
						});
					}
				}
			}
		}

		// INV-07: Single open instance per RecurrenceRule
		if (task.recurrenceRuleId !== null && isOpenLifecycleStatus(task.lifecycle.status)) {
			const nextCount = (openCountByRule.get(task.recurrenceRuleId) ?? 0) + 1;
			openCountByRule.set(task.recurrenceRuleId, nextCount);
			if (nextCount > 1) {
				violations.push({
					invariant: "INV-07",
					message: `RecurrenceRule ${task.recurrenceRuleId} has ${nextCount} open non-deleted non-conflict instances.`,
					entityId: task.recurrenceRuleId,
				});
			}
		}
	}

	// Ensure closed projects have no active recurrence rules still attached
	for (const rule of snapshot.recurrenceRules) {
		if (rule.deletedAt !== null || rule.conflictOf !== null || !rule.active) {
			continue;
		}
		if (rule.projectId !== null) {
			const proj = projectById.get(rule.projectId);
			if (proj === undefined || proj.deletedAt !== null || proj.status === "Completed" || proj.status === "Dropped") {
				violations.push({
					invariant: "INV-06",
					message: `Active recurrence rule ${rule.id} cannot remain attached to closed/missing project ${rule.projectId}.`,
					entityId: rule.id,
				});
			}
		}
	}

	if (violations.length === 0) {
		return { ok: true, violations: [] };
	}
	return { ok: false, violations };
}
