import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { AlertLevel, Area, AreaId, UserSettings } from "@gtd/domain";
import type { UpdateSettingsPayload } from "../api.js";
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
		const result = validateSettingsDraft(draft);
		if (!result.ok) {
			setFieldErrors(result.errors);
			return;
		}
		setFieldErrors({});
		setSaving(true);
		try {
			await onUpdateSettings(result.value);
			setSaveStatus("Settings saved.");
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : "Failed to save settings.");
		} finally {
			setSaving(false);
		}
	}

	async function handleCreateArea(e: FormEvent): Promise<void> {
		e.preventDefault();
		if (areaName.trim().length === 0) {
			setAreaError("Area name cannot be empty.");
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
			<div className="two-col-grid">
				{/* Areas */}
				<div className="panel">
					<h3>Areas (Responsibility Domains)</h3>
					<form onSubmit={(e) => void handleCreateArea(e)} className="stack-md" data-testid="create-area-form">
						<div>
							<label htmlFor="area-name" className="field-label">
								Area name
							</label>
							<input
								id="area-name"
								type="text"
								placeholder="Work, Health, Finance..."
								value={areaName}
								onChange={(e) => setAreaName(e.target.value)}
							/>
						</div>
						<div>
							<label htmlFor="area-desc" className="field-label">
								Description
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
							{areaSubmitting ? "Creating..." : "Create Area"}
						</button>
					</form>

					<div className="item-list" style={{ marginTop: "1rem" }}>
						{liveAreas.length === 0 ? (
							<p className="empty-state">No Areas yet.</p>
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
														<span className="badge badge-avail-ready">Active Focus</span>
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
													{isFocused ? "Clear Focus" : "Set Focus"}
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
													Delete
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
					<h3>Focus, Vacation & Thresholds</h3>
					<form onSubmit={(e) => void handleSaveSettings(e)} className="stack-md" data-testid="settings-form" noValidate>
						<div className="detail-grid">
							<div>
								<label htmlFor="set-active-area" className="field-label">
									Active Focus Area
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
									<option value="">All Areas (No filter)</option>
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
									<span>Vacation mode (suppresses Nudge; Critical still pierces)</span>
								</label>
							</div>

							<div>
								<label htmlFor="set-wip-cap" className="field-label">
									Today WIP Cap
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
									Lookahead Horizon Days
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
									InProgress Aging Days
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
									Waiting Aging Days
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
									Someday Review Days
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
									Default Alert Level
								</label>
								<select
									id="set-default-alert"
									value={draft.defaultAlertLevel}
									onChange={(e) =>
										setDraft({ ...draft, defaultAlertLevel: e.target.value as AlertLevel })
									}
								>
									<option value="Silent">Silent</option>
									<option value="Nudge">Nudge</option>
									<option value="Critical">Critical</option>
								</select>
							</div>

							<div>
								<label htmlFor="set-nudge-start" className="field-label">
									Nudge Window Start (HH:MM)
								</label>
								<input
									id="set-nudge-start"
									type="text"
									value={draft.nudgeWindowStart}
									onChange={(e) => setDraft({ ...draft, nudgeWindowStart: e.target.value })}
								/>
								{fieldErrors.nudgeWindowStart ? (
									<div className="field-error" role="alert" data-testid="settings-error-nudgeWindowStart">
										{fieldErrors.nudgeWindowStart}
									</div>
								) : null}
							</div>

							<div>
								<label htmlFor="set-nudge-end" className="field-label">
									Nudge Window End (HH:MM)
								</label>
								<input
									id="set-nudge-end"
									type="text"
									value={draft.nudgeWindowEnd}
									onChange={(e) => setDraft({ ...draft, nudgeWindowEnd: e.target.value })}
								/>
								{fieldErrors.nudgeWindowEnd ? (
									<div className="field-error" role="alert" data-testid="settings-error-nudgeWindowEnd">
										{fieldErrors.nudgeWindowEnd}
									</div>
								) : null}
							</div>

							<div className="span-2">
								<label htmlFor="set-tick-ms" className="field-label">
									Alert Tick Interval (ms, min 100)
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
							{saving ? "Saving..." : "Save Settings"}
						</button>
					</form>
				</div>
			</div>
		</section>
	);
}
