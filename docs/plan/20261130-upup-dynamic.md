# UpUp 改为运行时动态安装（不再随安装包内置）

> 日期：2026-11-30　状态：**第一阶段已实施（从文件安装 .obapp），托管下载/签名待做**，见 §10　前序：`20261127-upup.md` §1.2（Git 动态安装）、§1.13/§1.14（实测失败）、§1.15（内置）

## 0. 背景与结论

**触发问题**：GitHub Release 的 Windows 打包失败 `⨯ 内置 UpUp 缺失：D:\a\OpenBuddy\OpenBuddy\vendor\upup（先运行 pnpm bundle:upup）`。
原因：`apps/desktop/build-hooks/after-pack.cjs:9-11` 要求 `vendor/upup` 存在，而 `.github/workflows/package.yml` 只跑 `build:electron` + `electron-builder`，CI 上也拿不到 gitcode 私有仓库 `lumosaigroup/upup`。

**决定**：安装包不再带 UpUp，改为运行时下载安装。

**不能回到 §1.2 的老路**（Git 源 + Pi 包管理器）：
| 老路的问题 | 实测出处 |
|---|---|
| gitcode 仓库要登录才能克隆，新电脑必然失败 | §1.14 |
| Pi 装 Git 包要 spawn `npm install`，没装 Node.js 的用户报 `spawn npm ENOENT` | §1.13、`apps/desktop/src/main/shell-path.ts` |
| 每台机器都要现装 282 个依赖，耗时 18–78 s，受 npm 源网络影响 | §1.2、§1.13 |

**结论**：动态安装的是**预构建应用包**，不是源码仓库。
发版侧沿用 `scripts/bundle-upup.mjs` 的产物（`git archive` + `npm install --omit=dev` + `.openbuddy-bundle.json`），打成一个压缩包发布到公开可下载的位置；OpenBuddy 运行时只做「下载 → 校验 → 解压 → 登记本地 Pi 包」，用户机器上**不跑 git / npm、不需要凭据**，和 §1.15 内置版的加载路径完全一样。

## 1. 方案对比

| 方案 | 用户机需要 | 发布成本 | 评价 |
|---|---|---|---|
| A. Git 源 + npm（§1.2） | git、npm、gitcode 凭据 | 无 | 已实测不可行 |
| B. 发布到 npm registry | npm（Pi 装 npm 包同样 spawn npm） | 约 50 个 `@upup/*` 工作区包都要发布 | 仍依赖 npm，排除 |
| C. 单文件 bundle | 无 | 改 UpUp 挂载机制 | `mountUpUpOwnedPackages` 逐包读 `package.json#pi.*` 并用 jiti 按路径加载，约 20 处 `import.meta.url`/`__dirname` 找资源；不改 UpUp 跑不起来，排除 |
| **D. 预构建应用包下载（推荐）** | 只要能 HTTPS 下载 | 发版时多传一个压缩包 + 清单 | 与内置版同一份产物、同一条加载路径，风险最低 |

## 2. 产物与发布（方案 D）

### 2.1 产物形态（已实测）
- `vendor/upup`：252 MB，其中 node_modules 213 MB；`.openbuddy-bundle.json` 记录 version / commit。
- 原生模块只有 `@earendil-works/pi-tui` 的 prebuilds，**6 个平台都已在包内**（darwin/linux/win32 × x64/arm64）；duckdb 用的是 wasm。→ **一个跨平台包即可**，不用按平台分别构建。
- 包内 59 个符号链接：`node_modules/.bin/*` 和 npm 工作区链接 `node_modules/@upup/* → ../../packages/*`。Windows 解压 tar 里的符号链接需要开发者模式，必须单独处理（见 2.2）。

### 2.2 打包脚本 `scripts/pack-upup.mjs`（新增，发版机运行）
1. 复用 `bundle-upup.mjs` 生成 `vendor/upup`（`UPUP_REF` 指定版本）。
2. 删除 `node_modules/.bin`（运行时不需要）。
3. 把剩余符号链接写进 `.openbuddy-links.json`（相对路径对），从归档里去掉链接本身。
4. 打成 `upup-<version>-<commit8>.tar.gz`，计算 sha256 / 大小。
5. 生成清单 `upup-manifest.json`：
   ```json
   { "id": "upup", "version": "2026.10.11", "commit": "1e465231…",
     "url": "https://…/upup-2026.10.11-1e465231.tar.gz",
     "sha256": "…", "size": 0, "unpackedSize": 0,
     "minOpenBuddy": "x.y.z", "signature": "<ed25519，可选，见 §6>" }
   ```
