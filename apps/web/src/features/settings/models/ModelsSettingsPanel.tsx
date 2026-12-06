import { useEffect, useState } from "react";
import { Check, ChevronDown, Loader2, Pencil, Plug, Plus, RefreshCw, Search, Star, Trash2, Zap } from "@/shared/icons/lucide";
import { appConfirm } from "../../../shared/ui/AppDialog";
import {
  agentsDefaultsGet,
  agentsDefaultsSave,
  providersDeleteModel,
  providersDeleteProvider,
  providersList,
  providersSaveModel,
  providersTest,
  THINKING_LABELS,
  type FetchedModel,
  type ModelEntry,
  type ModelProviderEntry,
  type ProviderKind,
  type ProviderListModel,
} from "@openbuddy/client/agent-client";
import type { AgentDefaults } from "@openbuddy/protocol/dto";
import { useLocale } from "@/shared/i18n";
import {
  formatPrice,
  formatTokens,
  levelsOf,
  protocolLabel,
} from "./model-config";
import { errorText, TestLine, type TestState } from "./shared";
import { ImportModels } from "./ImportModels";
import { ProviderEditor } from "./ProviderEditor";
import { ModelEditor } from "./ModelEditor";
import { LocalModelCard } from "./LocalModelCard";
import "./models-settings.css";

type Msg = { kind: "ok" | "err"; text: string } | null;
const keyOf = (m: Pick<ModelEntry, "providerId" | "modelId" | "modelKey">) => m.modelKey ?? `model:${encodeURIComponent(m.providerId)}/${encodeURIComponent(m.modelId)}`;

