#!/usr/bin/env node
// Module boundary checker (20261115-md §5.2 / P0.5 / P3.1).
//
// Builds the internal import graph of electron/ src/ apps/ packages/ (static imports,
// re-exports, dynamic import(), vi.mock paths) and reports, per category:
//   unresolved      imports that point at nothing
//   layer           an import that crosses layers against §5.2
//   forbidden       a module a layer must not use (electron, node:*, react …)
//   bridge          renderer code touching the Electron bridge outside client/platform
//   feature-deep    apps/web feature reaching into another feature instead of its index.ts
//   feature-edge    feature → feature edge not in the allowed DAG
//   cycle           strongly connected components (> 1 file)
//   unreachable     source files no entry point reaches
//   size            source files over the line budget (minus the exemption list), or past their P3.2 ceiling
//
// Paths are matched for both the old (electron/, src/) and the new layout, so the same
// rules run before, during and after the mv-first migration.
//
//   node tools/check-boundaries.mjs                 summary
//   node tools/check-boundaries.mjs --json out.json full report
//   node tools/check-boundaries.mjs --check         fail if any category count grew vs the baseline
//   node tools/check-boundaries.mjs --update-baseline
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const BASELINE = join(ROOT, 'tools/boundaries-baseline.json');
const SIZE_BUDGET = 600;
// Deferred features are moved, not split (20261115-md R8); the rest must come down.
const SIZE_EXEMPT = [
  /features\/automation\//, /components\/automation\//, /AutomationPanel\.tsx$/,
  // The Expo app is a parallel track with its own review; this gate covers md §5 packages and apps.
  /^apps\/mobile\//,
  // The gateway is a standalone service package (Bun) with its own deployment/test track; only
  // `agentCore.ts` is pulled into the desktop graph (mobile-bridge.ts), so its split is tracked separately.
  /^packages\/gateway\//,
];
// P3.2 explicit ceilings: files already over SIZE_BUDGET when the gate was introduced (end of M12).
// Each may not grow past its recorded line count; splitting them is P2 work (R1/R2/R3/R5/R8).
// Drop an entry once its file is within SIZE_BUDGET. A renamed file loses its ceiling and is
// reported again, so renames must update this table.
const SIZE_CEILING = {
  'apps/web/src/app/App.tsx': 1042,
  'apps/web/src/features/chat/ChatView.tsx': 658,
  'apps/web/src/features/composer/Composer.tsx': 699,
  'apps/web/src/features/workbench/ToolSidePanel.tsx': 746,
  'packages/protocol/src/dto.ts': 938,
  'packages/services/src/providers/providers.ts': 611,
  // 外部并行会话文件（workbench Deck*→services/office 的 office 重构），不在本队拆分范围，
  // 按 20261130-buddy B0-5 交接约定冻结在引入时行数，避免 size 门禁被外部改动持续染红。
  'packages/services/src/office/index.ts': 994,
};

