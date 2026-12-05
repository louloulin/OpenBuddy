# OpenBuddy 浏览器控制扩展（MV3）

OpenBuddy 桌面端通过这个扩展在**用户的真实 Chrome** 里读页面并执行操作。
扩展本身不做任何安全裁决：它只提供受控的页面能力（快照、点击、输入、截图、观察），
所有授权、租约与审批都在桌面端完成（`apps/desktop/src/native/browser-service.ts`）。

## 链路

```
OpenBuddy 桌面端（主进程）
  └─ 本机套接字 <userData>/browser-extension/host.sock
       └─ native host 垫片（apps/desktop/resources/browser-extension/openbuddy-native-host.cjs）
            └─ Chrome native messaging（com.openbuddy.chrome）
                 └─ 本扩展的 MV3 service worker
                      └─ 用户 Chrome 的真实标签页（chrome.debugger + chrome.scripting）
```

## 本机安装（未上架版本）

1. 在 OpenBuddy 的「设置 → 设备连接 → 浏览器」里点**登记本机宿主**。
   应用会写入发现文件 `<userData>/browser-extension/host.json`（套接字路径 + 握手 token），
   并在系统的 native messaging 目录里登记 `com.openbuddy.chrome.json`。
2. 打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」，
   选择本目录（开发时是 `apps/desktop/browser-extension`；打包后在
   `Resources/browser-extension`，设置页会显示准确路径）。
3. 扩展 ID 由 `manifest.json` 的 `key` 固定为 `dffcmmmejmhpnboodhhfflcdlbhighii`，
   这个 ID 必须出现在 native host 清单的 `allowed_origins` 里。

Chrome 不会静默安装扩展，第 2 步必须由用户手动完成；OpenBuddy 也不代劳。

## 扩展能做什么

| 能力 | 实现 | 说明 |
|---|---|---|
| 标签页 | `chrome.tabs` | 列出、新建、关闭标签页 |
| 页面快照 | `chrome.scripting` | 遍历 DOM（含跨域 iframe），只保留可交互与语义元素，产出稳定引用 |
| 页面动作 | `chrome.scripting` | 点击、双击、悬停、填值、选择、按键、裁剪、拖拽 |
| 截图 / PDF | `chrome.debugger` | `Page.captureScreenshot` / `Page.printToPDF` |
| 运行观察 | `chrome.debugger` | console / network / pageErrors / downloads 环形缓冲（500 条） |
| 页面内提示 | Shadow DOM 叠加层 | 受控标签页上常驻「正在控制」与**停止**按钮 |
| 下载归属 | `chrome.downloads` | 只允许取消本次会话自己发起的下载 |

## 安全边界

- 扩展**没有**任意代码执行面：模型只能调用桌面端暴露的类型化动作。
- 叠加层的「停止」与工具栏弹窗的「停止当前 / 停止所有」随时可中断控制。
- 断开连接后桌面端会立刻作废全部标签页租约与快照引用。
- 权限逐项论证见 `store-listing/permissions.md`。

## 打包与校验

```bash
node scripts/package-webstore.mjs        # 生成 dist/openbuddy-chrome-extension-<version>.zip
node scripts/verify-webstore-package.mjs # 校验清单、权限集合、图标、12 语言 key 对齐
node scripts/smoke-pages.mjs             # 起本地页面，人工验证跨域 iframe 的快照与动作
```

打包脚本手写 ZIP（固定时间戳，保证可复现），并在打包时剥离仅供本地开发的 `manifest.key`。

## 来源与许可

扩展代码改编自 hope-agent 的同名扩展（MIT），已按 OpenBuddy 的原生架构改造：
品牌与本地化改名、native host 名称改为 `com.openbuddy.chrome`、
重新生成了固定的扩展 ID 与密钥、native host 由 OpenBuddy 的 Electron 垫片承接
（不再依赖 hope-agent 的 Rust `ha-browser-host` 进程）。
