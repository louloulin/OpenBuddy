---
name: openbuddy-app-package
description: 开发、打包、安装和排查 OpenBuddy 标准应用包（.obapp / pi.app），以及给应用配置 scenes.json 多分组 tab、应用图标、工具策略。Use when the user asks to build or modify an OpenBuddy app package, add app scenes/tabs, pack an .obapp, install an app from file, or debug why an installed app has no icon/scenes/tabs.
---

# OpenBuddy 应用包开发

## 先记住一件事

OpenBuddy 的应用包**不是前端 UI 包**，不能再塞 React 页面进来。宿主能展示的应用 UI 只有三样：

1. `package.json#pi.app`：应用卡片（名称来自 `name`、定位 `tagline`、分类 `category`、图标 `icon`、工具策略 `toolPolicy`）。
2. `pi.app.scenes` 指向的 `scenes.json`：首页的场景卡，按 `group` 聚合成**首页 tab**；点击 tab 切换该分组下的场景卡。
3. 包内 `icon.svg|png|webp`：应用切换器 / 应用页图标。

要新增页面、工作台、路由，必须改 OpenBuddy 本身，不要在应用包里想办法。

## 标准目录

```
<app root>/
  package.json          # name/version + pi.app + pi.extensions/skills/...
  scenes.json           # 可选；pi.app.scenes 指向它
  icon.svg              # 可选；pi.app.icon 指向它
  extensions/           # Pi 扩展入口（package.json#pi.extensions）
  skills/ prompts/      # Pi 资源
  .openbuddy-app.json   # 打包后注入，不要手写
  node_modules/         # 打包后注入（生产依赖）
```

## pi.app 字段

```json
{
  "pi": {
    "extensions": ["./extensions/index.ts"],
    "app": {
      "kind": "app",
      "tagline": "一句话定位",
      "category": "finance",
      "icon": "icon.svg",
      "scenes": "./scenes.json",
      "toolPolicy": { "readonly": [], "deny": ["place_trade_order"] }
    }
  }
}
```

- `kind`：`app | connector | skill-pack | extension`；没有 `pi.app` 的包会被当成普通扩展包。
- `tagline`：`kind=app` 时必填，否则应用页/标题只有名字。
- `icon`：**包内相对路径**，不能以 `/` 开头、不能含 `..`；支持 png/svg/jpg/webp/gif，≤512KB。
- `scenes`：相对包根；文件坏掉会静默降级为空场景，不报错。
- `toolPolicy.deny/readonly`：宿主安装后按工具名生效；平台红线（交易类）永远优先。

## scenes.json：tab 就是 group

```json
{
  "scenes": [
    { "id": "stock-deep-dive", "name": "个股深研", "group": "个股研究", "prompt": "/invest 600519.SH" },
    { "id": "company-analysis", "name": "企业分析", "group": "个股研究", "prompt": "分析 <公司>" },
    { "id": "multi-factor-screen", "name": "多因子选股", "group": "选股早报", "prompt": "/screen" }
  ]
}
```

规则（实现见 `packages/services/src/apps/manifest.ts#readAppScenes`）：

- `id/name/prompt` 必须是字符串且非空；`group` 可选。
- **首页 tab 列表 = 场景里出现过的 group 去重顺序**。所有场景同一个 group → 只会出现 1 个 tab，看起来像"不能切换"。
- 没有 `group` 的场景不会形成 tab；如果所有场景都没有 group，首页不渲染 tab 行。
- 建议每个 group 2–6 个场景；总场景 ≤24（超出截断），`name` ≤40 字，`group` ≤24 字。
- 点击 tab 只切换分组并清空输入框；点击场景卡只把 prompt 填入输入框，不会直接发送。

## 打包 .obapp

