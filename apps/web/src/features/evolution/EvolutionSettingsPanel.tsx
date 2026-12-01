import { useEffect, useState } from "react";
import {
  memoryGet,
  memoryImportApply,
  memoryImportPrompt,
  memoryProfileGet,
  memoryProfileSave,
  memorySave,
  type MemoryImportSource,
} from "@openbuddy/client/agent-client";
import { PROFILE_MAX_CHARS, USER_RULES_MAX_CHARS } from "@openbuddy/protocol/evolution";
import { MEMORY_IMPORT_SOURCES } from "@openbuddy/protocol/memory-import";
import { useLocale } from "@/shared/i18n";
import { SectionShell, SettingGroup, SettingRow, SettingSwitch } from "@/features/settings";
import "./evolution.css";

/** 用户规则存在全局记忆的 MEMORY.md（模型 ob_remember 也写这里，撤销按行删）。 */
const RULES_PATH = "MEMORY.md";
const SOURCE_LABEL: Record<MemoryImportSource, string> = { chatgpt: "ChatGPT", claude: "Claude", workbuddy: "WorkBuddy" };
const errText = (e: unknown) => String(e).replace(/^Error:\s*/, "");

/**
 * 设置 →「记忆与进化」(20261130-buddy B3-5)：进化开关、画像、用户规则、从其他应用导入记忆。
 */
