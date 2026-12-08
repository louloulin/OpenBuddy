import { useCallback, useEffect, useState } from "react";
import { agentGoalGet, agentGoalSave, type SessionGoal } from "@openbuddy/client/api/session";

/**
 * §5.4 #8 长期目标 (Muse Goal 对齐)：给任务一个跨回合的目标 + 里程碑，
 * 进度 = 已完成里程碑 / 总数，随会话元数据持久化（重启后仍在）。
 * 简约呈现：一行目标文本 + 一串可勾选的里程碑，不新增常驻浮层。
 */
export function useGoal(sessionId?: string) {
  const [goal, setGoal] = useState<SessionGoal | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    setGoal(null);
    setLoaded(false);
    if (!sessionId) return;
    agentGoalGet(sessionId)
      .then((next) => { if (alive) setGoal(next); })
      .catch(() => { if (alive) setGoal(null); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [sessionId]);
  const save = useCallback(async (next: Pick<SessionGoal, "text" | "milestones"> | null) => {
    if (!sessionId) return;
    const saved = await agentGoalSave(sessionId, next);
    setGoal(saved);
  }, [sessionId]);
  return { goal, loaded, save };
}

export function goalProgress(goal: SessionGoal | null) {
  const total = goal?.milestones.length ?? 0;
  const done = goal?.milestones.filter((m) => m.done).length ?? 0;
  return { done, total };
}

export function GoalCard({ goal, onSave }: { goal: SessionGoal | null; onSave: (next: Pick<SessionGoal, "text" | "milestones"> | null) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(goal?.text ?? "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setEditing(false); setText(goal?.text ?? ""); setDraft(""); }, [goal?.updatedAt, goal?.text]);

  const { done, total } = goalProgress(goal);
  const run = async (next: Pick<SessionGoal, "text" | "milestones"> | null) => {
    setBusy(true);
    try { await onSave(next); } finally { setBusy(false); }
  };
  const milestones = goal?.milestones ?? [];

  if (!goal && !editing) {
    return (
      <section className="task-overview__section task-goal" aria-label="任务目标">
        <button type="button" className="task-goal__empty" onClick={() => setEditing(true)}>＋ 设定长期目标</button>
      </section>
    );
  }

  if (editing) {
    return (
      <section className="task-overview__section task-goal" aria-label="任务目标">
        <div className="task-overview__head"><span>目标</span></div>
        <input
          className="task-goal__input"
          value={text}
          autoFocus
          maxLength={2000}
          placeholder="这个任务要持续推进的投研命题，例如：完成新能源行业深度研究"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) void run({ text: text.trim(), milestones }); }}
        />
        <div className="task-goal__actions">
          <button type="button" className="task-overview__link" disabled={busy || !text.trim()} onClick={() => void run({ text: text.trim(), milestones })}>保存目标</button>
          <button type="button" className="task-overview__link" disabled={busy} onClick={() => { setEditing(false); setText(goal?.text ?? ""); }}>取消</button>
        </div>
      </section>
    );
  }

  return (
    <section className="task-overview__section task-goal" aria-label="任务目标">
      <div className="task-overview__head">
        <span>目标</span>
        <span className="task-overview__meta">
          {total > 0 && `${done}/${total} · `}
          <button type="button" className="task-overview__link" onClick={() => setEditing(true)}>编辑</button>
          <button type="button" className="task-overview__link" disabled={busy} onClick={() => void run(null)}>清除</button>
        </span>
      </div>
      <p className="task-goal__text">{goal?.text}</p>
      {total > 0 && (
        <div className="plan-panel__progress-bar"><div className="plan-panel__progress-fill" style={{ width: `${Math.round((done / total) * 100)}%` }} /></div>
      )}
      <ul className="task-goal__milestones">
        {milestones.map((m) => (
          <li key={m.id} className="task-goal__milestone">
            <label className="task-goal__check">
              <input
                type="checkbox"
                checked={m.done}
                disabled={busy}
                onChange={() => void run({ text: goal!.text, milestones: milestones.map((entry) => entry.id === m.id ? { ...entry, done: !entry.done } : entry) })}
              />
              <span className={m.done ? "task-goal__done" : ""}>{m.text}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="task-goal__add">
        <input
          className="task-goal__input"
          value={draft}
          maxLength={200}
          placeholder="添加里程碑（回车）"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            const value = draft.trim();
            if (e.key !== "Enter" || !value) return;
            void run({
              text: goal!.text,
              milestones: [...milestones, { id: crypto.randomUUID(), text: value, done: false }],
            }).then(() => setDraft(""));
          }}
        />
      </div>
    </section>
  );
}
