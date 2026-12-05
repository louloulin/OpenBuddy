// Real packaged-app probe for Computer Use (20261204-cu). Launches the app produced by
// `electron-builder --dir` with an isolated user-data directory and drives the settings commands
// through the renderer bridge, so the helper is resolved from the packaged Resources layout.
//
//   pnpm exec electron-builder --dir --publish never -c.directories.output=release/cu-verify
//   node apps/desktop/scripts/probe-computer-use-packaged.mjs [新版 OpenBuddy.app] [旧版 OpenBuddy.app]
import { _electron as electron } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const app = resolve(process.argv[2] ?? 'release/cu-verify/mac-arm64/OpenBuddy.app');
const previousApp = process.argv[3] ? resolve(process.argv[3]) : null;
const helperDir = join(app, 'Contents/Resources/agent-desktop');
const report = { packaged: { helperDir, files: existsSync(helperDir) ? readdirSync(helperDir) : [] }, steps: [], errors: [] };

for (const file of ['agent-desktop', 'agent-desktop-macos-helper']) {
  const path = join(helperDir, file);
  report.packaged[file] = existsSync(path) ? { executable: Boolean(statSync(path).mode & 0o111) } : null;
}
report.packaged.licenses = existsSync(join(helperDir, 'licenses')) ? readdirSync(join(helperDir, 'licenses')) : [];
// `codesign -dvv` prints the signature to stderr.
report.packaged.signature = (() => {
  const result = spawnSync('codesign', ['-dvv', join(helperDir, 'agent-desktop')], { encoding: 'utf8' });
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
})().split('\n').filter((line) => /^(Identifier|Authority|TeamIdentifier)=/.test(line)).map((line) => line.trim());

const userData = mkdtempSync(join(tmpdir(), 'openbuddy-cu-packaged-'));
async function withPackagedApp(path, run) {
  const instance = await electron.launch({
    executablePath: join(path, 'Contents/MacOS/OpenBuddy'),
    args: [`--user-data-dir=${userData}`],
    env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
    timeout: 120000,
  });
  try {
    const page = await instance.firstWindow({ timeout: 120000 });
    await page.waitForSelector('#root > *', { timeout: 120000 });
    const invoke = (command, payload = {}) => page.evaluate(([name, input]) => window.openbuddy.invoke(name, input), [command, payload]);
    await run(invoke, await instance.evaluate(({ app }) => app.getVersion()));
  } finally {
    const child = instance.process();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(15_000) });
      void instance.close().catch(() => {});
      await exited;
    }
  }
}

try {
  const upgradeGrant = 'com.apple.finder';
  let previousVersion;
  if (previousApp) {
    await withPackagedApp(previousApp, async (invoke, version) => {
      previousVersion = version;
      const before = await invoke('computer_use_status');
      if (before.enabled !== false || before.grants.length !== 0) throw new Error('expected a fresh profile');
      await invoke('computer_use_set_enabled', { enabled: true });
      const seeded = await invoke('computer_use_set_grant', { app: upgradeGrant, granted: true });
      if (!seeded.enabled || !seeded.grants.includes(upgradeGrant)) throw new Error('failed to save settings in the previous app');
    });
  }

  await withPackagedApp(app, async (invoke, version) => {
    const before = await invoke('computer_use_status');
    report.steps.push({ step: 'initial packaged status', status: before });
    if (previousApp) {
      if (version === previousVersion) throw new Error('upgrade probe requires two distinct app versions');
      if (!before.enabled || !before.grants.includes(upgradeGrant)) throw new Error('the upgrade lost computer use settings');
      report.steps.push({ step: 'upgrade preserved settings', from: previousVersion, to: version });
      await invoke('computer_use_set_grant', { app: upgradeGrant, granted: false });
    } else if (before.enabled !== false) {
      throw new Error('computer use must start disabled');
    }
    if (before.reason === 'binary_missing') throw new Error('the packaged app did not find its bundled agent-desktop');

    const enabled = await invoke('computer_use_set_enabled', { enabled: true });
    report.steps.push({ step: 'enable', status: enabled });
    if (enabled.enabled !== true) throw new Error('enabling failed');

    const apps = await invoke('computer_use_list_apps');
    report.steps.push({ step: 'list apps', count: apps.length });
    if (!apps.length) throw new Error('the packaged helper listed no applications');

    const targetApp = apps[0].name;
    const granted = await invoke('computer_use_set_grant', { app: targetApp, granted: true });
    report.steps.push({ step: 'grant first app', grants: granted.grants });
    if (!granted.grants.includes(targetApp.trim().toLowerCase())) throw new Error('granting app access failed');

    const revoked = await invoke('computer_use_set_grant', { app: targetApp, granted: false });
    report.steps.push({ step: 'revoke first app', grants: revoked.grants });
    if (revoked.grants.length !== 0) throw new Error('revoking app access failed');

    const stopped = await invoke('computer_use_stop');
    report.steps.push({ step: 'stop', ...stopped });
    if (stopped.stopped !== true) throw new Error('stopping failed');

    const skills = await invoke('skills_list');
    const names = JSON.stringify(skills).toLowerCase();
    report.steps.push({ step: 'bundled skill', present: names.includes('computer-use') });
    if (!names.includes('computer-use')) throw new Error('the bundled computer-use skill is missing from the packaged app');

    const off = await invoke('computer_use_set_enabled', { enabled: false });
    report.steps.push({ step: 'disable', status: off });
    if (off.enabled !== false) throw new Error('disabling failed');
  });
} catch (error) {
  report.errors.push(String(error));
}
console.log(JSON.stringify(report, null, 2));
process.exit(report.errors.length ? 1 : 0);