export function EvolutionSettingsPanel({
  onOpenCenter,
  onToast,
}: {
  onOpenCenter?: () => void;
  onToast?: (message: string) => void;
}) {
  const { t } = useLocale();
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [profile, setProfile] = useState("");
  const [rules, setRules] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingRules, setSavingRules] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      memoryProfileGet().catch(() => null),
      memoryGet("global", RULES_PATH).catch(() => ""),
    ]).then(([p, r]) => {
      if (!alive) return;
      if (p) {
        setEnabled(p.enabled);
        setProfile(p.content);
      }
      setRules(typeof r === "string" ? r : "");
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async (next: boolean) => {
    setEnabled(next);
    try {
      const saved = await memoryProfileSave({ enabled: next });
      setEnabled(saved.enabled);
    } catch (e) {
      setEnabled(!next);
      onToast?.(t("evoSettings.saveFailed", { error: errText(e) }));
    }
  };

  const saveProfile = async () => {
    setSavingProfile(true);
    try {
      const saved = await memoryProfileSave({ content: profile });
      setProfile(saved.content);
      onToast?.(t("evoSettings.saved"));
    } catch (e) {
      onToast?.(t("evoSettings.saveFailed", { error: errText(e) }));
    } finally {
      setSavingProfile(false);
    }
  };

  const saveRules = async () => {
    setSavingRules(true);
    try {
      await memorySave("global", RULES_PATH, rules);
      onToast?.(t("evoSettings.saved"));
    } catch (e) {
      onToast?.(t("evoSettings.saveFailed", { error: errText(e) }));
    } finally {
      setSavingRules(false);
    }
  };

  const profileTooLong = profile.length > PROFILE_MAX_CHARS;
  const rulesTooLong = rules.length > USER_RULES_MAX_CHARS;

  return (
    <SectionShell title={t("evoSettings.title")} desc={t("evoSettings.desc")}>
      <div className="evo-settings" data-testid="evolution-settings">
        <SettingGroup>
          <SettingRow
            title={t("evoSettings.enabled")}
            desc={t("evoSettings.enabledDesc")}
            testId="evolution-settings-enabled"
            control={<SettingSwitch checked={enabled} disabled={!loaded} label={t("evoSettings.enabled")} onChange={(v) => void toggle(v)} />}
          />
          {onOpenCenter && (
            <SettingRow
              title={t("evo.title")}
              desc={t("evo.desc")}
              control={
                <button type="button" className="settings-btn" onClick={onOpenCenter} data-testid="evolution-settings-open-center">
                  {t("evoSettings.openCenter")}
                </button>
              }
            />
          )}
        </SettingGroup>

        <SettingGroup>
          <SettingRow title={t("evoSettings.profile")} desc={t("evoSettings.profileDesc", { n: PROFILE_MAX_CHARS })}>
            <textarea
              className="evo-settings__textarea"
              value={profile}
              disabled={!loaded}
              aria-label={t("evoSettings.profile")}
              data-testid="evolution-settings-profile"
              onChange={(e) => setProfile(e.target.value)}
            />
            <div className="evo-settings__row-actions">
              <button
                type="button"
                className="settings-btn settings-btn--primary"
                disabled={!loaded || savingProfile || profileTooLong}
                onClick={() => void saveProfile()}
                data-testid="evolution-settings-profile-save"
              >
                {t("evoSettings.save")}
              </button>
              <span>{profileTooLong ? t("evoSettings.tooLong", { n: PROFILE_MAX_CHARS }) : `${profile.length} / ${PROFILE_MAX_CHARS}`}</span>
            </div>
          </SettingRow>
          <SettingRow title={t("evoSettings.rules")} desc={t("evoSettings.rulesDesc", { n: USER_RULES_MAX_CHARS })}>
            <textarea
              className="evo-settings__textarea"
              value={rules}
              disabled={!loaded}
              aria-label={t("evoSettings.rules")}
              data-testid="evolution-settings-rules"
              onChange={(e) => setRules(e.target.value)}
            />
            <div className="evo-settings__row-actions">
              <button
                type="button"
                className="settings-btn settings-btn--primary"
                disabled={!loaded || savingRules || rulesTooLong}
                onClick={() => void saveRules()}
                data-testid="evolution-settings-rules-save"
              >
                {t("evoSettings.save")}
              </button>
              <span>{rulesTooLong ? t("evoSettings.tooLong", { n: USER_RULES_MAX_CHARS }) : `${rules.length} / ${USER_RULES_MAX_CHARS}`}</span>
            </div>
          </SettingRow>
        </SettingGroup>

        <SettingGroup>
          <MemoryImport onImported={setProfile} onToast={onToast} />
        </SettingGroup>
      </div>
    </SectionShell>
  );
}

function MemoryImport({ onImported, onToast }: { onImported: (content: string) => void; onToast?: (message: string) => void }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<MemoryImportSource>("chatgpt");
  const [prompt, setPrompt] = useState("");
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPrompt("");
    setCopied(false);
    void memoryImportPrompt(source)
      .then((r) => {
        if (alive) setPrompt(r.prompt);
      })
      .catch((e) => {
        if (alive) onToast?.(t("evoSettings.importFailed", { error: errText(e) }));
      });
    return () => {
      alive = false;
    };
    // onToast/t 变化不需要重新拉提示词
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
    } catch {
      /* 剪贴板不可用时用户可以手动选中 */
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      const result = await memoryImportApply({ source, text });
      onImported(result.profile.content);
      onToast?.(t("evoSettings.importDone", { n: result.updated.length, skipped: result.skipped }));
      setText("");
      setOpen(false);
    } catch (e) {
      onToast?.(t("evoSettings.importFailed", { error: errText(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow
      title={t("evoSettings.import")}
      desc={t("evoSettings.importDesc")}
      testId="evolution-settings-import"
      control={
        open ? null : (
          <button type="button" className="settings-btn" onClick={() => setOpen(true)} data-testid="evolution-import-open">
            {t("evoSettings.importOpen")}
          </button>
        )
      }
    >
      {open ? (
        <div className="evo-settings__import">
          <label className="evo-settings__row-actions">
            {t("evoSettings.importSource")}
            <select value={source} onChange={(e) => setSource(e.target.value as MemoryImportSource)} data-testid="evolution-import-source">
              {MEMORY_IMPORT_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <span>{t("evoSettings.importStep1")}</span>
          <pre className="evo-settings__prompt" data-testid="evolution-import-prompt">{prompt || t("evo.loading")}</pre>
          <div className="evo-settings__row-actions">
            <button type="button" className="settings-btn" disabled={!prompt} onClick={() => void copy()}>
              {copied ? t("evoSettings.importCopied") : t("evoSettings.importCopy")}
            </button>
          </div>
          <span>{t("evoSettings.importStep2")}</span>
          <textarea
            className="evo-settings__textarea"
            value={text}
            placeholder={t("evoSettings.importPlaceholder")}
            aria-label={t("evoSettings.importStep2")}
            data-testid="evolution-import-text"
            onChange={(e) => setText(e.target.value)}
          />
          <div className="evo-settings__row-actions">
            <button type="button" className="settings-btn" onClick={() => setOpen(false)}>
              {t("evoSettings.importCancel")}
            </button>
            <button
              type="button"
              className="settings-btn settings-btn--primary"
              disabled={busy || !text.trim()}
              onClick={() => void apply()}
              data-testid="evolution-import-apply"
            >
              {t("evoSettings.importApply")}
            </button>
          </div>
        </div>
      ) : undefined}
    </SettingRow>
  );
}
