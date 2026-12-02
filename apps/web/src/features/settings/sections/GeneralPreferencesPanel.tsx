import { useEffect, useState } from "react";
import { AppWindow, Monitor, Moon, Sun, Type, Rows3 } from "@/shared/icons/lucide";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { trayGet, traySet, quickShortcutGet, quickShortcutSet } from "@openbuddy/client/agent-client";
import { SectionShell, SettingGroup, SettingRow } from "./shared";
import { loadDensity, loadFontSize, setDensity, setFontSize, type Density, type FontSize } from "../preferences";
import { getSendKey, setSendKey, type SendKey } from "../../composer/send-key";
import { useLocale } from "../../../shared/i18n";

/**
 * 通用 (20261116-pii W6.3 / W4.4)：主题、字号、信息密度、发送键、托盘常驻与语言。
 * 主题写 ThemeProvider（data-theme）；字号 / 密度写 `<html data-font-size / data-density>`，
 * 由 polish.css 生效；托盘开关走主进程（tray.json）。都即时生效、下次启动仍保留。
 */
const FONT_OPTIONS: Array<{ value: FontSize; labelKey: string }> = [
  { value: "small", labelKey: "general.font.small" },
  { value: "normal", labelKey: "general.font.normal" },
  { value: "large", labelKey: "general.font.large" },
];
const DENSITY_OPTIONS: Array<{ value: Density; labelKey: string; hintKey: string }> = [
  { value: "comfortable", labelKey: "general.density.comfortable", hintKey: "general.density.comfortableHint" },
  { value: "compact", labelKey: "general.density.compact", hintKey: "general.density.compactHint" },
];
const SEND_OPTIONS: Array<{ value: SendKey; label: string; hintKey: string }> = [
  { value: "enter", label: "Enter", hintKey: "general.sendKey.enter" },
  { value: "mod+enter", label: "Ctrl/Cmd+Enter", hintKey: "general.sendKey.modEnter" },
];

