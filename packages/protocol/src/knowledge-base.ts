/**
 * 在线知识库「发现」页的站点常量（20261201-kb）。
 *
 * 内嵌页（apps/web）与桌面宿主（apps/desktop 的 cookie/框架头改写）共用同一份，
 * 避免两处硬编码漂移。改地址只改 `KNOWLEDGE_BASE_URL`。
 *
 * Pure TS: no node/DOM imports.
 */

/** 内嵌到「发现」页的在线知识库。 */
export const KNOWLEDGE_BASE_URL = "https://aiwork-next.000878.xyz/";

/** 该站点的 origin，宿主按 origin 匹配 webRequest。 */
export const KNOWLEDGE_BASE_ORIGIN = new URL(KNOWLEDGE_BASE_URL).origin;

/** Electron `webRequest.onHeadersReceived` 的 URL 过滤模式。 */
export const KNOWLEDGE_BASE_REQUEST_URLS = [`${KNOWLEDGE_BASE_ORIGIN}/*`];
