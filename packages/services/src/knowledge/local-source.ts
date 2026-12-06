import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { extractDocxFromZip, extractPptxFromZip, extractSheetFromZip } from "@openbuddy/office-preview/doc-preview";
import { readZip } from "@openbuddy/office-preview/zip-reader";
import type { KnowledgeSourceEntry } from "@openbuddy/protocol/knowledge";
import type { KbProvider } from "./sources.js";

/**
 * 本地文件夹知识源（20261206 KB-1，从渲染层搬到服务层）。
 *
 * 之前它在渲染进程里注册与扫描，引擎和手机端都用不上；现在由宿主持有，命令层对外暴露。
 * 目录遍历与文件读取走注入的 `DirectoryReader`：宿主用 node fs，测试用内存实现。
 */

/** 受支持的纯文本扩展名（大小写不敏感）。 */
export const KB_TEXT_EXTS = [".md", ".markdown", ".mdx", ".txt", ".rst", ".log"];
/** 受支持的 OOXML 文档扩展名（需 zip 解压提取文本）。 */
export const KB_DOCX_EXTS = [".docx"];
export const KB_PPTX_EXTS = [".pptx"];
export const KB_SHEET_EXTS = [".xlsx"];
/** 全部 OOXML 扩展（docx / pptx / xlsx）。 */
export const KB_OFFICE_EXTS = [...KB_DOCX_EXTS, ...KB_PPTX_EXTS, ...KB_SHEET_EXTS];

/** 目录读取器：宿主用 node fs，测试用内存实现。 */
export interface DirectoryReader {
  /** 列出某目录的直接子项（文件 + 子目录）；不存在 / 失败返回空数组。 */
  listDir(path: string): Promise<Array<{ name: string; path: string; isDir: boolean }>>;
  /** 读取一个文本文件的字符串内容；失败返回 null。 */
  readText(path: string): Promise<string | null>;
  /** 读取文件的原始字节（docx / pptx / xlsx 等二进制文档需要）；失败返回 null。 */
  readBytes?(path: string): Promise<Uint8Array | null>;
}

/** node fs 实现的目录读取器（宿主用）。 */
export const nodeDirectoryReader: DirectoryReader = {
  async listDir(path) {
    try {
      return readdirSync(path, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        path: join(path, entry.name),
        isDir: entry.isDirectory(),
      }));
    } catch {
      return [];
    }
  },
  async readText(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  async readBytes(path) {
    try {
      return new Uint8Array(readFileSync(path));
    } catch {
      return null;
    }
  },
};

/** 取扩展名（小写，含点）。 */
function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

/** 是否为受支持的文本知识文件。 */
export function isKnowledgeFile(name: string): boolean {
  return KB_TEXT_EXTS.includes(extOf(name));
}

/** 是否为受支持的 docx 知识文件。 */
export function isDocxFile(name: string): boolean {
  return KB_DOCX_EXTS.includes(extOf(name));
}

/** 是否为受支持的 pptx 知识文件。 */
export function isPptxFile(name: string): boolean {
  return KB_PPTX_EXTS.includes(extOf(name));
}

/** 是否为受支持的表格（xlsx）知识文件。 */
export function isSheetFile(name: string): boolean {
  return KB_SHEET_EXTS.includes(extOf(name));
}

/** 是否为受支持的任意 OOXML 文档（docx / pptx / xlsx）。 */
export function isOfficeFile(name: string): boolean {
  return KB_OFFICE_EXTS.includes(extOf(name));
}

/** 是否为受支持的任意知识文件（文本或 OOXML）。 */
export function isAnyKnowledgeFile(name: string): boolean {
  return isKnowledgeFile(name) || isOfficeFile(name);
}

/**
 * 从 OOXML 字节提取纯文本，按扩展名分发：
 * - .docx → extractDocxFromZip
 * - .pptx → extractPptxFromZip（幻灯片文本，按数字序）
 * - .xlsx → extractSheetFromZip（单元格 + 共享字符串）
 *
 * 无对应内容 / 解压失败 / 未知类型返回 null。纯函数，可测。
 */