export function GeneralPreferencesPanel() {
  const { theme, setTheme } = useTheme();
  const { locale, setLocale, t } = useLocale();
  const [font, setFont] = useState<FontSize>(() => loadFontSize());
  const [density, setDensityState] = useState<Density>(() => loadDensity());
  const [sendKey, setSendKeyState] = useState<SendKey>(() => getSendKey());
  // 托盘常驻 (W4.4): read from the main process; null = 本环境没有托盘（浏览器预览）。
  const [trayOn, setTrayOn] = useState<boolean | null>(null);
  // 全局快速输入 (W7.2): read the accelerator from the main process; null = 不支持（浏览器）。
  const [quickKey, setQuickKey] = useState<string | null>(null);
  const [quickDraft, setQuickDraft] = useState("");
  const [quickError, setQuickError] = useState("");
  useEffect(() => {
    let cancelled = false;
    quickShortcutGet()
      .then((key) => { if (!cancelled) { setQuickKey(key); setQuickDraft(key); } })
      .catch(() => { if (!cancelled) setQuickKey(null); });
    return () => { cancelled = true; };
  }, []);
  const saveQuick = async () => {
    setQuickError("");
    try {
      const key = await quickShortcutSet(quickDraft.trim());
      setQuickKey(key);
      setQuickDraft(key);
    } catch (error) {
      setQuickError(String(error).replace(/^Error:\s*/, ""));
    }
  };
  useEffect(() => {
    let cancelled = false;
    trayGet()
      .then((result) => { if (!cancelled) setTrayOn(result.enabled); })
      .catch(() => { if (!cancelled) setTrayOn(null); });
    return () => { cancelled = true; };
  }, []);
  const toggleTray = async (next: boolean) => {
    setTrayOn(next);
    try {
      const result = await traySet(next);
      setTrayOn(result.enabled);
    } catch {
      setTrayOn(!next);
    }
  };

  const seg = (label: string, buttons: React.ReactNode) => (
    <div className="pref-seg" role="group" aria-label={label}>{buttons}</div>
  );
  const segBtn = (on: boolean, onClick: () => void, children: React.ReactNode, title?: string, key?: string) => (
    <button key={key} type="button" className={`pref-seg__btn${on ? " is-on" : ""}`} aria-pressed={on} title={title} onClick={onClick}>
      {children}
    </button>
  );

  return (
    <SectionShell title={t("general.title")} desc={t("general.desc")}>
      <SettingGroup>
        <SettingRow
          icon={<Monitor size={16} />}
          title={t("general.theme.title")}
          desc={t("general.theme.hint")}
          control={seg(t("general.theme.title"), <>
            {segBtn(theme === "light", () => setTheme("light"), <><Sun size={13} /> {t("general.theme.light")}</>)}
            {segBtn(theme === "dark", () => setTheme("dark"), <><Moon size={13} /> {t("general.theme.dark")}</>)}
          </>)}
        />
        <SettingRow
          icon={<Type size={16} />}
          title={t("general.font.title")}
          desc={t("general.font.hint")}
          control={seg(t("general.font.title"), FONT_OPTIONS.map((option) =>
            segBtn(font === option.value, () => { setFont(option.value); setFontSize(option.value); }, t(option.labelKey), undefined, option.value),
          ))}
        />
        <SettingRow
          icon={<Rows3 size={16} />}
          title={t("general.density.title")}
          desc={t("general.density.hint")}
          control={seg(t("general.density.title"), DENSITY_OPTIONS.map((option) =>
            segBtn(density === option.value, () => { setDensityState(option.value); setDensity(option.value); }, t(option.labelKey), t(option.hintKey), option.value),
          ))}
        />
        <SettingRow
          title={t("general.sendKey.title")}
          desc={t("general.sendKey.hint")}
          control={seg(t("general.sendKey.title"), SEND_OPTIONS.map((option) =>
            segBtn(sendKey === option.value, () => { setSendKeyState(option.value); setSendKey(option.value); }, option.label, t(option.hintKey), option.value),
          ))}
        />
        <SettingRow
          title={t("general.language.title")}
          desc={t("general.language.hint")}
          control={seg(t("general.language.title"), <>
            {segBtn(locale === "zh-CN", () => setLocale("zh-CN"), "简体中文")}
            {segBtn(locale === "en-US", () => setLocale("en-US"), "English")}
          </>)}
        />
        <SettingRow
          icon={<AppWindow size={16} />}
          title={t("general.tray.title")}
          desc={trayOn === null ? t("general.tray.none") : trayOn ? t("general.tray.on") : t("general.tray.off")}
          control={trayOn === null ? (
            <span className="pref-badge">{t("general.tray.unavailable")}</span>
          ) : seg(t("general.tray.title"), <>
            {segBtn(!trayOn, () => void toggleTray(false), t("general.tray.offButton"))}
            {segBtn(trayOn, () => void toggleTray(true), t("general.tray.onButton"))}
          </>)}
        />
        {/* 全局快速输入 (W7.2): a system-wide shortcut opens a small composer. */}
        <SettingRow
          icon={<Type size={16} />}
          title={t("general.quick.title")}
          desc={<>
            {quickKey === null ? t("general.quick.unsupported") : t("general.quick.hint")}
            {quickError && <span className="setting-row__error" role="alert"> {quickError}</span>}
          </>}
          control={quickKey === null ? (
            <span className="pref-badge">{t("general.tray.unavailable")}</span>
          ) : (
            <div className="pref-shortcut">
              <input
                className="pref-shortcut__input"
                aria-label={t("general.quick.inputLabel")}
                value={quickDraft}
                onChange={(event) => setQuickDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void saveQuick(); }}
                spellCheck={false}
              />
              <button type="button" className="pref-seg__btn" onClick={() => void saveQuick()} disabled={!quickDraft.trim() || quickDraft === quickKey}>{t("general.quick.save")}</button>
            </div>
          )}
        />
      </SettingGroup>
    </SectionShell>
  );
}
