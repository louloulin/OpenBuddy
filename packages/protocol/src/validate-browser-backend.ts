/**
 * 执行后端与受管 Chrome（20261207 BR-3 / BR-5）的载荷边界校验。
 *
 * 三档策略、profile 名称 1..40、T2 存储生成的 UUID 形态 id、headless 布尔都在这里 fail-closed；
 * 其它 `browser_use_*` 命令不经过本函数。
 */
const PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BACKEND_COMMANDS = new Set([
  'browser_use_set_policy',
  'browser_use_profiles_create',
  'browser_use_profiles_rename',
  'browser_use_profiles_delete',
  'browser_use_managed_launch',
  'browser_use_managed_stop',
]);

/** 是否是需要本模块校验的执行后端命令（只读的 backends / profiles_list 无载荷）。 */
export function isBrowserBackendCommand(command: string): boolean {
  return BACKEND_COMMANDS.has(command);
}

function assertProfileId(value: unknown, key = 'id'): void {
  if (typeof value !== 'string' || !PROFILE_ID.test(value)) throw new Error(`invalid_payload: ${key}`);
}

function assertName(value: unknown): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 40 || value.includes('\0')) throw new Error('invalid_payload: name');
}

export function validateBrowserBackendCommand(command: string, payload: Record<string, unknown>): void {
  if (command === 'browser_use_set_policy') {
    if (payload.policy !== 'required' && payload.policy !== 'preferred' && payload.policy !== 'allow-cdp') throw new Error('invalid_payload: policy');
    return;
  }
  if (command === 'browser_use_profiles_create') {
    if (payload.name !== undefined) assertName(payload.name);
    return;
  }
  if (command === 'browser_use_profiles_rename') {
    assertProfileId(payload.id);
    assertName(payload.name);
    return;
  }
  if (command === 'browser_use_profiles_delete') {
    assertProfileId(payload.id);
    return;
  }
  if (command === 'browser_use_managed_launch') {
    if (payload.profileId !== undefined) assertProfileId(payload.profileId, 'profileId');
    if (payload.headless !== undefined && typeof payload.headless !== 'boolean') throw new Error('invalid_payload: headless');
    return;
  }
  if (command === 'browser_use_managed_stop' && payload.profileId !== undefined) {
    assertProfileId(payload.profileId, 'profileId');
  }
}
