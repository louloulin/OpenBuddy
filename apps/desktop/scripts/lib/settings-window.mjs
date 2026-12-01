/**
 * B0-3 设置窗口的走查辅助（20261130-buddy §8.3）。
 *
 * 桌面端「设置」现在开一个 900×680 的独立 BrowserWindow（`#/settings`）；浏览器预览或旧宿主
 * 仍是主窗口内的遮罩。两个形态都用 `.settings-modal` 标记，所以后续断言只换页面，不换选择器。
 */
export async function openSettings({ app, page, section }) {
  const before = new Set(app.windows());
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  let settingsPage = null;
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    settingsPage = app.windows().find((w) => !before.has(w) && w.url().includes('#/settings'));
    if (settingsPage) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (settingsPage) {
    await settingsPage.locator('.settings-modal').first().waitFor({ timeout: 20000 });
    if (section) await settingsPage.locator('.settings-modal nav').getByText(section, { exact: true }).first().click();
    return { page: settingsPage, separate: true };
  }
  // 遮罩回退：同一个 page。
  await page.locator('.settings-modal').first().waitFor({ timeout: 20000 });
  if (section) await page.getByText(section, { exact: true }).first().click();
  return { page, separate: false };
}

/** 关闭设置：独立窗口直接关；遮罩按 Esc / 关闭按钮。 */
export async function closeSettings({ mainPage, settingsPage, separate }) {
  if (separate) {
    await settingsPage.close().catch(() => {});
    return;
  }
  await mainPage.keyboard.press('Escape').catch(() => {});
}
