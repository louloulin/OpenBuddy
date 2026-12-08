// @vitest-environment node
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBrowserProfileStore } from './profiles.js';

function tempUserData(): string {
  return mkdtempSync(join(tmpdir(), 'openbuddy-profiles-'));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('profile 注册表 CRUD', () => {
  it('create 生成 UUID、独立目录，并写入 0600 / 0700', () => {
    const userData = tempUserData();
    const store = createBrowserProfileStore(userData);
    const profile = store.create('工作账号');

    expect(profile.id).toMatch(UUID);
    expect(profile.name).toBe('工作账号');
    expect(profile.createdAt).toBe(profile.lastUsedAt);

    const dir = store.profileDir(profile.id);
    expect(existsSync(dir)).toBe(true);
    expect(store.registryFile).toBe(join(userData, 'browser-profiles.json'));
    expect(dir).toBe(join(userData, 'browser-profiles', profile.id));

    if (process.platform !== 'win32') {
      expect(statSync(store.registryFile).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
  });

  it('未命名 profile 使用默认名，列表按创建时间排序', () => {
    const store = createBrowserProfileStore(tempUserData());
    const first = store.create();
    const second = store.create();
    expect(first.name).toBe('Chrome 1');
    expect(second.name).toBe('Chrome 2');
    expect(store.list().map((profile) => profile.id)).toEqual([first.id, second.id]);
  });

  it('list / get 跨实例持久化', () => {
    const userData = tempUserData();
    const created = createBrowserProfileStore(userData).create('持久化');
    const reopened = createBrowserProfileStore(userData);
    expect(reopened.list()).toHaveLength(1);
    expect(reopened.get(created.id)?.name).toBe('持久化');
    expect(reopened.get('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('rename / touch 只改对应字段', () => {
    const store = createBrowserProfileStore(tempUserData());
    const profile = store.create('旧名字');
    const renamed = store.rename(profile.id, '新名字');
    expect(renamed.name).toBe('新名字');
    expect(renamed.id).toBe(profile.id);
    expect(renamed.createdAt).toBe(profile.createdAt);

    const touched = store.touch(profile.id);
    expect(touched.name).toBe('新名字');
    expect(touched.lastUsedAt >= profile.lastUsedAt).toBe(true);
  });

  it('rename / touch 不存在或空名时报错', () => {
    const store = createBrowserProfileStore(tempUserData());
    expect(() => store.rename('00000000-0000-4000-8000-000000000000', 'x')).toThrow(/profile_not_found/);
    const profile = store.create();
    expect(() => store.rename(profile.id, '   ')).toThrow(/profile_name_required/);
    expect(() => store.touch('00000000-0000-4000-8000-000000000000')).toThrow(/profile_not_found/);
  });

  it('remove 删除记录与目录；重复删除返回 false', () => {
    const store = createBrowserProfileStore(tempUserData());
    const profile = store.create();
    const dir = store.profileDir(profile.id);
    expect(store.remove(profile.id)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(store.list()).toHaveLength(0);
    expect(store.remove(profile.id)).toBe(false);
  });

  it('注册表损坏时按空列表处理', () => {
    const userData = tempUserData();
    writeFileSync(join(userData, 'browser-profiles.json'), '{broken', { mode: 0o600 });
    const store = createBrowserProfileStore(userData);
    expect(store.list()).toEqual([]);
  });
});

describe('路径逃逸拒绝', () => {
  it('profileDir / remove / rename 拒绝 ../ 与绝对路径', () => {
    const store = createBrowserProfileStore(tempUserData());
    for (const id of ['../../evil', '../sibling', '/etc/passwd', '']) {
      expect(() => store.profileDir(id)).toThrow(/profile_(path_escape|id_required)/);
      expect(() => store.remove(id)).toThrow(/profile_(path_escape|id_required)/);
      expect(() => store.rename(id, 'x')).toThrow(/profile_(path_escape|id_required)/);
    }
  });

  it('非 UUID 形态的 id 被拒绝', () => {
    const store = createBrowserProfileStore(tempUserData());
    for (const id of ['not-a-uuid', '..', 'a/b']) {
      expect(() => store.profileDir(id)).toThrow(/profile_(id_invalid|path_escape)/);
    }
  });

  it('合法 UUID 但含分隔符不可能通过', () => {
    const store = createBrowserProfileStore(tempUserData());
    expect(() => store.profileDir('00000000-0000-4000-8000-000000000000/../x')).toThrow(
      /profile_(id_invalid|path_escape)/,
    );
  });
});
