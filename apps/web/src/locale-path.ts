export interface FlatLocaleEntry {
	readonly key: string;
	readonly value: string;
}

const FORBIDDEN_SEGMENTS = new Set<string>(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseKeySegments(key: string): readonly string[] | null {
	if (typeof key !== "string" || key.length === 0) {
		return null;
	}
	const segments = key.split(".");
	for (const seg of segments) {
		if (seg.length === 0 || FORBIDDEN_SEGMENTS.has(seg)) {
			return null;
		}
	}
	return segments;
}

/** Resolve a dot-separated key to an existing string leaf, rejecting prototype keys. */
export function getLocaleStringByKey(localeObj: unknown, key: string): string | undefined {
	const segments = parseKeySegments(key);
	if (segments === null) {
		return undefined;
	}
	let current: unknown = localeObj;
	for (const seg of segments) {
		if (!isPlainRecord(current) || !Object.prototype.hasOwnProperty.call(current, seg)) {
			return undefined;
		}
		current = current[seg];
	}
	return typeof current === "string" ? current : undefined;
}

function cloneAndSetSegments(
	node: Record<string, unknown>,
	segments: readonly string[],
	index: number,
	value: string,
): Record<string, unknown> | null {
	const seg = segments[index];
	if (seg === undefined || !Object.prototype.hasOwnProperty.call(node, seg)) {
		return null;
	}
	const existing = node[seg];
	if (index === segments.length - 1) {
		if (typeof existing !== "string") {
			return null;
		}
		return { ...node, [seg]: value };
	}
	if (!isPlainRecord(existing)) {
		return null;
	}
	const updatedChild = cloneAndSetSegments(existing, segments, index + 1, value);
	if (updatedChild === null) {
		return null;
	}
	return { ...node, [seg]: updatedChild };
}

export type SetLocaleResult<T> =
	| { readonly ok: true; readonly data: T }
	| { readonly ok: false; readonly error: string };

/** Immutably update an existing string leaf at a dot-separated key without throwing. */
export function trySetLocaleStringByKey<T extends Record<string, unknown>>(
	localeObj: T,
	key: string,
	value: string,
): SetLocaleResult<T> {
	if (typeof value !== "string") {
		return { ok: false, error: "Locale value must be a string." };
	}
	const segments = parseKeySegments(key);
	if (segments === null) {
		return { ok: false, error: `Invalid locale key "${key}".` };
	}
	if (!isPlainRecord(localeObj)) {
		return { ok: false, error: "Locale root must be a plain object." };
	}
	const updated = cloneAndSetSegments(localeObj, segments, 0, value);
	if (updated === null) {
		return { ok: false, error: `Unknown or non-string locale key "${key}".` };
	}
	return { ok: true, data: updated as T };
}

/** Immutably update an existing string leaf at a dot-separated key, throwing on invalid keys. */
export function setLocaleStringByKey<T extends Record<string, unknown>>(
	localeObj: T,
	key: string,
	value: string,
): T {
	const result = trySetLocaleStringByKey(localeObj, key, value);
	if (!result.ok) {
		throw new Error(result.error);
	}
	return result.data;
}

/** Flatten all string leaves in a locale dictionary into dot-path entries. */
export function listFlatLocaleEntries(localeObj: unknown, prefix = ""): readonly FlatLocaleEntry[] {
	if (!isPlainRecord(localeObj)) {
		return [];
	}
	const out: FlatLocaleEntry[] = [];
	for (const key of Object.keys(localeObj)) {
		if (FORBIDDEN_SEGMENTS.has(key)) {
			continue;
		}
		const value = localeObj[key];
		const path = prefix ? `${prefix}.${key}` : key;
		if (typeof value === "string") {
			out.push({ key: path, value });
		} else if (isPlainRecord(value)) {
			out.push(...listFlatLocaleEntries(value, path));
		}
	}
	return out;
}
