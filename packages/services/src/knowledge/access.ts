import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  KnowledgeAccessAction,
  KnowledgeAccessDecision,
  KnowledgeMount,
  KnowledgeMountInfo,
  KnowledgePlane,
} from "@openbuddy/protocol/knowledge";

/**
 * 知识访问控制（20261206 KB-3）。
 *
 * 三条硬规则（§3.8「owner plane / tool plane 双平面 + 无痕会话零访问」）：
 *
 * 1. **默认拒绝**：没挂载的知识空间 / 文件夹一律拒绝访问，不是「先给再问」。
 * 2. **读写分级**：读与写是两份独立授权；挂了不代表能写。
 * 3. **无痕会话零访问**：会话一旦标记为无痕，对任何挂载都零访问——不是降级，是没有。
 *
 * 授权是**显式**的：用户挂载一个文件夹、或把某次访问提升到 tool 平面，都必须落盘成
 * 一条挂载记录；撤销后立即失效（下一条命令就拒）。
 *
 * 持久化文件 `knowledge-access.json`（在 `settings.dir` 下），与 workspace 授权同构。
 */

/** 内置笔记空间的挂载 id（用户自己的 `.md` 笔记空间）。 */
export const KNOWLEDGE_SPACE_MOUNT_ID = "space";

/** 授权状态文件。 */
interface AccessState {
  version: 1;
  mounts: KnowledgeMount[];
  /** 是否无痕。 */
  incognitoSessions: string[];
  /**
   * 被显式撤销的文件夹挂载 id。
   *
   * 没有这份记录，启动时的 `restoreSources()` 会把撤销过的文件夹又自动挂回来——
   * 撤销就形同虚设。显式重新添加知识源时再把它从撤销名单里移除。
   */
  revokedFolders: string[];
}

/** 挂载项（对外视图）。 */
export type { KnowledgeMount, KnowledgeMountInfo };

/**
 * 知识访问策略。
 *
 * 构造时会把内置笔记空间自动挂载为 owner 可读可写（用户自己的笔记空间，UI 一直在用）；
 * 其余一切默认拒绝——尤其是 tool 平面读用户文件夹，必须用户显式授权。
 */
export class KnowledgeAccess {
  private readonly path: string;
  private state: AccessState;

  /** 按目录缓存的共享实例（授权状态在内存里，多个实例会读到过期副本）。 */
  private static readonly shared = new Map<string, KnowledgeAccess>();

  constructor(private readonly dir: string) {
    this.path = join(dir, "knowledge-access.json");
    this.state = this.load();
    this.ensureBuiltinSpace();
  }

  /**
   * 同一目录共享一个授权实例。
   *
   * 授权状态是内存副本 + 落盘文件：两个实例各读各的，改了一边另一边不知道。
   * 宿主里知识模块与库模块都要读写同一份授权，必须共用实例。
   */
  static sharedFor(dir: string): KnowledgeAccess {
    const existing = KnowledgeAccess.shared.get(dir);
    if (existing) return existing;
    const created = new KnowledgeAccess(dir);
    KnowledgeAccess.shared.set(dir, created);
    return created;
  }

