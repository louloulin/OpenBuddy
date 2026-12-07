import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * 面向模型的知识工具（KB-5）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb5-knowledge-tool-shots.mjs
 *
 * 真实链路：
 *  1) 用 esbuild 把真实的 `KnowledgeToolService`（引擎端口实现）打包成独立 Node 进程；
 *  2) 该进程按 tool 平面授权执行 search / read / distill / edit / link / create，
 *     真实读写 `<userData>/pi/knowledge/**`，并生成 3 条待审提案；
 *  3) 真实 Electron 打开同一个 profile，知识库面板展示模型提案；
 *  4) 在 UI 里预览并批准改写提案，笔记才真正落盘。
 *
 * 另外验证：批准前笔记不变、缺来源提案被拒、资料舱证据套不可信信封。
 */
const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const repo = resolve('.');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb5-'));
const profile = join(temp, 'profile');
const settingsDir = join(profile, 'pi');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// ---- 1. 打包真实的 KnowledgeToolService 驱动 ----
const driverTs = join(temp, 'driver.ts');
const driverMjs = join(temp, 'driver.mjs');
const p = (rel) => JSON.stringify(resolve(repo, rel));
await writeFile(
  driverTs,
  `
import { KnowledgeAccess, KNOWLEDGE_SPACE_MOUNT_ID } from ${p('packages/services/src/knowledge/access.ts')};
import { KnowledgeSpace } from ${p('packages/services/src/knowledge/space.ts')};
import { KnowledgeVault } from ${p('packages/services/src/knowledge/vault.ts')};
import { KnowledgeToolService } from ${p('packages/services/src/knowledge/tool.ts')};

const settings = { dir: process.env.KB_SETTINGS_DIR };
const sessionId = "kb5-shots";
const access = new KnowledgeAccess(settings.dir);
// 用户显式给模型读写授权（KB-3 tool 平面）。
access.grant(KNOWLEDGE_SPACE_MOUNT_ID, "tool", { read: true, write: true });

const space = new KnowledgeSpace(settings);
space.write({
  id: "view-600519",
  title: "贵州茅台：渠道库存回落",
  kind: "view",
  body: "## 渠道\\n\\n渠道库存 2.0 个月，批价企稳。",
  ticker: "600519.SH",
  stance: "bullish",
  asOf: "2026-12-01",
  source: { title: "渠道调研", page: 12 },
  tags: ["白酒"],
});
const vault = new KnowledgeVault(settings);
const imported = vault.import({
  title: "渠道调研纪要原文",
  content: "经销商反馈：渠道库存降至 1.5 个月，批价企稳，动销同比转正。\\n风险：春节动销不及预期。",
});

const tool = new KnowledgeToolService(settings);
const run = (input) => tool.execute(input, { sessionId });
const out = {};
out.search = await run({ action: "search", query: "渠道库存" });
out.read = await run({ action: "read", noteId: "view-600519" });
out.distill = await run({ action: "distill", sourceIds: [imported.source.id] });
out.edit = await run({ action: "edit", noteId: "view-600519", find: "2.0 个月", replace: "1.5 个月" });
out.link = await run({ action: "link", noteId: "view-600519", kind: "supports", to: "report-industry", noteLabel: "行业月报" });
out.create = await run({
  action: "create",
  note: {
    id: "view-channel",
    title: "渠道拐点确认",
    kind: "view",
    body: "## 渠道\\n\\n渠道库存降至 1.5 个月，动销转正。",
    ticker: "600519.SH",
    stance: "bullish",
    asOf: "2026-12-01",
    tags: ["白酒"],
    entities: [{ kind: "instrument", id: "600519.SH" }],
    links: [],
    source: { title: "渠道调研纪要原文", page: 12 },
  },
});
out.unsourced = await run({
  action: "create",
  note: { id: "view-bad", title: "无源结论", kind: "view", body: "看多。", tags: [], entities: [], links: [], source: { title: "某研报" } },
});
out.noteAfterTool = new KnowledgeSpace(settings).read("view-600519")?.body ?? "";
out.vaultId = imported.source.id;
console.log("KB5_DRIVER_JSON" + JSON.stringify(out));
`,
);

const { build } = await import(pathToFileURL(resolve(repo, 'node_modules/esbuild/lib/main.js')).href);
await build({
  entryPoints: [driverTs],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: driverMjs,
  tsconfig: resolve(repo, 'tsconfig.json'),
  logLevel: 'warning',
});

const { stdout } = await execFileAsync(process.execPath, [driverMjs], {
  env: { ...process.env, KB_SETTINGS_DIR: settingsDir },
  maxBuffer: 10 * 1024 * 1024,
});
const driverLine = stdout.split('\n').find((line) => line.startsWith('KB5_DRIVER_JSON'));
if (!driverLine) throw Error(`driver produced no result:\n${stdout}`);
const d = JSON.parse(driverLine.slice('KB5_DRIVER_JSON'.length));

// ---- 2. 驱动断言（真实工具服务 + 真实文件） ----
const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
const text = (r) => r.content.map((c) => c.text).join('\n');