```bash
# 用外部应用仓库的工作树（含未提交改动，适合本地联调）
APP_REPO=/Users/louloulin/stock/upup APP_REF=WORKTREE node scripts/pack-app.mjs

# 用某个 tag / commit（只含提交内容）
APP_REPO=/Users/louloulin/stock/upup APP_REF=v2026.10.11 node scripts/pack-app.mjs

# 指定输出目录（默认 release/apps）
APP_OUT=/tmp/apps APP_REPO=... APP_REF=WORKTREE node scripts/pack-app.mjs
```

脚本实际做的事（`scripts/pack-app.mjs`）：

1. `git archive`（或 WORKTREE 用 `git ls-files --cached --others --exclude-standard`）导出源码；
2. `npm install --omit=dev --legacy-peer-deps`（用户机器不再跑 npm）；
3. 删除 `node_modules/.bin`；其余符号链接写进 `.openbuddy-app.json#links` 后从目录删除；
4. `tar -czf <id>-<version>-<commit8>.obapp`，并写同名 `.sha256`。

产物示例：`release/apps/upup-2026.10.11-1e465231-worktree.obapp`。

注意：`vendor/upup` 是 **Pi 插件子集**，由 `scripts/bundle-upup.mjs` 生成、`scripts/check-vendor-upup.mjs` 校验，和 `.obapp` 不是同一条链路；不要拿 vendor 当应用包。

## 安装与验证

- 应用页右上角「从文件安装应用」→ 选择 `.obapp` → `apps_install_package`。
- 安装流程（`packages/services/src/apps/app-package.ts`）：列目录校验 → 解压到 `<userData>/apps/.staging-*` → 拒绝链接/特殊文件 → 校验 marker 与 `package.json#name` 一致 → 搬到 `<userData>/apps/<id>/<version>-<commit8>` → 按 marker 重建链接（Windows 目录用 junction）→ 移除同 id 旧副本 → 登记 Pi 包。
- 安装后回到首页：标题应变为 `<name> · <tagline>`，出现 `scenes.json` 的 group tabs，应用切换器/应用页应显示 icon。
- 排查顺序：`apps_list` 是否返回该应用 → `kind` 是否 `app` → `sceneList` 是否非空 → group 是否重复为同一个 → icon 是否越界/超 512KB。

## 开发检查清单

- [ ] `package.json#pi.app` 存在且 `tagline` 非空
- [ ] `scenes.json` 的 `id/name/prompt` 非空，至少两个不同 `group`
- [ ] `icon` 是包内相对路径且 ≤512KB
- [ ] `toolPolicy` 只含真实工具名；交易类默认 deny
- [ ] 用 `APP_REF=WORKTREE` 打一次包，确认 scenes.json / icon 在 tar 里
- [ ] 安装后首页 tab 可切换、场景卡随分组变化、图标可见
- [ ] 改 OpenBuddy 代码时跑 `pnpm typecheck` + 相关 vitest；改 Electron 还需重建 dist-electron

## 代码地图

| 关注点 | 文件 |
|---|---|
| 打包 | `scripts/pack-app.mjs` |
| 一键盘 DMG + obapp | `scripts/pack-dmg-obapp.mjs` |
| 包格式/解压/链接重建 | `packages/services/src/apps/app-package.ts` |
| `pi.app` 解析 | `packages/services/src/apps/manifest.ts` |
| 应用目录/排序 | `packages/services/src/apps/catalog.ts` |
| 标准结构校验 | `packages/services/src/apps/standard.ts` |
| 应用列表/图标 IPC | `packages/host/src/modules/apps.ts` |
| 首页场景 tab | `apps/web/src/features/home/HomePage.tsx` |
| 应用切换器/应用页 | `apps/web/src/features/apps/AppSwitcher.tsx`、`AppsPanel.tsx` |
| 场景 tab 回归测试 | `apps/web/src/features/home/__tests__/HomePageAppScenes.test.tsx` |

## 验证命令

```bash
npx vitest run apps/web/src/features/home/__tests__/HomePageAppScenes.test.tsx
npx tsc --noEmit -p tsconfig.json
tar -tzf release/apps/<file>.obapp | grep -E 'scenes.json|icon.svg|package.json'
```
