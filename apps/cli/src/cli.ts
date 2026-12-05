import crypto from "node:crypto";
import type { AnchoredDeadlineInput } from "@gtd/app";
import type { IanaTimeZone, Task } from "@gtd/domain";
import { parseCliArgs, type CliCommand, type DeadlineArg } from "./args.js";
import { createCliClient, type CliClientOptions, type CliTaskMutationResult } from "./client.js";
import { resolveConfiguredTimeZoneFast } from "./discovery.js";
import { formatCliError } from "./errors.js";
import {
	formatAckText,
	formatAreaListText,
	formatAreaText,
	formatCaptureText,
	formatConflictResolvedText,
	formatConflictsText,
	formatDependencyText,
	formatExportText,
	formatHelpText,
	formatImportText,
	formatInboxText,
	formatLookaheadText,
	formatProjectListText,
	formatProjectText,
	formatRecurrenceText,
	formatReviewText,
	formatStatusText,
	formatTaskMutationText,
	formatTodayText,
	type ConflictPairView,
} from "./format.js";

export interface CliIo {
	readonly stdout?: ((text: string) => void) | undefined;
	readonly stderr?: ((text: string) => void) | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
	readonly now?: (() => Date) | undefined;
	readonly fetchImpl?: typeof fetch | undefined;
	readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
	readonly portPollIntervalMs?: number | undefined;
	readonly portWaitTimeoutMs?: number | undefined;
	readonly retryDelaysMs?: readonly number[] | undefined;
	readonly requestTimeoutMs?: number | undefined;
}

function buildDeadlineInput(
	deadline: DeadlineArg | undefined,
	explicitTz: IanaTimeZone | undefined,
	env: Readonly<Record<string, string | undefined>>,
): AnchoredDeadlineInput | undefined {
	if (deadline === undefined) {
		return undefined;
	}
	const tz = explicitTz ?? resolveConfiguredTimeZoneFast({ env });
	if (deadline.kind === "date") {
		return { kind: "date", date: deadline.date, tz };
	}
	return { kind: "instant", utc: deadline.utc, originTz: tz };
}

function writeJson(out: (text: string) => void, payload: unknown): void {
	out(`${JSON.stringify(payload, null, 2)}\n`);
}

function emitTaskMutationResult(
	verb: string,
	outcome: CliTaskMutationResult,
	json: boolean,
	stdout: (text: string) => void,
	stderr: (text: string) => void,
): number {
	if (outcome.status === "conflict") {
		if (json) {
			writeJson(stdout, outcome);
		} else {
			stderr(formatTaskMutationText(verb, outcome));
		}
		return 1;
	}
	if (json) {
		writeJson(stdout, outcome);
	} else {
		stdout(formatTaskMutationText(verb, outcome));
	}
	return 0;
}