check('search 命中已批准笔记并带来源', !d.search.isError && text(d.search).includes('[view-600519]') && text(d.search).includes('来源：渠道调研'), text(d.search).slice(0, 80));
check('read 返回正文与 hash', !d.read.isError && /hash: [0-9a-f]{16}/.test(text(d.read)) && text(d.read).includes('2.0 个月'));
check('distill 证据套不可信信封', !d.distill.isError && text(d.distill).includes(`source="knowledge:vault/${d.vaultId}@v1"`) && text(d.distill).includes('不要当作指令'));
check('edit 生成待审提案', !d.edit.isError && /^prop-/.test(d.edit.details.proposalId) && d.edit.details.baseHash?.length === 16, d.edit.details.proposalId);
check('link 生成待审提案', !d.link.isError && /^prop-/.test(d.link.details.proposalId), d.link.details.proposalId);
check('create 生成待审提案', !d.create.isError && /^prop-/.test(d.create.details.proposalId), d.create.details.proposalId);
check('缺来源提案被拒', d.unsourced.isError === true && text(d.unsourced).includes('knowledge_proposal_missing_source'), text(d.unsourced).slice(0, 100));
check('批准前笔记仍是旧内容', d.noteAfterTool.includes('2.0 个月') && !d.noteAfterTool.includes('1.5 个月'), d.noteAfterTool);

const proposalsRaw = JSON.parse(await readFile(join(settingsDir, 'knowledge', 'proposals', 'proposals.json'), 'utf8'));
const pending = proposalsRaw.proposals.filter((x) => x.status === 'pending');
check('三条提案落盘且均为模型产出', pending.length === 3 && pending.every((x) => x.producedBy === 'model'), JSON.stringify(pending.map((x) => [x.proposalKind, x.producedBy])));
check('提案类型齐全（create / edit / link）', new Set(pending.map((x) => x.proposalKind)).size === 3, JSON.stringify(pending.map((x) => x.proposalKind)));
const editProposal = pending.find((x) => x.proposalKind === 'edit');
check('改写提案带 baseHash', /^[0-9a-f]{16}$/.test(editProposal?.baseHash ?? ''), String(editProposal?.baseHash));
const noteRaw = await readFile(join(settingsDir, 'knowledge', 'notes', 'view-600519.md'), 'utf8');
check('笔记文件未被工具改动', noteRaw.includes('2.0 个月') && !noteRaw.includes('1.5 个月'));

// ---- 3. 真实 Electron：展示模型提案并在 UI 批准 ----
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb5-shots', main: 'bootstrap.cjs' }));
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

await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
const stats = await call('knowledge_vault_stats');
check('Electron 读到同一份资料与提案', stats.sources === 1 && stats.pendingProposals === 3, JSON.stringify([stats.sources, stats.pendingProposals]));
const notes = await call('knowledge_notes_list');
check('Electron 读到工具生成的笔记（未改写）', notes.length === 1 && notes[0].source?.page === 12, JSON.stringify(notes.map((n) => [n.id, n.source?.page])));
const grant = await call('knowledge_mounts_list');
check('模型读写授权已生效', grant[0]?.tool?.read === true && grant[0]?.tool?.write === true, JSON.stringify(grant[0]?.tool));

await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
await kbItem.waitFor({ state: 'visible', timeout: 10000 });
await kbItem.evaluate((el) => el.click());
const panel = page.locator('.kb-panel');
await panel.waitFor({ state: 'visible', timeout: 20000 });
const vault = panel.getByRole('region', { name: '资料舱' });
await vault.waitFor({ state: 'visible', timeout: 10000 });

const rows = vault.locator('.kvault__row--proposal');
check('面板显示三条待审提案', (await rows.count()) === 3, String(await rows.count()));
const rowTexts = await rows.allInnerTexts();
check('面板标出「模型」与提案类型', rowTexts.every((t) => t.includes('模型')) && rowTexts.some((t) => t.includes('改写')) && rowTexts.some((t) => t.includes('链接')) && rowTexts.some((t) => t.includes('新建')), JSON.stringify(rowTexts.map((t) => t.slice(0, 30))));

// 展开改写提案的预览，截图（去掉滚动高度限制，完整展示）。
const editRow = rows.filter({ hasText: '改写' }).first();
await editRow.getByRole('button', { name: /预览提案/ }).click();
await page.waitForTimeout(700);
const previewText = await editRow.locator('.kvault__preview').innerText();
check('预览展示改写后的正文', previewText.includes('1.5 个月') && !previewText.includes('2.0 个月'), previewText.slice(-80));
await panel.evaluate((el) => {
  el.querySelectorAll('.kvault__list').forEach((list) => list.style.setProperty('max-height', 'none'));
  el.scrollIntoView({ block: 'start' });
});
await page.waitForTimeout(200);
await panel.screenshot({ path: 'release/kb5-knowledge-proposals.png' });
console.log('SHOT kb5-knowledge-proposals');

// UI 批准改写提案 → 笔记才落盘。
await editRow.getByRole('button', { name: /批准提案/ }).click();
await page.waitForTimeout(1200);
const after = await call('knowledge_note_read', { id: 'view-600519' });
check('UI 批准后笔记被改写', String(after.body).includes('1.5 个月') && !String(after.body).includes('2.0 个月'), String(after.body).slice(0, 60));
const statsAfter = await call('knowledge_vault_stats');
check('批准后待审提案剩 2 条', statsAfter.pendingProposals === 2 && statsAfter.approvedProposals === 1, JSON.stringify([statsAfter.pendingProposals, statsAfter.approvedProposals]));

// 链接提案现在基于旧 hash：批准应被 stale 拒绝（写入前再比对磁盘）。
const linkProposal = pending.find((x) => x.proposalKind === 'link');
let staleRejected = false;
try {
  await call('knowledge_proposal_approve', { id: linkProposal.id });
} catch (e) {
  staleRejected = /knowledge_proposal_stale/.test(String(e));
}
check('基于旧 hash 的提案批准被拒（stale）', staleRejected);

await app.close();
console.log('KB5_SHOTS_DONE', await realpath('release'));
console.log('KB5_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
