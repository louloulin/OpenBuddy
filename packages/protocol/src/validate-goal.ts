/** §5.4 #8 长期目标：`agent_goal_get` / `agent_goal_save` 的载荷边界校验（goal 为 null 表示清除）。 */
export function isGoalCommand(command: string): boolean {
  return command === 'agent_goal_get' || command === 'agent_goal_save';
}

export function validateGoalCommand(command: string, payload: Record<string, unknown>): void {
  const sessionId = payload.sessionId;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256 || sessionId.includes('\0')) throw new Error('invalid_payload: sessionId');
  if (command === 'agent_goal_get') return;
  if (!('goal' in payload)) throw new Error('invalid_payload: goal');
  validateGoalPayload(payload.goal);
}

function validateGoalPayload(goal: unknown): void {
  if (goal === null) return;
  if (typeof goal !== 'object' || Array.isArray(goal)) throw new Error('invalid_payload: goal');
  const record = goal as Record<string, unknown>;
  if (record.text !== undefined && (typeof record.text !== 'string' || record.text.length > 2000)) throw new Error('invalid_payload: goal.text');
  if (record.milestones === undefined) return;
  if (!Array.isArray(record.milestones) || record.milestones.length > 30) throw new Error('invalid_payload: goal.milestones');
  for (const raw of record.milestones) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_payload: goal.milestones');
    const item = raw as Record<string, unknown>;
    if (item.id !== undefined && (typeof item.id !== 'string' || item.id.length > 64)) throw new Error('invalid_payload: goal.milestones.id');
    if (typeof item.text !== 'string' || item.text.length > 200) throw new Error('invalid_payload: goal.milestones.text');
    if (item.done !== undefined && typeof item.done !== 'boolean') throw new Error('invalid_payload: goal.milestones.done');
  }
}
