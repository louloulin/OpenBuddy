import { useEffect, useState } from "react";
import { Sun, Moon, Type, Rows3, Code2, Lightbulb, UserRound, Bot, MessageSquareQuote, ScrollText, Drama, Cpu } from "@/shared/icons/lucide";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { settingsAgentGet, settingsAgentSet } from "@openbuddy/client/api/model";
import { flattenModels, providersList, type ModelOptionRow } from "@openbuddy/client/api/providers";
import { AGENT_SETTINGS_LIMITS, DEFAULT_PERSONALIZATION, REPLY_STYLES, type AgentSettings, type PersonalizationSettings, type ReplyStyle } from "@openbuddy/protocol/agent-settings";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import { useLocale } from "@/shared/i18n";
import { Input, Textarea } from "@/shared/ui/Field";
import { SectionShell, SettingGroup, SettingRow, SettingSwitch } from "./shared";
import "./agent-behavior.css";

const FONT_KEY = "openbuddy.fontSize";

type TextField = "userCallName" | "assistantName" | "instructions" | "persona";

// ---------- 个性化（20261130-buddy B1-8 §8.4 / §8.5） ----------

export function PersonalizeSettingsPanel() {
  const { t } = useLocale();
  const { theme, setTheme } = useTheme();
  const conciseMode = useUiPrefs((s) => s.conciseMode);
  const codeAutoPreview = useUiPrefs((s) => s.codeAutoPreview);
  const followupSuggestions = useUiPrefs((s) => s.followupSuggestions);
  const homeSuggestions = useUiPrefs((s) => s.homeSuggestions);
  const setPrefs = useUiPrefs((s) => s.setPrefs);
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = localStorage.getItem(FONT_KEY);
    return saved ? Number(saved) : 13;
  });
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [draft, setDraft] = useState<PersonalizationSettings>(DEFAULT_PERSONALIZATION);
  const [models, setModels] = useState<ModelOptionRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem(FONT_KEY, String(fontSize));
    document.documentElement.style.setProperty("--openbuddy-font-size", `${fontSize}px`);
    document.body.style.fontSize = `${fontSize}px`;
  }, [fontSize]);

  useEffect(() => {
    let alive = true;
    settingsAgentGet()
      .then((s) => {
        if (!alive) return;
        setSettings(s);
        setDraft({ ...DEFAULT_PERSONALIZATION, ...s.personalization });
      })
      .catch(() => alive && setError(t("personalize.loadFailed")));
    providersList()
      .then((list) => alive && setModels(flattenModels(list)))
      .catch(() => { /* 没有模型列表时只显示「跟随默认模型」 */ });
    return () => { alive = false; };
  }, [t]);

  const save = async (patch: Partial<PersonalizationSettings> | null, auxModel?: string | null) => {
    setError(null);
    try {
      const next = await settingsAgentSet({ ...(patch ? { personalization: patch } : {}), ...(auxModel !== undefined ? { auxModel } : {}) });
      setSettings(next);
      setDraft((d) => ({ ...d, ...next.personalization }));
    } catch {
      setError(t("personalize.saveFailed"));
    }
  };
  const commitText = (field: TextField) => {
    if (!settings || settings.personalization[field] === draft[field]) return;
    void save({ [field]: draft[field] });
  };
  const textInput = (field: TextField, max: number, multiline = false) => {
    const shared = {
      className: "settings-input" + (multiline ? " settings-textarea" : ""),
      "aria-label": t(`personalize.${field}`),
      placeholder: t(`personalize.${field}Placeholder`),
      maxLength: max,
      value: draft[field],
      disabled: !settings,
      onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [field]: e.target.value })),
      onBlur: () => commitText(field),
    };
    return multiline
      ? <Textarea rows={4} {...shared} />
      : <Input type="text" {...shared} />;
  };

  return (
    <SectionShell title={t("personalize.title")} desc={t("personalize.desc")}>
      {error && <p className="setting-row__error" role="alert">{error}</p>}

      <SettingGroup title={t("personalize.group.assistant")}>
        <SettingRow icon={<UserRound size={16} />} title={t("personalize.userCallName")} desc={t("personalize.userCallNameHint")} control={textInput("userCallName", AGENT_SETTINGS_LIMITS.name)} />
        <SettingRow icon={<Bot size={16} />} title={t("personalize.assistantName")} desc={t("personalize.assistantNameHint")} control={textInput("assistantName", AGENT_SETTINGS_LIMITS.name)} />
        <SettingRow
          icon={<MessageSquareQuote size={16} />}
          title={t("personalize.replyStyle")}
          desc={t(`personalize.style.${draft.replyStyle}.hint`)}
          control={
            <select
              className="agent-behavior__select"
              aria-label={t("personalize.replyStyle")}
              value={draft.replyStyle}
              disabled={!settings}
              onChange={(e) => {
                const replyStyle = e.target.value as ReplyStyle;
                setDraft((d) => ({ ...d, replyStyle }));
                void save({ replyStyle });
              }}
            >
              {REPLY_STYLES.map((style) => (
                <option key={style} value={style}>{t(`personalize.style.${style}`)}</option>
              ))}
            </select>
          }
        />
        <SettingRow icon={<ScrollText size={16} />} title={t("personalize.instructions")} desc={t("personalize.instructionsHint", { n: draft.instructions.length, max: AGENT_SETTINGS_LIMITS.instructions })}>
          {textInput("instructions", AGENT_SETTINGS_LIMITS.instructions, true)}
        </SettingRow>
        <SettingRow icon={<Drama size={16} />} title={t("personalize.persona")} desc={t("personalize.personaHint")}>
          {textInput("persona", AGENT_SETTINGS_LIMITS.persona, true)}
        </SettingRow>
        <SettingRow
          icon={<Rows3 size={16} />}
          title={t("personalize.concise")}
          desc={t("personalize.conciseHint")}
          control={
            <SettingSwitch
              label={t("personalize.concise")}
              checked={conciseMode}
              onChange={(on) => {
                // 简洁模式同时折叠步骤（界面）并让回复更短（系统提示词）。
                setPrefs({ conciseMode: on });
                if (settings) void save({ concise: on });
              }}
            />
          }
        />
      </SettingGroup>

      <SettingGroup title={t("personalize.group.auxModel")}>
        <SettingRow
          icon={<Cpu size={16} />}
          title={t("personalize.auxModel")}
          desc={t("personalize.auxModelHint")}
          testId="personalize-aux-model"
          control={
            <select
              className="agent-behavior__select"
              aria-label={t("personalize.auxModel")}
              value={settings?.auxModel ?? ""}
              disabled={!settings}
              onChange={(e) => void save(null, e.target.value || null)}
            >
              <option value="">{t("personalize.auxModelDefault")}</option>
              {settings?.auxModel && !models.some((m) => m.id === settings.auxModel) && (
                <option value={settings.auxModel}>{settings.auxModel}</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>{`${m.label} · ${m.providerLabel}`}</option>
              ))}
            </select>
          }
        />
      </SettingGroup>

      <SettingGroup title={t("personalize.group.appearance")}>
        <SettingRow
          icon={theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
          title={t("personalize.theme")}
          control={
            <div className="theme-toggle">
              <button className={`theme-toggle__btn ${theme === "light" ? "theme-toggle__btn--active" : ""}`} onClick={() => setTheme("light")}>
                <Sun size={14} /> {t("personalize.light")}
              </button>
              <button className={`theme-toggle__btn ${theme === "dark" ? "theme-toggle__btn--active" : ""}`} onClick={() => setTheme("dark")}>
                <Moon size={14} /> {t("personalize.dark")}
              </button>
            </div>
          }
        />
        <SettingRow
          icon={<Type size={16} />}
          title={t("personalize.fontSize")}
          desc={t("personalize.fontSizeValue", { n: fontSize })}
          control={
            <>
              <input type="range" min={11} max={18} value={fontSize} aria-label={t("personalize.fontSize")} onChange={(e) => setFontSize(Number(e.target.value))} />
              <button className="settings-reset" onClick={() => setFontSize(13)}>{t("personalize.reset")}</button>
            </>
          }
        />
        <SettingRow
          icon={<Code2 size={16} />}
          title={t("personalize.codeAutoPreview")}
          desc={t("personalize.codeAutoPreviewHint")}
          control={<SettingSwitch label={t("personalize.codeAutoPreview")} checked={codeAutoPreview} onChange={(on) => setPrefs({ codeAutoPreview: on })} />}
        />
        <SettingRow
          icon={<Lightbulb size={16} />}
          title={t("personalize.followups")}
          desc={t("personalize.followupsHint")}
          control={<SettingSwitch label={t("personalize.followups")} checked={followupSuggestions} onChange={(on) => setPrefs({ followupSuggestions: on })} />}
        />
        <SettingRow
          icon={<Rows3 size={16} />}
          title={t("personalize.homeSuggestions")}
          desc={t("personalize.homeSuggestionsHint")}
          control={<SettingSwitch label={t("personalize.homeSuggestions")} checked={homeSuggestions} onChange={(on) => setPrefs({ homeSuggestions: on })} />}
        />
      </SettingGroup>
    </SectionShell>
  );
}
