import { describe, expect, it } from "vitest";
import { CliError, parseCliArgs, runCli } from "../src/index.js";
import { formatCaptureText, formatInboxText, formatTodayText } from "../src/format.js";

function expectParseError(argv: readonly string[]): CliError {
	try {
		parseCliArgs(argv);
	} catch (error) {
		expect(error).toBeInstanceOf(CliError);
		return error as CliError;
	}
	throw new Error(`Expected parseCliArgs(${JSON.stringify(argv)}) to throw CliError`);
}

describe("CLI argument parsing and validation", () => {
	it("parses minimal add command with zero structural fields and global options anywhere", () => {
		const res = parseCliArgs(["--data-dir", "/tmp/gtd", "add", "Buy milk", "--json"]);
		expect(res.global.dataDir).toBe("/tmp/gtd");
		expect(res.global.json).toBe(true);
		expect(res.command).toEqual({
			kind: "add",
			id: undefined,
			title: "Buy milk",
			notes: undefined,
			projectId: undefined,
			areaId: undefined,
			tags: undefined,
			priority: undefined,
			alertLevel: undefined,
			scheduled: undefined,
			deferUntil: undefined,
			deadline: undefined,
			warningLeadDays: undefined,
		});
	});

	it("parses full add options including repeated tags, instant/date deadlines, --tz, and --", () => {
		const res = parseCliArgs([
			"add",
			"--tz=America/New_York",
			"--notes",
			"- line item",
			"--project",
			"proj-1",
			"--tag",
			"@desk",
			"--tag",
			"deep_work",
			"--priority",
			"high",
			"--alert",
			"Critical",
			"--scheduled",
			"2026-04-01",
			"--defer",
			"2026-03-28",
			"--deadline",
			"2026-04-05",
			"--warn-days",
			"3",
			"--",
			"-dash title",
		]);

		expect(res.global.timeZone).toBe("America/New_York");
		expect(res.command).toEqual({
			kind: "add",
			id: undefined,
			title: "-dash title",
			notes: "- line item",
			projectId: "proj-1",
			areaId: undefined,
			tags: ["@desk", "deep_work"],
			priority: "P1",
			alertLevel: "Critical",
			scheduled: "2026-04-01",
			deferUntil: "2026-03-28",
			deadline: { kind: "date", date: "2026-04-05" },
			warningLeadDays: 3,
		});
	});

	it("accepts --priority high|normal|low (case-insensitive) plus legacy P1|P2|P3, prints High/Normal/Low, and hides --timebox", async () => {
		expect(parseCliArgs(["add", "A", "--priority", "high"]).command).toMatchObject({ priority: "P1" });
		expect(parseCliArgs(["add", "A", "--priority", "HIGH"]).command).toMatchObject({ priority: "P1" });
		expect(parseCliArgs(["add", "A", "--priority", "Normal"]).command).toMatchObject({ priority: "P2" });
		expect(parseCliArgs(["add", "A", "--priority", "low"]).command).toMatchObject({ priority: "P3" });
		expect(parseCliArgs(["add", "A", "--priority", "P1"]).command).toMatchObject({ priority: "P1" });
		expect(parseCliArgs(["add", "A", "--priority", "p2"]).command).toMatchObject({ priority: "P2" });
		expect(parseCliArgs(["add", "A", "--priority", "P3"]).command).toMatchObject({ priority: "P3" });
		expect(parseCliArgs(["triage", "t-1", "--priority", "low"]).command).toMatchObject({ priority: "P3" });
		expect(
			parseCliArgs([
				"conflicts",
				"resolve",
				"o",
				"c",
				"--strategy",
				"merge",
				"--priority",
				"high",
			]).command,
		).toMatchObject({ priority: "P1" });
		expect(
			parseCliArgs([
				"recur",
				"create",
				"Weekly",
				"--mode",
				"StrictCalendar",
				"--anchor-field",
				"scheduled",
				"--anchor-date",
				"2026-04-06",
				"--unit",
				"week",
				"--priority",
				"normal",
			]).command,
		).toMatchObject({ priority: "P2" });

		expect(expectParseError(["add", "Task", "--priority", "urgent"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["add", "Task", "--timebox", "30"]).category).toBe("INVALID_ARGS");
		expect(
			expectParseError([
				"recur",
				"create",
				"Weekly",
				"--mode",
				"StrictCalendar",
				"--anchor-field",
				"scheduled",
				"--anchor-date",
				"2026-04-06",
				"--unit",
				"week",
				"--timebox",
				"30",
			]).category,
		).toBe("INVALID_ARGS");

		let helpText = "";
		const helpCode = await runCli(["--help"], {
			stdout: (s) => {
				helpText += s;
			},
		});
		expect(helpCode).toBe(0);
		expect(helpText).toContain("--priority high|normal|low");
		expect(helpText).not.toContain("--timebox");
		expect(helpText).not.toContain("P1|P2|P3");

		const makeTask = (id: string, priority: "P1" | "P2" | "P3") =>
			({
				id,
				title: `Task ${id}`,
				notes: "",
				lifecycle: { status: "Inbox" as const },
				projectId: null,
				areaId: null,
				tags: [],
				priority,
				estimatedMinutes: null,
				timeboxCapMinutes: null,
				deferUntil: null,
				scheduled: null,
				committedForDate: null,
				hardDeadline: null,
				warningLeadDays: null,
				alertLevel: "Silent" as const,
				alertEpoch: 0,
				firstStartedAt: null,
				recurrenceRuleId: null,
				occurrenceIndex: null,
				waitingProjectHoldPaused: false,
				version: 1,
				conflictOf: null,
				deletedAt: null,
				createdAt: "2026-04-01T10:00:00Z",
				updatedAt: "2026-04-01T10:00:00Z",
			}) as unknown as Parameters<typeof formatInboxText>[0][number];

		const highTask = makeTask("t-h", "P1");
		const normalTask = makeTask("t-n", "P2");
		const lowTask = makeTask("t-l", "P3");

		expect(formatCaptureText({ task: highTask, events: [] })).toContain("(High, Silent)");
		const inboxOut = formatInboxText([highTask, normalTask, lowTask]);
		expect(inboxOut).toContain(" | High | ");
		expect(inboxOut).toContain(" | Normal | ");
		expect(inboxOut).toContain(" | Low | ");
		expect(inboxOut).not.toMatch(/\bP[123]\b/);

		const todayOut = formatTodayText({
			localDate: "2026-04-01" as never,
			wipCount: 1,
			wipCap: 5,
			wipExceeded: false,
			items: [
				{
					task: highTask,
					availability: "Ready",
					isAdvanceCommitment: false,
					matchesActiveArea: true,
				},
			],
			scheduledDueItems: [
				{
					task: lowTask,
					effectiveAreaId: null,
					isPastDue: false,
				},
			],
			overdueTriageItems: [],
		});
		expect(todayOut).toContain(" | High | ");
		expect(todayOut).toContain(" | Low | ");
		expect(todayOut).not.toMatch(/\bP[123]\b/);
	});

	it("parses triage, today, drop, wait, ack, conflicts resolve, import, export, and helper subcommands", () => {
		const triage = parseCliArgs([
			"triage",
			"t-1",
			"--status",
			"Waiting",
			"--waiting-on",
			"Alice",
			"--follow-up",
			"2026-04-02T14:00:00Z",
			"--project",
			"null",
			"--area",
			"area-1",
			"--tag",
			"ops",
			"--commit",
			"2026-04-01",
			"--expected-version",
			"2",
		]);
		expect(triage.command).toMatchObject({
			kind: "triage",
			taskId: "t-1",
			targetStatus: "Waiting",
			waitingOn: "Alice",
			followUpAt: "2026-04-02T14:00:00Z",
			projectId: null,
			areaId: "area-1",
			tags: ["ops"],
			committedForDate: "2026-04-01",
			expectedVersion: 2,
		});

		const today = parseCliArgs(["today", "--commit", "t-1", "--area", "a-1", "--tag", "@focus"]);
		expect(today.command).toEqual({
			kind: "today",
			commitTaskId: "t-1",
			uncommitTaskId: undefined,
			areaId: "a-1",
			tag: "@focus",
		});

		const drop = parseCliArgs([
			"drop",
			"t-2",
			"--reason",
			"superseded",
			"--series",
			"advance_next",
		]);
		expect(drop.command).toMatchObject({
			kind: "drop",
			taskId: "t-2",
			dropReason: "superseded",
			seriesAction: "advance_next",
		});

		const wait = parseCliArgs(["wait", "t-3", "--on", "Vendor reply", "--follow-up", "2026-05-01T10:00:00Z"]);
		expect(wait.command).toMatchObject({
			kind: "wait",
			taskId: "t-3",
			waitingOn: "Vendor reply",
			followUpAt: "2026-05-01T10:00:00Z",
		});

		const ack = parseCliArgs([
			"ack",
			"t-4",
			"--trigger",
			"HardDeadline",
			"--epoch",
			"0",
			"--anchor",
			"date:2026-04-05",
		]);
		expect(ack.command).toEqual({
			kind: "ack",
			taskId: "t-4",
			triggerKind: "HardDeadline",
			alertEpoch: 0,
			anchorKey: "date:2026-04-05",
		});

		const resolve = parseCliArgs([
			"conflicts",
			"resolve",
			"orig-1",
			"conf-1",
			"--strategy",
			"merge",
			"--title",
			"Merged title",
		]);
		expect(resolve.command).toMatchObject({
			kind: "conflicts_resolve",
			originalTaskId: "orig-1",
			conflictTaskId: "conf-1",
			resolution: "merge",
			title: "Merged title",
		});

		const imp = parseCliArgs(["import", "./backup.jsonl", "--replace"]);
		expect(imp.command).toEqual({
			kind: "import",
			jsonlPath: "./backup.jsonl",
			replace: true,
		});

		const exp = parseCliArgs(["export", "./out.jsonl"]);
		expect(exp.command).toEqual({ kind: "export", targetPath: "./out.jsonl" });

		const recur = parseCliArgs([
			"recur",
			"create",
			"Weekly review",
			"--mode",
			"StrictCalendar",
			"--anchor-field",
			"scheduled",
			"--anchor-date",
			"2026-04-06",
			"--every",
			"1",
			"--unit",
			"week",
			"--project",
			"p-1",
		]);
		expect(recur.command).toMatchObject({
			kind: "recur_create",
			title: "Weekly review",
			mode: "StrictCalendar",
			anchorField: "scheduled",
			anchorDate: "2026-04-06",
			every: 1,
			unit: "week",
			projectId: "p-1",
		});

		expect(parseCliArgs(["inbox"]).command).toEqual({ kind: "inbox" });
		expect(parseCliArgs(["lookahead"]).command).toEqual({ kind: "lookahead" });
		expect(parseCliArgs(["review"]).command).toEqual({ kind: "review" });
		expect(parseCliArgs(["conflicts"]).command).toEqual({ kind: "conflicts_list" });
		expect(parseCliArgs(["status"]).command).toEqual({ kind: "status" });
		expect(parseCliArgs(["start", "t-1"]).command).toMatchObject({ kind: "start", taskId: "t-1" });
		expect(parseCliArgs(["done", "t-1"]).command).toMatchObject({ kind: "done", taskId: "t-1" });
		expect(parseCliArgs(["skip", "t-1"]).command).toMatchObject({ kind: "skip", taskId: "t-1" });
		expect(parseCliArgs(["project", "create", "Launch", "--target", "2026-05-01"]).command).toMatchObject({
			kind: "project_create",
			title: "Launch",
			internalTargetDate: "2026-05-01",
		});
		expect(parseCliArgs(["project", "hold", "p-1"]).command).toMatchObject({
			kind: "project_transition",
			projectId: "p-1",
			targetStatus: "OnHold",
		});
		expect(parseCliArgs(["project", "complete", "p-1", "--disposition", "detach"]).command).toMatchObject({
			kind: "project_transition",
			projectId: "p-1",
			targetStatus: "Completed",
			childDisposition: "detach",
		});
		expect(parseCliArgs(["area", "create", "Work"]).command).toMatchObject({
			kind: "area_create",
			name: "Work",
		});
		expect(parseCliArgs(["dep", "add", "t-1", "t-2"]).command).toEqual({
			kind: "dep_add",
			upstreamTaskId: "t-1",
			downstreamTaskId: "t-2",
		});
		expect(parseCliArgs(["dep", "rm", "t-1", "t-2"]).command).toEqual({
			kind: "dep_rm",
			upstreamTaskId: "t-1",
			downstreamTaskId: "t-2",
		});
	});

	it("rejects invalid arguments, missing required flags, and bad values with clear errors", async () => {
		expect(expectParseError(["add"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["add", "   "]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["add", "Task", "--bogus"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["add", "Task", "--project"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["add", "Task", "--project", "--json"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["add", "Task", "--priority", "P9"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["add", "Task", "--scheduled", "2026-02-30"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["add", "Task", "--tag", "bad tag"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["--tz", "Mars/Olympus", "status"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["drop", "t-1"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["wait", "t-1"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["triage", "t-1", "--status", "Waiting"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["triage", "t-1", "--status", "Dropped"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["triage", "t-1"]).category).toBe("MISSING_ARGUMENT");
		expect(expectParseError(["today", "--commit", "a", "--uncommit", "b"]).category).toBe("INVALID_ARGS");
		expect(expectParseError(["conflicts", "resolve", "o", "c"]).category).toBe("MISSING_ARGUMENT");
		expect(
			expectParseError([
				"conflicts",
				"resolve",
				"o",
				"c",
				"--strategy",
				"keep_original",
				"--title",
				"No",
			]).category,
		).toBe("INVALID_ARGS");
		expect(expectParseError(["unknowncmd"]).category).toBe("UNKNOWN_COMMAND");

		let errText = "";
		const exitCode = await runCli(["drop", "t-1", "--reason", "nope"], {
			stderr: (s) => {
				errText += s;
			},
		});
		expect(exitCode).toBe(1);
		expect(errText).toContain("reason");
		expect(errText).toContain("cancelled");
	});
});
