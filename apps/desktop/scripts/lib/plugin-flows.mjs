/** 插件页与技能页首屏的真机流程 (20261130-buddy B1-6 / B1-12)。 */
async function openHub(page) {
  const more = page.getByRole('button', { name: /更多.*文件/ });
  if (await more.count()) {
    await more.first().hover();
    const item = page.getByRole('menuitem', { name: '专家·技能·连接器', exact: true });
    if (await item.count()) { await item.click(); return; }
  }
  await page.getByRole('button', { name: '专家·技能·连接器', exact: true }).first().click();
}

export async function runPluginFlows({ page, assert, checkpoint }) {
  // 前面的流程可能留着弹窗或菜单。
  await page.keyboard.press('Escape');
  await openHub(page);

  // B1-12：插件页三段页签 + 已安装分组；可信扩展/能力包面板并入页底。
  await page.getByRole('tab', { name: '插件', exact: true }).first().click();
  for (const label of ['已安装', '市场', '我创建的']) {
    await page.getByRole('tab', { name: label, exact: true }).first().waitFor({ timeout: 15000 });
  }
  await page.getByRole('button', { name: /新建/ }).first().waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'release/ui-plugins.png' });
  const groups = await page.locator('.pl-group').count();
  checkpoint('plugins page shows 已安装 / 市场 / 我创建的 with grouped installs (B1-12)', { groups });

  // B1-6：技能页首屏直接展示内置技能，「添加」菜单四项，不弹目录选择。
  await page.getByRole('tab', { name: '技能', exact: true }).first().click();
  const add = page.getByRole('button', { name: /添加/ }).first();
  await add.waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('选择技能目录').count(), 0, 'skills page must not ask for a catalog folder on first open');
  await add.click();
  const items = await page.getByRole('menuitem').allInnerTexts();
  for (const label of ['查找', '上传 zip', '用对话创建', '从文件夹导入']) {
    assert.ok(items.some((t) => t.includes(label)), `skills add menu lists ${label}`);
  }
  await page.screenshot({ path: 'release/ui-skills-add.png' });
  await page.keyboard.press('Escape');
  // B0-1：技能页（含空态）不暴露内部实现名。
  const skillsText = await page.locator('body').innerText();
  const leaked = /\bob_[a-z]|(?:^|[\s/.])pi\/|SKILL\.md/.exec(skillsText);
  assert.equal(leaked, null, `skills page leaks an internal name: ${leaked?.[0]}`);
  checkpoint('skills page opens on built-in skills with the 添加 menu (B1-6)', { items: items.length });
}
