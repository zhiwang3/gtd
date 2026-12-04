import { spawn } from "node:child_process";
import type { AlertDispatch } from "@gtd/domain";

export const DEFAULT_WINDOWS_POWERSHELL_AUMID =
	"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";
export const DEFAULT_TOAST_TIMEOUT_MS = 10_000;

export interface AlertChannelResult {
	readonly ok: boolean;
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly errorMessage: string | null;
}

export interface AlertChannel {
	readonly name: string;
	send(dispatch: AlertDispatch): Promise<AlertChannelResult>;
}

export interface OsDesktopAlertChannelOptions {
	readonly appUserModelId?: string | undefined;
	readonly timeoutMs?: number | undefined;
	readonly powershellPath?: string | undefined;
}

// Strip XML 1.0 illegal C0 control characters (keep tab, LF, CR) while preserving Unicode/CJK.
const INVALID_XML_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function escapeToastXml(input: string): string {
	return input
		.replace(INVALID_XML_CONTROL_RE, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function formatToastMetadata(dispatch: AlertDispatch): string {
	if (dispatch.level === "Critical") {
		const stepLabel = `Step ${dispatch.escalationStep + 1}`;
		if (dispatch.coalescedSteps.length > 0) {
			return `${dispatch.triggerKind} · ${stepLabel} (coalesced ${dispatch.coalescedSteps.length} missed)`;
		}
		return `${dispatch.triggerKind} · ${stepLabel}`;
	}
	return `${dispatch.triggerKind} · Reminder`;
}

export function buildToastXml(dispatch: AlertDispatch): string {
	const scenarioAttr = dispatch.level === "Critical" ? ' scenario="alarm"' : "";
	const header = escapeToastXml(`GTD ${dispatch.level}`);
	const title = escapeToastXml(dispatch.taskTitle);
	const detail = escapeToastXml(formatToastMetadata(dispatch));

	return `<toast${scenarioAttr}><visual><binding template="ToastGeneric"><text>${header}</text><text>${title}</text><text>${detail}</text></binding></visual></toast>`;
}

function toPowerShellSingleQuotedLiteral(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

export function buildPowerShellToastScript(
	dispatch: AlertDispatch,
	appUserModelId: string = DEFAULT_WINDOWS_POWERSHELL_AUMID,
): string {
	const toastXml = buildToastXml(dispatch);
	return [
		"$ErrorActionPreference = 'Stop'",
		"$ProgressPreference = 'SilentlyContinue'",
		"[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
		"[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
		"$xmlDoc = [Windows.Data.Xml.Dom.XmlDocument]::new()",
		`$xmlDoc.LoadXml(${toPowerShellSingleQuotedLiteral(toastXml)})`,
		"$toast = [Windows.UI.Notifications.ToastNotification]::new($xmlDoc)",
		`$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${toPowerShellSingleQuotedLiteral(appUserModelId)})`,
		"$notifier.Show($toast)",
	].join("\n");
}

export function encodePowerShellCommand(script: string): string {
	return Buffer.from(script, "utf16le").toString("base64");
}

export class OsDesktopAlertChannel implements AlertChannel {
	readonly name = "os-desktop";
	private readonly appUserModelId: string;
	private readonly timeoutMs: number;
	private readonly powershellPath: string;

	constructor(options?: OsDesktopAlertChannelOptions) {
		this.appUserModelId = options?.appUserModelId ?? DEFAULT_WINDOWS_POWERSHELL_AUMID;
		this.timeoutMs = options?.timeoutMs ?? DEFAULT_TOAST_TIMEOUT_MS;
		this.powershellPath = options?.powershellPath ?? "powershell.exe";
	}

	send(dispatch: AlertDispatch): Promise<AlertChannelResult> {
		const script = buildPowerShellToastScript(dispatch, this.appUserModelId);
		const encodedCommand = encodePowerShellCommand(script);

		return new Promise<AlertChannelResult>((resolve) => {
			let settled = false;
			let timedOut = false;
			let stdout = "";
			let stderr = "";

			const finish = (result: AlertChannelResult): void => {
				if (settled) {
					return;
				}
				settled = true;
				resolve(result);
			};

			let child;
			try {
				child = spawn(
					this.powershellPath,
					["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand],
					{
						windowsHide: true,
						stdio: ["ignore", "pipe", "pipe"],
					},
				);
			} catch (error) {
				finish({
					ok: false,
					exitCode: null,
					stdout: "",
					stderr: "",
					errorMessage: error instanceof Error ? error.message : String(error),
				});
				return;
			}

			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk;
			});
			child.stderr.on("data", (chunk: string) => {
				stderr += chunk;
			});

			const timer = setTimeout(() => {
				timedOut = true;
				try {
					child.kill();
				} catch {
					// Ignore kill errors if child already exited.
				}
			}, this.timeoutMs);
			timer.unref();

			child.on("error", (error) => {
				clearTimeout(timer);
				finish({
					ok: false,
					exitCode: null,
					stdout,
					stderr,
					errorMessage: error.message,
				});
			});

			child.on("close", (exitCode, signal) => {
				clearTimeout(timer);
				if (timedOut) {
					finish({
						ok: false,
						exitCode,
						stdout,
						stderr,
						errorMessage: `Windows toast PowerShell process timed out after ${this.timeoutMs} ms.`,
					});
					return;
				}
				if (exitCode === 0) {
					finish({
						ok: true,
						exitCode: 0,
						stdout,
						stderr,
						errorMessage: null,
					});
					return;
				}
				const trimmedErr = stderr.trim();
				finish({
					ok: false,
					exitCode,
					stdout,
					stderr,
					errorMessage:
						trimmedErr.length > 0
							? trimmedErr
							: `Windows toast PowerShell exited with code ${String(exitCode)} (signal ${String(signal)}).`,
				});
			});
		});
	}
}
