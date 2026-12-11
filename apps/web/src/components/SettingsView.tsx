import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import type { UserSettings } from "@gtd/domain";
import type { ExportDataResponse, ImportDataResponse, UpdateSettingsPayload } from "../api.js";
import { useI18n } from "../i18n.js";
import {
	settingsToDraft,
	validateSettingsDraft,
	type SettingsDraft,
	type SettingsValidationField,
} from "../validation.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { UiHint } from "./UiHint.js";

export type AppTheme = "light" | "dark";

export interface SettingsViewProps {
	readonly settings: UserSettings;
	readonly theme?: AppTheme | undefined;
	readonly onChangeTheme?: ((theme: AppTheme) => void) | undefined;
	readonly onUpdateSettings: (payload: UpdateSettingsPayload) => Promise<void>;
	readonly onExportData?: (() => Promise<ExportDataResponse>) | undefined;
	readonly onImportData?: ((jsonl: string) => Promise<ImportDataResponse>) | undefined;
}

interface ParsedImportPreview {
	readonly jsonl: string;
	readonly tasks: number;
	readonly projects: number;
	readonly rules: number;
}

function parseJsonlPreview(raw: string): ParsedImportPreview | null {
	const lines = raw
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	if (lines.length === 0) return null;
	let hasHeader = false;
	let tasks = 0;
	let projects = 0;
	let rules = 0;
	for (let i = 0; i < lines.length; i += 1) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(lines[i]!);
		} catch {
			return null;
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			return null;
		}
		const rec = parsed as Record<string, unknown>;
		if (i === 0) {
			if (rec["kind"] !== "header") return null;
			hasHeader = true;
			continue;
		}
		if (rec["kind"] !== "row" || typeof rec["table"] !== "string") {
			return null;
		}
		if (rec["table"] === "tasks") tasks += 1;
		else if (rec["table"] === "projects") projects += 1;
		else if (rec["table"] === "recurrence_rules") rules += 1;
	}
	return hasHeader ? { jsonl: raw, tasks, projects, rules } : null;
}

