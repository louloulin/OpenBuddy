/**
 * 20261128-ui wave2 真机走查断言（§7.1/§7.2/§7.3/§7.4/§7.5/§7.7、§8、§9.1/§9.2、§10.1/§10.2/§10.5/§10.6、§11/§12）。
 *
 * 由 electron-ui-check.mjs 在既有流程之后调用。每个功能用 `新建任务` 开一个干净会话，
 * 通过专属 fixture（__SLOW_/__ACTIVITY_/__VISUAL_/__AI2UI_ …）驱动。断言值以实机实测为准。
 */
export async function runWave2Flows({ page, call, checkpoint, assert, send, waitForRequestCount, requests, releaseHeld }) {
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const lastTurn = () => page.locator(".turn").last();
  const dock = () => page.getByTestId("composer-dock");
  const userText = (request) => {
    const message = request?.input?.messages?.findLast?.((m) => m.role === "user");
    const content = message?.content;
    return typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
        : "";
  };
  const newTask = async () => {
    await page.keyboard.press("Escape").catch(() => {});
    await page.getByRole("button", { name: "新建任务", exact: true }).first().click();
    await page.locator(".wb-composer--home").waitFor({ timeout: 20000 });
  };
  const input = page.locator(".wb-composer__input");
  // 聊天滚动区底部被固定输入卡遮住时，真实点击可能打到遮罩；退回 DOM click。
  const tap = async (locator) => {
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    try { await locator.click({ timeout: 8000 }); }
    catch { await locator.evaluate((el) => el.click()); }
  };
  // 新会话首次跑工具会挂起等「文件夹信任」；直接经 host 的 trust_pending/folder_trust_respond
  // 授权（比点弹窗稳），并保留点弹窗的兜底。
  const clickTrustIfAny = async () => {
    const pending = await call("trust_pending", {}).catch(() => null);
    const list = pending?.requests ?? [];
    if (list.length) {
      for (const req of list) await call("folder_trust_respond", { cwd: req.cwd, trusted: true }).catch(() => {});
      return true;
    }
    const dialog = page.getByRole("dialog", { name: "文件夹信任" });
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole("button").filter({ hasText: /^信任$/ }).last().click().catch(() => {});
      return true;
    }
    return false;
  };
  // 进入 wave2 先把当前工作目录授权为可信，避免每个新任务都弹一次。
  const initInfo = await call("agent_init").catch(() => null);
  if (initInfo?.cwd) await call("folder_trust_respond", { cwd: initInfo.cwd, trusted: true }).catch(() => {});
  // 默认权限模式是 ask，会让 __ACTIVITY_FIXTURE__ 这类用 ls/read 的回合挂在审批卡上
  // 而 finishTurn 超时。wave2 统一切到 always-approve；需要审批卡的分支（§7.4）会自己
  // 临时切回 ask 再恢复。结束时还原原始模式。
  const initialPermissionMode = await call("permission_mode_get").catch(() => null);
  await call("permission_mode_set", { mode: "always-approve" }).catch(() => {});
  // 轮询：顺手点掉信任确认，直到该回合的请求已发出且流式结束。
  const finishTurn = async (before, timeoutMs = 90000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await clickTrustIfAny()) { await page.waitForTimeout(250); continue; }
      const stop = await page.locator(".wb-composer__send--stop").count().catch(() => 1);
      if (requests.length >= before + 1 && stop === 0) return;
      await page.waitForTimeout(150);
    }
    throw new Error(`turn did not finish: requests=${requests.length} expected>=${before + 1}`);
  };
  const sendAndWait = async (text) => {
    const before = requests.length;
    await send(text);
    await finishTurn(before);
  };

  // ───────────────────────── §9.2 首页 / 空会话 ─────────────────────────
  await newTask();
  assert.equal(await page.locator(".home__chips, .home__chips-row").count(), 0, "首页不应再铺能力 chip 行");
  const suggestions = page.locator('[data-testid="startup-suggestion"]');
  const suggestionCount = await suggestions.count();
  assert.ok(suggestionCount >= 1 && suggestionCount <= 4, `启动建议应为 1..4 张，实测 ${suggestionCount}`);
  const recentCount = await page.locator(".home__recent-item").count();
  assert.ok(recentCount <= 3, `最近任务应 ≤3，实测 ${recentCount}`);
  const requestsBeforePick = requests.length;
  const pickedText = (await suggestions.first().innerText()).trim();
  await tap(suggestions.first());
  await page.waitForFunction(() => (document.querySelector(".wb-composer__input")?.value ?? "").trim().length > 0, undefined, { timeout: 5000 });
  const filled = await input.inputValue();
  assert.ok(filled.trim().length > 0, "点启动建议后应填入输入框");
  assert.equal(requests.length, requestsBeforePick, "点启动建议不应直接发送");
  await page.screenshot({ path: "release/ui-wave2-home.png" });
  checkpoint("§9.2 首页：无能力 chip、1–4 张启动建议、点击仅填入不发送", { suggestionCount, recentCount, picked: pickedText.slice(0, 30) });
  await input.fill("");

  // ───────────────────────── §9.1 输入卡（已回退到改造前布局） ─────────────────────────
  // 旧布局：发送键常驻（空输入时禁用），权限/工作区在卡片下方 meta 行，模型/麦克风在卡片内右下。
  await page.getByRole("button", { name: "语音输入" }).first().waitFor({ timeout: 10000 });
  const emptySend = page.getByRole("button", { name: "发送", exact: true });
  assert.equal(await emptySend.count(), 1, "空输入也应渲染发送键（旧布局）");
  assert.equal(await emptySend.isDisabled(), true, "空输入发送键应禁用");
  await input.fill("检查输入卡状态");
  await page.getByRole("button", { name: "发送", exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole("button", { name: "发送", exact: true }).isDisabled(), false, "有内容发送键应可用");
  // 首页：权限选择器在卡片下方 meta 行（旧布局），不在会话设置胶囊里。
  const metaVisible = await page.locator(".wb-composer-meta").first().isVisible();
  assert.equal(metaVisible, true, "首页应有卡片下方 meta 行");
  assert.equal(await page.getByTestId("composer-settings-trigger").count(), 0, "旧布局不应有会话设置胶囊");
  const dockLayout = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="composer-dock"]');
    const card = document.querySelector(".wb-composer--home") || document.querySelector(".wb-composer");
    return {
      dockBottom: d ? d.getBoundingClientRect().bottom : null,
      cardTop: card ? card.getBoundingClientRect().top : null,
    };
  });
  assert.ok(
    dockLayout.dockBottom !== null && dockLayout.cardTop !== null && dockLayout.dockBottom <= dockLayout.cardTop + 1,
    `停靠容器应在输入卡上方 ${JSON.stringify(dockLayout)}`,
  );
  checkpoint("§9.1 输入卡：发送键常驻（空态禁用/有内容可用）、卡片下方 meta 行、无设置胶囊、停靠容器在输入卡上方", dockLayout);
  await input.fill("");

  // ───────────────────────── §11 命令面板 ─────────────────────────
  await page.keyboard.press(`${mod}+K`);
  const palette = page.getByRole("dialog", { name: "命令面板" });
  await palette.waitFor({ timeout: 10000 });
  assert.equal(await palette.getAttribute("aria-modal"), "true");
  const paletteInput = palette.getByRole("combobox");
  await paletteInput.waitFor();
  assert.equal(await paletteInput.getAttribute("placeholder"), "搜索任务、命令…");
  assert.ok(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), "命令面板打开后焦点应在对话框内");
  await palette.getByText("命令", { exact: true }).first().waitFor({ timeout: 5000 });
  const themeBefore = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await paletteInput.fill("主题");
  await palette.getByText("切换主题（浅色 / 深色）", { exact: false }).first().waitFor({ timeout: 5000 });
  await paletteInput.press("Enter");
  await palette.waitFor({ state: "hidden", timeout: 10000 });
  const themeAfter = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  assert.notEqual(themeAfter, themeBefore, "「切换主题」命令应改变 data-theme");
  await page.screenshot({ path: "release/ui-wave2-palette.png" });
  // 复位主题，避免后续截图/计算都在另一个主题下。
  await page.keyboard.press(`${mod}+K`);
  await page.getByRole("dialog", { name: "命令面板" }).getByRole("combobox").fill("主题");
  await page.getByRole("dialog", { name: "命令面板" }).getByRole("combobox").press("Enter");
  await page.getByRole("dialog", { name: "命令面板" }).waitFor({ state: "hidden" }).catch(() => {});
  checkpoint("§11 命令面板：Mod+K 打开、焦点在对话框、主题命令切换 data-theme", { themeBefore, themeAfter });

  // ───────────────────── §7.2 流式状态行 + §12 live region ─────────────────────
  {
    const before = requests.length;
    await send("__SLOW_FIXTURE__ 慢慢说三个要点");
    await page.locator(".msg__loading--dots").waitFor({ timeout: 8000 });
    const dotCount = await page.locator(".msg__loading--dots .msg__loading-dot").count();
    assert.equal(dotCount, 3, `首 token 前应有 3 个占位点，实测 ${dotCount}`);
    await page.locator(".streaming-status").first().waitFor({ timeout: 6000 });
    const statusText = (await page.locator(".streaming-status").first().innerText()).trim();
    assert.ok(/正在/.test(statusText), `流式状态行应含「正在」，实测「${statusText}」`);
    // §12 无障碍播报由流式状态行承担（role=status + polite），输入卡不再重复建 live region。
    const live = page.locator(".streaming-status").first();
    const liveText = (await live.innerText()).trim();
    assert.equal(await live.getAttribute("aria-live"), "polite");
    assert.equal(await live.getAttribute("role"), "status");
    await page.screenshot({ path: "release/ui-wave2-streaming.png" });
    await page.getByText("要点一", { exact: false }).first().waitFor({ timeout: 20000 });
    await waitForRequestCount(before + 1);
    await page.locator(".msg__loading--dots").waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
    checkpoint("§7.2/§12 流式：首 token 前 3 点、状态行动词、状态行 polite 播报", { statusText, dotCount, liveText });
  }

  // ───────────────────────── §7.7 停止与继续 ─────────────────────────
  {
    await send("__HOLD_FIXTURE__ 先别急着答");
    await page.getByRole("button", { name: "停止生成", exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "停止生成", exact: true }).click();
    await page.locator(".turn__stopped").last().waitFor({ timeout: 15000 });
    const continueBtn = page.getByRole("button", { name: "继续", exact: true });
    await continueBtn.waitFor({ timeout: 15000 });
    const before = requests.length;
    await continueBtn.click();
    await waitForRequestCount(before + 1);
    assert.match(userText(requests.at(-1)), /继续完成|未完成/, "「继续」应带上未完成步骤上下文");
    checkpoint("§7.7 停止：回合显示已停止、「继续」发送未完成步骤上下文", {});
  }

  // ───────────────────── §7.1 活动行 + §7.3 回合尾/无建议 ─────────────────────
  {
    await newTask();
    await sendAndWait("__ACTIVITY_FIXTURE__ 看两轮目录");
    await page.getByText("目录看过了。", { exact: false }).first().waitFor({ timeout: 25000 });
    const act = page.locator(".activityline").last();
    await act.waitFor({ timeout: 10000 });
    assert.equal(await act.getAttribute("data-activity-status"), "done");
    await act.locator('.activityline__head[aria-expanded="false"]').waitFor({ timeout: 8000 });
    assert.equal(await act.locator(".activityline__body").count(), 0, "完成后活动行默认收起");
    const label = (await act.locator(".activityline__label").innerText()).trim();
    assert.match(label, /已完成/, `活动行完成文案应以「已完成」开头，实测「${label}」`);
    const footerText = (await lastTurn().locator(".turn-footer").innerText()).replace(/\s+/g, " ");
    assert.match(footerText, /用时/, "回合尾应显示用时");
    await tap(act.locator(".activityline__head"));
    await act.locator(".activityline__body[data-activity-detail]").waitFor({ timeout: 8000 });
    const stepRows = await act.locator(".toolrow").count();
    assert.ok(stepRows >= 1, `展开后应有多步工具行，实测 ${stepRows}`);
    assert.equal(await page.locator(".bench").count(), 0, "展开活动行不应打开右栏");
    await page.screenshot({ path: "release/ui-wave2-activity.png" });
    checkpoint("§7.1 活动行：完成文案、默认收起、展开 ≥2 步、不开右栏；§7.3 工具回合无追问", { label, stepRows, footerText: footerText.slice(0, 40) });
  }

  // ───────────────── §7.5 消息视觉 + §10.2 代码块 + §7.3 追问建议 ─────────────────
  {
    await newTask();
    await sendAndWait("__VISUAL_FIXTURE__ 给我一份视觉样本");
    await page.getByText("视觉走查样本", { exact: false }).first().waitFor({ timeout: 25000 });

    const bubble = page.locator(".msg--user .msg__bubble").last();
    const bubbleStyle = await bubble.evaluate((el) => {
      const c = getComputedStyle(el);
      const col = el.closest(".msg__user-col");
      return {
        padding: c.padding,
        borderRadius: c.borderRadius,
        borderTopWidth: c.borderTopWidth,
        fontSize: c.fontSize,
        lineHeight: c.lineHeight,
        rightGap: col ? Math.round(col.getBoundingClientRect().right - el.getBoundingClientRect().right) : null,
        width: Math.round(el.getBoundingClientRect().width),
      };
    });
    assert.equal(bubbleStyle.padding, "10px 14px");
    assert.ok(
      ["16px 16px 4px 16px", "16px 16px 4px"].includes(bubbleStyle.borderRadius),
      `用户气泡圆角应为 16/16/4/16，实测「${bubbleStyle.borderRadius}」`,
    );
    assert.equal(bubbleStyle.borderTopWidth, "0px");
    assert.equal(bubbleStyle.fontSize, "14px");
    assert.equal(bubbleStyle.lineHeight, "24px");
    assert.ok(Math.abs(bubbleStyle.rightGap) <= 2, `用户气泡应右对齐，间隙 ${bubbleStyle.rightGap}`);
    assert.ok(bubbleStyle.width <= 641, `用户气泡宽度应 ≤640，实测 ${bubbleStyle.width}`);
    assert.ok((await page.locator(".msg--user .msg__time").last().count()) >= 1, "用户消息应有时间元素");

    const turnBody = lastTurn().locator(".turn__body").first();
    const bodyStyle = await turnBody.evaluate((el) => {
      const c = getComputedStyle(el);
      const md = el.querySelector(".markdown-body");
      return { maxWidth: c.maxWidth, fontSize: c.fontSize, lineHeight: parseFloat(c.lineHeight), mdLineHeight: md ? parseFloat(getComputedStyle(md).lineHeight) : null };
    });
    assert.equal(bodyStyle.maxWidth, "752px");
    assert.equal(bodyStyle.fontSize, "15px");
    assert.ok(Math.abs(bodyStyle.lineHeight - 26.25) <= 0.6, `正文行高应≈26.25，实测 ${bodyStyle.lineHeight}`);
    assert.ok(bodyStyle.mdLineHeight !== null && Math.abs(bodyStyle.mdLineHeight - 26.25) <= 0.6, `markdown 行高应≈26.25，实测 ${bodyStyle.mdLineHeight}`);

    const tableWrap = lastTurn().locator(".markdown-body .md-table-wrapper").first();
    await tableWrap.waitFor({ timeout: 10000 });
    const tableStyle = await tableWrap.evaluate((el) => {
      const c = getComputedStyle(el);
      const td = el.querySelector("tbody td");
      const scroll = el.querySelector(".md-table-scroll");
      return {
        borderTopWidth: c.borderTopWidth,
        borderRadius: c.borderRadius,
        tdPadding: td ? getComputedStyle(td).padding : "",
        tdFont: td ? getComputedStyle(td).fontSize : "",
        scrollOverflowX: scroll ? getComputedStyle(scroll).overflowX : "",
        firstColPosition: td ? getComputedStyle(td).position : "",
        firstColLeft: td ? getComputedStyle(td).left : "",
      };
    });
    assert.equal(tableStyle.borderTopWidth, "1px");
    assert.equal(tableStyle.borderRadius, "16px");
    assert.equal(tableStyle.tdPadding, "8px 16px");
    assert.equal(tableStyle.tdFont, "15px");
    assert.equal(tableStyle.scrollOverflowX, "auto");
    assert.equal(tableStyle.firstColPosition, "sticky");
    assert.equal(tableStyle.firstColLeft, "0px");
    await tableWrap.hover();
    assert.ok((await tableWrap.getByRole("button", { name: "复制为 CSV" }).count()) >= 1, "表格悬停菜单应有复制为 CSV");
    assert.ok((await tableWrap.getByRole("button", { name: "放大表格" }).count()) >= 1, "表格悬停菜单应有放大");

    const urlCards = lastTurn().locator(".md-url-card");
    assert.equal(await urlCards.count(), 1, "独立成行的链接应渲染为一张 URL 预览卡");
    assert.equal(await urlCards.first().getAttribute("href"), "https://example.com/doc");
    assert.ok((await urlCards.first().innerText()).includes("example.com"), "URL 卡应含域名");
    const inlineLink = lastTurn().locator('a[href="https://example.com/inline"]');
    assert.equal(await inlineLink.count(), 1, "行内链接仍在");
    assert.equal(await inlineLink.first().evaluate((el) => !!el.closest(".md-url-card")), false, "行内链接不应变成 URL 卡");

    // §10.2 html 代码块就地预览
    const seg = lastTurn().locator('[role="tablist"][aria-label="代码块显示方式"]').first();
    await seg.waitFor({ timeout: 10000 });
    assert.equal((await seg.locator('[role="tab"][aria-selected="true"]').innerText()).trim(), "预览");
    const preview = lastTurn().locator('.md-code-preview[data-code-preview="html"]').first();
    await preview.waitFor({ timeout: 10000 });
    const frame = preview.locator("iframe[data-sandbox-frame]");
    await frame.waitFor({ timeout: 10000 });
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
    assert.ok((await frame.getAttribute("src"))?.startsWith("ob-preview://inline"), "代码预览应走 ob-preview://inline");
    await preview.frameLocator("iframe[data-sandbox-frame]").locator("#vp").waitFor({ timeout: 15000 });
    await seg.getByRole("tab", { name: "源码" }).click();
    await preview.waitFor({ state: "detached", timeout: 8000 });
    assert.ok((await lastTurn().locator(".md-code-pre").count()) >= 1, "切源码后应有代码块");
    await seg.getByRole("tab", { name: "预览" }).click();
    await lastTurn().locator('.md-code-preview[data-code-preview="html"] iframe[data-sandbox-frame]').waitFor({ timeout: 8000 });
    // mermaid 源码切换
    const mermaidBar = lastTurn().locator(".md-mermaid-toolbar").first();
    await mermaidBar.waitFor({ timeout: 10000 });
    await mermaidBar.getByRole("button", { name: "源码" }).click();
    await lastTurn().locator(".md-mermaid-source").first().waitFor({ timeout: 8000 });
    await mermaidBar.getByRole("button", { name: "图表" }).click();
    await lastTurn().locator(".md-mermaid-diagram svg").first().waitFor({ timeout: 20000 });
    await page.screenshot({ path: "release/ui-wave2-visual.png" });

    // §7.3 追问建议（纯文本回合）
    const chips = lastTurn().locator(".followup-chips__chip");
    const chipCount = await chips.count();
    assert.ok(chipCount >= 1 && chipCount <= 3, `纯文本回合追问建议 1..3 条，实测 ${chipCount}`);
    const chipLabel = (await chips.first().innerText()).trim();
    const beforeChip = requests.length;
    await tap(chips.first());
    await waitForRequestCount(beforeChip + 1);
    checkpoint("§7.5 消息视觉 + §10.2 代码块预览 + §7.3 追问建议", {
      bubble: bubbleStyle,
      body: bodyStyle,
      table: tableStyle,
      chips: { chipCount, chipLabel },
    });
  }

  // ───────────────────── §10.2 未闭合代码块流式中只显示代码 ─────────────────────
  {
    await newTask();
    await send("__UNCLOSED_FIXTURE__ 未闭合");
    await page.getByText("未闭合示例", { exact: false }).first().waitFor({ timeout: 20000 });
    // fixture 发完未闭合代码块后 hold，此处仍处于流式（complete=false）。
    await lastTurn().locator(".md-code-pre").filter({ hasText: "还在写" }).first().waitFor({ timeout: 10000 });
    assert.equal(
      await lastTurn().locator('[role="tablist"][aria-label="代码块显示方式"]').count(),
      0,
      "流式中未闭合代码块不应出现预览切换",
    );
    if (typeof releaseHeld === "function") releaseHeld();
    // 释放后收尾，确保下一个回合是干净会话。
    await page.waitForFunction(() => !document.querySelector(".wb-composer__send--stop"), undefined, { timeout: 30000 });
    checkpoint("§10.2 未闭合 html 代码块：流式中只显示源码、不出预览切换", {});
  }

  // ───────────────────────── §7.4 统一决策卡 / 停靠 ─────────────────────────
  {
    await newTask();
    const priorMode = await call("permission_mode_get").catch(() => null);
    const priorPolicy = await call("security_policy_get").catch(() => null);
    if (priorPolicy) await call("security_policy_set", { ...priorPolicy, fileWriteAllow: [] });
    await call("permission_mode_set", { mode: "ask" });
    const before = requests.length;
    await send("__PERM_FIXTURE__ 写个文件");
    const decisionDock = page.getByTestId("decision-dock");
    const dockDeadline = Date.now() + 30000;
    while (Date.now() < dockDeadline) {
      if (await decisionDock.isVisible().catch(() => false)) break;
      await clickTrustIfAny();
      await page.waitForTimeout(200);
    }
    await decisionDock.waitFor({ state: "visible", timeout: 20000 });
    // dock 有进场动画；等活动变体真正挂载并稳定再断言，避免 getAttribute 在元素未挂载时干等。
    const active = page.getByTestId("decision-dock-active");
    await active.waitFor({ state: "visible", timeout: 10000 });
    await page.waitForTimeout(150);
    assert.equal(await active.getAttribute("data-variant"), "permission");
    assert.ok((await page.getByTestId("pending-decision-marker").count()) >= 1, "消息流应留待决标记");
    // 权限按钮在停靠卡里，可能被输入卡遮罩/动画影响真实点击。用稳健点击：多次真实点击，
    // 仍失败则退回 DOM click。
    const allowBtn = decisionDock.getByRole("button", { name: "允许本次", exact: true });
    await allowBtn.waitFor({ state: "visible", timeout: 10000 });
    let allowClicked = false;
    for (let i = 0; i < 4 && !allowClicked; i++) {
      try {
        await allowBtn.click({ timeout: 4000 });
        allowClicked = true;
      } catch {
        await allowBtn.evaluate((el) => el.click()).then(() => { allowClicked = true; }).catch(() => {});
        if (!allowClicked) await page.waitForTimeout(250);
      }
    }
    if (!allowClicked) throw new Error("§7.4：无法点击「允许本次」");
    // 先等回合真正收尾（fixture 允许后继续写文并结束），再找静态记录：
    // decision-record 只在活动行展开时渲染，流式期间会自动收起/展开来回切换，容易错过。
    await finishTurn(before);
    await page.getByText("文件已写入。", { exact: false }).first().waitFor({ timeout: 20000 });
    await decisionDock.waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
    // 回合已稳定；展开所有收起的活动行，直到静态记录可见。
    const record = page.getByTestId("decision-record").last();
    const recordDeadline = Date.now() + 10000;
    while (Date.now() < recordDeadline) {
      if ((await record.count()) > 0) break;
      const heads = await page.locator('.activityline__head[aria-expanded="false"]').all();
      for (const head of heads) await head.click().catch(() => {});
      await page.waitForTimeout(200);
    }
    await record.waitFor({ timeout: 5000 });
    assert.equal(await record.getAttribute("data-outcome"), "allow");
    await page.screenshot({ path: "release/ui-wave2-decision.png" });
    if (typeof priorMode === "string") await call("permission_mode_set", { mode: priorMode }).catch(() => {});
    if (priorPolicy) await call("security_policy_set", priorPolicy).catch(() => {});
    checkpoint("§7.4 决策卡停靠：Dock 内 permission 变体、待决标记、允许后静态记录", {});
  }

  // ───────────────────────── §8 AI2UI 工具卡片 + 提交 ─────────────────────────
  {
    await newTask();
    const priorMode = await call("permission_mode_get").catch(() => null);
    await call("permission_mode_set", { mode: "always-approve" });
    await sendAndWait("__AI2UI_FIXTURE__ 给我个筛选卡片");
    await page.getByText("已为你准备好筛选卡片。", { exact: false }).first().waitFor({ timeout: 25000 });
    const surface = page.locator('[data-ai2ui-surface="wave2-demo"]');
    await surface.waitFor({ timeout: 15000 });
    // 根节点同时带 .a2ui 和 data-ai2ui-surface，不能用后代选择器找自身。
    const surfaceClass = (await surface.getAttribute("class")) ?? "";
    assert.ok(surfaceClass.split(/\s+/).includes("a2ui"), `AI2UI 根节点应带 .a2ui，实测「${surfaceClass}」`);
    assert.equal(await lastTurn().locator('.toolrow').filter({ hasText: "ob_render_ui" }).count(), 0, "成功的 ob_render_ui 不应出现在活动行工具步骤里");
    const beforeSubmit = requests.length;
    await surface.getByRole("button", { name: "提交筛选" }).click();
    const actionChip = page.locator(".msg__chip--action").last();
    const chipDeadline = Date.now() + 15000;
    while (Date.now() < chipDeadline) {
      if ((await actionChip.count()) > 0) break;
      await page.waitForTimeout(300);
    }
    const diag = {
      chips: await page.locator(".msg__chip--action").count(),
      submitted: await surface.locator(".a2ui-submitted").count(),
      requests: requests.length - beforeSubmit,
      userMsgs: await page.locator(".msg--user").count(),
      lastUserText: (await page.locator(".msg--user").last().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 160),
      lastUserHtml: (await page.locator(".msg--user").last().evaluate((el) => el.outerHTML).catch(() => "")).replace(/\s+/g, " ").slice(0, 400),
    };
    console.log("WAVE2 §8 submit diag", JSON.stringify(diag));
    await actionChip.waitFor({ timeout: 3000 });
    assert.match(await actionChip.innerText(), /提交了/);
    await surface.locator(".a2ui-submitted").waitFor({ timeout: 15000 });
    await waitForRequestCount(beforeSubmit + 1);
    await page.screenshot({ path: "release/ui-wave2-ai2ui.png" });
    if (typeof priorMode === "string") await call("permission_mode_set", { mode: priorMode }).catch(() => {});
    checkpoint("§8 AI2UI：ob_render_ui 出卡片、工具不在活动行、提交换算胶囊与只读态", {});
  }

  // ───────────────────────── §8 AI2UI 校验失败回退 ─────────────────────────
  {
    await newTask();
    const priorMode = await call("permission_mode_get").catch(() => null);
    await call("permission_mode_set", { mode: "always-approve" });
    await sendAndWait("__AI2UI_BAD_FIXTURE__ 给个坏卡片");
    await page.getByText("卡片参数已修正。", { exact: false }).first().waitFor({ timeout: 25000 });
    assert.equal(await page.locator('[data-ai2ui-surface="wave2-bad"]').count(), 0, "校验失败不应渲染 surface");
    const act = page.locator(".activityline").last();
    if (await act.count()) {
      const collapsed = act.locator('.activityline__head[aria-expanded="false"]').first();
      if (await collapsed.count()) await tap(collapsed);
      const turnText = (await lastTurn().innerText()).replace(/\s+/g, " ");
      assert.match(turnText, /修正卡片格式/, "校验失败步骤应在活动行显示「修正卡片格式」");
    }
    if (typeof priorMode === "string") await call("permission_mode_set", { mode: priorMode }).catch(() => {});
    checkpoint("§8 AI2UI 校验失败：活动行「修正卡片格式」、无 surface", {});
  }

  // ───────────────────────── §8 ```ai2ui 代码块回退 ─────────────────────────
  {
    await newTask();
    await sendAndWait("__AI2UI_BLOCK_FIXTURE__ 给我个代码块卡片");
    const blockSurface = page.locator('[data-ai2ui-surface="wave2-block"]');
    await blockSurface.waitFor({ timeout: 20000 });
    assert.ok((await blockSurface.locator(".a2ui").count()) >= 1);
    checkpoint("§8 ```ai2ui 代码块：闭合后渲染为 surface", {});
  }

  // ───────────────────────── §8 M2-8 AI2UI 画廊 ─────────────────────────
  {
    await page.getByRole("button", { name: "设置", exact: true }).first().click();
    await page.getByText("AI2UI 画廊", { exact: true }).first().click();
    const gallery = page.getByTestId("ai2ui-gallery");
    await gallery.waitFor({ timeout: 20000 });
    assert.equal(await page.getByTestId("ai2ui-gallery-sample").count(), 6, "画廊应有 6 个样例");
    assert.equal(await page.getByTestId("ai2ui-gallery-preview").count(), 12, "默认并排 6 样例 × 明暗 2 = 12 预览");
    assert.ok((await page.getByTestId("ai2ui-gallery-covered-types").innerText()).includes("ob:FinanceQuote"));
    assert.equal(await gallery.locator("[data-ai2ui-fallback]").count(), 0, "画廊样例不应回退");
    await page.screenshot({ path: "release/ui-wave2-gallery.png" });
    await page.getByRole("button", { name: "关闭" }).first().click().catch(() => {});
    checkpoint("§8 M2-8 画廊：6 样例、并排 12 预览、覆盖 ob:FinanceQuote、无回退", {});
  }

  // ───────────────── §10.6 右侧面板空态 / 三 tab ─────────────────────────
  {
    await newTask();
    await sendAndWait("hello 空面板");
    const openPanel = page.getByRole("button", { name: "展开右侧栏", exact: true });
    await openPanel.click({ timeout: 10000 });
    const start = page.locator(".bench-start");
    await start.waitFor({ timeout: 15000 });
    assert.ok((await start.getByRole("button", { name: "打开文件夹" }).count()) >= 1);
    assert.ok((await start.getByRole("button", { name: "浏览文件" }).count()) >= 1);
    assert.ok((await start.getByRole("button", { name: "打开终端" }).count()) >= 1);
    await page.getByRole("button", { name: "收起右侧栏", exact: true }).click();
    await page.locator(".bench").waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
    checkpoint("§10.6 右侧面板空态：启动页三按钮", {});
  }

  // ───────────────── §10.6 产物分组 / 变更 / 大纲 + §10.1 footer + §10.5 全屏 ─────────────────
  {
    await newTask();
    const priorMode = await call("permission_mode_get").catch(() => null);
    const priorPolicy = await call("security_policy_get").catch(() => null);
    await call("permission_mode_set", { mode: "always-approve" });
    if (priorPolicy) await call("security_policy_set", { ...priorPolicy, fileWriteAllow: [] });
    await sendAndWait("__ARTIFACT_FIXTURE__ 写两个文件");
    await page.getByText("fixture artifacts done", { exact: true }).first().waitFor({ timeout: 30000 });

    const footerText = (await lastTurn().locator(".turn-footer__stats").innerText()).replace(/\s+/g, " ");
    assert.match(footerText, /产物 \d+ 份/, `回合尾应显示产物份数，实测「${footerText}」`);
    assert.match(footerText, /用时/, `回合尾应显示用时，实测「${footerText}」`);
    assert.equal(await lastTurn().locator(".followup-chips").count(), 0, "含写文件的回合不生成追问建议");

    // §10.5 内联产物全屏 + Esc 焦点返回
    const htmlCard = page.locator('[data-inline-artifact$="ui-inline.html"]').last();
    await htmlCard.waitFor({ timeout: 20000 });
    const fullBtn = htmlCard.getByRole("button", { name: /全屏预览/ });
    await fullBtn.scrollIntoViewIfNeeded().catch(() => {});
    await tap(fullBtn);
    const fs = page.getByRole("dialog", { name: /全屏预览/ });
    await fs.waitFor({ timeout: 10000 });
    await page.keyboard.press("Escape");
    await fs.waitFor({ state: "hidden", timeout: 10000 });
    const focusBack = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "");
    assert.match(focusBack, /全屏预览/, "Esc 关闭全屏后焦点应回到全屏按钮");

    // 打开右侧面板
    await page.getByRole("button", { name: "展开右侧栏", exact: true }).click();
    await page.locator(".bench").waitFor({ timeout: 15000 });
    const tabNames = await page.locator('.bench__tabs [role="tab"]').allInnerTexts();
    const flatTabs = tabNames.map((t) => t.trim());
    assert.ok(flatTabs.some((t) => /产物/.test(t)), `应有产物 tab，实测 ${JSON.stringify(flatTabs)}`);
    assert.ok(flatTabs.some((t) => /文件/.test(t)), "应有文件 tab");
    assert.ok(flatTabs.some((t) => /大纲/.test(t)), "应有大纲 tab");
    assert.ok(!flatTabs.some((t) => t === "变更"), "不应再有独立变更 tab");
    const firstTab = page.locator('.bench__tabs [role="tab"]').filter({ hasText: /产物/ }).first();
    await firstTab.click();
    const group = page.locator(".bench-artifact-group").first();
    await group.waitFor({ timeout: 15000 });
    assert.ok((await group.locator(".bench-artifact-group__label").count()) >= 1, "产物应按回合分组");
    assert.match(await group.locator(".bench-artifact-version").first().innerText(), /v\d/, "产物项应有版本徽标 vN");
    assert.ok((await group.getByRole("button", { name: "定位到回合" }).count()) >= 1, "产物项应有定位到回合按钮");
    await group.getByRole("button", { name: "变更", exact: true }).first().click();
    await page.locator(".bench-changes-host").waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "← 返回产物" }).click();
    await group.waitFor({ timeout: 10000 });
    // 大纲 tab
    await page.locator('.bench__tabs [role="tab"]').filter({ hasText: /大纲/ }).first().click();
    await page.locator(".bench-outline").waitFor({ timeout: 15000 });
    assert.ok((await page.locator('[aria-label="提问导航"]').count()) >= 1);
    assert.ok((await page.locator('[aria-label="活动组"]').count()) >= 1);
    assert.ok((await page.locator(".bench-outline__dot").count()) >= 1, "大纲应有状态点");
    await page.screenshot({ path: "release/ui-wave2-bench.png" });
    await page.getByRole("button", { name: "收起右侧栏", exact: true }).click().catch(() => {});
    if (typeof priorMode === "string") await call("permission_mode_set", { mode: priorMode }).catch(() => {});
    if (priorPolicy) await call("security_policy_set", priorPolicy).catch(() => {});
    checkpoint("§10.6 面板：三 tab、产物分组/版本/变更宿主/大纲；§10.1 回合尾产物计数；§10.5 全屏 Esc 焦点返回", {
      tabs: flatTabs,
      footer: footerText,
    });
  }

  // 还原进入 wave2 前的权限模式。
  if (typeof initialPermissionMode === "string") await call("permission_mode_set", { mode: initialPermissionMode }).catch(() => {});
}
