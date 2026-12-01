import type { ReactNode } from "react";
import "./setting-rows.css";

export function SectionShell({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-section">
      <h2 className="settings-section__title">{title}</h2>
      {desc && <p className="settings-section__desc">{desc}</p>}
      <div className="settings-section__body">{children}</div>
    </div>
  );
}

/**
 * 设置分组（20261130-buddy §8.2 / B0-2）：白卡 r=12，内含若干 {@link SettingRow}。
 * 保留旧的 `pref-card` 类名，已有的密度规则（data-density）继续生效。
 */
export function SettingGroup({
  title,
  children,
  className,
}: {
  /** 卡片上方的小标题（可选）。 */
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className="setting-group-wrap">
      {title && <h3 className="setting-group__title">{title}</h3>}
      <div className={"setting-group pref-card" + (className ? ` ${className}` : "")}>{children}</div>
    </section>
  );
}

/**
 * 设置行：左侧标题 14px/500 + 描述 14px/400（70% 不透明度），右侧控件；padding 12px 16px。
 * `control` 放在右侧，`children` 放在行下方（展开内容）。
 */
export function SettingRow({
  title,
  desc,
  icon,
  control,
  children,
  muted,
  className,
  testId,
}: {
  title: ReactNode;
  desc?: ReactNode;
  icon?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  muted?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={
        "setting-row pref-row" +
        (muted ? " pref-row--muted" : "") +
        (children ? " setting-row--stacked" : "") +
        (className ? ` ${className}` : "")
      }
      data-testid={testId}
    >
      <div className="setting-row__main">
        <div className="setting-row__label pref-row__label">
          <span className="setting-row__icon" aria-hidden="true">{icon}</span>
          <div className="setting-row__text">
            <div className="setting-row__title pref-row__title">{title}</div>
            {desc && <div className="setting-row__desc pref-row__hint">{desc}</div>}
          </div>
        </div>
        {control !== undefined && control !== null && control !== false && (
          <div className="setting-row__control">{control}</div>
        )}
      </div>
      {children && <div className="setting-row__body">{children}</div>}
    </div>
  );
}

/** 34×20 开关，供 {@link SettingRow} 的 control 使用。 */
export function SettingSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className="ob-switch setting-switch">
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="ob-switch__track" aria-hidden="true"><span className="ob-switch__thumb" /></span>
    </label>
  );
}
