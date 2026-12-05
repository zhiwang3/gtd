import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { isIanaTimeZone, type IanaTimeZone } from "@gtd/domain";
import { useT } from "../i18n.js";

const FALLBACK_TIME_ZONES: readonly string[] = [
	"UTC",
	"Asia/Shanghai",
	"Asia/Tokyo",
	"Asia/Singapore",
	"Asia/Hong_Kong",
	"Asia/Taipei",
	"Asia/Seoul",
	"America/New_York",
	"America/Chicago",
	"America/Denver",
	"America/Los_Angeles",
	"Europe/London",
	"Europe/Berlin",
	"Europe/Paris",
	"Australia/Sydney",
];

let cachedSupportedZones: readonly IanaTimeZone[] | null = null;
let cachedLowerMap: ReadonlyMap<string, IanaTimeZone> | null = null;

function initTimeZones(): {
	readonly zones: readonly IanaTimeZone[];
	readonly lowerMap: ReadonlyMap<string, IanaTimeZone>;
} {
	if (cachedSupportedZones !== null && cachedLowerMap !== null) {
		return { zones: cachedSupportedZones, lowerMap: cachedLowerMap };
	}

	const rawCandidates: string[] = ["UTC"];
	try {
		const intlWithSupported = Intl as typeof Intl & {
			supportedValuesOf?: (key: string) => readonly string[];
		};
		if (typeof intlWithSupported.supportedValuesOf === "function") {
			for (const z of intlWithSupported.supportedValuesOf("timeZone")) {
				rawCandidates.push(z);
			}
		}
	} catch {
		// Fall back to curated IANA list below.
	}
	for (const fallback of FALLBACK_TIME_ZONES) {
		rawCandidates.push(fallback);
	}

	const seen = new Set<string>();
	const validZones: IanaTimeZone[] = [];
	const lowerMap = new Map<string, IanaTimeZone>();

	for (const candidate of rawCandidates) {
		if (seen.has(candidate)) {
			continue;
		}
		if (isIanaTimeZone(candidate)) {
			seen.add(candidate);
			validZones.push(candidate);
			lowerMap.set(candidate.toLowerCase(), candidate);
		}
	}

	cachedSupportedZones = validZones;
	cachedLowerMap = lowerMap;
	return { zones: validZones, lowerMap };
}

export function getSupportedTimeZones(): readonly IanaTimeZone[] {
	return initTimeZones().zones;
}

export interface TimeZoneSelectProps {
	readonly id?: string | undefined;
	readonly value: IanaTimeZone;
	readonly onChange: (next: IanaTimeZone) => void;
	readonly ariaLabel?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly testId?: string | undefined;
}

export function TimeZoneSelect({
	id,
	value,
	onChange,
	ariaLabel,
	disabled = false,
	testId,
}: TimeZoneSelectProps) {
	const t = useT();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");

	const { zones, lowerMap } = useMemo(() => initTimeZones(), []);

	useEffect(() => {
		if (!open) {
			return;
		}
		setQuery("");
		const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn: () => void) => setTimeout(fn, 0);
		raf(() => {
			searchInputRef.current?.focus();
		});
	}, [open]);

	useEffect(() => {
		if (!open) {
			return;
		}
		const onMouseDown = (event: MouseEvent): void => {
			if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
				setOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				setOpen(false);
			}
		};
		document.addEventListener("mousedown", onMouseDown);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open]);

	const filteredZones = useMemo(() => {
		if (!open) {
			return [] as readonly IanaTimeZone[];
		}
		const needle = query.trim().toLowerCase();
		if (needle === "") {
			return zones;
		}
		return zones.filter((z) => z.toLowerCase().includes(needle));
	}, [open, query, zones]);

	function commitZone(candidate: IanaTimeZone): void {
		onChange(candidate);
		setOpen(false);
	}

	function handleSearchKeyDown(e: ReactKeyboardEvent<HTMLInputElement>): void {
		if (e.key === "Enter") {
			e.preventDefault();
			const exact = lowerMap.get(query.trim().toLowerCase());
			if (exact !== undefined) {
				commitZone(exact);
				return;
			}
			if (filteredZones.length === 1 && filteredZones[0] !== undefined) {
				commitZone(filteredZones[0]);
			}
		}
	}

	return (
		<div className="picker-root" ref={rootRef} data-testid={testId}>
			<button
				id={id}
				type="button"
				className="picker-trigger mono"
				aria-label={ariaLabel ?? t.timeZone.selectAriaLabel}
				aria-expanded={open}
				aria-haspopup="listbox"
				disabled={disabled}
				onClick={() => setOpen((prev) => !prev)}
			>
				<span className="picker-trigger-text">{value}</span>
				<span className="picker-caret" aria-hidden="true">
					▾
				</span>
			</button>

			{open ? (
				<div className="picker-popover tz-popover">
					<input
						ref={searchInputRef}
						type="search"
						role="combobox"
						aria-expanded={true}
						aria-autocomplete="list"
						aria-label={t.timeZone.searchAriaLabel}
						placeholder={t.timeZone.searchPlaceholder}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={handleSearchKeyDown}
					/>
					{filteredZones.length === 0 ? (
						<div className="tz-empty" role="status">
							{t.timeZone.noMatch}
						</div>
					) : (
						<div className="tz-listbox" role="listbox" aria-label={ariaLabel ?? t.timeZone.selectAriaLabel}>
							{filteredZones.slice(0, 150).map((zone) => (
								<button
									key={zone}
									type="button"
									role="option"
									aria-selected={zone === value}
									data-tz={zone}
									className={`tz-option mono ${zone === value ? "tz-option-selected" : ""}`}
									onClick={() => commitZone(zone)}
								>
									{zone}
								</button>
							))}
						</div>
					)}
				</div>
			) : null}
		</div>
	);
}
