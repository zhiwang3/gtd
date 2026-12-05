import type { AreaId } from "@gtd/domain";
import { FIXED_AREAS } from "../areas.js";
import { useI18n } from "../i18n.js";

export interface AreaRadioGroupProps {
	readonly name: string;
	readonly value: AreaId | "";
	readonly onChange: (next: AreaId | "") => void;
	readonly disabled?: boolean | undefined;
	readonly includeAllOption?: boolean | undefined;
	readonly allLabel?: string | undefined;
	readonly ariaLabel?: string | undefined;
	readonly testIdPrefix?: string | undefined;
}

export function AreaRadioGroup({
	name,
	value,
	onChange,
	disabled = false,
	includeAllOption = false,
	allLabel,
	ariaLabel,
	testIdPrefix,
}: AreaRadioGroupProps) {
	const { lang, t } = useI18n();

	return (
		<div className="area-radio-group" role="radiogroup" aria-label={ariaLabel}>
			{includeAllOption ? (
				<label
					className={`area-radio-option ${value === "" ? "area-radio-option-active" : ""} ${
						disabled ? "area-radio-option-disabled" : ""
					}`}
				>
					<input
						type="radio"
						name={name}
						value=""
						checked={value === ""}
						disabled={disabled}
						data-testid={testIdPrefix ? `${testIdPrefix}-all` : undefined}
						onChange={() => onChange("")}
					/>
					<span>{allLabel ?? t.settings.allAreasOption}</span>
				</label>
			) : null}

			{FIXED_AREAS.map((area) => {
				const selected = value === area.id;
				return (
					<label
						key={area.id}
						className={`area-radio-option ${selected ? "area-radio-option-active" : ""} ${
							disabled ? "area-radio-option-disabled" : ""
						}`}
					>
						<input
							type="radio"
							name={name}
							value={area.id}
							checked={selected}
							disabled={disabled}
							data-testid={testIdPrefix ? `${testIdPrefix}-${area.id}` : undefined}
							onChange={() => onChange(area.id)}
						/>
						<span>{area[lang]}</span>
					</label>
				);
			})}
		</div>
	);
}