6. 上传压缩包与清单（托管位置待定，见 §7 决策 1）。

UpUp 的发布从此**独立于 OpenBuddy 发版**：OpenBuddy CI（`package.yml`）完全不碰 UpUp，Windows/mac 打包恢复正常。

## 3. 运行时安装流程

### 3.1 宿主命令（`packages/host/src/modules/apps.ts`）
| 命令 | 作用 |
|---|---|
| `apps_catalog_fetch`（新） | 用 `fetchImpl`（主进程注入的 `net.fetch`，走系统代理）读清单，返回远端版本与是否可装/可更新 |
| `apps_install_managed`（新，取代 `apps_ensure_bundled` 与 `apps_ensure_default` 的 Git 分支） | 下载 → 校验 sha256（与签名）→ 解压到 `<userData>/apps/upup/<version>-<commit8>.partial` → 按 `.openbuddy-links.json` 重建链接（win32 用 `junction`，其他平台相对 symlink）→ 写 `.openbuddy-managed.json` → 原子 rename 去掉 `.partial` → `engine.installExtensionPackage(dir)` 登记为本地 Pi 包 → 打开资源开关与 `extensionsEnabled` → `recordInstall` 记版本 |
| `apps_update`（改） | 托管包：新版本装到新目录，切换登记，旧目录保留为回滚目标；只保留当前 + 上一版本两个目录 |
| `apps_rollback`（改） | 托管包：切回 `previous` 目录登记，不重新下载 |
| `apps_uninstall`（改） | 托管包：移除登记并删除 `<userData>/apps/upup/*`（删除前确认，UI 已有二次确认） |
| `apps_install_cancel`（新） | 中断下载，清理 `.partial` |

下载进度通过事件 `agent://app-install-progress`（`{appId, phase: download|verify|extract|register, received, total}`）推给界面。

### 3.2 实现要点
- **断点与重试**：下载写 `.part` 文件，失败可重试；超时、HTTP 非 2xx、sha256 不符都给出可读错误（并入 `describeAppInstallError`）。
- **解压安全**：拒绝绝对路径和 `..` 条目、拒绝归档内的链接/设备文件；限制解压总大小（按清单 `unpackedSize` 上浮 10%）。
- **解压库**：仓库目前没有 tar/zip 依赖，计划在 `packages/services` 加 `tar`（node-tar），见 §7 决策 4。
- **磁盘空间**：下载前检查 `<userData>` 剩余空间 ≥ 压缩包 + 解压大小的 1.5 倍，复用 `diskSpaceCheck`。
- **清单标记**：`.openbuddy-managed.json` 与 `.openbuddy-bundle.json` 区分。`AppEntry` 增加 `managed?: {version, commit, source}`；托管包允许更新、回滚、卸载，`refuseBundled` 不再拦它。

### 3.3 触发时机
- 首次启动：主进程在开窗口后**后台**调用 `apps_catalog_fetch`；是否自动下载见 §7 决策 2。
- 应用页：「安装 UpUp」卡片恢复显示（未安装时），显示大小、版本、进度条、取消；失败显示原因与「重试」。
- 离线兜底：应用页提供「从本地文件安装」（选择同一个 `.tar.gz`，同样校验清单内 sha256 或签名），用于内网/无外网环境。扩展中心手动装 Git 源保持不变。

## 4. 老用户迁移

已装内置版的用户升级后，`bundledAppPaths` 里的 `<Resources>/upup` 不存在了：
1. 启动时清理过期登记（沿用 `apps_ensure_bundled` 第 1 步的逻辑，改名为 `apps_reconcile`）。
2. 若清掉的是 UpUp，自动触发一次托管安装（不询问，因为用户原本就有 UpUp），安装完成前应用页显示「正在恢复 UpUp」。
3. 保留用户状态：停用状态（包过滤）迁移到新目录；使用统计 `usageKey` 从旧路径改到新路径；`currentAppId` 不变。

## 5. 要删除 / 修改的内置链路

