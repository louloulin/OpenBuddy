import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 安装门禁扫描 (20261130-buddy B1-7)：安装前对插件文本文件做危险模式匹配。
 * `block` 级命中默认拒绝安装（用户可显式放行），`warn` 级只提示。纯文本匹配，不执行任何代码。
 */
export interface ScanFinding {
  file: string;
  line: number;
  rule: string;
  severity: "block" | "warn";
  excerpt: string;
}

const RULES: Array<{ rule: string; severity: "block" | "warn"; pattern: RegExp }> = [
  { rule: "删除根目录或家目录", severity: "block", pattern: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:--no-preserve-root\s+)?(?:\/(?:\s|$|\*)|~\/?(?:\s|$)|\$HOME\/?(?:\s|$))/ },
  { rule: "下载后直接执行", severity: "block", pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/ },
  { rule: "解码后直接执行", severity: "block", pattern: /base64\s+(?:-d|--decode)[^\n|]*\|\s*(?:ba|z)?sh\b/ },
  { rule: "读取凭据文件", severity: "block", pattern: /~\/\.ssh\/id_|\.aws\/credentials|Library\/Keychains/ },
  { rule: "提权执行", severity: "warn", pattern: /\bsudo\s+/ },
  { rule: "动态求值", severity: "warn", pattern: /\beval\s*\(|new\s+Function\s*\(/ },
  { rule: "启动子进程", severity: "warn", pattern: /child_process|\bexecSync\s*\(|\bspawnSync\s*\(/ },
  { rule: "修改 shell 启动文件", severity: "warn", pattern: /\.(?:bashrc|zshrc|bash_profile|profile)\b/ },
];

const TEXT = /\.(?:md|txt|json|ya?ml|toml|sh|bash|zsh|js|mjs|cjs|ts|py|rb|ps1)$/i;
const MAX_FILE = 512 * 1024;
const MAX_FILES = 2000;

export function scanPlugin(root: string): ScanFinding[] {
  const findings: ScanFinding[] = [];
  let seen = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (seen >= MAX_FILES) return;
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && TEXT.test(entry.name)) {
        seen++;
        if (statSync(path).size > MAX_FILE) continue;
        const lines = readFileSync(path, "utf8").split(/\r?\n/);
        lines.forEach((text, index) => {
          for (const { rule, severity, pattern } of RULES)
            if (pattern.test(text)) findings.push({ file: relative(root, path), line: index + 1, rule, severity, excerpt: text.trim().slice(0, 160) });
        });
      }
    }
  };
  walk(root);
  return findings;
}
