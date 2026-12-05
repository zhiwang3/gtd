import { describe, expect, it } from "vitest";
import { CliError, parseCliArgs, runCli } from "../src/index.js";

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
			timeboxCapMinutes: undefined,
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
			"P1",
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
			"--timebox",
			"45",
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
			timeboxCapMinutes: 45,
		});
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
