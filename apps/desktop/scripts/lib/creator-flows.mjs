/** 「用对话创建」真机流程 (20261130-buddy §7.2 入口 A / §10.2 第 3 条 / B2-3)。 */
const SLOT = '……';

async function openHub(page) {
  const more = page.getByRole('button', { name: /更多.*文件/ });
  if (await more.count()) {
    await more.first().hover();
    const item = page.getByRole('menuitem', { name: '专家·技能·连接器', exact: true });
    if (await item.count()) { await item.click(); return; }
  }
  await page.getByRole('button', { name: '专家·技能·连接器', exact: true }).first().click();
}

/** 首页输入框：胶囊 data-skill 正确，模板句已写入，选区正好覆盖「……」槽位。 */
async function assertChip(page, assert, skill, label) {
  const chip = page.locator(`.wb-composer__skill-chip[data-skill="${skill}"]`).first();
  await chip.waitFor({ timeout: 15000 });
  assert.ok((await chip.innerText()).includes(label), `skill chip shows ${label}`);
  const input = page.locator('.home textarea').first();
  await page.waitForFunction(
    (slot) => {
      const el = document.querySelector('.home textarea');
      return !!el && el.value.slice(el.selectionStart, el.selectionEnd) === slot;
    },
    SLOT,
    { timeout: 5000 },
  );
  const state = await input.evaluate((el) => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd }));
  assert.equal(state.value.slice(state.start, state.end), SLOT, 'cursor selects the …… slot');
  return state;
}

/** 移除胶囊、清空输入，避免影响后面的流程。 */
async function clearComposer(page, label) {
  const remove = page.getByRole('button', { name: `移除技能 ${label}` });
  if (await remove.count()) await remove.first().click();
  await page.locator('.home textarea').first().fill('');
}

export async function runCreatorFlows({ page, assert, checkpoint }) {
  await page.keyboard.press('Escape');

  // 技能页「添加 → 用对话创建」→ 首页 skill-creator 胶囊。
  await openHub(page);
  await page.getByRole('tab', { name: '技能', exact: true }).first().click();
  await page.getByRole('button', { name: /添加/ }).first().click();
  await page.getByRole('menuitem', { name: /用对话创建/ }).first().click();
  const skill = await assertChip(page, assert, 'skill-creator', '做技能');
  await page.screenshot({ path: 'release/ui-create-by-chat-skill.png' });
  await clearComposer(page, '做技能');
  checkpoint('skills 用对话创建 inserts the skill-creator chip with the cursor on the slot (§10.2-3)', skill);

  // 插件页「新建 ▾ → 用对话创建」→ 首页 plugin-creator 胶囊。
  await openHub(page);
  await page.getByRole('tab', { name: '插件', exact: true }).first().click();
  await page.locator('.ob-dd').filter({ hasText: '新建' }).first().getByRole('button', { name: /新建/ }).click();
  await page.getByRole('menu', { name: '新建' }).getByRole('menuitem', { name: /用对话创建/ }).first().click();
  const plugin = await assertChip(page, assert, 'plugin-creator', '做插件');
  await clearComposer(page, '做插件');
  checkpoint('plugins 新建 → 用对话创建 inserts the plugin-creator chip (§10.2-3)', plugin);
}
