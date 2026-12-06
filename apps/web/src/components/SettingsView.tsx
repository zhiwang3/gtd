import { useEffect, useState, type FormEvent } from "react";
import type { AlertLevel, UserSettings } from "@gtd/domain";
import type { UpdateSettingsPayload } from "../api.js";
import { formatAlertLevelLabel, useI18n } from "../i18n.js";
import {
	settingsToDraft,
	validateSettingsDraft,
	type SettingsDraft,
	type SettingsValidationField,
} from "../validation.js";
import { AreaRadioGroup } from "./AreaRadioGroup.js";
import { UiHint } from "./UiHint.js";

export interface SettingsViewProps {
	readonly settings: UserSettings;
	readonly onUpdateSettings: (payload: UpdateSettingsPayload) => Promise<void>;
}

export function SettingsView({ settings, onUpdateSettings }: SettingsViewProps) {
	const { lang, setLang, t } = useI18n();
	const [draft, setDraft] = useState<SettingsDraft>(() => settingsToDraft(settings));
	const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsValidationField, string>>>({});
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveStatus, setSaveStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setDraft(settingsToDraft(settings));
	}, [settings]);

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

	return (
		<section className="stack-lg" data-testid="settings-view">
			{/* Language & Display */}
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
								htmlFor="set-wip-cap"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.todayWipCap" : undefined}
							>
								{t.settings.todayWipCap}
							</label>
							<input
								id="set-wip-cap"
								type="number"
								value={draft.todayWipCap}
								onChange={(e) => setDraft({ ...draft, todayWipCap: e.target.value })}
							/>
							{fieldErrors.todayWipCap ? (
								<div className="field-error" role="alert" data-testid="settings-error-todayWipCap">
									{fieldErrors.todayWipCap}
								</div>
							) : null}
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

						<div>
							<label
								htmlFor="set-default-alert"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.defaultAlertLevel" : undefined}
							>
								{t.settings.defaultAlertLevel}
							</label>
							<select
								id="set-default-alert"
								value={draft.defaultAlertLevel}
								onChange={(e) =>
									setDraft({ ...draft, defaultAlertLevel: e.target.value as AlertLevel })
								}
							>
								<option value="Silent">{formatAlertLevelLabel("Silent", lang)}</option>
								<option value="Nudge">{formatAlertLevelLabel("Nudge", lang)}</option>
								<option value="Critical">{formatAlertLevelLabel("Critical", lang)}</option>
							</select>
						</div>

						<div className="span-2">
							<label
								htmlFor="set-tick-ms"
								className="field-label"
								data-i18n-key={import.meta.env.DEV ? "settings.alertTickIntervalMs" : undefined}
							>
								{t.settings.alertTickIntervalMs}
							</label>
							<input
								id="set-tick-ms"
								type="number"
								value={draft.alertTickIntervalMs}
								onChange={(e) => setDraft({ ...draft, alertTickIntervalMs: e.target.value })}
							/>
							{fieldErrors.alertTickIntervalMs ? (
								<div className="field-error" role="alert" data-testid="settings-error-alertTickIntervalMs">
									{fieldErrors.alertTickIntervalMs}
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
		</section>
	);
}