export function extractOfficeText(bytes: Uint8Array, nameOrExt: string): string | null {
  const ext = extOf(nameOrExt);
  try {
    const files = readZip(bytes);
    const reader = {
      readText: (p: string) => (p in files ? new TextDecoder("utf-8").decode(files[p]) : null),
      listEntries: () => Object.keys(files),
    };
    if (ext === ".docx") {
      if (!files["word/document.xml"]) return null;
      return extractDocxFromZip(reader)?.text ?? null;
    }
    if (ext === ".pptx") {
      const extract = extractPptxFromZip(reader);
      return extract?.text ?? null;
    }
    if (ext === ".xlsx") {
      const extract = extractSheetFromZip(reader);
      return extract?.text ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

/** 从 docx 字节提取纯文本。 */
export function extractDocxText(bytes: Uint8Array): string | null {
  return extractOfficeText(bytes, ".docx");
}

/** 从 pptx 字节提取幻灯片文本。 */
export function extractPptxText(bytes: Uint8Array): string | null {
  return extractOfficeText(bytes, ".pptx");
}

/** 从 xlsx 字节提取表格文本。 */
export function extractSheetText(bytes: Uint8Array): string | null {
  return extractOfficeText(bytes, ".xlsx");
}

/**
 * 从一篇文章 / 笔记文本生成搜索片段：返回包含 query（大小写不敏感）的首个段落 / 行，
 * 截断到 maxLen。无命中返回开头摘要。
 */
export function makeSnippet(text: string, query = "", maxLen = 120): string {
  const clean = (text || "").replace(/\r/g, "").trim();
  if (!clean) return "";
  if (query) {
    const idx = clean.toLowerCase().indexOf(query.toLowerCase());
    if (idx >= 0) {
      const start = Math.max(0, idx - Math.floor(maxLen / 3));
      const snippet = clean.slice(start, start + maxLen);
      return (start > 0 ? "…" : "") + snippet + (start + maxLen < clean.length ? "…" : "");
    }
  }
  const firstLine = clean.split("\n").find((l) => l.replace(/^#+\s*/, "").trim().length > 0) ?? clean;
  const norm = firstLine.replace(/^#+\s*/, "").trim();
  return norm.length > maxLen ? norm.slice(0, maxLen) + "…" : norm;
}

/**
 * 从一个文件构造一条 KnowledgeSourceEntry（标题取文件名去扩展名；snippet 由内容生成）。
 * 无 query 时不做命中过滤（列出全部）。
 */
export function fileToEntry(file: { name: string; path: string }, content: string | null, query?: string): KnowledgeSourceEntry | null {
  const title = file.name.replace(/\.[^.]+$/, "");
  const snippet = content ? makeSnippet(content, query ?? "") : undefined;
  if (query) {
    const q = query.toLowerCase();
    const hit = title.toLowerCase().includes(q) || (content?.toLowerCase().includes(q) ?? false);
    if (!hit) return null;
  }
  return { id: file.path, title, snippet, source: "local", url: file.path };
}

/**
 * 递归收集目录下所有受支持的知识文件（广度优先，限制深度与总数以防过大目录）。
 * 纯逻辑 + 注入 DirectoryReader，可测。
 */
export async function collectKnowledgeFiles(
  root: string,
  reader: DirectoryReader,
  opts: { maxDepth?: number; maxFiles?: number } = {},
): Promise<Array<{ name: string; path: string }>> {
  const maxDepth = opts.maxDepth ?? 5;
  const maxFiles = opts.maxFiles ?? 500;
  const out: Array<{ name: string; path: string }> = [];
  const seen = new Set<string>();
  const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
  while (queue.length > 0 && out.length < maxFiles) {
    const { path, depth } = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    let entries: Array<{ name: string; path: string; isDir: boolean }>;
    try {
      entries = await reader.listDir(path);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDir) {
        if (depth + 1 <= maxDepth) queue.push({ path: e.path, depth: depth + 1 });
      } else if (isAnyKnowledgeFile(e.name)) {
        if (out.length >= maxFiles) break;
        out.push({ name: e.name, path: e.path });
      }
    }
  }
  return out;
}

/** 本地文件夹知识源：列出 / 命中 / 重建索引 / 索引状态。 */
export function createLocalKbProvider(
  root: string,
  reader: DirectoryReader = nodeDirectoryReader,
  options: { maxDepth?: number; maxFiles?: number } = {},
): KbProvider {
  let cache: Array<{ name: string; path: string }> | null = null;
  let lastScannedAt: number | undefined;
  const scanOnce = async () => {
    cache = await collectKnowledgeFiles(root, reader, options);
    lastScannedAt = Date.now();
    return cache;
  };
  const ensureCache = async () => (cache ? cache : scanOnce());
  return {
    // 知识源 id = 规范化的文件夹路径（与 library.json 的 id 一致，移除时才对得上）。
    id: root,
    label: basename(root) || root,
    isEnabled: () => !!root,
    async list(query) {
      if (!root) return [];
      const files = await ensureCache();
      const out: KnowledgeSourceEntry[] = [];
      for (const f of files) {
        let content: string | null = null;
        if (query) {
          if (isOfficeFile(f.name)) {
            const bytes = reader.readBytes ? await reader.readBytes(f.path).catch(() => null) : null;
            content = bytes ? extractOfficeText(bytes, f.name) : null;
          } else {
            content = await reader.readText(f.path).catch(() => null);
          }
        }
        const entry = fileToEntry(f, content, query);
        if (entry) out.push(entry);
      }
      return out;
    },
    async rebuild() {
      await scanOnce();
      return cache!.length;
    },
    getStats() {
      return { fileCount: cache?.length, lastRebuiltAt: lastScannedAt };
    },
  };
}

/** 目录是否可用（存在且是目录）。 */
export function isReadableFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
