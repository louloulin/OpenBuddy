import { useId } from "react";
import "./primitives.css";

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Required accessible name (rendered as aria-label). */
  label: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}

/** Shared switch primitive (20261202-buddy C1-1). */
export function Switch({ checked, onChange, label, id, disabled, className }: SwitchProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <label className={"ob-switch" + (className ? ` ${className}` : "")} htmlFor={inputId}>
      <input
        id={inputId}
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="ob-switch__track" aria-hidden="true">
        <span className="ob-switch__thumb" />
      </span>
    </label>
  );
}
