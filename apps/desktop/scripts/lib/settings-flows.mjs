/** 设置相关的真机流程：magpie 本机网关预设。 */
export async function runSettingsFlows({ page, assert, checkpoint }) {
  // magpie：厂商预设里有「magpie（本机网关）」，选中后 Base URL 自动指向 127.0.0.1:3425/v1。
  await page.getByText('模型', { exact: true }).first().click();
  await page.getByRole('button', { name: '添加厂商' }).first().click();
  await page.getByRole('radiogroup', { name: '厂商类型' }).getByRole('radio', { name: 'magpie（本机网关）' }).click();
  const magpieBase = await page.getByPlaceholder('https://api.example.com/v1').inputValue();
  assert.equal(magpieBase, 'http://127.0.0.1:3425/v1');
  await page.screenshot({ path: 'release/ui-magpie-preset.png' });
  checkpoint('the magpie local-gateway preset fills the loopback base URL', { baseUrl: magpieBase });
  await page.keyboard.press('Escape');
  // Back to 安全中心 for the G2-1 tab assertions below.
  await page.getByText('安全中心', { exact: true }).first().click();
  await page.getByText('受保护路径', { exact: true }).waitFor();

  // G4-4: 手机接入面板——真实设备列表 + 推送测试；远程控制诚实禁用。
  await page.getByText('手机接入', { exact: true }).first().click();
  await page.getByText('我的手机', { exact: true }).waitFor({ timeout: 15000 });
  const pushBtn = page.getByRole('button', { name: '发送测试通知' });
  await pushBtn.click();
  await page.getByText('已在桌面弹出一条测试通知（若系统通知已开启）').first().waitFor({ timeout: 10000 });
  const remoteOff = page.getByRole('button', { name: '未开放' });
  assert.ok(await remoteOff.isDisabled(), 'remote control stays honestly disabled');
  await page.screenshot({ path: 'release/ui-mobile-access.png' });
  checkpoint('mobile access lists a real device, sends a test notification, keeps remote control disabled (G4-4)', {});

  // B0-1 文案清扫：记忆、智能体（含技能空态）、智能体邮箱页不暴露内部实现名。
  const leaked = /\bob_[a-z]|(?:^|[\s/.])pi\/|SKILL\.md/;
  const copyPages = {};
  for (const nav of ['记忆', '智能体', '智能体邮箱']) {
    await page.locator('.settings-modal nav').getByText(nav, { exact: true }).first().click();
    const panel = page.locator('.settings-modal__panel');
    await panel.waitFor();
    await page.waitForTimeout(300);
    const text = await panel.innerText();
    assert.equal(leaked.test(text), false, `${nav} page leaks an internal name: ${text.match(leaked)?.[0]}`);
    copyPages[nav] = text.length;
  }
  checkpoint('memory / agent / agent-mail settings copy hides ob_*, pi/ and SKILL.md (B0-1)', copyPages);

  // B0-2 / B0-9：设置行组件实测值（r=12、padding 12/16、标题 14/500、开关 34×20）。
  await page.locator('.settings-modal nav').getByText('个性化', { exact: true }).first().click();
  const rowSkin = await page.locator('.settings-modal__panel .setting-row').first().evaluate((el) => {
    const card = el.closest('.setting-group');
    const title = el.querySelector('.setting-row__title');
    const sw = el.querySelector('.ob-switch__track');
    const css = (node) => (node ? getComputedStyle(node) : null);
    return {
      cardRadius: card ? css(card).borderRadius : '',
      rowPadding: css(el).padding,
      titleFont: title ? css(title).fontSize : '',
      titleWeight: title ? css(title).fontWeight : '',
      switchSize: sw ? [css(sw).width, css(sw).height] : [],
    };
  });
  assert.match(rowSkin.cardRadius, /^12px/);
  assert.equal(rowSkin.rowPadding, '12px 16px');
  assert.equal(rowSkin.titleFont, '14px');
  assert.equal(rowSkin.titleWeight, '500');
  const switchSize = await page.locator('.settings-modal__panel .ob-switch__track').first().evaluate((el) => [getComputedStyle(el).width, getComputedStyle(el).height]);
  assert.deepEqual(switchSize, ['34px', '20px']);
  checkpoint('setting rows match WorkBuddy: card r12, padding 12/16, title 14/500, switch 34×20 (B0-2/B0-9)', { ...rowSkin, switchSize });

  await page.getByText('安全中心', { exact: true }).first().click();
  await page.getByText('受保护路径', { exact: true }).waitFor();
}