  /** 读持久化状态（坏掉按空状态重来）。 */
  private load(): AccessState {
    const empty = (): AccessState => ({ version: 1, mounts: [], incognitoSessions: [], revokedFolders: [] });
    if (!existsSync(this.path)) return empty();
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Partial<AccessState>;
      if (!raw || raw.version !== 1 || !Array.isArray(raw.mounts)) return empty();
      return {
        version: 1,
        mounts: raw.mounts,
        incognitoSessions: Array.isArray(raw.incognitoSessions) ? raw.incognitoSessions : [],
        revokedFolders: Array.isArray(raw.revokedFolders) ? raw.revokedFolders : [],
      };
    } catch {
      return empty();
    }
  }

  /** 落盘。 */
  private save(): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.path, JSON.stringify(this.state, null, 2), { mode: 0o600 });
  }

  /** 内置笔记空间：owner 可读可写，tool 平面默认无权（要显式授权）。 */
  private ensureBuiltinSpace(): void {
    if (this.state.mounts.some((m) => m.id === KNOWLEDGE_SPACE_MOUNT_ID)) return;
    this.state.mounts.push({
      id: KNOWLEDGE_SPACE_MOUNT_ID,
      kind: "space",
      label: "知识空间",
      path: join(this.dir, "knowledge"),
      owner: { read: true, write: true },
      tool: { read: false, write: false },
    });
    this.save();
  }

  /** 规范化路径（尽力 realpath；不存在则按原样规范化）。 */
  private static normalize(path: string): string {
    try {
      return realpathSync(path);
    } catch {
      return path.replace(/\/+$/, "");
    }
  }

  /** 挂载列表（对外视图）。 */
  list(): KnowledgeMountInfo[] {
    return this.state.mounts.map((m) => ({
      id: m.id,
      kind: m.kind,
      label: m.label,
      path: m.path,
      owner: { ...m.owner },
      tool: { ...m.tool },
    }));
  }

  /** 某条挂载。 */
  get(id: string): KnowledgeMount | undefined {
    const mount = this.state.mounts.find((m) => m.id === id);
    return mount ? { ...mount, owner: { ...mount.owner }, tool: { ...mount.tool } } : undefined;
  }

  /**
   * 挂载一个知识源文件夹（用户显式添加本地文件夹时调用）。
   *
   * owner 平面默认可读可写；tool 平面**默认无权**——要让模型检索这个文件夹，
   * 用户必须再显式授权一次。
   *
   * `auto: true` 用于启动时的知识源恢复：被用户撤销过的文件夹**不会**被重新挂载，
   * 否则撤销只在当前进程内有效。显式添加（不带 auto）会清除撤销记录。
   */
  mountFolder(path: string, label: string, opts?: { auto?: boolean }): KnowledgeMountInfo | undefined {
    const normalized = KnowledgeAccess.normalize(path);
    const id = `folder:${normalized}`;
    if (opts?.auto && this.state.revokedFolders.includes(id)) return undefined;
    if (!opts?.auto) this.state.revokedFolders = this.state.revokedFolders.filter((r) => r !== id);
    const existing = this.state.mounts.find((m) => m.id === id);
    if (existing) {
      existing.label = label || existing.label;
      this.save();
      return this.info(existing);
    }
    const mount: KnowledgeMount = {
      id,
      kind: "folder",
      label: label || normalized,
      path: normalized,
      owner: { read: true, write: true },
      tool: { read: false, write: false },
    };
    this.state.mounts.push(mount);
    this.save();
    return this.info(mount);
  }

  /** 内置笔记空间不可撤销（撤销后没有命令能把它加回来，知识面板会永久失联）。 */
  isProtected(id: string): boolean {
    return id === KNOWLEDGE_SPACE_MOUNT_ID;
  }

  /**
   * 撤销挂载（授权立刻失效）。
   *
   * 文件夹挂载会记进 `revokedFolders`，启动恢复时不会复活；内置笔记空间受保护，拒绝撤销。
   */
  unmount(id: string): boolean {
    if (this.isProtected(id)) return false;
    const before = this.state.mounts.length;
    const mount = this.state.mounts.find((m) => m.id === id);
    this.state.mounts = this.state.mounts.filter((m) => m.id !== id);
    if (this.state.mounts.length === before) return false;
    if (mount?.kind === "folder" && !this.state.revokedFolders.includes(id)) {
      this.state.revokedFolders.push(id);
    }
    this.save();
    return true;
  }

  /**
   * 调整授权（读写分级）。
   *
   * 只动被点名的维度：`{ plane: "tool", read: true }` = 给 tool 平面只读权。
   */
  grant(id: string, plane: KnowledgePlane, grants: { read?: boolean; write?: boolean }): KnowledgeMountInfo | null {
    const mount = this.state.mounts.find((m) => m.id === id);
    if (!mount) return null;
    const target = mount[plane];
    if (grants.read !== undefined) target.read = grants.read;
    if (grants.write !== undefined) target.write = grants.write;
    // 写蕴含读：能写就能读，否则「只写」这种语义在文件系统上不存在。
    if (target.write) target.read = true;
    // 不能读就不能写：留一个「只写」组合只会误导 UI。
    if (!target.read) target.write = false;
    this.save();
    return this.info(mount);
  }

  /** 标记 / 取消标记无痕会话。 */
  setSessionIncognito(sessionId: string, incognito: boolean): void {
    const id = sessionId.trim();
    if (!id) return;
    const set = new Set(this.state.incognitoSessions);
    if (incognito) set.add(id);
    else set.delete(id);
    this.state.incognitoSessions = [...set];
    this.save();
  }

  /** 该会话是否无痕。 */
  isIncognito(sessionId: string | undefined): boolean {
    if (!sessionId) return false;
    return this.state.incognitoSessions.includes(sessionId);
  }

  /**
   * 授权判定。
   *
   * 顺序：先看无痕（零访问），再看挂载（默认拒绝），最后看读写分级。
   */
  authorize(req: {
    plane: KnowledgePlane;
    action: KnowledgeAccessAction;
    /** 目标：内置空间 id，或某个文件夹挂载的 id / 路径。 */
    target?: string;
    sessionId?: string;
  }): KnowledgeAccessDecision {
    if (this.isIncognito(req.sessionId)) {
      return { allowed: false, reason: "incognito_session_has_no_knowledge_access" };
    }
    const target = req.target ?? KNOWLEDGE_SPACE_MOUNT_ID;
    const mount = this.findMount(target);
    if (!mount) return { allowed: false, reason: "knowledge_not_mounted" };
    const grant = mount[req.plane];
    if (!grant[req.action]) {
      return {
        allowed: false,
        reason: req.action === "write" ? "knowledge_write_not_granted" : "knowledge_read_not_granted",
      };
    }
    return { allowed: true, reason: "granted", mountId: mount.id };
  }

  /** 按 id 或路径找挂载。 */
  private findMount(target: string): KnowledgeMount | undefined {
    const direct = this.state.mounts.find((m) => m.id === target);
    if (direct) return direct;
    const normalized = KnowledgeAccess.normalize(target);
    return this.state.mounts.find((m) => m.path === normalized || m.path === target);
  }

  /**
   * 某平面 / 动作下**可访问**的文件夹路径集合。
   *
   * 用于按源过滤检索与重建：撤销一个文件夹后，其它已授权文件夹仍然可用，
   * 而不是「一个源被撤销就整条检索命令失败」。无痕会话返回空集（零访问）。
   */
  allowedFolderPaths(plane: KnowledgePlane, action: KnowledgeAccessAction, sessionId?: string): Set<string> {
    if (this.isIncognito(sessionId)) return new Set();
    return new Set(
      this.state.mounts
        .filter((m) => m.kind === "folder" && m[plane][action])
        .map((m) => m.path),
    );
  }

  /** 挂载的对外视图。 */
  private info(mount: KnowledgeMount): KnowledgeMountInfo {
    return {
      id: mount.id,
      kind: mount.kind,
      label: mount.label,
      path: mount.path,
      owner: { ...mount.owner },
      tool: { ...mount.tool },
    };
  }
}
