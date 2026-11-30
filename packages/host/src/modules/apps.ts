import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { readUpupPlugins, writeUpupPlugins } from "@openbuddy/services/apps/upup-settings";
import { appEnabled, collectApps, type InstalledPackage } from "@openbuddy/services/apps/catalog";
import { AppUsageStore, idleApps, usageKey } from "@openbuddy/services/apps/usage";
import { DEFAULT_APP_SOURCE } from "@openbuddy/services/apps/standard";
import { buildAppPrompt } from "@openbuddy/services/apps/prompt";
import {
  afterRollback,
  installKey,
  isGitSource,
  recordInstall,
  recordUpdate,
  rollbackSource,
  type AppInstallHistory,
  type AppInstallRecord,
} from "@openbuddy/services/apps/install-state";
import { describeAppInstallError } from "@openbuddy/protocol/apps";
import { PLATFORM_DENIED_PATTERNS } from "@openbuddy/engine/permissions/permissions";
import { readAppEntry, type AppEntry } from "@openbuddy/services/apps/manifest";
import { validateAppEntry } from "@openbuddy/services/apps/standard";
import {
  appDirName,
  extractAppPackage,
  isAppPackageFile,
  packageDirName,
  readAppPackageMarker,
  restoreAppPackageLinks,
} from "@openbuddy/services/apps/app-package";
import { text } from "@openbuddy/services/settings/settings";
import type { Handler, HostContext, HostModule } from "../module.js";

/**
 * 应用平台 (20261126-upup)。
 *
 * 目前只落地 UP-1.2/UP-1.3：UpUp 插件的开关文件（`<agentDir>/settings.json#upupPlugins`）。
 * 应用卡/场景/推荐等后续任务（UP-2/4/6）会在这里扩展，不另起模块。
 */
