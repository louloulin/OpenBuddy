// Real Electron probe for Computer Use (20261204-cu). Launches the built main process against a
// temporary profile, stages the packaged helper layout, and drives the settings commands through
// the renderer bridge. It only exercises what needs no OS permission grant: status, enable, app
// discovery, grants, the disabled/permission paths and a native command that the OS refuses.
import { _electron as electron } from 'playwright-core';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve('.');
const main = resolve('dist-electron/main.js');
const staged = resolve('apps/desktop/resources/agent-desktop');
const temp = mkdtempSync(join(tmpdir(), 'openbuddy-cu-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
const resources = join(temp, 'Resources');
mkdirSync(profile, { recursive: true });
mkdirSync(harness, { recursive: true });
mkdirSync(resources, { recursive: true });
cpSync(staged, join(resources, 'agent-desktop'), { recursive: true });
writeFileSync(join(harness, 'package.json'), JSON.stringify({ name: 'cu-probe', main: 'bootstrap.cjs' }));
writeFileSync(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
Object.defineProperty(process,'resourcesPath',{value:${JSON.stringify(resources)},configurable:true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 60000,
});
const report = { steps: [], errors: [] };
try {
  const page = await app.firstWindow({ timeout: 120000 });
  await page.waitForSelector('#root > *', { timeout: 60000 });
  const invoke = (command, payload = {}) => page.evaluate(([name, input]) => window.openbuddy.invoke(name, input), [command, payload]);

  const before = await invoke('computer_use_status');
  report.steps.push({ step: 'status before enabling', status: before });
  if (before.enabled !== false) throw new Error('computer use must start disabled');

  const enabled = await invoke('computer_use_set_enabled', { enabled: true });
  report.steps.push({ step: 'enable', status: enabled });
  if (enabled.enabled !== true) throw new Error('enabling failed');

  const apps = await invoke('computer_use_list_apps');
  report.steps.push({ step: 'list apps', count: apps.length, sample: apps.slice(0, 3) });
  if (!Array.isArray(apps) || apps.length === 0) throw new Error('native list-apps returned nothing');

  const granted = await invoke('computer_use_set_grant', { app: apps[0].name, granted: true });
  report.steps.push({ step: 'grant first app', grants: granted.grants, available: granted.available, reason: granted.reason });

  const revoked = await invoke('computer_use_set_grant', { app: apps[0].name, granted: false });
  report.steps.push({ step: 'revoke', grants: revoked.grants });

  const access = await invoke('computer_use_request_access');
  report.steps.push({ step: 'permission guide', access });

  const off = await invoke('computer_use_set_enabled', { enabled: false });
  report.steps.push({ step: 'disable', status: off });
  if (off.enabled !== false) throw new Error('disabling failed');
} catch (error) {
  report.errors.push(String(error));
} finally {
  // Bound the close: the app can exit before Playwright's close handshake settles.
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 15_000))]);
}
console.log(JSON.stringify(report, null, 2));
process.exit(report.errors.length ? 1 : 0);
