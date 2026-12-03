/**
 * 20261202-buddy 第 8 轮：UI 细节收口的真机断言。
 *
 * 1. 首页权限模式的紧凑态（C3-1）——不能只剩一个孤立图标，必须有可见标签与完整可访问名。
 * 2. 资料库记忆页的左基线——标题 / 工具条 / 列表同一条左基线；三个页签外壳不叠加内边距。
 *
 * 抽成模块而不是继续堆在 electron-ui-check.mjs 里：后者已接近 600 行文件上限。
 */
export async function assertCompactPermission({ page, assert, checkpoint }) {
  const perm = page.locator('.wb-composer-meta [aria-label^="权限模式"]').first();
  await perm.waitFor({ state: 'visible', timeout: 15000 });
  const permInfo = {
    text: (await perm.innerText()).trim(),
    aria: await perm.getAttribute('aria-label'),
  };
  assert.ok(permInfo.text.length > 0, '首页权限触发按钮不能只有图标，必须有可见文字');
  assert.match(permInfo.aria ?? '', /^权限模式：/, `权限按钮应带完整可访问名，实测 ${permInfo.aria}`);
  checkpoint('C3-1 the compact permission trigger keeps a visible label and an accessible name', permInfo);
}

/** 资料库：记忆页左基线与三个页签的内边距叠加。 */
export async function assertLibraryAlignment({ page, assert, checkpoint }) {
  await page.locator('nav, aside').first().getByText('资料库', { exact: false }).first().click();
  // 等到「记忆」页的外壳（带 --memory 修饰类）真正挂上，再量几何。
  // 只等 toolbar 出现不够：切换瞬间可能量到上一个页签还在的旧布局。
  await page.locator('.resources-panel.resources-panel--memory .resources-panel__toolbar').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(400);
  const align = await page.evaluate(() => {
    const left = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().left) : null; };
    return {
      title: left('.resources-panel--memory .resources-panel__title'),
      toolbar: left('.resources-panel--memory .resources-panel__toolbar'),
      list: left('.resources-panel--memory .resources-panel__list'),
      toolbarPadding: (() => { const el = document.querySelector('.resources-panel--memory .resources-panel__toolbar'); return el ? getComputedStyle(el).padding : null; })(),
    };
  });
  assert.equal(align.toolbar, align.title, `资料库工具条应与标题同左基线（标题 ${align.title} / 工具条 ${align.toolbar} / padding ${align.toolbarPadding}）`);
  assert.equal(align.list, align.title, `资料库列表应与标题同左基线（标题 ${align.title} / 列表 ${align.list}）`);
  for (const tabName of ['我的文件', '知识库', '记忆']) {
    await page.getByRole('tab', { name: tabName, exact: true }).click();
    await page.waitForTimeout(400);
    const pad = await page.evaluate(() => getComputedStyle(document.querySelector('.resources-panel')).padding);
    assert.equal(pad, '0px', `资料库外壳不应统一加 padding（会与子面板叠加），实测 ${tabName}: ${pad}`);
  }
  await page.getByRole('tab', { name: '记忆', exact: true }).click();
  checkpoint('资料库记忆页：标题/工具条/列表同左基线，三个页签无内边距叠加', align);
}
