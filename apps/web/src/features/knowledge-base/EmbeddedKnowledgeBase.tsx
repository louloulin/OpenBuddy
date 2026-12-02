/**
 * 内嵌在线知识库「发现」页（20261201-kb，对齐 lumos 的 KnowledgeBase）。
 *
 * 知识库是应用持久会话里的一等页面，不是一次性弹窗：站点设置的会话 Cookie
 * 留在本机，重启后直接是已登录工作区。桌面宿主会把该 origin 的 `Set-Cookie`
 * 放宽成 `SameSite=None; Secure`（跨站内嵌否则会被浏览器丢弃），并剥掉
 * `X-Frame-Options` / CSP `frame-ancestors`，见 apps/desktop/src/main/embedded-session.ts。
 *
 * 浏览器（SaaS/H5）无法改写远端响应头：若站点拒绝内嵌，iframe 会空白，
 * 所以右上角常驻「在新窗口打开」兜底。
 */
import { useState } from "react";
import { KNOWLEDGE_BASE_URL } from "@openbuddy/protocol/knowledge-base";
import { useLocale } from "@/shared/i18n";
import "./embedded-knowledge-base.css";

export function EmbeddedKnowledgeBase() {
  const { t } = useLocale();
  const [loading, setLoading] = useState(true);

  const openExternal = () => {
    window.open(KNOWLEDGE_BASE_URL, "_blank", "noopener,noreferrer");
  };

  return (
    <section className="kb-embed" aria-label={t("kb.embed.title")}>
      <div className="kb-embed__frame-wrap">
        {loading && (
          <div role="status" className="kb-embed__loading">
            {t("kb.embed.loading")}
          </div>
        )}
        <iframe
          className="kb-embed__frame"
          src={KNOWLEDGE_BASE_URL}
          title={t("kb.embed.title")}
          referrerPolicy="no-referrer-when-downgrade"
          allow="storage-access; clipboard-read; clipboard-write; fullscreen"
          onLoad={() => setLoading(false)}
        />
        <button type="button" className="kb-embed__external" onClick={openExternal}>
          {t("kb.embed.openExternal")}
        </button>
      </div>
      <footer className="kb-embed__footer">
        <strong>{t("kb.embed.subtitle")}</strong> · {t("kb.embed.loginPersisted")} · {t("kb.embed.hint")}
      </footer>
    </section>
  );
}