const LAYERS = [
  { name: 'protocol', match: ['packages/protocol/'], allow: [], forbid: [/^node:/, /^react/, /^electron$/, /^@earendil-works\//] },
  { name: 'kernel', match: ['packages/kernel/'], allow: ['protocol'], forbid: [/^electron$/, /^react/] },
  // 纯数据层：Office 预览的版式几何 / 分页 / 图表格式化。web 与 services 共用，故意不含 node/react。
  { name: 'office-preview', match: ['packages/office-preview/'], allow: [], forbid: [/^node:/, /^react/, /^electron$/] },
  { name: 'services', match: ['packages/services/'], allow: ['office-preview', 'kernel', 'protocol'], forbid: [/^electron$/, /^react/] },
  { name: 'engine', match: ['packages/engine/'], allow: ['services', 'kernel', 'protocol'], forbid: [/^electron$/, /^react/] },
  { name: 'host', match: ['packages/host/'], allow: ['engine', 'services', 'kernel', 'protocol'], forbid: [/^electron$/, /^react/] },
  // 手机桥：pi-bridge 是主进程内的 HTTP/WS 服务，gateway 是独立部署的中继；desktop 的 mobile-bridge.ts
  // 同时依赖两者（pi-bridge/server、gateway/agentCore）。二者都只允许依赖 protocol。
  // pi-bridge/main.ts 是独立启动入口，复用 gateway/agentCore 连到中继。
  { name: 'pi-bridge', match: ['packages/pi-bridge/'], allow: ['gateway', 'protocol'], forbid: [/^react/, /^electron$/] },
  { name: 'gateway', match: ['packages/gateway/'], allow: ['protocol'], forbid: [/^react/, /^electron$/] },
  { name: 'desktop', match: ['apps/desktop/', 'electron/'], allow: ['host', 'engine', 'services', 'kernel', 'protocol', 'pi-bridge', 'gateway'], forbid: [/^react/] },
  { name: 'client', match: ['packages/client/'], allow: ['protocol'], forbid: [/^node:/, /^react/, /^electron$/] },
  { name: 'chat-core', match: ['packages/chat-core/'], allow: ['client', 'protocol'], forbid: [/^node:/, /^react/, /^electron$/] },
  { name: 'platform', match: ['packages/platform/'], allow: ['protocol'], forbid: [/^node:/, /^react/, /^electron$/] },
  { name: 'ui', match: ['packages/ui/'], allow: [], forbid: [/^node:/, /^electron$/] },
  // markdown 是纯渲染包；protocol 是纯类型/纯函数层（AI2UI 归一化与校验在 20261128-ui §8 上移到这里），
  // 允许 markdown 依赖 protocol 才能在没有 host 注入的情况下渲染 ```ai2ui 代码块。
  { name: 'markdown', match: ['packages/markdown/'], allow: ['ui', 'protocol'], forbid: [/^node:/, /^electron$/] },
  { name: 'web', match: ['apps/web/', 'src/'], allow: ['chat-core', 'client', 'platform', 'ui', 'markdown', 'office-preview', 'protocol'], forbid: [/^node:/, /^electron$/] },
  // The Expo app reuses the pure layers (protocol/chat-core/client) and writes
  // its own React Native views; it must never reach for Electron or Node.
  { name: 'mobile', match: ['apps/mobile/'], allow: ['protocol', 'client', 'chat-core'], forbid: [/^node:/, /^electron$/] },
];
// Allowed feature → feature edges in apps/web (§5.2).
// 20261128-ui：本轮新增的跨 feature 接线都是有意为之，逐条声明（写进计划 §17）：
// - chat ↔ decisions：聊天流内联决策标记 + 输入卡上方 Dock；两边共享待决 store。
// - chat → ai2ui：正文渲染 AI2UI 卡片。
// - decisions → chat/approvals/apps：Dock 内嵌权限、提问、安装确认与风险卡。
// - workbench → chat/commands：大纲只读会话回合、复用统一滚动定位。
// - home → sessions/experts：首页草稿与「召唤专家」原有依赖，补声明。
// - sessions → chat/models/projects、experts → chat/sessions、composer → sessions、assistant → sessions：
//   既有深链，随本轮组件移动显式声明。
// - library → chat (20261206 UI-3)：知识页内对话复用 chat 的会话记录 store 与一次性会话标记，
//   从 chat/index 出口引入（不深链），只为渲染那段回答。
const FEATURE_EDGES = {
  // chat → sessions：ChatView 与 use-artifact-actions 读会话列表 store（HEAD 里已有的依赖，20261130-buddy B0-4 补登记）。
  // chat → apps：聊天流推荐卡（AppRecommendCard，20261130-buddy B2-8 ob_recommend 沿用）经 apps/index 取已装应用 store；HEAD 已有，补登记。
  // chat → experts：插件草稿卡（PluginDraftCard，B2-4）复用 experts 的安装决策卡（InstallGateCard），走 experts/index 出口。
  chat: ['composer', 'approvals', 'workbench', 'models', 'decisions', 'ai2ui', 'sessions', 'apps', 'evolution', 'experts'],
  // §8 M2-7：ai2ui 的 `ob:` 适配层把现有硬编码卡片（chat/apps）包成 AI2UI 组件。
  // 过渡期与 chat→ai2ui 互指；chat-turn 删除硬编码分支后仍保留适配层。
  ai2ui: ['chat', 'apps'],
  // 20261126-upup：应用平台（apps）是横切壳层。首页标题/场景跟随当前应用、侧栏有应用切换器，
  // 因此 home 与 sessions 允许依赖 apps；apps 自身只依赖共享客户端层，不反向依赖其它 feature。
  home: ['composer', 'models', 'apps', 'sessions', 'experts'],
  composer: ['approvals', 'models', 'apps', 'sessions'],
  sessions: ['approvals', 'apps', 'chat', 'models', 'projects'],
  // §8 M2-8：设置的「开发者 → AI2UI 画廊」复用 ai2ui 功能的展示组件（走 index 出口）。
  settings: ['models', 'agent-resources', 'ai2ui', 'composer'],
  workbench: ['chat', 'commands'],
  // experts → agent-resources：插件页（B1-12）底部原样并入「能力包」「受信扩展」旧面板，走 agent-resources/index 出口。
  projects: ['composer', 'models'], experts: ['composer', 'models', 'sessions', 'chat', 'agent-resources'], automation: ['composer', 'models'],
  library: ['composer', 'models', 'chat'], assistant: ['composer', 'models', 'sessions'],
  approvals: [], models: [], 'agent-resources': ['experts'], apps: [],
  decisions: ['chat', 'approvals', 'apps'],
  // 20261130-buddy B3-5：「记忆与进化」设置页复用 settings 的行组件（走 settings/index 出口）。
  evolution: ['settings'],
  // 20261130-buddy B2-6：插件工作室是独立弹层，只依赖共享层（client/ui），不引用其它 feature。
  'plugin-studio': [],
};
const BRIDGE_OK = ['client', 'platform'];

const isTest = f => /(__tests__|\/tests?\/|\.test\.|\.spec\.|test-setup)/.test(f);
// Build/test configs and */scripts/* tooling run in Node by design; they are not part of any runtime layer.
const isConfig = f => /(^|\/)(vite|vitest)\.config\.[cm]?ts$/.test(f) || /(^|\/)scripts\//.test(f);
const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mts|cts|mjs|cjs)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
};
const files = ['electron', 'src', 'apps', 'packages'].flatMap(d => walk(join(ROOT, d))).map(p => relative(ROOT, p).split(sep).join('/'));
const fileSet = new Set(files);
const webRoot = existsSync(join(ROOT, 'apps/web/src')) ? 'apps/web/src' : 'src';
const EXT = ['', '.ts', '.tsx', '.mts', '.mjs', '.cjs', '/index.ts', '/index.tsx'];
function resolveSpec(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = `${webRoot}/${spec.slice(2)}`;
  else if (spec.startsWith('@openbuddy/')) {
    const [, pkg, ...rest] = spec.split('/');
    base = rest.length ? `packages/${pkg}/src/${rest.join('/')}` : `packages/${pkg}/src/index`;
  } else if (spec.startsWith('.')) base = relative(ROOT, resolve(ROOT, dirname(from), spec)).split(sep).join('/');
  else return { external: spec };
  const stripped = base.replace(/\.(js|mjs|cjs)$/, '');
  for (const e of EXT) for (const b of [base, stripped]) if (fileSet.has(b + e)) return { file: b + e };
  // Non-code assets (css, svg, json …) are not part of the graph.
  if (/\.(css|svg|png|json|md)$/.test(spec)) return { asset: spec };
  return { unresolved: spec };
}
const layerOf = f => LAYERS.find(l => l.match.some(m => f.startsWith(m)));
const featureOf = f => f.match(/^(?:apps\/web\/src|src)\/features\/([^/]+)\//)?.[1];

const graph = new Map();
const text = new Map();
const report = { unresolved: [], layer: [], forbidden: [], bridge: [], 'feature-deep': [], 'feature-edge': [], cycle: [], unreachable: [], size: [] };
const IMPORT_RE = /(?:import|export)\s[^'"`]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]|vi\.mock\(\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/gm;
for (const f of files) {
  const src = readFileSync(join(ROOT, f), 'utf8');
  text.set(f, src);
  const deps = [];
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    const r = resolveSpec(f, spec);
    if (r.unresolved && !isConfig(f)) report.unresolved.push(`${f} -> ${spec}`);
    deps.push({ spec, ...r, mock: !!m[4] });
  }
  graph.set(f, deps);
}

for (const [f, deps] of graph) {
  const layer = layerOf(f);
  const lines = text.get(f).split('\n').length;
  if (!isTest(f) && lines > Math.max(SIZE_BUDGET, SIZE_CEILING[f] ?? 0) && !SIZE_EXEMPT.some(re => re.test(f))) report.size.push(`${f} (${lines}${SIZE_CEILING[f] ? ` > ceiling ${SIZE_CEILING[f]}` : ''})`);
  if (!layer || isTest(f) || isConfig(f)) continue;
  if (!BRIDGE_OK.includes(layer.name) && ['web', 'ui', 'markdown', 'chat-core'].includes(layer.name) && /window\.openbuddy\b/.test(text.get(f))) report.bridge.push(`${f} uses window.openbuddy`);
  for (const d of deps) {
    if (d.mock) continue;
    if (d.external) {
      if (layer.forbid.some(re => re.test(d.external))) report.forbidden.push(`${f} -> ${d.external}`);
      continue;
    }
    if (!d.file) continue;
    const target = layerOf(d.file);
    if (target && target !== layer && !layer.allow.includes(target.name)) report.layer.push(`${layer.name} -> ${target.name}: ${f} -> ${d.file}`);
    // Renderer code importing the raw bridge wrapper instead of the client API.
    if (/(^src\/lib\/ipc\.ts$|^packages\/client\/src\/ipc\.ts$)/.test(d.file) && !BRIDGE_OK.includes(layer.name) && !/agent-client\.ts$/.test(f)) report.bridge.push(`${f} -> ${d.file}`);
    const from = featureOf(f), to = featureOf(d.file);
    if (from && to && from !== to) {
      if (!/\/features\/[^/]+\/index\.tsx?$/.test(d.file)) report['feature-deep'].push(`${f} -> ${d.file}`);
      if (!(FEATURE_EDGES[from] ?? []).includes(to)) report['feature-edge'].push(`${from} -> ${to}: ${f}`);
    }
  }
}

// Strongly connected components over non-test source files (Tarjan).
{
  let index = 0; const stack = []; const on = new Set(); const idx = new Map(); const low = new Map();
  const nodes = files.filter(f => !isTest(f));
  const edges = f => (graph.get(f) ?? []).filter(d => d.file && !d.mock && !isTest(d.file)).map(d => d.file);
  const strong = v => {
    idx.set(v, index); low.set(v, index); index++; stack.push(v); on.add(v);
    for (const w of edges(v)) {
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = []; let w;
      do { w = stack.pop(); on.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1) report.cycle.push(comp.sort().join(' <-> '));
    }
  };
  for (const v of nodes) if (!idx.has(v)) strong(v);
}

// Reachability from the app entry points.
{
  // gateway（Bun 服务）与 pi-bridge 的独立启动脚本各有自己的进程入口。
  const entries = ['src/main.tsx', 'apps/web/src/app/main.tsx', 'apps/web/src/main.tsx', 'electron/main.ts', 'apps/desktop/src/main.ts', 'apps/desktop/src/main/index.ts',
    'packages/gateway/src/index.ts', 'packages/gateway/src/agent.ts', 'packages/gateway/src/generated/index.embedded.ts',
    'packages/pi-bridge/src/main.ts', 'packages/pi-bridge/src/index.ts',
    'packages/office-preview/src/index.ts'].filter(e => fileSet.has(e));
  // expo-router discovers routes by file, so `app/**` are entry points the
  // static import walk cannot reach on its own.
  for (const f of files) if (/^apps\/mobile\/app\/.*\.tsx$/.test(f)) entries.push(f);
  // Bun 侧的测试套件也是真实入口：`packages/pi-bridge/test/ws.test.ts` 直接跑
  // `packages/client/src/ws-bridge-transport.ts` 的真栈用例，不登记会被误判为不可达。
  for (const f of files) if (/^packages\/(pi-bridge|gateway)\/test\/.*\.test\.ts$/.test(f)) entries.push(f);
  const seen = new Set(); const todo = [...entries];
  while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f); for (const d of graph.get(f) ?? []) if (d.file && !d.mock) todo.push(d.file); }
  for (const f of files) {
    // `apps/desktop/resources/` 放的是随包分发的运行时资源（如 native host 垫片），
    // 由 Chrome / 打包脚本加载，不在 TS 的 import 图里，因此不算「不可达」。
    if (seen.has(f) || isTest(f) || isConfig(f) || /preload\.cjs$|\/scripts\/|^tools\/|^apps\/desktop\/resources\//.test(f)) continue;
    report.unreachable.push(f);
  }
}

const counts = Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length]));
const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
if (jsonAt >= 0) writeFileSync(resolve(args[jsonAt + 1]), JSON.stringify({ counts, report }, null, 2));
console.log('BOUNDARIES', JSON.stringify(counts));
if (args.includes('--verbose')) for (const [k, v] of Object.entries(report)) for (const x of v) console.log(`  [${k}] ${x}`);
if (args.includes('--update-baseline')) { writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n'); console.log('baseline updated'); }
if (args.includes('--check')) {
  const base = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  const grew = Object.entries(counts).filter(([k, v]) => v > (base[k] ?? 0));
  if (grew.length) {
    console.error('BOUNDARIES_FAIL', grew.map(([k, v]) => `${k}: ${base[k] ?? 0} -> ${v}`).join(', '));
    for (const [k] of grew) for (const x of report[k]) console.error(`  [${k}] ${x}`);
    process.exit(1);
  }
  console.log('BOUNDARIES_OK (no category grew)');
}