| 位置 | 处理 |
|---|---|
| `electron-builder.yml:17-19` `afterPack` | 删除 |
| `apps/desktop/build-hooks/after-pack.cjs` | 删除 |
| `package.json:40-41` `dist:electron` / `pack:electron` 中的 `bundle:upup && check:vendor-upup` | 去掉；新增 `pack:upup` 指向 `scripts/pack-upup.mjs` |
| `scripts/bundle-upup.mjs` | 保留，作为 `pack-upup.mjs` 的第一步和开发态本地调试 |
| `scripts/check-vendor-upup.mjs`（未提交） | 改为校验 `pack-upup` 的产物（链接清单、sha256） |
| `apps/desktop/src/main/index.ts:258` `bundledApps`、`:280` `apps_ensure_bundled` 调用 | 改为 `apps_reconcile` + 后台 `apps_catalog_fetch` |
| `packages/host/src/modules/host.ts:138` `bundledAppsCheck` | 改为 `managedAppsCheck`：已装则报版本与目录完整性，未装报「未安装（可在应用页安装）」，不再报失败 |
| `apps/desktop/scripts/self-check-ui.mjs:24`、`apps/desktop/scripts/packaged-check.mjs` | 改为先起本地 fixture HTTP 服务提供压缩包与清单，走真实下载安装 |
| `tools/verify-release.mjs:125` 注释 | 更新 |
| `packages/host/test/apps-bundled.integration.test.ts`、`self-check-host.test.ts` | 改写为托管安装的集成测试 |
| `apps/web/src/features/apps/AppsPanel.tsx:30,206-228` | `UPUP_GIT_SOURCE` 改为托管安装入口，加进度/取消/重试/本地文件 |
| `docs/plan/20261127-upup.md` §0/§1.15 | 加一行指向本文 |

## 6. 安全

- 清单 URL 固定在代码（`packages/services/src/apps/standard.ts`），只接受 HTTPS；`OPENBUDDY_APP_CATALOG` 环境变量可覆盖（测试与内网用）。
- 下载内容会被加载执行，**建议清单签名**：发版机持有 ed25519 私钥，OpenBuddy 内置公钥，校验清单签名后再信任其中的 sha256。私钥不进仓库。
- 平台工具红线（`place_trade_order` / `cancel_trade_order`）与 `toolPolicy` 不变。

## 7. 需要确认的决策

1. **托管位置**：OpenBuddy 仓库的 GitHub Release（需仓库公开，国内下载慢）/ 国内对象存储 + CDN（OSS、COS）/ gitcode Release（需确认匿名可下载）。
2. **首启是否自动下载**：压缩后预计 60–90 MB（待实测）。选项：自动后台下载（与内置版体验一致）/ 首页提示后由用户点击。老用户迁移（§4）建议始终自动。
3. **谁来产出压缩包**：发版机本地跑 `pnpm pack:upup` 后上传 / UpUp 仓库自己的 CI 产出并上传（OpenBuddy 只读清单）。
4. **新增依赖**：`tar`（node-tar）用于解压。
5. **清单签名**：是否本次就做（建议做）。

## 8. 任务拆分

| 编号 | 任务 | 依赖 |
|---|---|---|
| D1 | `scripts/pack-upup.mjs`：去 `.bin`、链接清单、tar.gz、manifest、sha256（+签名） | 决策 3、5 |
| D2 | services：清单读取、下载（进度/取消/重试）、校验、安全解压、链接重建、`managed` 标记 | 决策 4 |
| D3 | host：`apps_catalog_fetch` / `apps_install_managed` / `apps_install_cancel` / `apps_reconcile`，改 update/rollback/uninstall；protocol 命令与事件 | D2 |
| D4 | 主进程：去掉 `bundledApps`，启动调用 `apps_reconcile` + 后台目录检查；老用户迁移 | D3、决策 2 |
| D5 | 打包链路：删 `afterPack`、改 `package.json` 脚本、`verify-release.mjs` | 无（可先做，立即修好 CI） |
| D6 | web：应用页安装卡（大小/进度/取消/重试/本地文件）、迁移提示 | D3 |
| D7 | 自检 `managedAppsCheck`、`self-check-ui.mjs` / `packaged-check.mjs` 改用本地 fixture 服务 | D3 |
| D8 | 测试与文档 | 全部 |

D5 可以单独先合入：删掉内置后 CI 立刻恢复，UpUp 暂时只能从扩展中心手动装，直到 D1–D6 完成。

## 9. 测试与验收

