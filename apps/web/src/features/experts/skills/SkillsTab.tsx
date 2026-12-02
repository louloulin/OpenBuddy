import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@openbuddy/client/ipc";
import {
  SearchIcon, InstalledSkillIcon, AddCircleIcon, RefreshCwIcon,
  PuzzlePieceIcon, DeleteIcon, FolderOpenIcon, ChevronLeftIcon, SparklesIcon, DownloadIcon,
} from "@openbuddy/ui/icon/icons/index";
import {
  saveFileDialog, skillsAdd, skillsExportZip, skillsList, skillsRemove, skillsToggle,
  skillsImportClaude, skillsSetPreferred,
  skillsCatalogDefaultRoot, skillsCatalogLoad,
} from "@openbuddy/client/agent-client";
import type { SkillCatalog, SkillItem, SkillInfo } from "@openbuddy/protocol/dto";
import { Chip } from "../shared/ui";
import { SkillCatalogCard } from "./SkillCatalogCard";
import { SkillDetailModal } from "./SkillDetailModal";
import { ImportSkillModal } from "./ImportSkillModal";
import { SkillLayer } from "./SkillLayer";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";
import { t } from "@/shared/i18n";
import { appConfirm } from "@/shared/ui/AppDialog";
import { DropdownMenu } from "../shared/DropdownMenu";
import { CREATE_SKILL_PROMPT, startCreateByChat } from "../shared/create-by-chat";

const LS_ROOT = "skillsCatalogRoot";
const FEATURED_WINDOW = 8;
const DEFAULT_PICK = "";
/** 安装状态筛选 (对齐 Lumos market.filter.installed)。 */
const INSTALL_FILTERS: { id: "all" | "installed" | "installable"; label: string }[] = [
  { id: "all", label: "全部技能" },
  { id: "installed", label: "已安装" },
  { id: "installable", label: "未安装" },
];

interface Props {
  pills: React.ReactNode;
  onToast?: (m: string) => void;
  /** Navigate home with the 用对话创建 draft filled in (20261130-buddy B1-6). */
  onGoHome?: () => void;
}


