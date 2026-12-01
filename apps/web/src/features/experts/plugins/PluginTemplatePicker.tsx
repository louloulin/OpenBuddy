import { useState } from "react";
import { PluginsIcon } from "@openbuddy/ui/icon/icons/index";
import { startCreateByChat } from "../shared/create-by-chat";
import { PLUGIN_TEMPLATE_OPTIONS, pluginTemplate, type PluginTemplateOption } from "./plugin-templates";
import "./plugin-templates.css";

/** 创建后助理详情页的三个页签 (§7.6)，在模板详情里预先说明。 */
const ASSISTANT_TABS: ReadonlyArray<{ name: string; text: string }> = [
  { name: "首页", text: "上岗天数、完成的任务数和活跃热力图" },
  { name: "对话任务", text: "交给它做过的对话和定时任务" },
  { name: "记忆", text: "在协作中沉淀的技能与经验，用得越多越懂你" },
];

function create(t: PluginTemplateOption, onGoHome?: () => void) {
  startCreateByChat("plugin", onGoHome, t.prompt);
}

/** 「数字助理」模板详情 (20261130-buddy §7.6 / B2-7)。 */
export function AssistantTemplateDetail({ onBack, onGoHome }: { onBack: () => void; onGoHome?: () => void }) {
  const t = pluginTemplate("assistant");
  return (
    <section className="pt-detail" aria-label="数字助理模板">
      <button type="button" className="um-btn um-btn--grey" onClick={onBack}>返回模板</button>
      <header className="pt-detail-head">
        <span className="pt-icon" aria-hidden><PluginsIcon size="sm" /></span>
        <div>
          <h3 className="pt-detail-title">{t.name}</h3>
          <p className="pt-muted">{t.summary}</p>
        </div>
      </header>
      <h4 className="pt-sub">包含</h4>
      <ul className="pt-list">
        <li>专家人设：它是谁、说话方式、做事边界</li>
        <li>3 个常用问题：打开助理就能一键发起</li>
        <li>连接器（可选）：绑定它要用的外部服务</li>
        <li>定时工作流（可选）：按计划自动干活</li>
        <li>独立记忆：只属于这个助理的经验和工作区约定</li>
      </ul>
      <h4 className="pt-sub">创建后的助理页</h4>
      <dl className="pt-tabs">
        {ASSISTANT_TABS.map((tab) => (
          <div key={tab.name} className="pt-tab"><dt>{tab.name}</dt><dd>{tab.text}</dd></div>
        ))}
      </dl>
      <p className="pt-muted">在对话里说清楚它负责什么，助手会生成草稿、校验并试跑，你确认后再安装。</p>
      <div className="pt-actions">
        <button type="button" className="um-btn" onClick={() => create(t, onGoHome)}>用这个模板创建</button>
      </div>
    </section>
  );
}

/** 新建插件时选模板 (20261130-buddy B2-7)：九种模板；数字助理先看详情，其他直接进入对话创建。 */
export function PluginTemplatePicker({ onClose, onGoHome }: { onClose: () => void; onGoHome?: () => void }) {
  const [detail, setDetail] = useState(false);
  if (detail) return <AssistantTemplateDetail onBack={() => setDetail(false)} onGoHome={onGoHome} />;
  return (
    <section className="pt-picker" aria-label="选择插件模板">
      <header className="pt-picker-head">
        <h3 className="pt-detail-title">从模板创建</h3>
        <button type="button" className="um-btn um-btn--grey" onClick={onClose}>取消</button>
      </header>
      <div className="pt-grid">
        {PLUGIN_TEMPLATE_OPTIONS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="pt-card"
            data-template={t.id}
            onClick={() => (t.id === "assistant" ? setDetail(true) : create(t, onGoHome))}
          >
            <span className="pt-card-name">{t.name}</span>
            <span className="pt-card-desc">{t.summary}</span>
            <span className="pt-card-meta">{t.includes.join("、")}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