**单测**：清单解析与版本比较；sha256 不符、签名不符、HTTP 失败、超时、取消；解压拒绝 `..` / 绝对路径 / 链接条目、超大小；win32 junction 与 posix symlink 重建；update 保留两个目录、rollback 切回、uninstall 清目录；迁移保留停用状态与使用统计。

**集成**（`packages/host/test/apps-managed.integration.test.ts`）：本地 HTTP fixture 提供真实 `pack-upup` 产物 → `apps_install_managed` → `apps_list` 出现 upup → 新会话拿到 `upup_market_data_quote` 等工具；真实模型（`OPENBUDDY_REAL_MODEL=1`，用已保存的服务商凭据）调行情出数据卡、交易被拦。

**打包验收**：
- GitHub Release 的 mac 与 Windows job 通过；安装包内没有 `Resources/upup`，体积回到约 190 MB 以内。
- 新电脑场景（空 HOME、无 Node.js、无 git 凭据、访达式 PATH）：启动 → 应用页安装 → 真实模型出卡；日志里没有 git clone / npm install。
- 离线：安装失败有明确提示与重试，其余功能不受影响；「从本地文件安装」可用。
- 老用户：从内置版升级后自动恢复 UpUp，停用状态与使用统计保留。
- Windows 真机：junction 链接下 UpUp 扩展正常加载。
- 门禁：`tsc`、boundaries、ui-tokens、docs、`audit:ipc missingHandlers: []`、重建 dist-electron 后 `ELECTRON_UI_PASS`。

## 10. 实施记录（2026-11-30，第一阶段：从文件安装）

用户指示「删除内置 upup，将 upup 打包成 OpenBuddy 标准应用包，可以外部安装」。先做本地文件安装，托管清单/下载/签名（D1–D3 的网络部分）留到下一阶段。

**格式**：`.obapp` = gzip tar，根目录即装好生产依赖的 Pi 包，含 `.openbuddy-app.json`（`format/id/version/commit/packedAt/links`）。归档内不放符号链接，`links` 记录后安装时重建（win32 目录用 junction）。实现在 `packages/services/src/apps/app-package.ts`。

**打包**：`pnpm pack:upup`（`scripts/pack-app.mjs`；`APP_REPO`/`APP_REF`(可 `WORKTREE`)/`APP_OUT`）。实跑：`release/apps/upup-2026.10.11-1e465231.obapp`，42.0 MB，48 条链接，29 s（旧 vendor 目录约 252 MB）。

**安装**：应用页右上角「从文件安装应用」→ 原生选择框授权路径 → `apps_install_package {path}`：系统 tar 先列目录校验（拒绝 `..`/绝对路径/盘符、超 20 万条目）→ 解压到 `<userData>/apps/.staging-*` → 拒绝链接与特殊文件 → 校验 marker 与 `package.json#name` 一致、`validateAppEntry` → 搬到 `<userData>/apps/<id>/<version>-<commit8>` → 重建链接 → 移除同 id 的旧副本（Git 安装或旧包）→ 登记本地 Pi 包并启用扩展 → 记录安装历史。每个应用只保留当前与上一版本目录，回滚切回上一目录；应用包拒绝 `apps_update`；卸载删除 `<userData>/apps/<id>`。手机端禁止该命令。

**删除的内置链路**：`after-pack.cjs`、`bundle-upup.mjs`、`check-vendor-upup.mjs`、`apps_ensure_bundled`、`bundledApps` 选项、`apps-bundled.integration.test.ts`。启动改调 `apps_reconcile`，清掉旧版留下的 `bundledAppPaths` 登记。自检项改为 `apps.packages`。

**验证**：
- `packages/host/test/apps-package.integration.test.ts`：安装/幂等/升级只留两版/拒绝在线更新/回滚/卸载；拒绝缺 marker、越界路径；reconcile；真实 UpUp 包安装 6.7 s，新会话 483 个工具，其中 `upup_*` 240 个，含 `upup_market_data_quote`。
- `packages/services/src/apps/app-package.test.ts`、AppsPanel 测试（应用包徽标、从文件安装、取消选择）。
- `typecheck` 与 `typecheck:electron` 无本任务相关报错。
- 待做：重建 dist-electron 后跑 `packaged-check.mjs`（第 3 步已改为 stub 选择框后走真实安装），以及 Windows 真机 junction 验证。