export function appsModule(ctx: HostContext): HostModule {
  const agentDir = ctx.settings.dir;
  /** 全部应用：内置永远第一，其后是 pi.app 的 Pi 包，没有 manifest 的记为扩展包。 */
  const installed = (cwd?: string) => ctx.engine.extensionPackages(cwd) as InstalledPackage[];
  const collect = (cwd?: string): AppEntry[] => collectApps(installed(cwd));
  // U5 / UP-6.4：使用统计文件（引擎写，宿主读）；第一次用到才创建（modules.test.ts 要求工厂不碰上下文）。
  let usage: AppUsageStore | undefined;
  const usageStore = () => (usage ??= new AppUsageStore(agentDir));
  const run = promisify(execFile);
  /** 应用包安装根目录 (20261130-upup-dynamic)：`<userData>/apps/<id>/<version>-<commit8>`。 */
  const appsRoot = () => join(ctx.options.userDataDir, "apps");
  const underAppsRoot = (dir: string | undefined) => {
    if (!dir) return false;
    const rel = relative(resolve(appsRoot()), resolve(dir));
    return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
  };
  /** 应用包装的是现成目录，Pi 的 update 对本地路径什么也不做；升级 = 装新版本的 .obapp。 */
  const refusePacked = (source: string) => {
    const dir = packageFor(source)?.installedPath ?? source;
    if (readAppPackageMarker(dir)) throw new Error("app_package: 应用包不能在线更新，请从文件安装新版本的 .obapp");
  };
  /** 读 Git HEAD；非 Git 目录或缺少 git 时返回 undefined（不阻塞安装/更新）。 */
  const gitCommit = async (dir: string): Promise<string | undefined> => {
    try {
      const { stdout } = await run("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: 5_000 });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  };
  /** 按安装源找当前包；普通源与固定 `#ref` 视为同一个。 */
  const packageFor = (source: string, cwd?: string) =>
    (ctx.engine.extensionPackages(cwd) as Array<{ source: string; installedPath?: string }>).find(
      (pkg) => installKey(pkg.source) === installKey(source),
    );
  /** 安装/更新后快照 {source, version, commit}，作为下一次升级的回滚目标。 */
  const snapshot = async (source: string, cwd?: string): Promise<AppInstallRecord | undefined> => {
    const pkg = packageFor(source, cwd);
    if (!pkg?.installedPath) return undefined;
    let version: string | undefined;
    try {
      const raw = await readFile(join(pkg.installedPath, "package.json"), "utf8");
      version = (JSON.parse(raw) as { version?: string }).version;
    } catch {
      /* 本地包可能没有 package.json */
    }
    const commit = isGitSource(pkg.source) ? await gitCommit(pkg.installedPath) : readAppPackageMarker(pkg.installedPath)?.commit;
    return { source: pkg.source, version, commit, at: new Date().toISOString() };
  };
  const historyOf = (source: string) => ctx.settings.config.read().appInstalls?.[installKey(source)];
  /** `replaces`：应用包换了目录（新版本 / 回滚）时，把旧目录那条记录一并去掉。 */
  const saveHistory = (source: string, history: AppInstallHistory, replaces?: string) =>
    ctx.update((config) => {
      const next = { ...(config.appInstalls ?? {}) };
      if (replaces && installKey(replaces) !== installKey(source)) delete next[installKey(replaces)];
      next[installKey(source)] = history;
      config.appInstalls = next;
    });
  const commands: Record<string, Handler> = {
    // 应用列表 (UP-2.2)：内置通用应用永远排第一；其后是 pi.app 的 Pi 包，没有 manifest 的记为扩展包。
    // 20261127-upup2 §8.5：每项再带上真实使用日 / 安装时间 / 是否启用，应用面板的「最近使用」按
    // 使用日排序、「推荐」排除停用项（WorkBuddy 的两组都来自真实数据，不是前端自己猜）。
    apps_list: (p) => {
      const packages = installed(typeof p.cwd === "string" && p.cwd ? p.cwd : undefined);
      const lastUsed = usageStore().read().lastUsed;
      const installs = ctx.settings.config.read().appInstalls ?? {};
      return collectApps(packages).map((app) => {
        if (!app.packageSource) return app;
        return {
          ...app,
          enabled: appEnabled(app, packages),
          ...(lastUsed[usageKey(app)] ? { lastUsedAt: lastUsed[usageKey(app)] } : {}),
          ...(installs[installKey(app.packageSource)]?.current.at ? { installedAt: installs[installKey(app.packageSource)]!.current.at } : {}),
        };
      });
    },
    // 当前应用 (20261127-upup U4)：持久化到设置，会话打开时注入它的身份/边界。
    apps_set_current: (p) => {
      const id = text(p.appId, "appId");
      const entry = collect(typeof p.cwd === "string" && p.cwd ? p.cwd : undefined).find((app) => app.id === id);
      if (!entry) throw new Error("app_not_found");
      const prompt = buildAppPrompt(entry);
      ctx.update((config) => { config.currentAppId = entry.id; });
      return { appId: entry.id, prompt };
    },
    // 应用级开关 (UP-2.3)：整体启停一个 Pi 包的全部资源（扩展/技能/指令）。
    apps_set_enabled: async (p) => {
      const source = text(p.packageSource, "packageSource");
      const enabled = p.enabled === true;
      await ctx.engine.setExtensionPackageResources(source, {
        extensions: enabled,
        skills: enabled,
        prompts: enabled,
        themes: false,
      });
      return { packageSource: source, enabled };
    },
    // 升级 / 卸载 (UP-1.5 / UP-1.6)：卸载时一并清掉 UpUp 子包开关，避免残留配置指回已删的包。
    // U6：升级前保留当前 {source,version,commit}，升级后记录新状态，回滚才有目标。
    apps_update: async (p) => {
      const source = text(p.packageSource, "packageSource");
      refusePacked(source);
      // U6：升级前先拍一次快照，第一次更新后就能回滚（previous = 升级前状态）。
      const before = await snapshot(source);
      const packages = await ctx.engine.updateExtensionPackages(source);
      const after = (await snapshot(source)) ?? before;
      const next = recordUpdate(before, after, historyOf(source));
      if (next) saveHistory(source, next);
      return {
        packageSource: source,
        packages,
        install: next?.current ?? null,
        canRollback: !!rollbackSource(next),
      };
    },
    apps_uninstall: async (p) => {
      const source = text(p.packageSource, "packageSource");
      const installedPath = packageFor(source)?.installedPath;
      const key = usageKey({ packageSource: source, installedPath });
      const packages = await ctx.engine.removeExtensionPackage(source);
      // 应用包目录归 OpenBuddy 管：卸载时连同保留的上一版本一起删掉（`<userData>/apps/<id>`）。
      if (underAppsRoot(installedPath) && readAppPackageMarker(installedPath!)) {
        const appDir = join(appsRoot(), relative(appsRoot(), installedPath!).split(sep)[0]!);
        await rm(appDir, { recursive: true, force: true });
      }
      const cleared = writeUpupPlugins(agentDir, { disabled: [], enabled: [] });
      ctx.update((config) => {
        const next = { ...(config.appInstalls ?? {}) };
        delete next[installKey(source)];
        config.appInstalls = next;
      });
      usageStore().forget(key);
      return { packageSource: source, packages, upup: cleared };
    },
    // 安装来源与回滚 (U6)：UI 据此显示「回滚到上一版本」。
    apps_install_state: () => ctx.settings.config.read().appInstalls ?? {},
    apps_rollback: async (p) => {
      const source = text(p.packageSource, "packageSource");
      const history = historyOf(source);
      const target = rollbackSource(history);
      if (!history || !target) throw new Error("rollback_unavailable: 没有可用的上一版本记录");
      const current = packageFor(source);
      try {
        // 先移除当前配置（可能是固定了 ref 的源），再按记录的 commit 重装。
        if (current) await ctx.engine.removeExtensionPackage(current.source);
        const packages = await ctx.engine.installExtensionPackage(target);
        await ctx.engine
          .setExtensionPackageResources(target, { extensions: true, skills: true, prompts: true, themes: false })
          .catch(() => undefined);
        const restored = (await snapshot(target)) ?? { ...history.previous!, source: target, at: new Date().toISOString() };
        saveHistory(target, afterRollback(restored), source);
        return { packageSource: source, rolledBackTo: target, packages };
      } catch (error) {
        // 回滚失败时尽力恢复原来的源，避免应用从列表里消失。
        if (current) await ctx.engine.installExtensionPackage(current.source).catch(() => undefined);
        throw new Error(describeAppInstallError(error));
      }
    },
    // 应用图标 (UP-2.4)：读包内的 icon，返回 data URI；只允许包目录内的图片，≤512KB。
    apps_icon: async (p) => {
      const pkgRoot = text(p.packageSource, "packageSource");
      const icon = text(p.icon, "icon");
      const target = resolve(pkgRoot, icon);
      const rel = relative(resolve(pkgRoot), target);
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("invalid_payload: icon");
      const ext = icon.split(".").pop()?.toLowerCase() ?? "";
      const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/png";
      const bytes = await readFile(target).catch(() => null);
      if (!bytes || bytes.length > 512 * 1024) return { dataUri: null };
      return { dataUri: `data:${mime};base64,${bytes.toString("base64")}` };
    },
    // 工具策略 (UP-3.2)：红线永远在前，配置只能加不能减。
    apps_tool_policy_get: () => {
      const config = ctx.settings.config.read();
      return {
        platformDenied: PLATFORM_DENIED_PATTERNS.map((pattern) => pattern.source),
        denied: config.deniedTools ?? [],
        readonly: config.readonlyTools ?? [],
      };
    },
    apps_tool_policy_set: (p) => {
      const list = (key: string): string[] =>
        Array.isArray(p[key]) ? (p[key] as unknown[]).filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim()) : [];
      const config = ctx.settings.config.read();
      ctx.settings.config.write({ ...config, deniedTools: list("denied"), readonlyTools: list("readonly") });
      return { platformDenied: PLATFORM_DENIED_PATTERNS.map((pattern) => pattern.source), denied: list("denied"), readonly: list("readonly") };
    },
    /**
     * 启动对账 (20261130-upup-dynamic)：UpUp 不再随安装包分发。旧版登记过的内置目录
     * （`bundledAppPaths`，如 `<Resources>/upup`）随旧版一起没了，这里去掉它们的登记，
     * 免得扩展加载报错；之后用户从应用页「从文件安装」.obapp。幂等。
     */
    apps_reconcile: async () => {
      const removed: string[] = [];
      for (const old of ctx.settings.config.read().bundledAppPaths ?? []) {
        if ((ctx.engine.extensionPackages() as Array<{ source: string }>).some((pkg) => pkg.source === old)) {
          await ctx.engine.removeExtensionPackage(old).catch(() => undefined);
          removed.push(old);
        }
      }
      if (ctx.settings.config.read().bundledAppPaths) ctx.update((config) => { delete config.bundledAppPaths; });
      return { removed };
    },
    /**
     * 从文件安装应用包 (.obapp，20261130-upup-dynamic)：解压 → 校验 → 搬到
     * `<userData>/apps/<id>/<version>-<commit8>` → 重建链接 → 登记为本地 Pi 包。
     * 用户机器上不跑 git / npm。同 id 的旧副本（旧版本包、Git 安装）移除，上一版本目录保留为回滚目标。
     */
    apps_install_package: async (p) => {
      const file = resolve(text(p.path, "path"));
      if (!isAppPackageFile(file)) throw new Error("invalid_app_package: 请选择 .obapp 应用包");
      await mkdir(appsRoot(), { recursive: true });
      const staging = await mkdtemp(join(appsRoot(), ".staging-"));
      try {
        const marker = await extractAppPackage(file, staging);
        const entry = readAppEntry(staging);
        if (!entry) throw new Error("invalid_app_package: 包里缺少 package.json");
        const issues = validateAppEntry(entry);
        if (issues.length) throw new Error(`invalid_app_package: ${issues.map((issue) => issue.message).join("；")}`);
        if (entry.id !== marker.id) throw new Error(`invalid_app_package: 包标记 id（${marker.id}）与 package.json#name（${entry.id}）不一致`);
        const appDir = join(appsRoot(), appDirName(marker.id));
        const target = join(appDir, packageDirName(marker, String(Date.now())));
        const list = () => ctx.engine.extensionPackages() as Array<{ source: string; installedPath?: string }>;
        const same = list().find((pkg) => pkg.installedPath && resolve(pkg.installedPath) === target);
        if (same) {
          return { installed: true, app: entry.id, version: marker.version ?? null, path: target, unchanged: true, extensionsEnabled: ctx.settings.config.read().extensionsEnabled === true };
        }
        // 同 id 的其它副本：记下当前这份作回滚目标，然后移除，免得同名工具注册两遍。
        const others = list().filter((pkg) => pkg.installedPath && readAppEntry(pkg.installedPath)?.id === entry.id);
        const before = others[0] ? await snapshot(others[0].source) : undefined;
        await mkdir(appDir, { recursive: true });
        await rm(target, { recursive: true, force: true });
        await rename(staging, target);
        await restoreAppPackageLinks(target, marker.links);
        for (const pkg of others) await ctx.engine.removeExtensionPackage(pkg.source);
        try {
          await ctx.engine.installExtensionPackage(target);
        } catch (error) {
          for (const pkg of others) await ctx.engine.installExtensionPackage(pkg.source).catch(() => undefined);
          await rm(target, { recursive: true, force: true }).catch(() => undefined);
          throw error;
        }
        await ctx.engine.setExtensionPackageResources(target, { extensions: true, skills: true, prompts: true, themes: false });
        ctx.update((config) => { config.extensionsEnabled = true; });
        const after = await snapshot(target);
        if (after) {
          const history = before && before.source !== after.source ? { current: after, previous: before } : recordInstall(undefined, after);
          saveHistory(target, history, others[0]?.source);
        }
        // 只保留当前与上一版本两个目录。
        const keep = new Set([target, ...(before && underAppsRoot(before.source) ? [resolve(before.source)] : [])]);
        for (const name of await readdir(appDir)) {
          const dir = join(appDir, name);
          if (!keep.has(dir)) await rm(dir, { recursive: true, force: true });
        }
        return {
          installed: true,
          app: entry.id,
          version: marker.version ?? null,
          path: target,
          replaced: others.map((pkg) => pkg.source),
          extensionsEnabled: true,
          hint: "扩展已启用；为当前空间授权信任后，新建会话即可使用。",
        };
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    apps_ensure_default: async (p) => {
      const source = typeof p.source === "string" && p.source.trim() ? p.source.trim() : DEFAULT_APP_SOURCE;
      const installed = (ctx.engine.extensionPackages() as Array<{ source: string; installedPath?: string }>)
        .some((pkg) => pkg.source === source || /\/upup$/i.test(pkg.installedPath ?? "") || /upup/i.test(pkg.source));
      if (installed) {
        return { installed: true, source, packages: [], extensionsEnabled: ctx.settings.config.read().extensionsEnabled === true };
      }
      try {
        const packages = await ctx.engine.installExtensionPackage(source);
        await ctx.engine.setExtensionPackageResources(source, { extensions: true, skills: true, prompts: true, themes: false });
        ctx.update((config) => { config.extensionsEnabled = true; });
        // U6：记录这次安装的版本/commit（首次安装没有 previous）。
        const state = await snapshot(source);
        if (state) saveHistory(source, recordInstall(historyOf(source), state));
        return { installed: true, source, packages, extensionsEnabled: true, hint: "扩展已启用；为当前空间授权信任后，新建会话即可使用。" };
      } catch (error) {
        return { installed: false, source, packages: [], extensionsEnabled: ctx.settings.config.read().extensionsEnabled === true, error: describeAppInstallError(error) };
      }
    },
    // 推荐卡「不用了」(U5 / UP-6.2)：记下应用 id，`ob_app_recommend` 之后不再推它。
    apps_recommend_dismiss: (p) => {
      const id = text(p.appId, "appId");
      ctx.update((config) => {
        config.dismissedAppRecommendations = [...new Set([...(config.dismissedAppRecommendations ?? []), id])];
      });
      return { dismissed: ctx.settings.config.read().dismissedAppRecommendations ?? [] };
    },
    // 上下文治理 (U5 / UP-6.4)：≥14 天没用过的已启用应用，UI 给「停用 / 保留」。
    apps_hygiene: (p) => {
      const packages = installed(typeof p.cwd === "string" && p.cwd ? p.cwd : undefined);
      const installs = ctx.settings.config.read().appInstalls ?? {};
      return {
        idle: idleApps(collectApps(packages), usageStore().read(), new Date(), {
          installedAt: (source) => installs[installKey(source)]?.current.at,
          enabled: (app) => appEnabled(app, packages),
        }),
      };
    },
    apps_hygiene_keep: (p) => {
      const source = text(p.packageSource, "packageSource");
      usageStore().keep(usageKey({ packageSource: source, installedPath: packageFor(source)?.installedPath }));
      return { kept: true };
    },
    upup_plugins_get: () => readUpupPlugins(agentDir),
    upup_plugins_set: (p) => {
      const read = (key: string): string[] | undefined =>
        Array.isArray(p[key]) ? (p[key] as unknown[]).filter((v): v is string => typeof v === "string") : undefined;
      return writeUpupPlugins(agentDir, { disabled: read("disabled"), enabled: read("enabled") });
    },
  };
  return { id: "apps", commands };
}
