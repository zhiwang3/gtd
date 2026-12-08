import { useState, type MouseEvent } from "react";
import type { Priority, RecurrenceRule, Task } from "@gtd/domain";
import { useT } from "../i18n.js";

export interface PriorityStarButtonProps {
	readonly task: Task;
	readonly onTogglePriority: (task: Task) => Promise<void>;
	readonly disabled?: boolean | undefined;
	readonly testId?: string | undefined;
}

export interface RecurrenceStarButtonProps {
	readonly rule: RecurrenceRule;
	readonly onTogglePriority: (rule: RecurrenceRule) => Promise<void>;
	readonly disabled?: boolean | undefined;
	readonly testId?: string | undefined;
}

export interface DraftPriorityStarButtonProps {
	readonly priority: Priority;
	readonly onToggle: (next: Priority) => void;
	readonly disabled?: boolean | undefined;
	readonly testId?: string | undefined;
}

export function DraftPriorityStarButton({
	priority,
	onToggle,
	disabled = false,
	testId,
}: DraftPriorityStarButtonProps) {
	const t = useT();
	const isImportant = priority === "P1";
	const label = isImportant ? t.priorityStar.unmarkImportant : t.priorityStar.markImportant;

	return (
		<button
			type="button"
			className={`priority-star-btn ${isImportant ? "priority-star-active" : ""}`}
			aria-label={label}
			aria-pressed={isImportant}
			title={label}
			disabled={disabled}
			data-testid={testId}
			onClick={(e) => {
				e.stopPropagation();
				if (!disabled) {
					onToggle(isImportant ? "P2" : "P1");
				}
			}}
		>
			{isImportant ? "★" : "☆"}
		</button>
	);
}

export function RecurrenceStarButton({
	rule,
	onTogglePriority,
	disabled = false,
	testId,
}: RecurrenceStarButtonProps) {
	const t = useT();
	const [pending, setPending] = useState(false);

	const isImportant = rule.priority === "P1";
	const isDisabled = disabled || rule.deletedAt !== null || pending;
	const label = isImportant ? t.priorityStar.unmarkImportant : t.priorityStar.markImportant;

	async function handleClick(e: MouseEvent<HTMLButtonElement>): Promise<void> {
		e.stopPropagation();
		if (isDisabled) {
			return;
		}
		setPending(true);
		try {
			await onTogglePriority(rule);
		} catch {
			// Parent mutation handler surfaces conflict/offline banners.
		} finally {
			setPending(false);
		}
	}

	return (
		<button
			type="button"
			className={`priority-star-btn ${isImportant ? "priority-star-active" : ""}`}
			aria-label={label}
			aria-pressed={isImportant}
			title={label}
			disabled={isDisabled}
			data-testid={testId ?? `recurrence-priority-star-${rule.id}`}
			onClick={(e) => void handleClick(e)}
		>
			{isImportant ? "★" : "☆"}
		</button>
	);
}

export function PriorityStarButton({
	task,
	onTogglePriority,
	disabled = false,
	testId,
}: PriorityStarButtonProps) {
	const t = useT();
	const [pending, setPending] = useState(false);

	const isImportant = task.priority === "P1";
	const isTerminal =
		task.deletedAt !== null ||
		task.lifecycle.status === "Done" ||
		task.lifecycle.status === "Skipped" ||
		task.lifecycle.status === "Dropped";
	const isDisabled = disabled || isTerminal || pending;
	const label = isImportant ? t.priorityStar.unmarkImportant : t.priorityStar.markImportant;

	async function handleClick(e: MouseEvent<HTMLButtonElement>): Promise<void> {
		e.stopPropagation();
		if (isDisabled) {
			return;
		}
		setPending(true);
		try {
			await onTogglePriority(task);
		} catch {
			// Parent mutation handler surfaces conflict/offline banners.
		} finally {
			setPending(false);
		}
	}

	return (
		<button
			type="button"
			className={`priority-star-btn ${isImportant ? "priority-star-active" : ""}`}
			aria-label={label}
			aria-pressed={isImportant}
			title={label}
			disabled={isDisabled}
			data-testid={testId ?? `priority-star-${task.id}`}
			onClick={(e) => void handleClick(e)}
		>
			{isImportant ? "★" : "☆"}
		</button>
	);
}