export function SettingsView({
	settings,
	theme = "light",
	onChangeTheme,
	onUpdateSettings,
	onExportData,
	onImportData,
}: SettingsViewProps) {
	const { lang, setLang, t } = useI18n();
	const [draft, setDraft] = useState<SettingsDraft>(() => settingsToDraft(settings));
	const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsValidationField, string>>>({});
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveStatus, setSaveStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const [backupBusy, setBackupBusy] = useState(false);
	const [backupError, setBackupError] = useState<string | null>(null);
	const [backupStatus, setBackupStatus] = useState<string | null>(null);
	const [importPreview, setImportPreview] = useState<ParsedImportPreview | null>(null);

	const settingsSyncKey = `${settings.activeAreaId ?? ""}|${settings.todayWipCap}|${settings.lookaheadHorizonDays}|${settings.inProgressAgingDays}|${settings.waitingAgingDays}|${settings.somedayReviewDays}|${settings.defaultAlertLevel}|${settings.alertTickIntervalMs}`;
	useEffect(() => {
		setDraft(settingsToDraft(settings));
	}, [settingsSyncKey]);

	async function handleSaveSettings(e: FormEvent): Promise<void> {
		e.preventDefault();
		setSaveStatus(null);
		setSaveError(null);
		const result = validateSettingsDraft(draft, {
			labels: {
				todayWipCap: t.settings.todayWipCap,
				lookaheadHorizonDays: t.settings.lookaheadHorizonDays,
				inProgressAgingDays: t.settings.inProgressAgingDays,
				waitingAgingDays: t.settings.waitingAgingDays,
				somedayReviewDays: t.settings.somedayReviewDays,
				alertTickIntervalMs: t.settings.alertTickIntervalMs,
			},
			mustBeInt: t.settings.errors.mustBeInt,
			minValue: t.settings.errors.minValue,
			invalidAlertLevel: t.settings.errors.invalidAlertLevel,
		});
		if (!result.ok) {
			setFieldErrors(result.errors);
			return;
		}
		setFieldErrors({});
		setSaving(true);
		try {
			await onUpdateSettings(result.value);
			setSaveStatus(t.settings.savedMessage);
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : "Failed to save settings.");
		} finally {
			setSaving(false);
		}
	}

	async function handleExport(): Promise<void> {
		if (onExportData === undefined) return;
		setBackupError(null);
		setBackupStatus(null);
		setBackupBusy(true);
		try {
			const res = await onExportData();
			if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
				const blob = new Blob([res.jsonl], { type: "application/x-ndjson;charset=utf-8" });
				const url = URL.createObjectURL(blob);
				const a = document.createElement("a");
				a.href = url;
				a.download = `gtd-backup-${res.exportedAt.slice(0, 10)}.jsonl`;
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				URL.revokeObjectURL(url);
			}
			setBackupStatus(
				t.settings.exportSuccess(
					res.rowCounts.tasks,
					res.rowCounts.projects,
					res.rowCounts.recurrence_rules,
				),
			);
		} catch (err) {
			setBackupError(err instanceof Error ? err.message : "Export failed.");
		} finally {
			setBackupBusy(false);
		}
	}

	async function handleImportFileSelect(e: ChangeEvent<HTMLInputElement>): Promise<void> {
		const file = e.target.files?.[0];
		setBackupError(null);
		setBackupStatus(null);
		if (file === undefined) {
			setImportPreview(null);
			return;
		}
		const text = await file.text();
		const parsed = parseJsonlPreview(text);
		if (parsed === null) {
			setImportPreview(null);
			setBackupError(t.settings.importInvalid);
			return;
		}
		setImportPreview(parsed);
	}

	async function handleConfirmImport(): Promise<void> {
		if (onImportData === undefined || importPreview === null) return;
		setBackupError(null);
		setBackupStatus(null);
		setBackupBusy(true);
		try {
			const res = await onImportData(importPreview.jsonl);
			setImportPreview(null);
			setBackupStatus(
				t.settings.importSuccess(
					res.rowCounts.tasks,
					res.rowCounts.projects,
					res.rowCounts.recurrence_rules,
				),
			);
		} catch (err) {
			setBackupError(err instanceof Error ? err.message : "Import failed.");
		} finally {
			setBackupBusy(false);
		}
	}

	return (
		<section className="stack-lg" data-testid="settings-view">
			{/* Language & Theme */}
			<div className="panel" data-testid="settings-language-panel">
				<div className="panel-header">
					<div>
						<h3 data-i18n-key={import.meta.env.DEV ? "settings.languageHeading" : undefined}>
							{t.settings.languageHeading}
						</h3>
						<UiHint id="settings.languageHint" i18nKey="settings.languageHint" as="p" className="muted-text">
							{t.settings.languageHint}
						</UiHint>
					</div>
					<div className="chip-group" role="group" aria-label={t.settings.languageLabel}>
						<button
							type="button"
							data-testid="lang-btn-zh"
							data-i18n-key={import.meta.env.DEV ? "settings.zhLabel" : undefined}
							aria-pressed={lang === "zh"}
							className={`chip ${lang === "zh" ? "chip-active" : ""}`}
							onClick={() => setLang("zh")}
						>
							{t.settings.zhLabel}
						</button>
						<button
							type="button"
							data-testid="lang-btn-en"
							data-i18n-key={import.meta.env.DEV ? "settings.enLabel" : undefined}
							aria-pressed={lang === "en"}
							className={`chip ${lang === "en" ? "chip-active" : ""}`}
							onClick={() => setLang("en")}
						>
							{t.settings.enLabel}
						</button>
					</div>
				</div>

				<div className="panel-header divider-top" style={{ paddingTop: "12px" }} data-testid="settings-theme-row">
					<div>
						<h3 data-i18n-key={import.meta.env.DEV ? "settings.themeHeading" : undefined}>
							{t.settings.themeHeading}
						</h3>
					</div>
					<div className="chip-group" role="group" aria-label={t.settings.themeLabel}>
						<button
							type="button"
							data-testid="theme-btn-light"
							data-i18n-key={import.meta.env.DEV ? "settings.themeLight" : undefined}
							aria-pressed={theme === "light"}
							className={`chip ${theme === "light" ? "chip-active" : ""}`}
							onClick={() => onChangeTheme?.("light")}
						>
							{t.settings.themeLight}
						</button>
						<button
							type="button"
							data-testid="theme-btn-dark"
							data-i18n-key={import.meta.env.DEV ? "settings.themeDark" : undefined}
							aria-pressed={theme === "dark"}
							className={`chip ${theme === "dark" ? "chip-active" : ""}`}
							onClick={() => onChangeTheme?.("dark")}
						>
							{t.settings.themeDark}
						</button>
					</div>
				</div>
			</div>

			{/* Focus & Threshold Settings */}
			<div className="panel">
				<h3 data-i18n-key={import.meta.env.DEV ? "settings.thresholdsHeading" : undefined}>
					{t.settings.thresholdsHeading}
				</h3>
				<form onSubmit={(e) => void handleSaveSettings(e)} className="stack-md" data-testid="settings-form" noValidate>
					<div className="detail-grid">
						<div className="span-2">
							<span
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.activeFocusArea" : undefined}
							>
								{t.settings.activeFocusArea}
							</span>
							<AreaRadioGroup
								name="settings-active-area"
								value={draft.activeAreaId ?? ""}
								includeAllOption={true}
								allLabel={t.settings.allAreasOption}
								ariaLabel={t.settings.activeFocusArea}
								testIdPrefix="settings-area"
								onChange={(next) =>
									setDraft({
										...draft,
										activeAreaId: next === "" ? null : next,
									})
								}
							/>
						</div>

						<div>
							<label
								htmlFor="set-lookahead"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.lookaheadHorizonDays" : undefined}
							>
								{t.settings.lookaheadHorizonDays}
							</label>
							<input
								id="set-lookahead"
								type="number"
								value={draft.lookaheadHorizonDays}
								onChange={(e) => setDraft({ ...draft, lookaheadHorizonDays: e.target.value })}
							/>
							{fieldErrors.lookaheadHorizonDays ? (
								<div className="field-error" role="alert" data-testid="settings-error-lookaheadHorizonDays">
									{fieldErrors.lookaheadHorizonDays}
								</div>
							) : null}
						</div>

						<div>
							<label
								htmlFor="set-ip-aging"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.inProgressAgingDays" : undefined}
							>
								{t.settings.inProgressAgingDays}
							</label>
							<input
								id="set-ip-aging"
								type="number"
								value={draft.inProgressAgingDays}
								onChange={(e) => setDraft({ ...draft, inProgressAgingDays: e.target.value })}
							/>
							{fieldErrors.inProgressAgingDays ? (
								<div className="field-error" role="alert" data-testid="settings-error-inProgressAgingDays">
									{fieldErrors.inProgressAgingDays}
								</div>
							) : null}
						</div>

						<div>
							<label
								htmlFor="set-wait-aging"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.waitingAgingDays" : undefined}
							>
								{t.settings.waitingAgingDays}
							</label>
							<input
								id="set-wait-aging"
								type="number"
								value={draft.waitingAgingDays}
								onChange={(e) => setDraft({ ...draft, waitingAgingDays: e.target.value })}
							/>
							{fieldErrors.waitingAgingDays ? (
								<div className="field-error" role="alert" data-testid="settings-error-waitingAgingDays">
									{fieldErrors.waitingAgingDays}
								</div>
							) : null}
						</div>

						<div>
							<label
								htmlFor="set-someday-days"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.somedayReviewDays" : undefined}
							>
								{t.settings.somedayReviewDays}
							</label>
							<input
								id="set-someday-days"
								type="number"
								value={draft.somedayReviewDays}
								onChange={(e) => setDraft({ ...draft, somedayReviewDays: e.target.value })}
							/>
							{fieldErrors.somedayReviewDays ? (
								<div className="field-error" role="alert" data-testid="settings-error-somedayReviewDays">
									{fieldErrors.somedayReviewDays}
								</div>
							) : null}
						</div>
					</div>

					{saveError !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{saveError}
						</div>
					) : null}
					{saveStatus !== null ? (
						<div className="alert-inline alert-success" role="status">
							{saveStatus}
						</div>
					) : null}

					<button
						type="submit"
						className="btn btn-primary"
						disabled={saving}
						data-i18n-key={import.meta.env.DEV ? "settings.saveSettingsBtn" : undefined}
					>
						{saving ? t.settings.saving : t.settings.saveSettingsBtn}
					</button>
				</form>
			</div>

			{/* Export & Import Personal Data */}
			{onExportData !== undefined || onImportData !== undefined ? (
				<div className="panel" data-testid="settings-backup-panel">
					<div>
						<h3 data-i18n-key={import.meta.env.DEV ? "settings.backupHeading" : undefined}>
							{t.settings.backupHeading}
						</h3>
						<p className="muted-text">{t.settings.backupHint}</p>
					</div>
					<div className="backup-grid">
						{onExportData !== undefined ? (
							<div className="backup-card">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									data-testid="settings-export-btn"
									disabled={backupBusy}
									onClick={() => void handleExport()}
								>
									{backupBusy ? t.settings.exporting : t.settings.exportBtn}
								</button>
							</div>
						) : null}
						{onImportData !== undefined ? (
							<div className="backup-card">
								<label htmlFor="settings-import-file" className="field-label">
									{t.settings.importLabel}
								</label>
								<div className="backup-actions">
									<input
										id="settings-import-file"
										data-testid="settings-import-input"
										type="file"
										accept=".jsonl,.json,.txt"
										disabled={backupBusy}
										onChange={(e) => void handleImportFileSelect(e)}
									/>
									{importPreview !== null ? (
										<button
											type="button"
											className="btn btn-primary btn-sm"
											data-testid="settings-import-confirm-btn"
											disabled={backupBusy}
											onClick={() => void handleConfirmImport()}
										>
											{backupBusy ? t.settings.importing : t.settings.importConfirmBtn}
										</button>
									) : null}
								</div>
								{importPreview !== null ? (
									<div className="alert-inline alert-success" role="status" data-testid="settings-import-preview">
										{t.settings.importReady(
											importPreview.tasks,
											importPreview.projects,
											importPreview.rules,
										)}
									</div>
								) : null}
							</div>
						) : null}
					</div>
					{backupError !== null ? (
						<div className="alert-inline alert-danger" role="alert" data-testid="settings-backup-error">
							{backupError}
						</div>
					) : null}
					{backupStatus !== null ? (
						<div className="alert-inline alert-success" role="status" data-testid="settings-backup-status">
							{backupStatus}
						</div>
					) : null}
				</div>
			) : null}
		</section>
	);
}
