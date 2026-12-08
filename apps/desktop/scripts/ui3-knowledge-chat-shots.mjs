import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

/**
 * 知识页内对话（UI-3）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/ui3-knowledge-chat-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 本地假模型（OpenAI chat_completions SSE）：
 *  1) 知识工作区右栏切到「对话」，显示「仅知识检索」说明；
 *  2) 发送后宿主经 knowledge_assistant 起一次性会话，**工具面只含 ob_knowledge**
 *     （从假模型收到的 tools 校验，提案 / 读写工具都不在）；
 *  3) 上下文带上了当前笔记正文；回答流式回到面板；
 *  4) 回答里的 ```markdown 代码块给出「应用到当前笔记」，确认后真实写回磁盘。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'ui3-'));
const profile = join(temp, 'profile');
const vault = join(temp, '我的研究库');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(vault, '研报'), { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const notePath = join(vault, '研报', '贵州茅台.md');
await writeFile(
  notePath,
  `---
ticker: 600519.SH
---

# 贵州茅台 2025 年报

## 业绩

营收同比 +12%，毛利率 91%。

## 渠道

经销商库存 1.5 个月，动销转正。
`,
  'utf8',
);

/** 假模型：记录收到的请求（tools / messages），回一段带 ```markdown 改写的正文。 */
const requests = [];
const REWRITE = `# 贵州茅台 2025 年报

## 业绩

营收同比 +15%，毛利率 91.5%（口径已按最新财报更新）。

## 渠道

经销商库存降至 1.2 个月，动销持续转正。
`;
const server = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  try {
    requests.push(JSON.parse(body));
  } catch {
    requests.push({});
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: `已按你的要求改写这篇笔记：\n\n\`\`\`markdown\n${REWRITE}\`\`\`\n` });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui3-shots', main: 'bootstrap.cjs' }));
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
const toolNames = (request) => (request?.tools ?? []).map((t) => String(t?.function?.name ?? t?.name ?? ''));

try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  // 配置本地假模型（保存后成为默认模型）。
  await call('providers_save_provider', {
    provider: {
      id: 'ui3-fixture',
      providerKind: 'custom',
      label: 'UI3 Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'ui3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'ui3-fixture', displayName: 'fixture' } });

  // 选库（自动挂载 owner 可读写）。
  await call('knowledge_library_set_root', { path: vault });

  // 打开知识库工作区。
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.getByRole('menuitem', { name: '本地知识库', exact: true }).evaluate((el) => el.click());
  await page.locator('.kbw__toolbar').waitFor({ state: 'visible', timeout: 20000 });

  // 打开笔记，右栏切到「对话」。
  await page.locator('.kbw__tree-note', { hasText: '贵州茅台' }).first().click();
  await page.locator('.kbw__editor').waitFor({ state: 'visible', timeout: 10000 });
  await page.getByRole('button', { name: '知识助手对话' }).click();
  const chat = page.getByRole('region', { name: '知识助手' });
  await chat.waitFor({ state: 'visible', timeout: 10000 });
  check('右栏切到对话面板', (await chat.count()) === 1);
  check('面板标注「仅知识检索」', (await chat.getByText('仅知识检索').count()) === 1);
  await page.screenshot({ path: 'release/ui3-chat-open.png' });
  console.log('SHOT ui3-chat-open');

  // 发起对话（走快捷指令，避免输入法）。
  await chat.getByRole('button', { name: '润色改写这篇笔记' }).click();

  // 回答流式回到面板：出现「应用到当前笔记」说明代码块已被识别。
  const applyBtn = chat.getByRole('button', { name: '应用到当前笔记' });
  await applyBtn.waitFor({ state: 'visible', timeout: 30000 });
  const chatText = await chat.innerText();
  check('回答流式回到对话面板', chatText.includes('营收同比 +15%'), chatText.slice(0, 120));
  check('回答里的代码块给出「应用到当前笔记」', (await applyBtn.count()) === 1);

  // 校验真实宿主发起的模型请求：工具面只含只读知识工具，上下文带当前笔记。
  const request = requests.at(-1);
  const names = toolNames(request);
  check('知识助手工具面只含 ob_knowledge', names.length === 1 && names[0] === 'ob_knowledge', JSON.stringify(names));
  check('工具面不含提案 / 读写工具', !names.includes('ob_knowledge_propose') && !names.includes('read') && !names.includes('write'), JSON.stringify(names));
  const promptText = JSON.stringify(request?.messages ?? []);
  check('上下文带当前笔记路径', promptText.includes('研报/贵州茅台'), promptText.slice(0, 80));
  check('上下文带当前笔记正文', promptText.includes('营收同比 +12%'));
  await page.screenshot({ path: 'release/ui3-chat-answer.png' });
  console.log('SHOT ui3-chat-answer');

  // 应用到当前笔记：确认框 → 真实写回磁盘。
  await applyBtn.click();
  const confirm = page.getByRole('button', { name: '应用', exact: true });
  await confirm.waitFor({ state: 'visible', timeout: 10000 });
  await confirm.click();
  await page.waitForTimeout(1200);
  const onDisk = await readFile(notePath, 'utf8');
  check('确认后真实写回当前笔记', onDisk.includes('营收同比 +15%') && onDisk.includes('1.2 个月'), onDisk.slice(0, 80));
  check('写回保留了笔记结构', onDisk.includes('# 贵州茅台 2025 年报'), onDisk.slice(0, 40));

  // 重新打开确认编辑器显示新内容。
  await page.locator('.kbw__tree-note', { hasText: '贵州茅台' }).first().click();
  await page.waitForTimeout(600);
  check('编辑器显示应用后的正文', (await page.locator('.kbw__editor').inputValue()).includes('营收同比 +15%'));
  await page.screenshot({ path: 'release/ui3-chat-applied.png' });
  console.log('SHOT ui3-chat-applied');

  await app.close();
  console.log('UI3_SHOTS_DONE', await realpath('release'));
  console.log('UI3_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} finally {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
