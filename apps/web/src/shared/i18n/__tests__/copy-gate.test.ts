import { describe, expect, it } from "vitest";
import { coreZh, coreEn } from "../dicts/core";
import { generalZh, generalEn } from "../dicts/general";
import { aboutZh, aboutEn } from "../dicts/about";
import { dataZh, dataEn } from "../dicts/data";
import { modelsZh, modelsEn } from "../dicts/models";
import { agentZh, agentEn } from "../dicts/agent";
import { securityZh, securityEn } from "../dicts/security";
import { mailZh, mailEn } from "../dicts/mail";
import { assistantZh, assistantEn } from "../dicts/assistant";
import { mobileZh, mobileEn } from "../dicts/mobile";
import { miscZh, miscEn } from "../dicts/misc";
import { pluginsZh, pluginsEn } from "../dicts/plugins";

/**
 * 文案门禁 (20261130-buddy §8.1 / B0-1)：界面文案不暴露内部实现名。
 * 工具名 `ob_*`、数据目录 `pi/`、技能文件名 `SKILL.md`、中文文案里裸写的 `agent`。
 */
type Lang = "zh" | "en";
const RULES: Array<[string, RegExp, Lang | "all"]> = [
  ["内部工具名 ob_*", /\bob_[a-z]/, "all"],
  ["内部数据目录 pi/", /(?:^|[\s/.])pi\//, "all"],
  ["技能文件名 SKILL.md", /SKILL\.md/, "all"],
  ["中文文案里的 agent", /(?<![A-Za-z])agent(?![A-Za-z])/, "zh"],
];

const DOMAINS: Array<[string, Record<string, string>, Record<string, string>]> = [
  ["core", coreZh, coreEn],
  ["general", generalZh, generalEn],
  ["about", aboutZh, aboutEn],
  ["data", dataZh, dataEn],
  ["models", modelsZh, modelsEn],
  ["agent", agentZh, agentEn],
  ["security", securityZh, securityEn],
  ["mail", mailZh, mailEn],
  ["assistant", assistantZh, assistantEn],
  ["mobile", mobileZh, mobileEn],
  ["misc", miscZh, miscEn],
  ["plugins", pluginsZh, pluginsEn],
];

const hits = (text: string, lang: Lang) => RULES.filter(([, pattern, scope]) => (scope === "all" || scope === lang) && pattern.test(text)).map(([rule]) => rule);

describe("文案门禁 (B0-1)", () => {
  it("字典不含内部实现名", () => {
    const violations: string[] = [];
    for (const [name, zh, en] of DOMAINS)
      for (const [lang, dict] of [["zh", zh], ["en", en]] as Array<[Lang, Record<string, string>]>)
        for (const [key, text] of Object.entries(dict))
          for (const rule of hits(text, lang)) violations.push(`${name}.${lang} ${key}: ${rule} — ${text}`);
    expect(violations).toEqual([]);
  });

  it("规则能拦住典型泄漏，不误伤正常文案", () => {
    expect(hits("agent 通过 ob_remember 记录", "zh")).toHaveLength(2);
    expect(hits("存在 应用数据目录/pi/memory/", "zh")).toEqual(["内部数据目录 pi/"]);
    expect(hits("工作区在 .pi/memory/", "zh")).toEqual(["内部数据目录 pi/"]);
    expect(hits("读取 SKILL.md", "en")).toEqual(["技能文件名 SKILL.md"]);
    expect(hits("The agent remembers", "en")).toEqual([]);
    expect(hits("助手会记住你的偏好，Pi 引擎", "zh")).toEqual([]);
  });
});
