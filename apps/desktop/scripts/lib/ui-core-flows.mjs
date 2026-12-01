// Baseline chat scenario for the Electron UI check (provider A/B, selection, quick QA, thinking,
// extensions, native image, queue, fork, delete/clear, window controls). Uses the page/app passed in
// and does NOT relaunch; the restart+restore steps stay in the main script.
export async function runCoreFlows({ port, page, app, call, send, choose, state, checkpoint, assert, requests, setSettingsOpen, clickStable, hoverUntil, waitForRequestCount, temp, join, writeFile, fixtureServer }) {
  const __unused = 0; // placeholder to keep destructuring explicit
  void __unused;
  await choose('Fixture A');
  await send('hello from fixture A');
  await page.getByText('fixture A answered', { exact: true }).first().waitFor({ timeout: 15000 });
  // This is an explicitly generated, isolated workspace; authorize via real UI.
  const trust = page.getByRole('button', { name: '信任', exact: true });
  if (await trust.isVisible()) await trust.click();
  assert.equal(requests.at(-1).provider, 'a'); assert.equal(requests.at(-1).model, 'shared-model');
  let actual = await state(); assert.equal(actual.providerId, 'fixture-a');
  checkpoint('provider A same slug sends actual request to A', { provider: actual.providerId, modelKey: actual.modelKey });
  await choose('Fixture B');
  actual = await state(); assert.equal(actual.providerId, 'fixture-b');
  await send('hello from fixture B');
  await page.getByText('fixture B answered', { exact: true }).first().waitFor({ timeout: 15000 });
  assert.equal(requests.at(-1).provider, 'b'); assert.equal(requests.at(-1).model, 'shared-model');
  checkpoint('provider B same slug sends actual request to B', { provider: actual.providerId, modelKey: actual.modelKey });
  await page.screenshot({ path: 'release/ui-composer.png' });
  // G1-22: a real selection inside the answer opens the floating toolbar; 引用 keeps a source.
  const selectedAnswer = await page.evaluate(() => {
    const answer = [...document.querySelectorAll('.turn__answer')].at(-1);
    const node = answer?.querySelector('p') ?? answer;
    if (!node) return false;
    const range = document.createRange(); range.selectNodeContents(node);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return selection.toString().trim().length > 0;
  });
  assert.equal(selectedAnswer, true, 'answer text is selectable');
  await page.getByRole('toolbar', { name: '选中文字操作' }).waitFor();
  await page.screenshot({ path: 'release/ui-selection-toolbar.png' });
  await page.getByRole('button', { name: '引用到输入框' }).click();
  await page.waitForFunction(() => document.querySelector('.wb-composer__input')?.value.includes('—— 来自'));
  const quoted = await page.locator('.wb-composer__input').inputValue();
  assert.match(quoted, /^> fixture B answered/);
  await page.locator('.wb-composer__input').fill('');
  checkpoint('selecting answer text quotes it with its source', { quoted: quoted.slice(0, 60) });

  // G1-16: `+ → 应用` lists what is really installed (here: nothing) and says so.
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await page.getByRole('menuitem', { name: '应用', exact: true }).hover();
  const appEmpty = page.getByText('还没有安装任何应用', { exact: true });
  await hoverUntil(page.getByRole('menuitem', { name: '应用', exact: true }), appEmpty);
  await page.screenshot({ path: 'release/ui-app-picker.png' });
  await page.keyboard.press('Escape');
  checkpoint('the app picker lists the installed applications and has an empty state', {});

  // G1-31: 快速问答 — the selected fragment is answered in its own session.
  await page.evaluate(() => {
    const answer = [...document.querySelectorAll('.turn__answer')].at(-1);
    const node = answer?.querySelector('p') ?? answer;
    if (!node) return;
    const range = document.createRange(); range.selectNodeContents(node);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.getByRole('toolbar', { name: '选中文字操作' }).waitFor();
  await page.getByRole('button', { name: '快速问答' }).click();
  await page.getByRole('dialog', { name: '快速问答' }).waitFor();
  const qaDialog = page.getByRole('dialog', { name: '快速问答' });
  await qaDialog.getByRole('textbox', { name: '快速问答的问题' }).fill('这段在说什么');
  const qaRequests = requests.length;
  await qaDialog.getByRole('button', { name: '提问' }).click();
  await page.waitForFunction(() => (document.querySelector('.quick-qa__answer')?.textContent ?? '').length > 0, undefined, { timeout: 30000 });
  const qaAnswer = (await page.locator('.quick-qa__answer').innerText()).trim();
  const qaSession = await page.evaluate(() => document.querySelector('.quick-qa')?.getAttribute('data-qa-session') ?? '');
  await page.evaluate((id) => { window.__qaExcluded = id; }, qaSession);
  assert.ok(requests.length > qaRequests, 'quick QA sent its own request');
  assert.ok(!qaAnswer.includes('MAGIC'), 'quick QA answered in its own session');
  await page.screenshot({ path: 'release/ui-quick-qa.png' });
  await qaDialog.getByRole('button', { name: '关闭快速问答' }).click();
  await qaDialog.waitFor({ state: 'hidden' });
  checkpoint('quick QA answers the quoted fragment in its own session', { answer: qaAnswer.slice(0, 40) });
  // 思考等级是一个药丸按钮（WorkBuddy 对齐），现收进「会话设置」胶囊，展开后才是等级列表。
  await setSettingsOpen(true);
  const thinkingPill = page.getByRole('button', { name: /思考等级/ });
  await clickStable(thinkingPill);
  await page.getByRole('option', { name: '高', exact: true }).click();
  await setSettingsOpen(false);
  actual = await state(); assert.equal(actual.thinkingLevel, 'high');
  const thinkingRequest = requests.length + 1;
  await send('check fixture reasoning request'); await waitForRequestCount(thinkingRequest);
  assert.equal(requests.at(-1).input.reasoning_effort, 'high');
  checkpoint('thinking changed through the actual pill and SDK request', { level: actual.thinkingLevel, reasoningEffort: requests.at(-1).input.reasoning_effort });
  await choose('Fixture C');
  await page.getByRole('alert').filter({ hasText: '模型切换失败' }).waitFor();
  actual = await state(); assert.equal(actual.providerId, 'fixture-b');
  assert.equal(requests.filter(r => r.provider === 'c').length, 0);
  await page.keyboard.press('Escape');
  checkpoint('failed switch preserves actual model and emits no C request', { provider: actual.providerId });

  // Authorize only a protocol-created native File. There is no generic path grant.
  const extensionPath = join(temp, 'fixture-extension.ts');
  await writeFile(extensionPath, `export default function(pi){
    pi.registerCommand('fixture-input',{handler:async(_args,ctx)=>{const answer=await ctx.ui.input('Fixture input','fixture answer');ctx.ui.notify(answer===undefined?'fixture input cancelled':'fixture input accepted');}});
    pi.registerCommand('fixture-select',{handler:async(_args,ctx)=>{const answer=await ctx.ui.select('Fixture select',['one','two']);ctx.ui.notify(answer===undefined?'fixture select cancelled':'fixture select '+answer);}});
  }`);
  await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'native-fixture-file'; document.body.append(input); });
  await page.locator('#native-fixture-file').setInputFiles(extensionPath);
  await page.evaluate(() => window.openbuddy.getPathForFile(document.querySelector('#native-fixture-file').files[0]));
  await call('agent_extensions_add', { path: extensionPath });
  await call('agent_extensions_set_enabled', { enabled: true });
  await send('/fixture-input');
  // §7.4: ctx.ui.input 现在渲染成输入卡上方的 DecisionDock 问题卡，而不是 region。
  const inputCard = page.getByTestId('composer-dock').locator('.decision-card--question').last();
  await inputCard.waitFor({ timeout: 15000 });
  await inputCard.getByRole('textbox', { name: 'Fixture input', exact: true }).fill('safe fixture answer');
  await inputCard.getByRole('button', { name: '提交', exact: true }).click();
  await inputCard.waitFor({ state: 'hidden' });
  checkpoint('extension input accepted through actual form', {});
  await send('/fixture-select');
  const selectCard = page.getByTestId('composer-dock').locator('.decision-card--question').last();
  await selectCard.waitFor({ timeout: 15000 });
  // select 变体只列选项（1–9/A–Z），取消用 Esc（onEscape → cancelled）。
  await selectCard.getByRole('button', { name: '1. one', exact: true }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await selectCard.waitFor({ state: 'hidden' });
  checkpoint('extension select cancelled through actual form', {});

  const badImagePath = join(temp, 'bad-crc.png');
  await writeFile(badImagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  await page.locator('#native-fixture-file').setInputFiles(badImagePath);
  await page.evaluate(() => window.openbuddy.getPathForFile(document.querySelector('#native-fixture-file').files[0]));
  const beforeBadImage = requests.length;
  await assert.rejects(call('agent_send', { sessionId: (await state()).sessionId, text: 'reject bad CRC', attachments: [{ path: badImagePath }] }), /invalid_image/);
  assert.equal(requests.length, beforeBadImage, 'corrupt image never reached provider');
  checkpoint('actual main decoder rejects corrupt PNG before provider request', {});
  const imagePath = join(temp, 'fixture-pixel.png');
  await writeFile(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64'));
  await page.locator('#native-fixture-file').setInputFiles(imagePath);
  await page.evaluate(() => {
    const transfer = new DataTransfer(); transfer.items.add(document.querySelector('#native-fixture-file').files[0]);
    document.querySelector('.wb-composer').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await page.getByText('fixture-pixel.png', { exact: true }).waitFor();
  const requestCount = requests.length;
  await send('inspect genuine native File drop');
  await page.waitForFunction(() => document.querySelector('.wb-composer__input')?.value === '');
  await waitForRequestCount(requestCount + 1);
  assert.ok(requests.length > requestCount, 'image sent a real fixture request');
  const imageMessage = requests.at(-1).input.messages.findLast(message => message.role === 'user');
  assert.ok(Array.isArray(imageMessage.content) && imageMessage.content.some(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,')), 'native File became actual image bytes in SDK request');
  checkpoint('DOM drop of genuine native File becomes SDK image bytes', { mimeType: 'image/png' });
  await send('__HOLD_FIXTURE__');
  await page.getByRole('button', { name: '停止生成', exact: true }).waitFor();
  await page.locator('.wb-composer__input').fill('fixture follow-up');
  await page.getByRole('radiogroup', { name: '排队模式' }).getByRole('radio', { name: '完成后发送' }).click();
  await page.getByRole('button', { name: '加入待发送队列', exact: true }).click();
  await page.getByRole('region', { name: '排队中的消息' }).getByText('fixture follow-up', { exact: true }).waitFor();
  await page.locator('.wb-composer__input').fill('fixture steering');
  await page.getByRole('radiogroup', { name: '排队模式' }).getByRole('radio', { name: '立即插话' }).click();
  await page.getByRole('button', { name: '加入待发送队列', exact: true }).click();
  await page.getByRole('region', { name: '排队中的消息' }).getByText('fixture steering', { exact: true }).waitFor();
  const queueSession = (await state()).sessionId;
  const queued = await call('agent_get_queue', { sessionId: queueSession });
  assert.deepEqual(queued.steering, ['fixture steering']); assert.deepEqual(queued.followUp, ['fixture follow-up']);
  await page.getByRole('button', { name: '全部撤回', exact: true }).click();
  await page.getByRole('region', { name: '排队中的消息' }).waitFor({ state: 'hidden' });
  assert.deepEqual(await call('agent_get_queue', { sessionId: queueSession }), { steering: [], followUp: [] });
  assert.equal(fixtureServer.hasHeld(), true); fixtureServer.releaseHeld();
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 30000 });
  checkpoint('actual composer queues steering and follow-up in Pi then clears both', {});
  const parent = await state();
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('button', { name: '复制会话', exact: true }).click();
  await page.waitForFunction(parentId => window.__modelStates.at(-1)?.sessionId !== parentId, parent.sessionId);
  const child = await state(); assert.notEqual(child.sessionId, parent.sessionId); assert.equal(child.providerId, parent.providerId); assert.equal(child.thinkingLevel, parent.thinkingLevel);
  await page.getByRole('button', { name: '编辑标题', exact: true }).click();
  await page.locator('.main-topbar__title-input').fill('Fixture fork child');
  await page.locator('.main-topbar__title-input').press('Enter');
  await page.getByText('Fixture fork child', { exact: true }).first().waitFor();
  checkpoint('actual topbar copy selects new session and retains provider/thinking', { parent: parent.sessionId, child: child.sessionId });

  // G1-27/G1-30: 删除该消息 / 清空上下文并新开 (真实 UI → 真实会话)。
  const promptsBefore = await page.locator('.msg--user').count();
  assert.ok(promptsBefore > 0, 'the copied session shows the copied prompts');
  await page.locator('.msg--user').first().hover();
  await page.screenshot({ path: 'release/ui-delete-message.png' });
  await page.getByRole('button', { name: '删除该消息', exact: true }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
  await page.waitForFunction(count => document.querySelectorAll('.msg--user').length === count - 1, promptsBefore);
  const afterDelete = await page.locator('.msg--user').count();
  assert.equal(afterDelete, promptsBefore - 1, 'deleting a message removes that prompt from the transcript');
  checkpoint('actual user message delete removes the turn from the transcript', { before: promptsBefore, after: afterDelete });
  // WorkBuddy 对齐：聊天页顶栏是「📁 空间 / 会话名」的面包屑。
  const crumb = await page.locator('.main-topbar__crumb').first().innerText().catch(() => '');
  assert.ok(crumb.includes('/'), 'the chat topbar shows the WorkBuddy breadcrumb');
  await page.screenshot({ path: 'release/ui-topbar-crumb.png', clip: { x: 0, y: 0, width: 1200, height: 90 } }).catch(() => {});

  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('button', { name: '清空上下文并新开', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '清空并重新开始', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.msg--user').length === 0);
  assert.equal(await page.locator('.msg--user').count(), 0, 'clearing the context empties the conversation');
  checkpoint('actual clear-context keeps the task and empties the conversation', {});

  await call('window_toggle_maximize');
  await page.waitForFunction(() => window.openbuddy.window.isMaximized());
  await call('window_toggle_maximize');
  await page.waitForFunction(async () => !await window.openbuddy.window.isMaximized());
  await call('window_minimize');
  const minimized = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMinimized()) return true;
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); resolve(true); };
      const timer = setTimeout(() => { window.removeListener('minimize', done); resolve(window.isMinimized()); }, 5000);
      window.once('minimize', done);
    });
  });
  assert.equal(minimized, true);
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].restore(); });
  checkpoint('actual BrowserWindow maximize and minimize controls', {});

  return { imagePath };
}
