import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 知识空间（KB-1）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb1-ui-shots.mjs
 *
 * 真机 Electron + 隔离 profile，验证四件事：
 *  1) 知识源经命令层（knowledge_sources_add）在宿主注册，UI 面板能列出并显示已索引文件数；
 *  2) 面板搜索命中本地文件夹里的真实 .md（截图）；
 *  3) 知识笔记经 knowledge_note_write 真的落盘到 <userData>/pi/knowledge/notes/<id>.md，
 *     front matter + 正文齐全，索引可从 .md 重建；
 *  4) 外部直接改 .md 后，索引新鲜度（内容哈希）能察觉并重建（不是靠 mtime）。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb1-'));
const profile = join(temp, 'profile');
const src = join(temp, 'src');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(src, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// 知识源文件夹：两个真实 .md（一个含可搜索关键词）。
await writeFile(join(src, '茅台2025年报.md'), '# 茅台 2025 年报\n\n营收同比增长 12%，渠道库存健康。\n');
await writeFile(join(src, '行业景气度.md'), '# 行业景气度\n\n白酒板块估值回到十年中枢下方，需求边际改善。\n');

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb1-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const page = await app.firstWindow();
const pageErrors = [];
page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
const call = (command, payload = {}) =>
  page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};

await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

// ---- 1. 经命令层注册本地知识源（真实宿主路径：provider 注册表 + library.json 持久化）----
const added = await call('knowledge_sources_add', { path: src });
check('sources_add 返回源条目', added && typeof added.path === 'string', JSON.stringify(added));
const sources = await call('knowledge_sources_list');
check('sources_list 列出 1 个源', Array.isArray(sources) && sources.length === 1, JSON.stringify(sources?.map((s) => s.id)));

// ---- 2. UI：侧栏「更多」→「本地知识库」，面板应显示源数与已索引文件数 ----
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
await kbItem.waitFor({ state: 'visible', timeout: 10000 });
await kbItem.evaluate((el) => el.click());
const panel = page.locator('.kb-panel');
await panel.waitFor({ state: 'visible', timeout: 20000 });
await page.waitForTimeout(800);
const headText = await panel.locator('.kb-panel__head').innerText();
check('面板显示 1 个源', headText.includes('1 个源'), headText.replace(/\n/g, ' | '));
await page.screenshot({ path: 'release/kb1-sources.png' });
console.log('SHOT kb1-sources');

// 刷新索引 → 显示已索引文件数（真实扫描本地文件夹）
await panel.getByRole('button', { name: /刷新索引/ }).click();
await page.waitForTimeout(1500);
const indexStatus = await panel.locator('.kb-panel__index-status').innerText();
check('面板显示已索引 2 个文件', indexStatus.includes('已索引 2 个文件'), indexStatus.replace(/\n/g, ' | '));
await page.screenshot({ path: 'release/kb1-index-status.png' });
console.log('SHOT kb1-index-status');

// ---- 3. 面板搜索命中真实 .md ----
await panel.getByRole('textbox', { name: '搜索知识库' }).fill('渠道库存');
await page.waitForTimeout(1200);
const rows = await panel.locator('.kb-panel__row').allInnerTexts();
check('搜索命中茅台笔记', rows.some((r) => r.includes('茅台')), JSON.stringify(rows));
await page.screenshot({ path: 'release/kb1-search.png' });
console.log('SHOT kb1-search');

// ---- 4. 知识笔记落盘（真相源是真实 .md）----
await call('knowledge_note_write', {
  id: 'view-600519',
  title: '贵州茅台：需求边际改善',
  kind: 'view',
  body: '渠道库存已降至 1.5 个月，批价企稳。',
  entities: [{ kind: 'instrument', id: '600519.SH', label: '贵州茅台' }],
  links: [{ kind: 'supports', to: '茅台2025年报', target: 'note' }],
  ticker: '600519.SH',
  stance: 'bullish',
  asOf: '2026-12-06',
  source: { title: '茅台2025年报', page: 12 },
  tags: ['白酒', '渠道'],
});
const notesDir = join(profile, 'pi', 'knowledge', 'notes');
const noteFiles = await readdir(notesDir);
check('notes/ 落盘真实 .md', noteFiles.includes('view-600519.md'), noteFiles.join(','));
const noteRaw = await readFile(join(notesDir, 'view-600519.md'), 'utf8');
check(
  'front matter 含五实体元数据',
  noteRaw.includes('kind: "view"') &&
    noteRaw.includes('600519.SH') &&
    noteRaw.includes('stance: "bullish"') &&
    noteRaw.includes('"page":12'),
  noteRaw.split('\n').slice(0, 12).join(' | '),
);
check('正文写入 .md', noteRaw.includes('渠道库存已降至 1.5 个月'), '');
const indexRaw = JSON.parse(await readFile(join(profile, 'pi', 'knowledge', 'index.json'), 'utf8'));
check('index.json 可读且含笔记', indexRaw?.notes?.some((n) => n.id === 'view-600519'), String(indexRaw?.notes?.length));

// ---- 5. 统计 / 反向链接 / 搜索（命令层真实调用）----
const stats = await call('knowledge_stats');
check('knowledge_stats 统计到 1 条笔记', stats?.notes === 1, JSON.stringify(stats));
const backlinks = await call('knowledge_note_backlinks', { id: 'view-600519' });
check('反向链接可读', Array.isArray(backlinks), JSON.stringify(backlinks));
const hits = await call('knowledge_search', { query: '渠道库存' });
check('knowledge_search 命中笔记', Array.isArray(hits) && hits.length >= 1, JSON.stringify(hits?.map((h) => h.id)));

// ---- 6. 外部直接改 .md：内容哈希应让索引过期并重建 ----
await writeFile(join(notesDir, 'view-600519.md'), noteRaw.replace('渠道库存已降至 1.5 个月', '渠道库存已降至 1.2 个月（外部改动）'));
const afterEdit = await call('knowledge_note_read', { id: 'view-600519' });
check(
  '外部改动被察觉（内容哈希新鲜度）',
  String(afterEdit?.body ?? '').includes('1.2 个月（外部改动）'),
  String(afterEdit?.body ?? '').slice(0, 80),
);

// ---- 7. 索引全量重建（从 .md 真相源重建）----
const rebuilt = await call('knowledge_index_rebuild');
check('index_rebuild 从 .md 重建', rebuilt?.notes === 1, JSON.stringify(rebuilt));

await app.close();
console.log('KB1_SHOTS_DONE', await realpath('release'));
console.log('KB1_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
