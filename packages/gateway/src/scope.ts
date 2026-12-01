// 设备授权范围。单独成文件，让 store / policy 只依赖它而不回指 auth（避免 auth ↔ store 循环）。
export const SCOPES = ['sessions:read', 'sessions:write', 'approve', 'proxy'] as const
export type Scope = (typeof SCOPES)[number]

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value)
}