async function executeParsedCommand(
	command: CliCommand,
	options: {
		readonly json: boolean;
		readonly explicitTz: IanaTimeZone | undefined;
		readonly env: Readonly<Record<string, string | undefined>>;
		readonly clientOptions: CliClientOptions;
		readonly stdout: (text: string) => void;
		readonly stderr: (text: string) => void;
	},
): Promise<number> {
	const { json, explicitTz, env, clientOptions, stdout, stderr } = options;

	if (command.kind === "help") {
		const text = formatHelpText(command.topic);
		if (json) {
			writeJson(stdout, { help: text, topic: command.topic ?? null });
		} else {
			stdout(text);
		}
		return 0;
	}

	const client = await createCliClient(clientOptions);

	switch (command.kind) {
		case "status": {
			const status = await client.getStatus();
			if (json) {
				writeJson(stdout, status);
			} else {
				stdout(formatStatusText(status));
			}
			return 0;
		}

		case "add": {
			const hardDeadline = buildDeadlineInput(command.deadline, explicitTz, env);
			const result = await client.captureTask({
				id: command.id ?? crypto.randomUUID(),
				title: command.title,
				notes: command.notes,
				projectId: command.projectId,
				areaId: command.areaId,
				tags: command.tags,
				priority: command.priority,
				alertLevel: command.alertLevel,
				scheduled: command.scheduled,
				deferUntil: command.deferUntil,
				hardDeadline,
				warningLeadDays: command.warningLeadDays,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatCaptureText(result));
			}
			return 0;
		}

		case "inbox": {
			const snapshot = await client.getSnapshot();
			const tasks = snapshot.tasks.filter(
				(t) => t.deletedAt === null && t.conflictOf === null && t.lifecycle.status === "Inbox",
			);
			if (json) {
				writeJson(stdout, { count: tasks.length, tasks });
			} else {
				stdout(formatInboxText(tasks));
			}
			return 0;
		}

		case "triage": {
			const outcome = await client.triageTask({
				taskId: command.taskId,
				targetStatus: command.targetStatus,
				projectId: command.projectId,
				areaId: command.areaId,
				tags: command.tags,
				waitingOn: command.waitingOn,
				followUpAt: command.followUpAt,
				scheduled: command.scheduled,
				deferUntil: command.deferUntil,
				committedForDate: command.committedForDate,
				dropReason: command.dropReason,
				seriesAction: command.seriesAction,
				priority: command.priority,
				alertLevel: command.alertLevel,
				notes: command.notes,
				expectedVersion: command.expectedVersion,
			});
			return emitTaskMutationResult("Triaged task", outcome, json, stdout, stderr);
		}

		case "today": {
			let commitOutcome: CliTaskMutationResult | undefined;
			if (command.commitTaskId !== undefined) {
				commitOutcome = await client.commitForToday({ taskId: command.commitTaskId });
			} else if (command.uncommitTaskId !== undefined) {
				commitOutcome = await client.commitForToday({
					taskId: command.uncommitTaskId,
					committedForDate: null,
				});
			}

			if (commitOutcome !== undefined && commitOutcome.status === "conflict") {
				return emitTaskMutationResult("Commit for today", commitOutcome, json, stdout, stderr);
			}

			const rawWindow = await client.getTodayWindow();
			const hasFilter = command.areaId !== undefined || command.tag !== undefined;
			const matches = (effectiveAreaId: string | null, tags: readonly string[]): boolean => {
				if (command.areaId !== undefined && effectiveAreaId !== command.areaId) {
					return false;
				}
				if (command.tag !== undefined && !tags.includes(command.tag)) {
					return false;
				}
				return true;
			};

			const filteredWindow = hasFilter
				? {
						...rawWindow,
						items: rawWindow.items.filter((i) => matches(i.effectiveAreaId, i.task.tags)),
						scheduledDueItems: rawWindow.scheduledDueItems.filter((s) =>
							matches(s.effectiveAreaId, s.task.tags),
						),
						overdueTriageItems: rawWindow.overdueTriageItems.filter((o) =>
							matches(o.effectiveAreaId, o.task.tags),
						),
					}
				: rawWindow;

			if (json) {
				writeJson(
					stdout,
					commitOutcome !== undefined
						? { ...filteredWindow, committedTask: commitOutcome.task }
						: filteredWindow,
				);
			} else {
				stdout(formatTodayText(filteredWindow, { areaId: command.areaId, tag: command.tag }));
			}
			return 0;
		}

		case "lookahead": {
			const window = await client.getLookaheadWindow();
			if (json) {
				writeJson(stdout, window);
			} else {
				stdout(formatLookaheadText(window));
			}
			return 0;
		}

		case "start": {
			const outcome = await client.transitionTask({
				taskId: command.taskId,
				targetStatus: "InProgress",
				expectedVersion: command.expectedVersion,
			});
			return emitTaskMutationResult("Started task", outcome, json, stdout, stderr);
		}

		case "done": {
			const outcome = await client.transitionTask({
				taskId: command.taskId,
				targetStatus: "Done",
				expectedVersion: command.expectedVersion,
				nextOccurrenceTaskId: command.nextOccurrenceTaskId,
			});
			return emitTaskMutationResult("Completed task", outcome, json, stdout, stderr);
		}

		case "skip": {
			const outcome = await client.transitionTask({
				taskId: command.taskId,
				targetStatus: "Skipped",
				expectedVersion: command.expectedVersion,
				nextOccurrenceTaskId: command.nextOccurrenceTaskId,
			});
			return emitTaskMutationResult("Skipped task", outcome, json, stdout, stderr);
		}

		case "drop": {
			const outcome = await client.transitionTask({
				taskId: command.taskId,
				targetStatus: "Dropped",
				dropReason: command.dropReason,
				seriesAction: command.seriesAction,
				expectedVersion: command.expectedVersion,
				nextOccurrenceTaskId: command.nextOccurrenceTaskId,
			});
			return emitTaskMutationResult("Dropped task", outcome, json, stdout, stderr);
		}

		case "wait": {
			const outcome = await client.transitionTask({
				taskId: command.taskId,
				targetStatus: "Waiting",
				waitingOn: command.waitingOn,
				followUpAt: command.followUpAt,
				expectedVersion: command.expectedVersion,
			});
			return emitTaskMutationResult("Waiting task", outcome, json, stdout, stderr);
		}

		case "ack": {
			const outcome = await client.ackAlert({
				taskId: command.taskId,
				triggerKind: command.triggerKind,
				alertEpoch: command.alertEpoch,
				anchorKey: command.anchorKey,
			});
			if (json) {
				writeJson(stdout, outcome);
			} else {
				stdout(formatAckText(outcome));
			}
			return 0;
		}

		case "review": {
			const review = await client.getReviewWindow();
			if (json) {
				writeJson(stdout, review);
			} else {
				stdout(formatReviewText(review));
			}
			return 0;
		}

		case "conflicts_list": {
			const snapshot = await client.getSnapshot();
			const taskById = new Map<string, Task>();
			for (const t of snapshot.tasks) {
				taskById.set(t.id, t);
			}
			const pairs: ConflictPairView[] = [];
			for (const t of snapshot.tasks) {
				if (t.deletedAt === null && t.conflictOf !== null) {
					pairs.push({
						conflictTask: t,
						originalTask: taskById.get(t.conflictOf) ?? null,
					});
				}
			}
			if (json) {
				writeJson(stdout, { count: pairs.length, conflicts: pairs });
			} else {
				stdout(formatConflictsText(pairs));
			}
			return 0;
		}

		case "conflicts_resolve": {
			const hasMergeFields =
				command.title !== undefined ||
				command.notes !== undefined ||
				command.priority !== undefined ||
				command.scheduled !== undefined ||
				command.deferUntil !== undefined;
			const result = await client.resolveConflict({
				originalTaskId: command.originalTaskId,
				conflictTaskId: command.conflictTaskId,
				resolution: command.resolution,
				expectedOriginalVersion: command.expectedOriginalVersion,
				mergedFields:
					command.resolution === "merge"
						? hasMergeFields
							? {
									title: command.title,
									notes: command.notes,
									priority: command.priority,
									scheduled: command.scheduled,
									deferUntil: command.deferUntil,
								}
							: {}
						: undefined,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatConflictResolvedText(result, command.resolution));
			}
			return 0;
		}

		case "export": {
			const result = await client.exportJsonl(command.targetPath);
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatExportText(result));
			}
			return 0;
		}

		case "import": {
			const result = await client.importJsonl(command.jsonlPath, command.replace);
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatImportText(result));
			}
			return 0;
		}

		case "project_create": {
			const hardDeadline = buildDeadlineInput(command.deadline, explicitTz, env);
			const result = await client.createProject({
				id: command.id ?? crypto.randomUUID(),
				title: command.title,
				notes: command.notes,
				status: command.status,
				areaId: command.areaId,
				internalTargetDate: command.internalTargetDate,
				hardDeadline,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatProjectText("Created", result));
			}
			return 0;
		}

		case "project_list": {
			const snapshot = await client.getSnapshot();
			const projects = snapshot.projects.filter((p) => p.deletedAt === null && p.conflictOf === null);
			if (json) {
				writeJson(stdout, { count: projects.length, projects });
			} else {
				stdout(formatProjectListText(projects));
			}
			return 0;
		}

		case "project_transition": {
			const result = await client.transitionProject({
				projectId: command.projectId,
				targetStatus: command.targetStatus,
				childDisposition: command.childDisposition,
				recurrenceDisposition: command.recurrenceDisposition,
				expectedVersion: command.expectedVersion,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatProjectText("Updated", result));
			}
			return 0;
		}

		case "area_create": {
			const result = await client.createArea({
				id: command.id ?? crypto.randomUUID(),
				name: command.name,
				description: command.description,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatAreaText(result));
			}
			return 0;
		}

		case "area_list": {
			const snapshot = await client.getSnapshot();
			const areas = snapshot.areas.filter((a) => a.deletedAt === null && a.conflictOf === null);
			if (json) {
				writeJson(stdout, { count: areas.length, areas });
			} else {
				stdout(formatAreaListText(areas));
			}
			return 0;
		}

		case "dep_add": {
			const result = await client.addDependency({
				upstreamTaskId: command.upstreamTaskId,
				downstreamTaskId: command.downstreamTaskId,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatDependencyText("Added", result));
			}
			return 0;
		}

		case "dep_rm": {
			const result = await client.removeDependency({
				upstreamTaskId: command.upstreamTaskId,
				downstreamTaskId: command.downstreamTaskId,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatDependencyText("Removed", result));
			}
			return 0;
		}

		case "recur_create": {
			const anchorTz = command.anchorTz ?? explicitTz;
			const hasOffsets =
				command.deferOffsetDays !== undefined ||
				command.scheduledOffsetDays !== undefined ||
				command.deadlineOffsetDays !== undefined;
			const relativeOffsets = hasOffsets
				? {
						...(command.deferOffsetDays !== undefined
							? { deferOffsetDays: command.deferOffsetDays }
							: {}),
						...(command.scheduledOffsetDays !== undefined
							? { scheduledOffsetDays: command.scheduledOffsetDays }
							: {}),
						...(command.deadlineOffsetDays !== undefined
							? { deadlineOffsetDays: command.deadlineOffsetDays }
							: {}),
					}
				: undefined;
			const deadlineSpec =
				command.anchorField === "hardDeadline"
					? {
							kind: "date" as const,
							tz: anchorTz ?? resolveConfiguredTimeZoneFast({ env }),
						}
					: undefined;

			const result = await client.createRecurrenceSeries({
				ruleId: command.ruleId ?? crypto.randomUUID(),
				firstTaskId: command.firstTaskId ?? crypto.randomUUID(),
				title: command.title,
				notes: command.notes,
				mode: command.mode,
				anchorField: command.anchorField,
				anchorDate: command.anchorDate,
				every: command.every,
				unit: command.unit,
				relativeOffsets,
				deadlineSpec,
				anchorTz,
				projectId: command.projectId,
				areaId: command.areaId,
				tags: command.tags,
				priority: command.priority,
				alertLevel: command.alertLevel,
				warningLeadDays: command.warningLeadDays,
			});
			if (json) {
				writeJson(stdout, result);
			} else {
				stdout(formatRecurrenceText(result));
			}
			return 0;
		}
	}
}