export function SkillsTab({ pills, onToast, onGoHome }: Props) {
  // ---- catalog (market) state ----
  const [root, setRoot] = useState<string>(() => {
    try { return localStorage.getItem(LS_ROOT) || ""; } catch { return ""; }
  });
  const [catalog, setCatalog] = useState<SkillCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [needPick, setNeedPick] = useState(false);

  const [view, setView] = useState<"center" | "installed">("center");
  const [cat, setCat] = useState<string | null>(null);
  /** 安装状态筛选 (对齐 Lumos market.filter.installed)：全部 / 已安装 / 未安装。 */
  const [installFilter, setInstallFilter] = useState<"all" | "installed" | "installable">("all");
  const [search, setSearch] = useState("");
  const [modalSkill, setModalSkill] = useState<SkillItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [featuredPage, setFeaturedPage] = useState(0);

  const [locals, setLocals] = useState<SkillInfo[]>([]);
  const [localsLoading, setLocalsLoading] = useState(false);
  /** 已安装技能搜索 (对齐 Lumos skills.searchLabel)：按名称/描述过滤。 */
  const [instSearch, setInstSearch] = useState("");
  /** Project folder: its `.claude/skills` and project-tier skills only show with a cwd (B1-10). */
  const homeCwd = useSessionsStore((st) => st.homeCwd);
  const [preferring, setPreferring] = useState("");

  const persist = (r: string) => { try { localStorage.setItem(LS_ROOT, r); } catch { /* ignore */ } };

  const searchRef = useRef<HTMLInputElement>(null);

  /** `r` empty: the built-in + 精选 catalog only — the first open never asks for a folder (B1-6). */
  const loadCatalog = useCallback(async (r: string) => {
    setLoading(true); setError(""); setNeedPick(false);
    try {
      const c = await skillsCatalogLoad(r || undefined);
      setCatalog(c);
      setRoot(c.root || r);
      if (c.root || r) persist(c.root || r);
    } catch (e) {
      if (r) setError(String(e).replace(/^Error:\s*/, ""));
      else setNeedPick(true);
      setCatalog(null);
    } finally {
      setLoading(false);
    }
  }, []);

  // Resolve the data root on first mount.
  useEffect(() => {
    let disposed = false;
    (async () => {
      if (root) { loadCatalog(root); return; }
      try {
        const d = await skillsCatalogDefaultRoot();
        if (disposed) return;
        loadCatalog(d || "");
      } catch {
        if (!disposed) loadCatalog("");
      }
    })();
    return () => { disposed = true; };
    // 依赖数组有意只列出触发条件（不随其余闭包值重跑）
  }, []);

  const reloadLocals = useCallback(async (silent = false) => {
    setLocalsLoading(true);
    try { setLocals(await skillsList(homeCwd || undefined)); }
    catch (e) {
      // installed badges just stay empty) — don't spam a toast. Only surface
      // the error when the user explicitly opened the "我安装的" view.
      if (!silent) onToast?.(`加载技能失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
    finally { setLocalsLoading(false); }
  }, [onToast, homeCwd]);
  useEffect(() => { reloadLocals(true); }, [reloadLocals]);
  // Entering the installed view: reload with feedback.
  useEffect(() => { if (view === "installed") reloadLocals(false); }, [view, reloadLocals]);

  const installedNames = useMemo(
    () => new Set(locals.map((s) => (s.displayName || s.name).toLowerCase())),
    [locals],
  );

  /** 「我安装的」搜索过滤 (对齐 Lumos skills.search*)。 */
  const shownLocals = useMemo(() => {
    const q = instSearch.trim().toLowerCase();
    if (!q) return locals;
    return locals.filter((s) =>
      (s.displayName || s.name).toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q));
  }, [locals, instSearch]);

  const featured = useMemo(
    () => (catalog?.skills ?? []).filter((s) => s.featured),
    [catalog],
  );
  /** 精选区：默认视图下在顶部展示一批精选技能，下方网格不再重复它们；筛选/搜索时不显示。 */
  const showFeatured = featured.length > 0;
  /** 精选区实际渲染的卡片（超出窗口的仍在下方网格里）；「换一批」按窗口轮换。 */
  const featuredShown = useMemo(() => {
    if (featured.length <= FEATURED_WINDOW) return featured;
    const start = (featuredPage * FEATURED_WINDOW) % featured.length;
    return Array.from({ length: FEATURED_WINDOW }, (_, i) => featured[(start + i) % featured.length]);
  }, [featured, featuredPage]);
  /** 默认视图（无分类/搜索/安装筛选）下，精选卡片已在上方展示，下方网格不再重复。 */
  const featuredIds = useMemo(() => new Set(featuredShown.map((s) => s.id)), [featuredShown]);

  const chips = useMemo(() => {
    const present = new Set((catalog?.skills ?? []).map((s) => s.cat));
    const out: { id: string | null; label: string }[] = [{ id: null, label: "全部" }];
    for (const c of catalog?.categories ?? []) {
      if (present.has(c.id)) out.push({ id: c.id, label: c.zh });
    }
    return out;
  }, [catalog]);

  const defaultView = !cat && !search.trim() && installFilter === "all";

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const isInstalled = (s: SkillItem) => installedNames.has(s.name.toLowerCase());
    const plain = !cat && !q && installFilter === "all";
    return (catalog?.skills ?? []).filter((s) => {
      if (plain && showFeatured && featuredIds.has(s.id)) return false;
      if (cat && s.cat !== cat) return false;
      if (installFilter === "installed" && !isInstalled(s)) return false;
      if (installFilter === "installable" && isInstalled(s)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.desc.toLowerCase().includes(q) ||
        (s.descEn ?? "").toLowerCase().includes(q)
      );
    });
  }, [catalog, cat, search, installFilter, installedNames, showFeatured, featuredIds]);

  const chooseDir = useCallback(async () => {
    try {
      const sel = await openDialog({
        directory: true, multiple: false, title: "选择技能数据目录",
        defaultPath: root || DEFAULT_PICK,
      });
      const pick = Array.isArray(sel) ? sel[0] : sel;
      if (!pick) return;
      await loadCatalog(pick);
      if (!error) onToast?.(`已切换技能数据目录：${pick}`);
    } catch { /* cancelled */ }
  }, [root, loadCatalog, onToast, error]);

  const importFolder = useCallback(async () => {
    try {
      const sel = await openDialog({ directory: true, multiple: false, title: "选择技能文件夹" });
      const pick = Array.isArray(sel) ? sel[0] : sel;
      if (!pick) return;
      await skillsAdd(pick);
      onToast?.(`已导入技能：${pick.split(/[\\/]/).pop()}`);
      await reloadLocals(true);
    } catch (e) {
      if (e) onToast?.(`导入失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [onToast, reloadLocals]);

  /** 导入 Claude Code 技能 (B1-10): registers `~/.claude/skills` and the project's in place. */
  const importClaude = useCallback(async () => {
    try {
      const result = await skillsImportClaude(homeCwd || undefined);
      const fresh = result.imported.filter((item) => !item.already).length;
      onToast?.(result.imported.length === 0 && result.skipped.length === 0
        ? t("skillImport.claudeNone")
        : t("skillImport.claudeDone", { n: fresh, skipped: result.skipped.length }));
      await reloadLocals(true);
    } catch (e) {
      onToast?.(t("skillImport.claudeFailed", { error: String(e).replace(/^Error:\s*/, "") }));
    }
  }, [homeCwd, onToast, reloadLocals]);

  /** 改用这一份 (B1-10): pin an overridden copy as the one the agent uses. */
  const preferCopy = useCallback(async (skill: SkillInfo) => {
    if (!skill.path || preferring) return;
    setPreferring(skill.path);
    try {
      setLocals(await skillsSetPreferred(skill.name, skill.path, homeCwd || undefined));
      onToast?.(t("skillTier.switched", { name: skill.displayName || skill.name }));
    } catch (e) {
      onToast?.(`切换失败：${String(e).replace(/^Error:\s*/, "")}`);
    } finally {
      setPreferring("");
    }
  }, [homeCwd, onToast, preferring]);

  const addMenu = (
    <DropdownMenu
      label="添加"
      icon={<AddCircleIcon size="sm" />}
      items={[
        { key: "find", label: "查找", hint: "在内置和精选技能里搜索", onSelect: () => { setView("center"); setTimeout(() => searchRef.current?.focus(), 0); } },
        { key: "zip", label: "上传 zip", hint: "导入打包好的技能", onSelect: () => setImportOpen(true) },
        { key: "chat", label: "用对话创建", hint: "描述用途，由助手帮你做出技能", onSelect: () => startCreateByChat(CREATE_SKILL_PROMPT, onGoHome) },
        { key: "folder", label: "从文件夹导入", hint: "选择本机上已有的技能文件夹", onSelect: () => void importFolder() },
        { key: "claude", label: t("skillImport.claude"), hint: "~/.claude/skills", onSelect: () => void importClaude() },
      ]}
    />
  );

  const handleAdd = (skill: SkillItem) => setModalSkill(skill);

  const handleToggle = useCallback(async (s: SkillInfo, enabled: boolean) => {
    try { await skillsToggle(s.name, enabled); reloadLocals(); }
    catch (e) { onToast?.(`切换失败：${String(e).replace(/^Error:\s*/, "")}`); }
  }, [onToast, reloadLocals]);

  const handleRemove = useCallback(async (s: SkillInfo) => {
    if (!s.path) { onToast?.("内置技能无法移除"); return; }
    const ok = await appConfirm({
      title: "移除技能",
      message: `确定移除技能「${s.displayName || s.name}」？`,
      confirmLabel: "移除",
      danger: true,
    });
    if (!ok) return;
    try { await skillsRemove(s.path); onToast?.("已移除"); reloadLocals(); }
    catch (e) { onToast?.(`移除失败：${String(e).replace(/^Error:\s*/, "")}`); }
  }, [onToast, reloadLocals]);

  // B1c: one switch per skill stays, plus batch enable/disable for marketplace installs.
  const batchToggle = useCallback(async (enabled: boolean) => {
    const targets = locals.filter((s) => s.market && s.enabled !== enabled);
    if (!targets.length) { onToast?.(enabled ? "已全部启用" : "已全部停用"); return; }
    for (const s of targets) {
      try { await skillsToggle(s.name, enabled); } catch { /* one failure must not stop the rest */ }
    }
    onToast?.(`${enabled ? "启用" : "停用"} ${targets.length} 个技能`);
    await reloadLocals();
  }, [locals, onToast, reloadLocals]);

  const handleExport = useCallback(async (s: SkillInfo) => {
    if (!s.path) return;
    try {
      const target = await saveFileDialog({
        title: "导出技能",
        defaultPath: `${s.name.replace(/[^A-Za-z0-9._-]+/g, "-")}.zip`,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      });
      if (!target) return;
      const result = await skillsExportZip(s.path, target);
      onToast?.(`已导出 ${result.files.length} 个文件（${Math.max(1, Math.round(result.bytes / 1024))} KB）`);
    } catch (e) {
      onToast?.(`导出失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [onToast]);

  // ---- no data dir yet ----
  if (needPick && !catalog && view === "center") {
    return (
      <div className="um-page">
        <header className="um-topbar"><div className="um-topbar-left">{pills}</div></header>
        <div className="um-scroll">
          <div className="ec-empty">
            <FolderOpenIcon size="xl" className="ec-empty-icon" />
            <p>还没有技能</p>
            <p className="ec-empty-hint">可以从本机文件夹导入已有的技能</p>
            <button type="button" className="um-btn um-btn--primary" onClick={() => void importFolder()}>
              <FolderOpenIcon size="sm" /><span>从文件夹导入</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---- 我安装的 sub-page ----
  if (view === "installed") {
    return (
      <div className="um-page">
        <header className="um-topbar">
          <div className="um-topbar-left">
            <button type="button" className="um-back" onClick={() => setView("center")}>
              <ChevronLeftIcon size="sm" /><span>技能市场</span>
            </button>
          </div>
          <div className="um-topbar-right">
            <div className="um-search">
              <SearchIcon size="sm" className="um-search-icon" />
              <input className="um-search-input" value={instSearch} placeholder="搜索已安装技能"
                onChange={(e) => setInstSearch(e.target.value)} />
            </div>
            <button type="button" className="um-btn um-btn--grey" onClick={() => { void batchToggle(true); }}>
              <span>全部启用</span>
            </button>
            <button type="button" className="um-btn um-btn--grey" onClick={() => { void batchToggle(false); }}>
              <span>全部停用</span>
            </button>
            {addMenu}
          </div>
        </header>
        <div className="um-scroll">
          {localsLoading ? (
            <div className="ec-loading">加载中…</div>
          ) : locals.length === 0 ? (
            <div className="ec-empty">
              <PuzzlePieceIcon size="xl" className="ec-empty-icon" />
              <p>还没有安装任何技能</p>
              <p className="ec-empty-hint">点击右上角「添加」，或从内置和精选技能里挑选</p>
            </div>
          ) : shownLocals.length === 0 ? (
            <div className="ec-empty">
              <SearchIcon size="xl" className="ec-empty-icon" />
              <p>没有匹配「{instSearch}」的技能</p>
            </div>
          ) : (
            <div className="sk-inst-list">
              {shownLocals.map((s) => (
                <div key={s.name + (s.path ?? "")} className="sk-inst-row">
                  <div className="sk-card-head" style={{ flex: 1 }}>
                    <PuzzlePieceIcon size="md" className="sk-inst-icon" />
                    <div className="sk-inst-info">
                      <div className="sk-card-name">
                        {s.displayName || s.name}
                        {s.version && <span className="sk-inst-ver">v{s.version}</span>}
                        <SkillLayer skill={s} busy={preferring === s.path} onPrefer={(copy) => { void preferCopy(copy); }} />
                      </div>
                      <p className="sk-card-desc">{s.description || "（无描述）"}</p>
                    </div>
                  </div>
                  <label className="sk-toggle" title={s.enabled ? "已启用" : "已禁用"}>
                    <input type="checkbox" checked={s.enabled}
                      onChange={() => handleToggle(s, !s.enabled)} />
                    <span className="sk-toggle-track"><span className="sk-toggle-thumb" /></span>
                  </label>
                  {s.path && (
                    <button type="button" className="sk-inst-del" title="导出 ZIP"
                      onClick={() => { void handleExport(s); }}><DownloadIcon size="sm" /></button>
                  )}
                  {s.path && s.tier !== "builtin" && (
                    <button type="button" className="sk-inst-del" title="移除"
                      onClick={() => handleRemove(s)}><DeleteIcon size="sm" /></button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {importOpen && (
          <ImportSkillModal onClose={() => setImportOpen(false)} onToast={onToast}
            onInstalled={reloadLocals} />
        )}
      </div>
    );
  }

  // ---- catalog (market) ----
  return (
    <div className="um-page">
      <header className="um-topbar">
        <div className="um-topbar-left">{pills}</div>
        <div className="um-topbar-right">
          <div className="um-search">
            <SearchIcon size="sm" className="um-search-icon" />
            <input ref={searchRef} className="um-search-input" value={search} placeholder="搜索技能"
              onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button type="button"
            className="um-btn um-btn--grey" onClick={() => setView("installed")}>
            <InstalledSkillIcon size="sm" /><span>我安装的</span>
          </button>
          {addMenu}
        </div>
      </header>

      <div className="um-scroll">
        <div className="ec-source-bar">
          <span className="ec-source-label" title={root}>来源：{root || "内置技能"}</span>
          <button type="button" className="ec-source-btn" onClick={chooseDir} title="切换来源目录">
            <FolderOpenIcon size="sm" /><span>选择目录</span>
          </button>
          <button type="button" className="ec-source-btn" onClick={() => root && loadCatalog(root)}
            disabled={loading} title="重新加载">
            <RefreshCwIcon size="sm" />
          </button>
        </div>

        {loading && !catalog && <div className="ec-loading">扫描技能目录…</div>}
        {error && (
          <div className="ec-error">
            加载失败：{error}
            <button type="button" className="ec-source-btn" onClick={chooseDir}>选择目录</button>
          </div>
        )}

        {catalog && (
          <>
            {showFeatured && defaultView && (
              <section className="sk-featured">
                <div className="sk-featured-head">
                  <h3 className="ec-section-title">精选技能</h3>
                  <span className="ec-section-sub">为你推荐</span>
                  {featured.length > FEATURED_WINDOW && (
                    <button
                      type="button"
                      className="ec-section-sub"
                      style={{ border: 0, background: "none", padding: 0, cursor: "pointer" }}
                      onClick={() => setFeaturedPage((page) => page + 1)}
                    >
                      换一批
                    </button>
                  )}
                </div>
                <div className="sk-featured-grid">
                  {featuredShown.map((s) => (
                    <SkillCatalogCard key={s.id} skill={s}
                      installed={installedNames.has(s.name.toLowerCase())}
                      onAdd={handleAdd} onOpen={setModalSkill} />
                  ))}
                </div>
              </section>
            )}

            <div className="ec-chips">
              {chips.map((c) => (
                <Chip key={c.id ?? "all"} label={c.label}
                  active={cat === c.id} onClick={() => setCat(c.id)} />
              ))}
            </div>

            <div className="sk-filter-row">
              <div className="ec-chips" style={{ margin: 0 }}>
                {INSTALL_FILTERS.map((f) => (
                  <Chip key={f.id} label={f.label}
                    active={installFilter === f.id} onClick={() => setInstallFilter(f.id)} />
                ))}
              </div>
              <span className="sk-result-count">{visible.length} 个技能</span>
            </div>

            {visible.length === 0 ? (
              defaultView && showFeatured ? null : (
                <div className="ec-empty">
                  <SparklesIcon size="xl" className="ec-empty-icon" />
                  <p>{search ? `没有找到与「${search}」匹配的技能` : installFilter !== "all" ? (installFilter === "installed" ? "暂无已安装的技能" : "所有技能都已安装") : "该分类暂无技能"}</p>
                </div>
              )
            ) : (
              <div className="sk-grid">
                {visible.map((s) => (
                  <SkillCatalogCard key={s.id} skill={s}
                    installed={installedNames.has(s.name.toLowerCase())}
                    onAdd={handleAdd} onOpen={setModalSkill} />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {modalSkill && (
        <SkillDetailModal
          skill={modalSkill}
          installed={locals}
          onClose={() => setModalSkill(null)}
          onInstalled={reloadLocals}
          onToast={onToast}
        />
      )}

      {importOpen && (
        <ImportSkillModal onClose={() => setImportOpen(false)} onToast={onToast}
          onInstalled={reloadLocals} />
      )}
    </div>
  );
}
