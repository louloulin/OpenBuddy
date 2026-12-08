import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * 受管 Chrome 的多 profile 注册表（20261207 BR-3）。
 *
 * 每个 profile 是独立的 Chrome user-data-dir（`<userData>/browser-profiles/<id>`，0700），
 * 注册表是 `<userData>/browser-profiles.json`（0600）。id 由 randomUUID 生成，
 * 所有按 id 取路径的入口都做越界检查，拒绝 `../` 或绝对路径逃逸。
 */

export interface BrowserProfile {
  id: string;
  name: string;
  /** ISO 时间戳。 */
  createdAt: string;
  /** ISO 时间戳；受管后端启动该 profile 时刷新。 */
  lastUsedAt: string;
}

export interface BrowserProfileStore {
  /** `<userData>/browser-profiles.json`。 */
  readonly registryFile: string;
  /** `<userData>/browser-profiles`。 */
  readonly rootDir: string;
  list(): BrowserProfile[];
  get(id: string): BrowserProfile | undefined;
  create(name?: string): BrowserProfile;
  rename(id: string, name: string): BrowserProfile;
  /** 刷新 lastUsedAt；profile 不存在时报错。 */
  touch(id: string): BrowserProfile;
  /** 删除记录与 user-data-dir；返回记录是否存在。 */
  remove(id: string): boolean;
  /** 返回该 profile 的 user-data-dir（已做越界检查，不保证存在）。 */
  profileDir(id: string): string;
}

const PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RegistryFile {
  version: 1;
  profiles: BrowserProfile[];
}

function isProfile(value: unknown): value is BrowserProfile {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    PROFILE_ID_PATTERN.test(record.id) &&
    typeof record.name === 'string' &&
    typeof record.createdAt === 'string' &&
    typeof record.lastUsedAt === 'string'
  );
}

function readRegistry(file: string): BrowserProfile[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) return parsed.filter(isProfile);
    if (parsed && typeof parsed === 'object') {
      const profiles = (parsed as { profiles?: unknown }).profiles;
      if (Array.isArray(profiles)) return profiles.filter(isProfile);
    }
    return [];
  } catch {
    return [];
  }
}

function writeRegistry(file: string, profiles: BrowserProfile[]): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const payload: RegistryFile = { version: 1, profiles };
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // 某些文件系统不支持 chmod；注册表仍已写入。
  }
}

/**
 * 把 id 解析成受管 profile 目录，并确认结果仍在 rootDir 内。
 * 先做包含性检查（拦截 `../` / 绝对路径），再校验 UUID 形态。
 */
function resolveProfileDir(rootDir: string, id: string): string {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('profile_id_required: 需要 profile id');
  }
  const root = resolve(rootDir);
  const dir = resolve(root, id);
  const rel = relative(root, dir);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`profile_path_escape: profile id 越界（${id}）`);
  }
  if (rel.includes(sep) || !PROFILE_ID_PATTERN.test(id)) {
    throw new Error(`profile_id_invalid: profile id 形态非法（${id}）`);
  }
  return dir;
}

export function createBrowserProfileStore(userData: string): BrowserProfileStore {
  if (!userData?.trim()) throw new Error('user_data_required: 需要 userData 目录');
  const registryFile = join(userData, 'browser-profiles.json');
  const rootDir = join(userData, 'browser-profiles');

  const load = () => readRegistry(registryFile);
  const save = (profiles: BrowserProfile[]) => writeRegistry(registryFile, profiles);

  const store: BrowserProfileStore = {
    registryFile,
    rootDir,
    list() {
      return load().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    get(id) {
      resolveProfileDir(rootDir, id);
      return load().find((profile) => profile.id === id);
    },
    create(name) {
      const now = new Date().toISOString();
      const profiles = load();
      const profile: BrowserProfile = {
        id: randomUUID(),
        name: name?.trim() || `Chrome ${profiles.length + 1}`,
        createdAt: now,
        lastUsedAt: now,
      };
      const dir = resolveProfileDir(rootDir, profile.id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(dir, 0o700);
      } catch {
        // 非 POSIX 文件系统忽略。
      }
      save([...profiles, profile]);
      return profile;
    },
    rename(id, name) {
      const nextName = name?.trim();
      if (!nextName) throw new Error('profile_name_required: 需要 profile 名称');
      resolveProfileDir(rootDir, id);
      const profiles = load();
      const index = profiles.findIndex((profile) => profile.id === id);
      if (index < 0) throw new Error(`profile_not_found: 未找到 profile（${id}）`);
      const updated: BrowserProfile = { ...profiles[index], name: nextName };
      profiles[index] = updated;
      save(profiles);
      return updated;
    },
    touch(id) {
      resolveProfileDir(rootDir, id);
      const profiles = load();
      const index = profiles.findIndex((profile) => profile.id === id);
      if (index < 0) throw new Error(`profile_not_found: 未找到 profile（${id}）`);
      const updated: BrowserProfile = { ...profiles[index], lastUsedAt: new Date().toISOString() };
      profiles[index] = updated;
      save(profiles);
      return updated;
    },
    remove(id) {
      const dir = resolveProfileDir(rootDir, id);
      const profiles = load();
      const next = profiles.filter((profile) => profile.id !== id);
      const existed = next.length !== profiles.length;
      if (existed) save(next);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      return existed;
    },
    profileDir(id) {
      return resolveProfileDir(rootDir, id);
    },
  };

  return store;
}
