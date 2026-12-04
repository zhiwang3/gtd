import { parseIsoUtc, parseTaskId, type AlertDispatch } from "@gtd/domain";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_WINDOWS_POWERSHELL_AUMID,
	OsDesktopAlertChannel,
	buildPowerShellToastScript,
	buildToastXml,
	encodePowerShellCommand,
	escapeToastXml,
} from "../src/index.js";

function makeDispatch(overrides?: Partial<AlertDispatch>): AlertDispatch {
	const taskId = parseTaskId("task-toast-1");
	const utc = parseIsoUtc("2026-03-10T10:00:00.000Z");
	if (!taskId.ok || !utc.ok) {
		throw new Error("Invalid fixture");
	}
	return {
		taskId: taskId.value,
		taskTitle: '紧急报税 <A&B> "核对" \'确认\'',
		triggerKind: "HardDeadline",
		level: "Critical",
		alertEpoch: 0,
		anchorKey: "hard_deadline:2026-03-10T10:00:00.000Z",
		snoozeCount: 0,
		escalationStep: 0,
		coalescedSteps: [],
		triggeredAtUtc: utc.value,
		nextStepDueAtUtc: utc.value,
		piercesSuppression: true,
		...overrides,
	};
}

describe("@gtd/daemon OsDesktopAlertChannel & XML/PowerShell encoding", () => {
	it("escapes XML special characters, preserves CJK Unicode, and sets scenario='alarm' only for Critical", () => {
		const raw = '紧急报税 <A&B> "核对" \'确认\'\u0000\u0007';
		const escaped = escapeToastXml(raw);
		expect(escaped).toBe("紧急报税 &lt;A&amp;B&gt; &quot;核对&quot; &apos;确认&apos;");

		const criticalXml = buildToastXml(makeDispatch({ level: "Critical" }));
		expect(criticalXml.startsWith('<toast scenario="alarm">')).toBe(true);
		expect(criticalXml).toContain("紧急报税 &lt;A&amp;B&gt; &quot;核对&quot; &apos;确认&apos;");

		const nudgeXml = buildToastXml(makeDispatch({ level: "Nudge", piercesSuppression: false }));
		expect(nudgeXml.startsWith("<toast>")).toBe(true);
		expect(nudgeXml).not.toContain('scenario="alarm"');
	});

	it("builds single-quoted PowerShell script and UTF-16LE Base64 -EncodedCommand cleanly", () => {
		const dispatch = makeDispatch({
			level: "Critical",
			coalescedSteps: [1, 2],
			escalationStep: 3,
		});
		const script = buildPowerShellToastScript(dispatch, DEFAULT_WINDOWS_POWERSHELL_AUMID);
		expect(script).toContain("Windows.UI.Notifications.ToastNotificationManager");
		expect(script).toContain(DEFAULT_WINDOWS_POWERSHELL_AUMID);
		expect(script).toContain('scenario="alarm"');

		const encoded = encodePowerShellCommand(script);
		const decoded = Buffer.from(encoded, "base64").toString("utf16le");
		expect(decoded).toBe(script);
	});

	it("executes real async Windows toast PowerShell process cleanly and enforces timeout guard", async () => {
		const channel = new OsDesktopAlertChannel();
		const res = await channel.send(makeDispatch());
		expect(res.ok).toBe(true);
		expect(res.exitCode).toBe(0);
		expect(res.errorMessage).toBeNull();

		const timeoutChannel = new OsDesktopAlertChannel({ timeoutMs: 5 });
		const timedOut = await timeoutChannel.send(makeDispatch());
		expect(timedOut.ok).toBe(false);
		expect(timedOut.errorMessage).toContain("timed out");
	});
});
