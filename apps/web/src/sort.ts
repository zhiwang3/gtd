import type {
	AnchoredDeadline,
	PlainDate,
	Project,
	RecurrenceRule,
	Task,
} from "@gtd/domain";

export type SharedSortMode = "aging" | "deadline" | "createdAt" | "name";
export type BrowseSortBy = "createdAt" | "deadline" | "name";
export type ReviewSortBy = SharedSortMode;

const BROWSE_SORT_STORAGE_KEY = "gtd.sort.browse";
const REVIEW_SORT_STORAGE_KEY = "gtd.sort.review";

export function loadBrowseSort(): BrowseSortBy {
	try {
		const raw = globalThis.localStorage?.getItem(BROWSE_SORT_STORAGE_KEY);
		if (raw === "createdAt" || raw === "deadline" || raw === "name") {
			return raw;
		}
	} catch {
		// Ignore storage access errors in SSR/test contexts.
	}
	return "createdAt";
}

export function saveBrowseSort(sortBy: BrowseSortBy): void {
	try {
		globalThis.localStorage?.setItem(BROWSE_SORT_STORAGE_KEY, sortBy);
	} catch {
		// Ignore storage quota errors.
	}
}

export function loadReviewSort(): ReviewSortBy {
	try {
		const raw = globalThis.localStorage?.getItem(REVIEW_SORT_STORAGE_KEY);
		if (raw === "aging" || raw === "deadline" || raw === "createdAt" || raw === "name") {
			return raw;
		}
	} catch {
		// Ignore storage access errors in SSR/test contexts.
	}
	return "aging";
}

export function saveReviewSort(sortBy: ReviewSortBy): void {
	try {
		globalThis.localStorage?.setItem(REVIEW_SORT_STORAGE_KEY, sortBy);
	} catch {
		// Ignore storage quota errors.
	}
}

const MS_PER_DAY = 86_400_000;

export function plainDateEndMs(date: PlainDate): number {
	const [yRaw, mRaw, dRaw] = date.split("-");
	const y = Number(yRaw);
	const m = Number(mRaw);
	const d = Number(dRaw);
	if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
		return Number.POSITIVE_INFINITY;
	}
	return Date.UTC(y, m - 1, d, 23, 59, 59, 999);
}

export function deadlineSortMs(dl: AnchoredDeadline | null): number | null {
	if (dl === null) return null;
	if (dl.kind === "instant") {
		const ms = Date.parse(dl.utc);
		return Number.isFinite(ms) ? ms : null;
	}
	return plainDateEndMs(dl.date);
}

export function taskSortDeadlineMs(task: Task): number {
	let earliest = Number.POSITIVE_INFINITY;
	const dlMs = deadlineSortMs(task.hardDeadline);
	if (dlMs !== null && dlMs < earliest) {
		earliest = dlMs;
	}
	if (task.scheduled !== null) {
		const schedMs = plainDateEndMs(task.scheduled);
		if (schedMs < earliest) {
			earliest = schedMs;
		}
	}
	if (task.lifecycle.status === "Waiting" && task.lifecycle.followUpAt !== null) {
		const fuMs = Date.parse(task.lifecycle.followUpAt);
		if (Number.isFinite(fuMs) && fuMs < earliest) {
			earliest = fuMs;
		}
	}
	return earliest;
}

export function projectSortDeadlineMs(project: Project): number {
	return deadlineSortMs(project.hardDeadline) ?? Number.POSITIVE_INFINITY;
}

export function ruleSortDeadlineMs(rule: RecurrenceRule): number {
	return plainDateEndMs(rule.anchorDate);
}

export function computeAgeDays(updatedAtUtc: string, nowUtc: string): number {
	const nowMs = Date.parse(nowUtc);
	const updatedMs = Date.parse(updatedAtUtc);
	if (!Number.isFinite(nowMs) || !Number.isFinite(updatedMs)) {
		return 0;
	}
	return Math.max(0, Math.floor((nowMs - updatedMs) / MS_PER_DAY));
}

export interface SortMeta {
	readonly id: string;
	readonly title: string;
	readonly createdAt: string;
	readonly deadlineMs: number;
	readonly ageDays?: number | undefined;
	readonly updatedAt?: string | undefined;
}

export function compareBySortMode(
	a: SortMeta,
	b: SortMeta,
	mode: SharedSortMode,
	locale: string,
): number {
	if (mode === "aging") {
		const ageCmp = (b.ageDays ?? 0) - (a.ageDays ?? 0);
		if (ageCmp !== 0) return ageCmp;
		if (a.updatedAt !== undefined && b.updatedAt !== undefined) {
			const updCmp = a.updatedAt.localeCompare(b.updatedAt);
			if (updCmp !== 0) return updCmp;
		}
	} else if (mode === "deadline") {
		if (a.deadlineMs !== b.deadlineMs) {
			return a.deadlineMs - b.deadlineMs;
		}
	} else if (mode === "name") {
		const nameCmp = a.title.localeCompare(b.title, locale);
		if (nameCmp !== 0) return nameCmp;
	}

	const createdCmp = b.createdAt.localeCompare(a.createdAt);
	if (createdCmp !== 0) return createdCmp;

	if (mode !== "name") {
		const nameCmp = a.title.localeCompare(b.title, locale);
		if (nameCmp !== 0) return nameCmp;
	}
	return a.id.localeCompare(b.id);
}
