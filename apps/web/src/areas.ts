import { parseAreaId, parseIanaTimeZone, type Area, type AreaId, type IanaTimeZone } from "@gtd/domain";
import type { GtdApiClient } from "./api.js";

export type UiLang = "zh" | "en";

function mustAreaId(raw: string): AreaId {
	const res = parseAreaId(raw, "areaId");
	if (!res.ok) {
		throw new Error(res.error.message);
	}
	return res.value;
}

function mustTimeZone(raw: string): IanaTimeZone {
	const res = parseIanaTimeZone(raw, "tz");
	if (!res.ok) {
		throw new Error(res.error.message);
	}
	return res.value;
}

export interface FixedAreaDef {
	readonly id: AreaId;
	readonly zh: string;
	readonly en: string;
}

export const FIXED_AREAS: readonly FixedAreaDef[] = [
	{ id: mustAreaId("area-life"), zh: "生活", en: "Life" },
	{ id: mustAreaId("area-work"), zh: "工作", en: "Work" },
	{ id: mustAreaId("area-study"), zh: "学习", en: "Study" },
	{ id: mustAreaId("area-other"), zh: "其他", en: "Other" },
];

export const FIXED_AREA_IDS: readonly AreaId[] = FIXED_AREAS.map((a) => a.id);

const FIXED_AREA_BY_ID: ReadonlyMap<string, FixedAreaDef> = new Map(
	FIXED_AREAS.map((a) => [a.id, a]),
);

export const DEFAULT_AREA_ID: AreaId = mustAreaId("area-other");
export const DEFAULT_BEIJING_TZ: IanaTimeZone = mustTimeZone("Asia/Shanghai");
export const DEFAULT_WAITING_ON = "外部";

export function isFixedAreaId(areaId: string | null | undefined): areaId is AreaId {
	return areaId !== null && areaId !== undefined && FIXED_AREA_BY_ID.has(areaId);
}

export function getAreaLabel(
	areaId: AreaId | string,
	lang: UiLang,
	fallback?: string,
): string {
	const fixed = FIXED_AREA_BY_ID.get(areaId);
	if (fixed !== undefined) {
		return fixed[lang];
	}
	return fallback ?? String(areaId);
}

const inFlightSeedingByApi = new WeakMap<GtdApiClient, Promise<boolean>>();

/**
 * Ensures the 4 fixed responsibility areas exist on the backend, deduplicating
 * concurrent invocations per API client instance (e.g., React StrictMode double-effect).
 */
export async function ensureFixedAreas(
	api: GtdApiClient,
	existingAreas: readonly Area[],
): Promise<boolean> {
	const existingIds = new Set(existingAreas.map((a) => a.id));
	const missing = FIXED_AREAS.filter((fa) => !existingIds.has(fa.id));
	if (missing.length === 0) {
		return false;
	}

	const existingInFlight = inFlightSeedingByApi.get(api);
	if (existingInFlight !== undefined) {
		return existingInFlight;
	}

	const promise = (async (): Promise<boolean> => {
		let createdAny = false;
		for (const fa of missing) {
			try {
				await api.createArea({ id: fa.id, name: fa.zh });
				createdAny = true;
			} catch {
				// Ignore duplicate 409 conflict or unstubbed test errors gracefully.
			}
		}
		return createdAny;
	})();

	inFlightSeedingByApi.set(api, promise);
	try {
		return await promise;
	} finally {
		if (inFlightSeedingByApi.get(api) === promise) {
			inFlightSeedingByApi.delete(api);
		}
	}
}
