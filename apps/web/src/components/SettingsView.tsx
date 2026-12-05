import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { AlertLevel, Area, AreaId, UserSettings } from "@gtd/domain";
import type { UpdateSettingsPayload } from "../api.js";
import { formatAlertLevelLabel, useI18n } from "../i18n.js";
import {
	settingsToDraft,
	validateSettingsDraft,
	type SettingsDraft,
	type SettingsValidationField,
} from "../validation.js";

export interface SettingsViewProps {
	readonly settings: UserSettings;
	readonly areas: readonly Area[];
	readonly onCreateArea: (payload: { readonly name: string; readonly description?: string }) => Promise<void>;
	readonly onDeleteArea: (areaId: AreaId, expectedVersion: number) => Promise<void>;
	readonly onUpdateSettings: (payload: UpdateSettingsPayload) => Promise<void>;
}

export function SettingsView({
	settings,
	areas,
	onCreateArea,
	onDeleteArea,
	onUpdateSettings,
}: SettingsViewProps) {
	const { lang, setLang, t } = useI18n();
	const [draft, setDraft] = useState<SettingsDraft>(() => settingsToDraft(settings));
	const [fieldErrors, setFieldErrors] = useState<Partial<Record<SettingsValidationField, string>>>({});
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveStatus, setSaveStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const [areaName, setAreaName] = useState("");
	const [areaDesc, setAreaDesc] = useState("");
	const [areaError, setAreaError] = useState<string | null>(null);
	const [areaSubmitting, setAreaSubmitting] = useState(false);

	useEffect(() => {
		setDraft(settingsToDraft(settings));
	}, [settings]);

	const liveAreas = useMemo(
		() => areas.filter((a) => a.deletedAt === null && a.conflictOf === null),
		[areas],
	);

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

	async function handleCreateArea(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (areaName.trim().length === 0) {
			setAreaError(t.settings.areaNameError);
			return;
		}
		setAreaError(null);
		setAreaSubmitting(true);
		try {
			await onCreateArea({
				name: areaName.trim(),
				...(areaDesc.trim().length > 0 ? { description: areaDesc.trim() } : {}),
			});
			setAreaName("");
			setAreaDesc("");
		} catch (err) {
			setAreaError(err instanceof Error ? err.message : "Failed to create area.");
		} finally {
			setAreaSubmitting(false);
		}
	}

	return (
		<section className="stack-lg" data-testid="settings-view">
			{/* Language & Display */}
			<div className="panel" data-testid="settings-language-panel">
				<div className="panel-header">
					<div>
						<h3>{t.settings.languageHeading}</h3>
						<p className="muted-text">{t.settings.languageHint}</p>
					</div>
					<div className="chip-group" role="group" aria-label={t.settings.languageLabel}>
						<button
							type="button"
							data-testid="lang-btn-zh"
							aria-pressed={lang === "zh"}
							className={`chip ${lang === "zh" ? "chip-active" : ""}`}
							onClick={() => setLang("zh")}
						>
							{t.settings.zhLabel}
						</button>
						<button
							type="button"
							data-testid="lang-btn-en"
							aria-pressed={lang === "en"}
							className={`chip ${lang === "en" ? "chip-active" : ""}`}
							onClick={() => setLang("en")}
						>
							{t.settings.enLabel}
						</button>
					</div>
				</div>
			</div>

			<div className="two-col-grid">
				{/* Areas */}
				<div className="panel">
					<h3>{t.settings.areasHeading}</h3>
					<form onSubmit={(e) => void handleCreateArea(e)} className="stack-md" data-testid="create-area-form">
						<div>
							<label htmlFor="area-name" className="field-label">
								{t.settings.areaName}
							</label>
							<input
								id="area-name"
								type="text"
								placeholder={t.settings.areaPlaceholder}
								value={areaName}
								onChange={(e) => setAreaName(e.target.value)}
							/>
						</div>
						<div>
							<label htmlFor="area-desc" className="field-label">
								{t.settings.areaDesc}
							</label>
							<input
								id="area-desc"
								type="text"
								value={areaDesc}
								onChange={(e) => setAreaDesc(e.target.value)}
							/>
						</div>
						{areaError !== null ? (
							<div className="alert-inline alert-danger" role="alert">
								{areaError}
							</div>
						) : null}
						<button type="submit" className="btn btn-primary" disabled={areaSubmitting}>
							{areaSubmitting ? t.settings.creating : t.settings.createAreaBtn}
						</button>
					</form>

					<div className="item-list" style={{ marginTop: "1rem" }}>
						{liveAreas.length === 0 ? (
							<p className="empty-state">{t.settings.areasEmpty}</p>
						) : (
							liveAreas.map((area) => {
								const isFocused = settings.activeAreaId === area.id;
								return (
									<div key={area.id} className="task-card" data-testid={`area-card-${area.id}`}>
										<div className="task-row">
											<div>
												<div className="task-title-line">
													<span className="task-title">{area.name}</span>
													{isFocused ? (
														<span className="badge badge-avail-ready">{t.settings.activeFocus}</span>
													) : null}
												</div>
												{area.description ? (
													<div className="task-meta-line">{area.description}</div>
												) : null}
											</div>
											<div className="btn-row">
												<button
													type="button"
													className="btn btn-ghost btn-sm"
													onClick={() =>
														void onUpdateSettings({
															activeAreaId: isFocused ? null : area.id,
														})
													}
												>
													{isFocused ? t.settings.clearFocus : t.settings.setFocus}
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-sm text-danger"
													onClick={() =>
														void onDeleteArea(area.id, area.version).catch((err) =>
															setAreaError(err instanceof Error ? err.message : "Delete failed."),
														)
													}
												>
													{t.settings.deleteBtn}
												</button>
											</div>
										</div>
									</div>
								);
							})
						)}
					</div>
				</div>

				{/* Focus & Threshold Settings */}
				<div className="panel">
					<h3>{t.settings.thresholdsHeading}</h3>
					<form onSubmit={(e) => void handleSaveSettings(e)} className="stack-md" data-testid="settings-form" noValidate>
						<div className="detail-grid">
							<div>
								<label htmlFor="set-active-area" className="field-label">
									{t.settings.activeFocusArea}
								</label>
								<select
									id="set-active-area"
									value={draft.activeAreaId ?? ""}
									onChange={(e) =>
										setDraft({
											...draft,
											activeAreaId: e.target.value ? (e.target.value as AreaId) : null,
										})
									}
								>
									<option value="">{t.settings.allAreasOption}</option>
									{liveAreas.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name}
										</option>
									))}
								</select>
							</div>

							<div className="checkbox-field">
								<label htmlFor="set-vacation" className="checkbox-label">
									<input
										id="set-vacation"
										type="checkbox"
										checked={draft.vacationMode}
										onChange={(e) => setDraft({ ...draft, vacationMode: e.target.checked })}
									/>
									<span>{t.settings.vacationMode}</span>
								</label>
							</div>

							<div>
								<label htmlFor="set-wip-cap" className="field-label">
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
								<label htmlFor="set-lookahead" className="field-label">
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
								<label htmlFor="set-ip-aging" className="field-label">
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
								<label htmlFor="set-wait-aging" className="field-label">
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
								<label htmlFor="set-someday-days" className="field-label">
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
								<label htmlFor="set-default-alert" className="field-label">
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
								<label htmlFor="set-tick-ms" className="field-label">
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

						<button type="submit" className="btn btn-primary" disabled={saving}>
							{saving ? t.settings.saving : t.settings.saveSettingsBtn}
						</button>
					</form>
				</div>
			</div>
		</section>
	);
}
