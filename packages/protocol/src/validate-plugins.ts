import type { CommandName } from './commands.js';
import type { Payload } from './types.js';

/** 技能目录 (W2.7) / 统一插件 (B1-4) / 我的指令：纯入参校验，validate.ts 只负责分发。 */
const PLUGIN_ACTIONS = ['enable', 'disable', 'trust', 'untrust', 'uninstall', 'rollback', 'install', 'update', 'install_zip', 'set_component', 'install_npm', 'install_git', 'auto_update', 'retire_legacy', 'retry_migration'];
const MARKET_ACTIONS = ['install', 'uninstall', 'update', 'refresh', 'remove_source', 'add_source', 'set_trusted'];

/** 统一插件 (20261130-buddy B1-4): ids/names are bounded, paths never contain NUL. */
export function pluginPayload(command: CommandName, payload: Payload) {
  const fail = (key: string): never => { throw new Error(`invalid_payload: ${key}`); };
  const text = (value: unknown, key: string, max: number, optional = false) => {
    if (optional && (value === undefined || value === null)) return;
    if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) fail(key);
  };
  text(payload.sessionId, 'sessionId', 256, true);
  if (command === 'plugins_inspect') {
    // 三种预检：本地目录 {path} / 市场条目 {sourceUrlOrPath, pluginRelativePath} / 本地 zip {zipPath}。
    if (payload.zipPath !== undefined) return text(payload.zipPath, 'zipPath', 4096);
    if (payload.sourceUrlOrPath !== undefined) {
      text(payload.sourceUrlOrPath, 'sourceUrlOrPath', 4096);
      return text(payload.pluginRelativePath, 'pluginRelativePath', 4096);
    }
    return text(payload.path, 'path', 4096);
  }
  if (command.endsWith('_list')) return;
  if (command === 'plugins_usage_get') return text(payload.pluginId, 'pluginId', 128);
  if (command === 'plugins_export') {
    // 分享导出 (B4-2)：{pluginId|pluginName, destPath?}，destPath 必须是 .zip。
    text(payload.pluginId ?? payload.pluginName, 'pluginId', 128);
    if (payload.destPath !== undefined && payload.destPath !== null) {
      text(payload.destPath, 'destPath', 4096);
      if (!/\.zip$/i.test(String(payload.destPath))) fail('destPath');
    }
    return;
  }
  const action = payload.action;
  if (!action || typeof action !== 'object' || Array.isArray(action)) fail('action');
  const a = action as Payload;
  if (command === 'plugins_action') {
    if (!PLUGIN_ACTIONS.includes(String(a.type))) fail('action.type');
    if (a.type === 'install') text(a.path, 'action.path', 4096);
    else if (a.type === 'install_zip') text(a.zipPath, 'action.zipPath', 4096);
    else if (a.type === 'install_npm') {
      text(a.spec, 'action.spec', 214);
      if (String(a.spec).trim().startsWith('-') || /\s/.test(String(a.spec).trim())) fail('action.spec');
    } else if (a.type === 'install_git') text(a.url, 'action.url', 4096);
    else if (!['auto_update', 'retire_legacy', 'retry_migration'].includes(String(a.type))) text(a.pluginId ?? a.pluginName, 'action.pluginId', 128);
    if (a.type === 'rollback') text(a.version, 'action.version', 64);
    if (a.type === 'set_component') {
      if (typeof a.component !== 'string' || !/^(?:skills|commands|mcp|hooks)\/[^/\0]{1,128}$/.test(a.component)) fail('action.component');
      if (typeof a.enabled !== 'boolean') fail('action.enabled');
    }
    if (a.allowRisky !== undefined && typeof a.allowRisky !== 'boolean') fail('action.allowRisky');
    return;
  }
  if (!MARKET_ACTIONS.includes(String(a.type))) fail('action.type');
  if (a.type === 'add_source') {
    if (a.trusted !== undefined && typeof a.trusted !== 'boolean') fail('action.trusted');
    return text(a.url, 'action.url', 4096);
  }
  if (a.type === 'set_trusted' && typeof a.trusted !== 'boolean') fail('action.trusted');
  text(a.sourceUrlOrPath, 'action.sourceUrlOrPath', 4096, a.type === 'refresh');
  if (['install', 'uninstall', 'update'].includes(String(a.type))) text(a.pluginRelativePath, 'action.pluginRelativePath', 4096);
  if (a.allowRisky !== undefined && typeof a.allowRisky !== 'boolean') fail('action.allowRisky');
}

export function skillsCatalogPayload(command: CommandName, payload: Payload) {
  if (command === 'skills_catalog_default_root') return;
  const key = command === 'skills_catalog_list_roots' ? 'root' : command === 'skills_catalog_read_skill' ? 'dir' : 'root';
  const value = payload[key];
  if (command === 'skills_catalog_load' && (value === undefined || value === null)) return;
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw new Error(`invalid_payload: ${key}`);
  if (command === 'skills_catalog_load' && payload.builtinRoot !== undefined && payload.builtinRoot !== null) {
    if (typeof payload.builtinRoot !== 'string' || payload.builtinRoot.length > 4096 || payload.builtinRoot.includes('\0')) throw new Error('invalid_payload: builtinRoot');
  }
}

/** 我的指令 (W2.7 / S8): template names are file stems, content is bounded. */
export function promptsPayload(command: CommandName, payload: Payload) {
  if (command === 'prompts_list') {
    if (payload.cwd !== undefined && payload.cwd !== null && (typeof payload.cwd !== 'string' || !payload.cwd || payload.cwd.length > 4096 || payload.cwd.includes('\0'))) throw new Error('invalid_payload: cwd');
    return;
  }
  if (payload.scope !== undefined && payload.scope !== null && payload.scope !== 'global' && payload.scope !== 'workspace') throw new Error('invalid_payload: scope');
  if (payload.cwd !== undefined && payload.cwd !== null && (typeof payload.cwd !== 'string' || !payload.cwd || payload.cwd.length > 4096 || payload.cwd.includes('\0'))) throw new Error('invalid_payload: cwd');
  const name = payload.name;
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new Error('invalid_payload: name');
  if (command === 'prompts_save') {
    if (typeof payload.content !== 'string' || !payload.content.trim() || payload.content.length > 512 * 1024) throw new Error('invalid_payload: content');
    for (const key of ['description', 'argumentHint'] as const) {
      const value = payload[key];
      if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > 200)) throw new Error(`invalid_payload: ${key}`);
    }
  }
}
