import { useCallback, useState } from "react";
import { saveDialog } from "@openbuddy/client";
import { artifactSave } from "@openbuddy/client/agent-client";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { classifyPreviewLanguage } from "@openbuddy/markdown/code-preview";
import { SandboxFrame } from "@/shared/sandbox/SandboxFrame";
import "./code-block-preview.css";

function joinPath(cwd: string, name: string): string {
  const sep = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  const base = cwd.endsWith("/") || cwd.endsWith("\\") ? cwd : `${cwd}${sep}`;
  return `${base}${name}`;
}

type Props = {
  code: string;
  language: string;
  sessionId?: string;
  cwd?: string;
  onToast?: (message: string) => void;
};

/**
 * 代码块就地运行 (§10.2) 的预览面板：html/svg 文档经统一沙箱
 * (`SandboxFrame` → `ob-preview://inline`) 渲染。工具条提供「保存为产物」，
 * 复用原生另存为对话框与 checkpoint 产物链路，落盘后在工作台可见、可还原。
 *
 * 保存只允许工作区内路径（引擎 `writablePath` 限制）；越界或失败都会给出明确提示。
 */
export function CodeBlockPreview({ code, language, sessionId, cwd, onToast }: Props) {
  const kind = classifyPreviewLanguage(language);
  const ext = kind === "svg" ? "svg" : "html";
  // SVG 文档常带 XML 声明，HTML 解析器会把它当注释，先去掉再交给沙箱。
  const doc = kind === "svg" ? code.replace(/^\s*<\?xml[^>]*\?>\s*/i, "") : code;
  const canSave = !!sessionId && !!cwd;
  const [saving, setSaving] = useState(false);

  const handleSave = useCallback(async () => {
    if (!canSave || saving || !sessionId || !cwd) return;
    setSaving(true);
    try {
      const target = await saveDialog({
        title: "保存为产物",
        defaultPath: joinPath(cwd, `preview.${ext}`),
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!target) return; // user cancelled
      // origin="apply" makes it a this-conversation artifact (card + restorable).
      await artifactSave(sessionId, target, doc, "apply");
      onToast?.("已保存为产物 · 可在工作台打开或还原");
    } catch (error) {
      onToast?.(`保存失败：${friendlyError(error)}`);
    } finally {
      setSaving(false);
    }
  }, [canSave, saving, sessionId, cwd, ext, doc, onToast]);

  return (
    <div className="md-code-preview-inner" data-code-preview-kind={kind}>
      <div className="md-code-preview-bar">
        <span className="md-code-preview-label">实时预览</span>
        <button
          type="button"
          className="md-code-preview-save"
          onClick={() => void handleSave()}
          disabled={!canSave || saving}
          title={canSave ? "保存到工作区并生成产物卡" : "无工作区，无法保存为产物"}
        >
          {saving ? "保存中…" : "保存为产物"}
        </button>
      </div>
      <SandboxFrame
        title="代码预览"
        html={doc}
        autoHeight={{ min: 160, max: 640 }}
        onError={(message) => onToast?.(`预览出错：${message}`)}
      />
    </div>
  );
}
