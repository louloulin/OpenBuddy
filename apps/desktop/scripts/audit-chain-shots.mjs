import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * §5.4 #1 审计日志哈希链实机验收 + 截图。
 *
 *   node apps/desktop/scripts/audit-chain-shots.mjs
 *
 * 真机 Electron + 隔离 profile：
 *  1) 写两条 policy-change 审计事件，`security_audit_verify` 返回 ok 且链连续；
 *  2) 打开设置 → 安全中心 → 审计日志，界面显示「哈希链已通过」并截图；
 *  3) 直接在磁盘上篡改某条记录的字段（不重算 hash），再次校验必须 fail 并定位到行；
 *  4) 界面刷新后显示「发现断点 · hash-mismatch」并截图。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'audit-chain-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-audit-chain-shots', main: 'bootstrap.cjs' }));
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

const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
const until = async (predicate, timeoutMs = 20000) => {
  const end = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > end) throw Error('timeout');
    await new Promise((r) => setTimeout(r, 150));
  }
};

const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
  const call = (command, payload = {}) =>
    page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd });

  // 1) 两条策略变更 → 两条审计事件。
  await call('security_policy_set', { fileWriteAllow: [cwd], commandAllow: [], networkAllow: [] });
  await call('security_policy_set', { fileWriteAllow: [cwd, '/tmp/out'], commandAllow: ['npm run'], networkAllow: ['api.example.com'] });

  const listed = await call('security_audit_list', { limit: 50 });
  check('审计列表读到政策变更事件', (listed.events ?? []).some((event) => event.action === 'policy-change'), JSON.stringify((listed.events ?? []).map((e) => e.action)));

  const verified = await call('security_audit_verify', {});
  check('哈希链校验通过', verified.ok === true && verified.records >= 2, JSON.stringify({ ok: verified.ok, records: verified.records, files: verified.files?.length }));
  check('记录连续（sequence 从 1 递增）', verified.firstSequence === 1 && verified.lastSequence === verified.records, JSON.stringify({ first: verified.firstSequence, last: verified.lastSequence, records: verified.records }));
  check('每个分段都有 sha256 摘要', Object.keys(verified.fileSha256 ?? {}).length === (verified.files ?? []).length && Object.values(verified.fileSha256 ?? {}).every((v) => /^[0-9a-f]{64}$/.test(v)), JSON.stringify(verified.fileSha256));

  // 2) 设置页审计分区截图（正常状态）。
  const settingsWindowPromise = app.waitForEvent('window', { timeout: 20000 });
  await call('window_open_settings', { section: 'security' });
  const settings = await settingsWindowPromise;
  await settings.waitForLoadState('domcontentloaded');
  await settings.getByRole('tab', { name: '审计日志' }).click();
  await settings.getByText(/哈希链已通过/).waitFor({ state: 'visible', timeout: 20000 });
  await settings.waitForTimeout(500);
  await settings.screenshot({ path: 'release/audit-chain-ok.png' });
  console.log('SHOT audit-chain-ok');

  // 3) 磁盘篡改：改一条记录里的 reason，但不重算 hash。
  const auditDir = join(profile, 'pi', 'security', 'audit');
  await until(async () => {
    try {
      return (await readdir(auditDir)).some((name) => name.endsWith('.jsonl'));
    } catch {
      return false;
    }
  });
  const segmentName = (await readdir(auditDir)).filter((name) => name.endsWith('.jsonl')).sort()[0];
  const segmentPath = join(auditDir, segmentName);
  const original = await readFile(segmentPath, 'utf8');
  const lines = original.split('\n');
  const targetIndex = lines.findIndex((line) => line.trim());
  const record = JSON.parse(lines[targetIndex]);
  record.reason = 'tampered-for-test';
  lines[targetIndex] = JSON.stringify(record);
  await writeFile(segmentPath, lines.join('\n'), 'utf8');

  const tampered = await call('security_audit_verify', {});
  check('篡改后校验失败', tampered.ok === false, JSON.stringify({ ok: tampered.ok, brokenAt: tampered.brokenAt }));
  check('定位到被篡改的行且原因是 hash-mismatch', tampered.brokenAt?.line === targetIndex + 1 && tampered.brokenAt?.reason === 'hash-mismatch', JSON.stringify(tampered.brokenAt));
  check('断点文件就是被篡改的分段', (tampered.brokenAt?.file ?? '').endsWith(segmentName), tampered.brokenAt?.file);

  // 4) 界面刷新后显示断点并截图。
  await settings.getByRole('button', { name: '校验完整性' }).click();
  await settings.getByText(/发现断点/).waitFor({ state: 'visible', timeout: 20000 });
  await settings.waitForTimeout(400);
  const bodyText = await settings.locator('body').innerText();
  check('界面显示 hash-mismatch 断点', bodyText.includes('hash-mismatch') && bodyText.includes('发现断点'), bodyText.slice(0, 240));
  await settings.screenshot({ path: 'release/audit-chain-broken.png' });
  console.log('SHOT audit-chain-broken');

  await app.close();
  console.log('AUDIT_CHAIN_SHOTS_DONE', await realpath('release'));
  console.log('AUDIT_CHAIN_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('AUDIT_CHAIN_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
}
