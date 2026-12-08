import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * 受控下载落地策略（20261206 BR-7）。
 *
 * 默认（`managed=false`）尊重浏览器自己的下载位置，只把路径回报给扩展；
 * 开启归目录后，把模型在受控标签页触发的下载移进 `<userData>/browser-downloads/`，
 * 便于集中查看。移动是 best-effort：任何异常都退回原路径，绝不因为挪不动文件而丢下载。
 */
export function landDownload(userData: string, filename: string, managed: boolean): string {
  if (!managed || !filename) return filename;
  try {
    const name = basename(filename);
    if (!name || name === '.' || name === '..' || !statSync(filename).isFile()) return filename;
    const dir = join(userData, 'browser-downloads');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let dest = join(dir, name);
    if (existsSync(dest)) dest = join(dir, `${Date.now()}-${name}`);
    try {
      renameSync(filename, dest);
    } catch {
      // 跨设备 rename 会失败：复制后删原文件。
      copyFileSync(filename, dest);
      rmSync(filename, { force: true });
    }
    return dest;
  } catch {
    return filename;
  }
}