/** 设置 · 模型: a flat list of provider connections; the default one is highlighted and each card expands to manage its models. */
export function ModelsSettingsPanel({ onModelsChanged }: { onModelsChanged?: () => void }) {
  const { t, tOptional } = useLocale();
  const [data, setData] = useState<ProviderListModel>({ providers: [], models: [] });
  const [defaults, setDefaults] = useState<AgentDefaults | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<Msg>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "missing">("all");
  const [editingProvider, setEditingProvider] = useState<{ original?: ModelProviderEntry; initialKind?: ProviderKind } | null>(null);
  const [editingModel, setEditingModel] = useState<{ providerId: string; original?: ModelEntry } | null>(null);
  const [importing, setImporting] = useState<{ providerId: string; initial?: FetchedModel[] } | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const reload = async () => {
    try {
      const [list, d] = await Promise.all([providersList(), agentsDefaultsGet().catch(() => null)]);
      setData(list);
      setDefaults(d);
      setSelected((prev) => (prev && list.providers.some((p) => p.id === prev) ? prev : list.providers[0]?.id ?? null));
    } catch (e) {
      setMsg({ kind: "err", text: t("models.msg.loadFailed", { err: errorText(e) }) });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); }, []);

  const changed = async (text?: string) => {
    onModelsChanged?.();
    await reload();
    if (text) setMsg({ kind: "ok", text });
  };
  const modelsOf = (providerId: string) => data.models.filter((m) => m.providerId === providerId);
  const defaultKey = defaults && !defaults.invalidDefault ? defaults.defaultModel : "";
  const defaultModel = data.models.find((m) => keyOf(m) === defaultKey) ?? null;
  const defaultProviderId = defaultModel?.providerId ?? (defaults && !defaults.invalidDefault ? defaults.defaultProviderId : undefined);
  const hasKey = (p: ModelProviderEntry) => p.apiKey === "••••";
  /** Loopback gateways (magpie) work without a key, so they are never "missing" one. */
  const keyNeeded = (p: ModelProviderEntry) => p.providerKind !== "magpie" && !hasKey(p);
  /** A provider's display name: its own label, else the preset name, else its id. */
  const providerLabel = (p: Pick<ModelProviderEntry, "label" | "providerKind" | "id">) => {
    if (p.label) return p.label;
    const key = `models.preset.${p.providerKind}`;
    const text = tOptional(key);
    return text && text !== key ? text : p.id;
  };
  const presetLabel = (kind: string) => {
    const key = `models.preset.${kind}`;
    const text = tOptional(key);
    return text && text !== key ? text : kind;
  };

  const runTest = async (key: string, input: Parameters<typeof providersTest>[0]) => {
    setTests((t) => ({ ...t, [key]: { running: true } }));
    try {
      const result = await providersTest(input);
      setTests((t) => ({ ...t, [key]: { running: false, ...result } }));
    } catch (e) {
      setTests((t) => ({ ...t, [key]: { running: false, ok: false, latencyMs: 0, error: errorText(e) } }));
    }
  };

  const setDefault = async (m: ModelEntry) => {
    if (!defaults) return;
    try {
      await agentsDefaultsSave({ ...defaults, defaultModel: keyOf(m), defaultProviderId: m.providerId });
      await changed(t("models.msg.defaultSet", { name: m.name || m.modelId }));
    } catch (e) {
      setMsg({ kind: "err", text: t("models.msg.setDefaultFailed", { err: errorText(e) }) });
    }
  };

  const deleteProvider = async (p: ModelProviderEntry) => {
    const count = modelsOf(p.id).length;
    if (!(await appConfirm({
      title: count
        ? t("models.confirm.deleteProviderWithModels", { name: providerLabel(p), count })
        : t("models.confirm.deleteProvider", { name: providerLabel(p) }),
      message: t("models.confirm.deleteProviderMessage"),
      confirmLabel: t("models.action.delete"),
      danger: true,
    }))) return;
    try {
      await providersDeleteProvider(p.id);
      await changed(t("models.msg.providerDeleted"));
    } catch (e) {
      setMsg({ kind: "err", text: t("models.msg.deleteFailed", { err: errorText(e) }) });
    }
  };
  const deleteModel = async (m: ModelEntry) => {
    if (!(await appConfirm({ title: t("models.confirm.deleteModel", { name: m.name || m.modelId }), confirmLabel: t("models.action.delete"), danger: true }))) return;
    try {
      await providersDeleteModel(m.modelId, m.providerId);
      await changed(t("models.msg.modelDeleted"));
    } catch (e) {
      setMsg({ kind: "err", text: t("models.msg.deleteFailed", { err: errorText(e) }) });
    }
  };
  const importModels = async (providerId: string, picked: FetchedModel[]) => {
    try {
      for (const m of picked) await providersSaveModel({ ...m.suggested, modelId: m.id, providerId });
      setImporting(null);
      await changed(picked.some((m) => m.contextWindow || m.reasoning !== undefined)
        ? t("models.msg.importedWithCaps", { count: picked.length })
        : t("models.msg.imported", { count: picked.length }));
      // First models of the app: make one the default so 新建任务 just works.
      if (defaults && (!defaults.defaultModel || defaults.invalidDefault) && picked[0])
        await setDefault({ modelId: picked[0].id, providerId, name: picked[0].name } as ModelEntry);
    } catch (e) {
      setMsg({ kind: "err", text: t("models.msg.importFailed", { err: errorText(e) }) });
    }
  };

  const q = query.trim().toLowerCase();
  const missingCount = data.providers.filter(keyNeeded).length;
  // Fixing the last missing key removes that tab; fall back to 全部 so the list never goes empty.
  const activeFilter = filter === "missing" && missingCount === 0 ? "all" : filter;
  const shownProviders = data.providers.filter((p) => {
    if (activeFilter === "missing" && !keyNeeded(p)) return false;
    if (!q) return true;
    return [providerLabel(p), presetLabel(p.providerKind), p.baseUrl ?? "", p.id, ...modelsOf(p.id).flatMap((m) => [m.name ?? "", m.modelId])]
      .join(" ").toLowerCase().includes(q);
  });

  return (
    <div className="ms">
      <header className="ms__head ms__head--row">
        <div className="ms__head-text">
          <h2 className="ms__title">{t("models.title")}</h2>
          <p className="ms__sub">{t("models.subtitle")}</p>
        </div>
        <div className="ms__actions">
          <button type="button" className="ms-btn" onClick={() => setEditingProvider({ initialKind: "magpie" })}><Plug size={14} />{t("models.connectMagpie")}</button>
          <button type="button" className="ms-btn ms-btn--primary" onClick={() => setEditingProvider({})}><Plus size={14} />{t("models.addProvider")}</button>
        </div>
      </header>

      {data.providers.length > 0 && (
        <div className="ms-toolbar">
          <div className="ms-tabs" role="tablist" aria-label={t("models.filterLabel")}>
            <button type="button" role="tab" aria-selected={activeFilter === "all"} className={"ms-tab" + (activeFilter === "all" ? " ms-tab--on" : "")} onClick={() => setFilter("all")}>
              {t("models.filter.all")}<span className="ms-tab__count">{data.providers.length}</span>
            </button>
            {missingCount > 0 && (
              <button type="button" role="tab" aria-selected={activeFilter === "missing"} className={"ms-tab" + (activeFilter === "missing" ? " ms-tab--on" : "")} onClick={() => setFilter("missing")}>
                {t("models.filter.missing")}<span className="ms-tab__count">{missingCount}</span>
              </button>
            )}
          </div>
          <label className="ms-search">
            <Search size={14} className="ms-search__icon" aria-hidden />
            <input type="search" value={query} placeholder={t("models.searchPlaceholder")} aria-label={t("models.searchPlaceholder")} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      )}

      {loading ? (
        <div className="ms-empty">{t("models.loading")}</div>
      ) : data.providers.length === 0 ? (
        <div className="ms-empty">
          <Plug size={22} />
          <div className="ms-empty__title">{t("models.emptyTitle")}</div>
          <div className="ms-empty__desc">{t("models.emptyDesc")}</div>
          <button type="button" className="ms-btn ms-btn--primary" onClick={() => setEditingProvider({})}><Plus size={14} />{t("models.addProvider")}</button>
        </div>
      ) : shownProviders.length === 0 ? (
        <div className="ms-empty">{t("models.noMatch", { query })}</div>
      ) : (
        <ul className="ms-cards" aria-label={t("models.providers")}>
          {shownProviders.map((p) => {
            const count = modelsOf(p.id).length;
            const test = tests[`provider:${p.id}`];
            const isDefault = p.id === defaultProviderId;
            // Health wins over the default highlight: a default provider that is missing a key or failed its test must not look green.
            const dotState = keyNeeded(p) ? "missing" : test && !test.running && !test.ok ? "fail" : isDefault ? "ok" : "saved";
            const open = selected === p.id;
            const providerDefault = defaultModel?.providerId === p.id ? defaultModel : null;
            return (
              <li key={p.id} className={"ms-pcard" + (isDefault ? " ms-pcard--default" : "") + (open ? " ms-pcard--open" : "")}>
                <div className="ms-pcard__head">
                  <button
                    type="button"
                    className="ms-pcard__toggle"
                    aria-expanded={open}
                    aria-label={`${open ? t("models.aria.collapse") : t("models.aria.expand")}：${providerLabel(p)}`}
                    onClick={() => setSelected(open ? null : p.id)}
                  >
                    <span className={`ms-dot ms-dot--${dotState}`} aria-hidden />
                    <span className="ms-pcard__text">
                      <span className="ms-pcard__name">
                        <span className="ms-pcard__title" title={providerLabel(p)}>{providerLabel(p)}</span>
                        <span className="ms-badge">{presetLabel(p.providerKind)}</span>
                        {isDefault && <span className="ms-badge ms-badge--warm">{t("models.defaultBadge")}</span>}
                        {keyNeeded(p) && <span className="ms-badge ms-badge--warn">{t("models.missingApiKey")}</span>}
                      </span>
                      <span className="ms-pcard__meta">
                        <span className="ms-mono">{p.baseUrl || "—"}</span>
                        <span className="ms-pcard__sep">·</span>
                        <span>{t("models.modelCount", { count })}</span>
                      </span>
                      {providerDefault && (
                        <span className="ms-pcard__primary">
                          <span className="ms-pcard__primary-label">{t("models.primaryModel")}</span>
                          <code>{providerDefault.name || providerDefault.modelId}</code>
                        </span>
                      )}
                    </span>
                    <ChevronDown size={16} className="ms-pcard__chevron" aria-hidden />
                  </button>
                  <div className="ms-pcard__actions">
                    <button type="button" className="ms-text-btn" disabled={keyNeeded(p) || test?.running} title={keyNeeded(p) ? t("models.missingApiKey") : undefined} onClick={() => void runTest(`provider:${p.id}`, { providerId: p.id })}>
                      {test?.running ? <Loader2 size={13} className="ms-spin" /> : null}{t("models.action.test")}
                    </button>
                    <button type="button" className="ms-text-btn" onClick={() => setEditingProvider({ original: p })}>{t("models.action.edit")}</button>
                    <button type="button" className="ms-icon-btn ms-pcard__danger" aria-label={t("models.deleteProvider")} data-tip={t("models.deleteProvider")} onClick={() => void deleteProvider(p)}><Trash2 size={14} /></button>
                  </div>
                </div>

                {open && (
                  <div className="ms-pcard__body">
                    <dl className="ms-fields">
                      <div><dt>Base URL</dt><dd className="ms-mono">{p.baseUrl || "—"}</dd></div>
                      <div><dt>{t("models.protocol")}</dt><dd>{protocolLabel(p.apiBackend)}</dd></div>
                      <div><dt>API Key</dt><dd>{hasKey(p) ? <span className="ms-ok"><Check size={12} />{t("models.saved")}</span> : keyNeeded(p) ? <button type="button" className="ms-link" onClick={() => setEditingProvider({ original: p })}>{t("models.notSetFill")}</button> : <span className="ms-ok">{t("models.keyNotRequired")}</span>}</dd></div>
                      <div><dt>{t("models.contextWindow")}</dt><dd>{p.contextWindow ? `${formatTokens(p.contextWindow)} tokens` : t("models.perModel")}</dd></div>
                    </dl>
                    {test && !test.running && <TestLine result={test} />}

                    <div className="ms-models-head">
                      <span className="ms-models-head__title">{t("models.modelsTitle")} <span className="ms-count">{count}</span></span>
                      <div className="ms-models-head__actions">
                        <button type="button" className="ms-btn ms-btn--ghost" onClick={() => setEditingModel({ providerId: p.id })}><Plus size={14} />{t("models.addManually")}</button>
                        <button type="button" className="ms-btn" onClick={() => setImporting((v) => (v?.providerId === p.id ? null : { providerId: p.id }))}><RefreshCw size={14} />{t("models.fetchModels")}</button>
                      </div>
                    </div>

                    {importing?.providerId === p.id && (
                      <ImportModels
                        provider={p}
                        hasKey={hasKey(p)}
                        initial={importing.initial}
                        existing={new Set(modelsOf(p.id).map((m) => m.modelId))}
                        onClose={() => setImporting(null)}
                        onImport={(picked) => void importModels(p.id, picked)}
                      />
                    )}

                    {count === 0 ? (
                      <div className="ms-models-empty">{t("models.noModelsHint")}</div>
                    ) : (
                      <ul className="ms-models">
                        {modelsOf(p.id).map((m) => {
                          const key = keyOf(m);
                          const modelTest = tests[key];
                          const levels = levelsOf(m.reasoning, m.thinkingLevelMap).filter((l) => l !== "off");
                          const isDefaultModel = key === defaultKey;
                          return (
                            <li key={key} className="ms-model">
                              <div className="ms-model__main">
                                <div className="ms-model__name">
                                  {m.name || m.modelId}
                                  {isDefaultModel && <span className="ms-badge ms-badge--warm">{t("models.primaryModel")}</span>}
                                </div>
                                <div className="ms-model__meta">
                                  <code className="ms-model__id">{m.modelId}</code>
                                  {m.contextWindow ? <span className="ms-chip" data-tip={t("models.tipContextWindow")}>{t("models.chipContext", { tokens: formatTokens(m.contextWindow) })}</span> : null}
                                  {m.maxTokens ? <span className="ms-chip" data-tip={t("models.tipMaxOutput")}>{t("models.chipOutput", { tokens: formatTokens(m.maxTokens) })}</span> : null}
                                  {m.input?.includes("image") && <span className="ms-chip">{t("models.chipImage")}</span>}
                                  {m.reasoning && <span className="ms-chip ms-chip--think" data-tip={t("models.tipThinkingLevels")}>{levels.length ? t("models.chipThinkingLevels", { levels: levels.map((l) => THINKING_LABELS[l]).join("·") }) : t("models.chipThinking")}</span>}
                                  {m.pricingKnown && m.cost && (m.cost.input > 0 || m.cost.output > 0) && <span className="ms-chip" data-tip={t("models.tipPricing")}>{formatPrice(m.cost)}</span>}
                                </div>
                                {modelTest && !modelTest.running && <TestLine result={modelTest} />}
                              </div>
                              <div className="ms-model__actions">
                                {!isDefaultModel && <button type="button" className="ms-icon-btn" aria-label={t("models.aria.setDefault", { name: m.name || m.modelId })} data-tip={t("models.setDefaultTip")} onClick={() => void setDefault(m)}><Star size={14} /></button>}
                                <button type="button" className="ms-icon-btn" aria-label={t("models.aria.test", { name: m.name || m.modelId })} data-tip={keyNeeded(p) ? t("models.missingApiKey") : t("models.tipSendTest")} disabled={keyNeeded(p) || modelTest?.running} onClick={() => void runTest(key, { providerId: m.providerId, modelId: m.modelId })}>
                                  {modelTest?.running ? <Loader2 size={14} className="ms-spin" /> : <Zap size={14} />}
                                </button>
                                <button type="button" className="ms-icon-btn" aria-label={t("models.aria.edit", { name: m.name || m.modelId })} data-tip={t("models.tipEdit")} onClick={() => setEditingModel({ providerId: p.id, original: m })}><Pencil size={14} /></button>
                                <button type="button" className="ms-icon-btn" aria-label={t("models.aria.remove", { name: m.name || m.modelId })} data-tip={t("models.tipDelete")} onClick={() => void deleteModel(m)}><Trash2 size={14} /></button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <LocalModelCard onSaved={() => { void reload(); onModelsChanged?.(); }} />

      {msg && <div className={`ms-msg ms-msg--${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>{msg.text}</div>}

      {editingProvider && (
        <ProviderEditor
          original={editingProvider.original}
          initialKind={editingProvider.initialKind}
          takenIds={data.providers.map((p) => p.id)}
          onCancel={() => setEditingProvider(null)}
          onSaved={async (id, fetched) => {
            const isNew = !editingProvider.original;
            setEditingProvider(null);
            setSelected(id);
            await changed(isNew ? t("models.msg.providerAdded") : t("models.msg.providerSaved"));
            // New provider: show its models right away (already fetched by the save check).
            if (isNew) setImporting({ providerId: id, initial: fetched });
          }}
        />
      )}
      {editingModel && (
        <ModelEditor
          provider={data.providers.find((p) => p.id === editingModel.providerId)!}
          original={editingModel.original}
          taken={new Set(modelsOf(editingModel.providerId).map((m) => m.modelId))}
          onCancel={() => setEditingModel(null)}
          onSaved={async (name) => { setEditingModel(null); await changed(editingModel.original ? t("models.msg.modelSaved") : t("models.msg.modelAdded", { name })); }}
        />
      )}
    </div>
  );
}