export async function runCli(argv: readonly string[], io?: CliIo): Promise<number> {
	const stdout = io?.stdout ?? ((text: string) => process.stdout.write(text));
	const stderr = io?.stderr ?? ((text: string) => process.stderr.write(text));
	const env = io?.env ?? process.env;
	const rawJsonFlag = argv.includes("--json");

	try {
		const parsed = parseCliArgs(argv);
		const clientOptions: CliClientOptions = {
			dataDir: parsed.global.dataDir,
			dbPath: parsed.global.dbPath,
			timeZone: parsed.global.timeZone,
			env,
			now: io?.now,
			fetchImpl: io?.fetchImpl,
			sleepImpl: io?.sleepImpl,
			portPollIntervalMs: io?.portPollIntervalMs,
			portWaitTimeoutMs: io?.portWaitTimeoutMs,
			retryDelaysMs: io?.retryDelaysMs,
			requestTimeoutMs: io?.requestTimeoutMs,
		};

		return await executeParsedCommand(parsed.command, {
			json: parsed.global.json,
			explicitTz: parsed.global.timeZone,
			env,
			clientOptions,
			stdout,
			stderr,
		});
	} catch (error) {
		const formatted = formatCliError(error, rawJsonFlag);
		stderr(formatted.text);
		return formatted.exitCode;
	}
}
