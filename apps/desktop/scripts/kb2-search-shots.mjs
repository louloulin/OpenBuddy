import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 检索管线（KB-2）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb2-search-shots.mjs
 *
 * 真机 Electron + 隔离 profile，验证：
 *  1) 笔记经命令层写入真实 `.md`，检索命中并带语义章节 / 标题路径 / 来源页码；
 *  2) 标的过滤、多空方向过滤、语义章节过滤真实生效；
 *  3) 时间衰减让旧结论排在后面；
 *  4) 检索索引落盘（倒排表），重建是增量的（复用块数 > 0）；
 *  5) UI 面板的「知识空间」分组真实展示块级命中（截图）。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb2-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb2-shots', main: 'bootstrap.cjs' }));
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

// ---- 写入三条真实笔记（不同标的 / 方向 / 章节 / 页码 / 时效）----
const notes = [
  {
    id: 'view-600519',
    title: '贵州茅台：渠道库存回落',
    kind: 'view',
    body: [
      '## 渠道',
      '渠道库存已降至 1.5 个月，批价企稳，动销同比转正。',
      '',
      '## 风险',
      '若春节动销不及预期，则全年目标价存在下修风险。',
    ].join('\n'),
    ticker: '600519.SH',
    stance: 'bullish',
    asOf: '2026-12-01',
    source: { title: '渠道调研', page: 12 },
    tags: ['白酒', '渠道'],
  },
  {
    id: 'view-601088',
    title: '中国神华：煤价回落',
    kind: 'view',
    body: [
      '## 业绩',
      '三季度归母净利润同比下降 4%，吨煤售价回落。',
      '',
      '## 渠道',
      '长协煤渠道库存偏高，拖累现货价格。',
    ].join('\n'),
    ticker: '601088.SH',
    stance: 'bearish',
    asOf: '2026-11-01',
    source: { title: '三季报', page: 7 },
    tags: ['煤炭'],
  },
  {
    id: 'report-600519',
    title: '白酒行业跟踪：渠道库存回落',
    kind: 'report',
    body: ['## 渠道', '样本经销商渠道库存降至 1.8 个月，渠道反馈动销改善。'].join('\n'),
    asOf: '2025-06-01',
    source: { title: '行业月报', page: 3 },
    tags: ['白酒'],
  },
];
for (const note of notes) await call('knowledge_note_write', note);

// ---- 1. 检索命中并带章节 / 页码 ----
const res = await call('knowledge_search', { query: '渠道库存' });
check('检索模式为 fts', res.mode === 'fts', res.mode);
check('检索命中多条', res.hits.length >= 2, String(res.hits.length));
const top = res.hits[0];
check('命中带语义章节', top.section === 'channel', top.section);
check('命中带标题路径', String(top.headingPath).includes('渠道'), top.headingPath);
check('命中带来源页码', top.page === 12, String(top.page));
check('命中片段含查询词', top.snippet.includes('渠道库存'), top.snippet);
check('命中带标的与方向', top.ticker === '600519.SH' && top.stance === 'bullish', `${top.ticker}/${top.stance}`);

// ---- 2. 过滤真实生效 ----
const byTicker = await call('knowledge_search', { query: '渠道库存', tickers: ['601088.SH'] });
check('标的过滤生效', byTicker.hits.every((h) => h.ticker === '601088.SH'), JSON.stringify(byTicker.hits.map((h) => h.ticker)));
const byStance = await call('knowledge_search', { query: '渠道库存', stances: ['bearish'] });
check('多空方向过滤生效', byStance.hits.every((h) => h.stance === 'bearish'), JSON.stringify(byStance.hits.map((h) => h.stance)));
const bySection = await call('knowledge_search', { query: '渠道库存', sections: ['risk'] });
check('语义章节过滤生效', bySection.hits.every((h) => h.section === 'risk'), JSON.stringify(bySection.hits.map((h) => h.section)));

// ---- 3. 时间衰减：旧的结论排后面 ----
const decayed = await call('knowledge_search', { query: '渠道库存', halfLifeDays: 90 });
const scores = Object.fromEntries(decayed.hits.map((h) => [h.noteId, h.score]));
check(
  '时间衰减让旧结论分数更低',
  scores['view-600519'] > (scores['report-600519'] ?? 0),
  JSON.stringify(scores),
);

// ---- 4. 索引落盘 + 增量重建 ----
const searchIndexRaw = JSON.parse(await readFile(join(profile, 'pi', 'knowledge', 'search-index.json'), 'utf8'));
check('检索索引落盘且含倒排表', Object.keys(searchIndexRaw.postings ?? {}).length > 0, String(Object.keys(searchIndexRaw.postings ?? {}).length));
check('检索索引含语义块', (searchIndexRaw.chunks ?? []).length >= 3, String((searchIndexRaw.chunks ?? []).length));
const rebuilt = await call('knowledge_index_rebuild', {});
check('重建是增量的（复用块 > 0）', rebuilt.search?.reusedChunks > 0, JSON.stringify(rebuilt.search));

// ---- 5. UI：面板「知识空间」分组展示块级命中 ----
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
await kbItem.waitFor({ state: 'visible', timeout: 10000 });
await kbItem.evaluate((el) => el.click());
const panel = page.locator('.kb-panel');
await panel.waitFor({ state: 'visible', timeout: 20000 });
await panel.getByRole('textbox', { name: '搜索知识库' }).fill('渠道库存');
await page.waitForTimeout(1500);
const groupTitle = await panel.locator('.kb-panel__group-title').innerText().catch(() => '');
check('面板显示知识空间分组', /知识空间/.test(groupTitle), groupTitle);
const noteRows = await panel.locator('.kb-panel__row--note').allInnerTexts();
check('面板展示块级命中（标题 + 章节 + 片段）', noteRows.some((r) => r.includes('贵州茅台')), JSON.stringify(noteRows));
await page.screenshot({ path: 'release/kb2-search-panel.png' });
console.log('SHOT kb2-search-panel');

await app.close();
console.log('KB2_SHOTS_DONE', await realpath('release'));
console.log('KB2_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
