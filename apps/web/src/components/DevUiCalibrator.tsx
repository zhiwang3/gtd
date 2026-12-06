import { useEffect, useMemo, useRef, useState } from "react";
import {
	getLocaleStringByKey,
	listFlatLocaleEntries,
	useI18n,
	type Language,
} from "../i18n.js";
import { BADGE_CATEGORIES, isBadgeCategory, useUiConfig, type BadgeCategory } from "../ui-config.js";

async function postCalibratorJson<T>(url: string, payload: unknown): Promise<T> {
	const res = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
	});
	const data = (await res.json()) as T & { readonly error?: { readonly message?: string } };
	if (!res.ok) {
		throw new Error(data.error?.message ?? `Request failed (${res.status})`);
	}
	return data;
}

export function DevUiCalibrator() {
	const { lang, localeJson, setLocaleOverride } = useI18n();
	const {
		hiddenHints,
		hiddenBadgeCategories,
		calibrationMode,
		setCalibrationMode,
		replaceConfig,
	} = useUiConfig();

	const rootRef = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [selectedKey, setSelectedKey] = useState<string>("tabs.today");
	const [draftValue, setDraftValue] = useState<string>(() =>
		getLocaleStringByKey(localeJson, "tabs.today") ?? "",
	);
	const [selectedHintId, setSelectedHintId] = useState<string | null>(null);
	const [selectedBadgeCategory, setSelectedBadgeCategory] = useState<BadgeCategory | null>(null);
	const [statusMsg, setStatusMsg] = useState<string | null>(null);
	const [errorMsg, setErrorMsg] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const allEntries = useMemo(() => listFlatLocaleEntries(localeJson), [localeJson]);

	const filteredEntries = useMemo(() => {
		const needle = search.trim().toLowerCase();
		if (needle === "") {
			return allEntries;
		}
		return allEntries.filter(
			(entry) =>
				entry.key.toLowerCase().includes(needle) || entry.value.toLowerCase().includes(needle),
		);
	}, [allEntries, search]);

	useEffect(() => {
		const currentVal = getLocaleStringByKey(localeJson, selectedKey);
		if (currentVal !== undefined) {
			setDraftValue(currentVal);
		} else if (allEntries[0] !== undefined) {
			setSelectedKey(allEntries[0].key);
			setDraftValue(allEntries[0].value);
		}
	}, [lang, localeJson, selectedKey, allEntries]);

	useEffect(() => {
		if (typeof document === "undefined") {
			return;
		}
		const activePick = open && calibrationMode;
		if (activePick) {
			document.documentElement.setAttribute("data-ui-calibrator-mode", "true");
		} else {
			document.documentElement.removeAttribute("data-ui-calibrator-mode");
		}
		return () => {
			document.documentElement.removeAttribute("data-ui-calibrator-mode");
		};
	}, [open, calibrationMode]);

	useEffect(() => {
		if (!open || !calibrationMode || typeof document === "undefined") {
			return;
		}
		const handleCaptureClick = (event: MouseEvent): void => {
			const target = event.target as HTMLElement | null;
			if (target === null) {
				return;
			}
			if (rootRef.current !== null && rootRef.current.contains(target)) {
				return;
			}
			const i18nEl = target.closest("[data-i18n-key]");
			const hintEl = target.closest("[data-ui-hint]");
			const badgeEl = target.closest("[data-ui-badge-category]");
			if (i18nEl === null && hintEl === null && badgeEl === null) {
				return;
			}

			event.preventDefault();
			event.stopPropagation();
			setErrorMsg(null);
			setStatusMsg(null);

			if (i18nEl !== null) {
				const keyAttr = i18nEl.getAttribute("data-i18n-key");
				if (keyAttr !== null) {
					const val = getLocaleStringByKey(localeJson, keyAttr);
					if (val !== undefined) {
						setSearch("");
						setSelectedKey(keyAttr);
						setDraftValue(val);
					}
				}
			}

			if (hintEl !== null) {
				setSelectedHintId(hintEl.getAttribute("data-ui-hint"));
			} else {
				setSelectedHintId(null);
			}

			if (badgeEl !== null) {
				const catAttr = badgeEl.getAttribute("data-ui-badge-category");
				setSelectedBadgeCategory(
					catAttr !== null && isBadgeCategory(catAttr) ? catAttr : null,
				);
			} else {
				setSelectedBadgeCategory(null);
			}
		};

		document.addEventListener("click", handleCaptureClick, true);
		return () => {
			document.removeEventListener("click", handleCaptureClick, true);
		};
	}, [open, calibrationMode, localeJson]);

	function toggleDrawer(): void {
		const nextOpen = !open;
		setOpen(nextOpen);
		setCalibrationMode(nextOpen);
		setErrorMsg(null);
		setStatusMsg(null);
	}

	async function persistConfig(
		nextHints: readonly string[],
		nextBadges: readonly BadgeCategory[],
	): Promise<void> {
		const sortedHints = [...new Set(nextHints)].sort();
		const sortedBadges = [...new Set(nextBadges)].sort();
		replaceConfig({ hiddenHints: sortedHints, hiddenBadgeCategories: sortedBadges });
		setBusy(true);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			await postCalibratorJson<{ readonly ok: true }>("/__dev-ui-calibrator/config", {
				hiddenHints: sortedHints,
				hiddenBadgeCategories: sortedBadges,
			});
			setStatusMsg(lang === "zh" ? "配置已写入磁盘。" : "Config saved to disk.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Failed to save UI config.");
		} finally {
			setBusy(false);
		}
	}

	async function handleSaveCopy(): Promise<void> {
		if (!selectedKey) {
			return;
		}
		setBusy(true);
		setErrorMsg(null);
		setStatusMsg(null);
		const targetLang: Language = lang;
		try {
			await postCalibratorJson<{ readonly ok: true }>("/__dev-ui-calibrator/locale", {
				lang: targetLang,
				key: selectedKey,
				value: draftValue,
			});
			setLocaleOverride(targetLang, selectedKey, draftValue);
			setStatusMsg(
				lang === "zh"
					? `已保存 ${selectedKey} (${targetLang})`
					: `Saved ${selectedKey} (${targetLang})`,
			);
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Failed to save copy.");
		} finally {
			setBusy(false);
		}
	}

	async function handleToggleHint(hintId: string): Promise<void> {
		const nextSet = new Set(hiddenHints);
		if (nextSet.has(hintId)) {
			nextSet.delete(hintId);
		} else {
			nextSet.add(hintId);
		}
		await persistConfig([...nextSet], [...hiddenBadgeCategories]);
	}

	async function handleToggleBadgeCategory(cat: BadgeCategory): Promise<void> {
		const nextSet = new Set(hiddenBadgeCategories);
		if (nextSet.has(cat)) {
			nextSet.delete(cat);
		} else {
			nextSet.add(cat);
		}
		await persistConfig([...hiddenHints], [...nextSet]);
	}

	const sortedHiddenHints = useMemo(() => [...hiddenHints].sort(), [hiddenHints]);
	const selectedHintIsHidden = selectedHintId !== null && hiddenHints.has(selectedHintId);

	return (
		<div className="dev-calibrator-root" ref={rootRef}>
			{open ? (
				<aside
					className="dev-calibrator-panel"
					data-testid="dev-calibrator-panel"
					aria-label="Dev UI Calibrator"
				>
					<div className="panel-header">
						<div>
							<strong>{lang === "zh" ? "UI 文案与显隐校准" : "Dev UI Calibrator"}</strong>
							<div className="muted-mono">
								lang={lang} · pick={calibrationMode ? "on" : "off"}
							</div>
						</div>
						<label className="checkbox-label">
							<input
								type="checkbox"
								data-testid="dev-calibrator-pick-mode"
								checked={calibrationMode}
								onChange={(e) => setCalibrationMode(e.target.checked)}
							/>
							<span>{lang === "zh" ? "点选模式" : "Pick Mode"}</span>
						</label>
					</div>

					{/* 1. Copy Rename */}
					<div className="dev-calibrator-section">
						<span className="field-label">
							{lang === "zh" ? "1. 文案改名" : "1. Copy Rename"} ({lang})
						</span>
						<input
							type="search"
							data-testid="dev-calibrator-key-search"
							placeholder={lang === "zh" ? "搜索 key 或文案..." : "Search key or text..."}
							value={search}
							onChange={(e) => {
								const nextSearch = e.target.value;
								setSearch(nextSearch);
								const needle = nextSearch.trim().toLowerCase();
								const nextList =
									needle === ""
										? allEntries
										: allEntries.filter(
												(entry) =>
													entry.key.toLowerCase().includes(needle) ||
													entry.value.toLowerCase().includes(needle),
											);
								if (
									nextList.length > 0 &&
									!nextList.some((entry) => entry.key === selectedKey)
								) {
									const first = nextList[0]!;
									setSelectedKey(first.key);
									setDraftValue(first.value);
								}
							}}
						/>
						<select
							data-testid="dev-calibrator-key-select"
							value={selectedKey}
							onChange={(e) => {
								const nextKey = e.target.value;
								setSelectedKey(nextKey);
								setDraftValue(getLocaleStringByKey(localeJson, nextKey) ?? "");
							}}
						>
							{filteredEntries.map((entry) => (
								<option key={entry.key} value={entry.key}>
									{entry.key} — {entry.value}
								</option>
							))}
						</select>
						<input
							type="text"
							data-testid="dev-calibrator-value-input"
							value={draftValue}
							onChange={(e) => setDraftValue(e.target.value)}
						/>
						<div className="btn-row-end">
							<button
								type="button"
								className="btn btn-primary btn-sm"
								data-testid="dev-calibrator-save-copy"
								disabled={busy || !selectedKey}
								onClick={() => void handleSaveCopy()}
							>
								{lang === "zh" ? "保存文案" : "Save Copy"}
							</button>
						</div>
					</div>

					{/* 2. Hint Visibility */}
					<div className="dev-calibrator-section">
						<span className="field-label">
							{lang === "zh" ? "2. 注释显隐" : "2. Hint Visibility"}
						</span>
						<div className="btn-row-between">
							<span className="muted-mono">
								{selectedHintId ??
									(lang === "zh" ? "点击页面注释以选中" : "Click a hint on page")}
							</span>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								data-testid="dev-calibrator-toggle-hint"
								disabled={busy || selectedHintId === null}
								onClick={() => {
									if (selectedHintId !== null) {
										void handleToggleHint(selectedHintId);
									}
								}}
							>
								{selectedHintIsHidden
									? lang === "zh"
										? "恢复注释"
										: "Restore Hint"
									: lang === "zh"
										? "隐藏注释"
										: "Hide Hint"}
							</button>
						</div>

						{sortedHiddenHints.length > 0 ? (
							<div className="dev-calibrator-hidden-list">
								{sortedHiddenHints.map((hintId) => (
									<div key={hintId} className="dev-calibrator-hidden-row">
										<span className="mono">{hintId}</span>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											data-testid={`dev-calibrator-restore-hint-${hintId}`}
											disabled={busy}
											onClick={() => void handleToggleHint(hintId)}
										>
											{lang === "zh" ? "显示" : "Show"}
										</button>
									</div>
								))}
							</div>
						) : null}
					</div>

					{/* 3. Badge Category Visibility */}
					<div className="dev-calibrator-section">
						<span className="field-label">
							{lang === "zh" ? "3. 同类徽章显隐" : "3. Badge Categories"}
							{selectedBadgeCategory !== null ? ` (${selectedBadgeCategory})` : ""}
						</span>
						<div className="dev-calibrator-badge-grid">
							{BADGE_CATEGORIES.map((cat) => {
								const isVisible = !hiddenBadgeCategories.has(cat);
								return (
									<label key={cat} className="dev-calibrator-badge-item">
										<input
											type="checkbox"
											data-testid={`dev-calibrator-badge-${cat}`}
											checked={isVisible}
											disabled={busy}
											onChange={() => void handleToggleBadgeCategory(cat)}
										/>
										<span className="mono">{cat}</span>
									</label>
								);
							})}
						</div>
					</div>

					{statusMsg !== null ? (
						<div className="alert-inline alert-success" data-testid="dev-calibrator-status">
							{statusMsg}
						</div>
					) : null}
					{errorMsg !== null ? (
						<div className="alert-inline alert-danger" role="alert">
							{errorMsg}
						</div>
					) : null}
				</aside>
			) : null}

			<button
				type="button"
				className="btn btn-primary btn-sm dev-calibrator-toggle"
				data-testid="dev-calibrator-toggle"
				onClick={toggleDrawer}
			>
				{lang === "zh" ? "UI 校准" : "UI Calibrator"}
			</button>
		</div>
	);
}
