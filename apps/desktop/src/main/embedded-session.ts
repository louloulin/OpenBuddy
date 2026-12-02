/**
 * 内嵌知识库「发现」页的宿主响应头处理（20261201-kb，移植自 lumos 的
 * `embeddedSessionCookies.ts`）。
 *
 * 浏览器会把第三方 iframe 里设置的 `SameSite=Lax/Strict` Cookie 丢掉，于是登录
 * 服务端成功、Cookie 却没存下来，路由守卫又弹回 `/login`——看起来像「登录后没
 * 跳转」。知识库是第一方产品面，这里只放宽该 origin 的 Cookie：改
 * `SameSite=None`、补 `Secure`，已 `Partitioned`（CHIPS）的保持原样。
 *
 * 被嵌页面自身还可能嵌套 frame（编辑器 / 发布的 HTML 应用），`X-Frame-Options`
 * 与 CSP `frame-ancestors` 会按整条祖先链校验，最顶层是本应用而被拒。这里删掉
 * 该 origin 响应的框架限制，其它 origin 不受影响。
 *
 * 纯函数便于单测；安装函数只依赖 `webRequest.onHeadersReceived` 的最小签名。
 */
import type { Session } from "electron";
import { KNOWLEDGE_BASE_ORIGIN } from "@openbuddy/protocol/knowledge-base";

export type ResponseHeaders = Record<string, string[]>;

const HAS_SAME_SITE_LAX_OR_STRICT = /;\s*samesite\s*=\s*(?:lax|strict)\b/i;
const SAME_SITE_LAX_OR_STRICT = /;\s*samesite\s*=\s*(?:lax|strict)\b/gi;
const HAS_SAME_SITE_NONE = /;\s*samesite\s*=\s*none\b/i;
const HAS_PARTITIONED = /;\s*partitioned\b/i;
const HAS_SECURE = /;\s*secure\b/i;

/** 把一条 `Set-Cookie` 改成可跨站内嵌保存的形式。 */
export function toEmbeddableSetCookie(value: string): string {
  if (HAS_PARTITIONED.test(value)) return value;
  const sameSite = HAS_SAME_SITE_NONE.test(value)
    ? value
    : HAS_SAME_SITE_LAX_OR_STRICT.test(value)
      ? value.replace(SAME_SITE_LAX_OR_STRICT, "; SameSite=None")
      : `${value}; SameSite=None`;
  return HAS_SECURE.test(sameSite) ? sameSite : `${sameSite}; Secure`;
}

export function rewriteSetCookieHeaders(headers: ResponseHeaders): ResponseHeaders {
  const next: ResponseHeaders = { ...headers };
  for (const [key, values] of Object.entries(headers)) {
    if (key.toLowerCase() !== "set-cookie") continue;
    next[key] = values.map(toEmbeddableSetCookie);
  }
  return next;
}

/** 去掉 CSP 的 `frame-ancestors` 指令；没有剩余指令时返回 null。 */
export function withoutFrameAncestors(policy: string): string | null {
  const kept = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive && !/^frame-ancestors(?:\s|$)/i.test(directive));
  return kept.length ? kept.join("; ") : null;
}

/** 放宽 Cookie 并剥掉框架限制（只用于内嵌知识库 origin）。 */
export function rewriteEmbedResponseHeaders(headers: ResponseHeaders): ResponseHeaders {
  const next = rewriteSetCookieHeaders(headers);
  for (const key of Object.keys(next)) {
    const name = key.toLowerCase();
    if (name === "x-frame-options") {
      delete next[key];
    } else if (name === "content-security-policy") {
      const policies = next[key]!.map(withoutFrameAncestors).filter((p): p is string => p !== null);
      if (policies.length) next[key] = policies;
      else delete next[key];
    }
  }
  return next;
}

/** 该 URL 是否属于内嵌知识库 origin。 */
export function isKnowledgeBaseUrl(url: string): boolean {
  try {
    return new URL(url).origin === KNOWLEDGE_BASE_ORIGIN;
  } catch {
    return false;
  }
}

/** 安装知识库 origin 的响应头改写。 */
export function installEmbeddableSessionCookies(
  webRequest: Pick<Session["webRequest"], "onHeadersReceived">,
  urls: string[],
): void {
  webRequest.onHeadersReceived({ urls }, (details, callback) => {
    callback({ responseHeaders: rewriteEmbedResponseHeaders(details.responseHeaders ?? {}) });
  });
}
