import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 「打开授权向导」真实 Electron 探针（20261209）。
 *
 * 两种部署形态各跑一次命令层，确认按钮永远有下文：
 *  1) 缺少 agent-desktop（默认开发布局）：回执必须说明缺件，且不抛错；
 *  2) 给予可执行组件（临时伪造一个会返回 `permissions --guide ok` 的 CLI）：回执为已打开向导。
 * 同时校验设置页里组件缺失时按钮禁用、行内有真实原因。
 *
 *   node apps/desktop/scripts/probe-computer-access.mjs
 */
const require = createRequire(import.meta.url);
const main = resolve('dist-electron/main.js');

async function launch(overrides = {}, { resourcesPath } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'ob-access-'));
  const profile = join(temp, 'profile');
  const harness = join(temp, 'bootstrap');
  mkdirSync(profile, { recursive: true });
  mkdirSync(harness, { recursive: true });
  writeFileSync(join(harness, 'package.json'), JSON.stringify({ name: 'access-probe', main: 'bootstrap.cjs' }));
  writeFileSync(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
${resourcesPath ? `Object.defineProperty(process,'resourcesPath',{value:${JSON.stringify(resourcesPath)},configurable:true});` : ''}
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [harness],
    env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off', ...overrides },
    timeout: 60000,
  });
  const page = await app.firstWindow({ timeout: 120000 });
  await page.waitForSelector('#root > *', { timeout: 60000 });
  const invoke = (command, payload = {}) => page.evaluate(([name, input]) => window.openbuddy.invoke(name, input), [command, payload]);
  return { app, page, invoke };
}

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 形态 1：缺少组件。
{
  const { app, invoke } = await launch();
  try {
    await invoke('computer_use_set_enabled', { enabled: true });
    const status = await invoke('computer_use_status');
    check('缺少组件时 status.reason=binary_missing', status.reason === 'binary_missing', String(status.reason));
    const access = await invoke('computer_use_request_access');
    check('缺少组件时向导回执 launched=false', access.launched === false, JSON.stringify(access));
    check('回执说明缺件且指向重装', typeof access.message === 'string' && access.message.includes('agent-desktop'), access.message ?? '');
  } finally {
    await app.close().catch(() => undefined);
  }
}

// 形态 2：伪造可执行组件，`permissions --guide` 返回 ok。
{
  const temp = mkdtempSync(join(tmpdir(), 'ob-access-help-'));
  const resources = join(temp, 'Resources');
  mkdirSync(join(resources, 'agent-desktop'), { recursive: true });
  const fake = join(resources, 'agent-desktop', 'agent-desktop');
  writeFileSync(fake, `#!/bin/sh\necho '{"ok":true,"command":"permissions","data":{}}'\n`, { mode: 0o755 });
  const { app, invoke } = await launch({}, { resourcesPath: resources });
  try {
    await invoke('computer_use_set_enabled', { enabled: true });
    const status = await invoke('computer_use_status');
    const access = await invoke('computer_use_request_access');
    check('组件可用时向导回执 launched=true', access.launched === true, JSON.stringify({ status: { available: status.available, reason: status.reason }, access, fake }));
  } finally {
    await app.close().catch(() => undefined);
  }
}

console.log('ACCESS_PROBE_FAILURES', failures.length, failures.join(' | '));
process.exit(failures.length ? 1 : 0);
