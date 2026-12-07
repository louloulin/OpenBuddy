/**
 * 知识访问控制（20261206 KB-3）：显式挂载 + 读写分级 + owner / tool 双平面 + 无痕零访问。
 *
 * 从「知识库面板」里拆出来：新的 Obsidian 式工作区（KB-6）与旧面板共用同一块 UI，
 * 避免两处各写一份授权逻辑。
 */
import { useEffect, useState } from "react";
import {
  knowledgeAccessStatus,
  knowledgeMountGrant,
  knowledgeMountRevoke,
  knowledgeMountsList,
  knowledgeSessionPrivacy,
  type KnowledgeAccessStatus,
  type KnowledgeMountInfo,
} from "@openbuddy/client/agent-client";

interface KnowledgeAccessPanelProps {
  /** 临时反馈（可选）。 */
  onToast?: (msg: string) => void;
  /** 授权变化后通知父级刷新（用于把库目录挂上 / 撤掉）。 */
  onChanged?: () => void;
}

export function KnowledgeAccessPanel({ onToast, onChanged }: KnowledgeAccessPanelProps) {
  const [mounts, setMounts] = useState<KnowledgeMountInfo[]>([]);
  const [accessStatus, setAccessStatus] = useState<KnowledgeAccessStatus | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([knowledgeMountsList(), knowledgeAccessStatus()])
      .then(([m, s]) => {
        if (cancelled) return;
        setMounts(m);
        setAccessStatus(s);
      })
      .catch(() => {
        /* 老宿主没有访问控制命令：保持空态，不阻塞其它功能。 */
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const refresh = () => {
    setRefreshKey((k) => k + 1);
    onChanged?.();
  };

  /** 调整 tool 平面授权（写蕴含读由服务层保证）。 */
  const grantTool = async (mount: KnowledgeMountInfo, action: "read" | "write") => {
    try {
      await knowledgeMountGrant(mount.id, "tool", { [action]: !mount.tool[action] });
      refresh();
    } catch (e) {
      onToast?.(`授权失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  /** 撤销文件夹挂载（内置笔记空间受保护，服务层拒绝）。 */
  const revokeMount = async (mount: KnowledgeMountInfo) => {
    try {
      await knowledgeMountRevoke(mount.id);
      onToast?.(`已撤销「${mount.label}」的访问授权`);
      refresh();
    } catch (e) {
      onToast?.(`撤销失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  /** 无痕会话：对任何挂载零访问。 */
  const toggleIncognito = async () => {
    const sessionId = accessStatus?.sessionId;
    if (!sessionId) return;
    try {
      await knowledgeSessionPrivacy(sessionId, !accessStatus.incognito);
      refresh();
    } catch (e) {
      onToast?.(`隐私切换失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  if (mounts.length === 0) return null;

  return (
    <div className="kb-panel__access" role="region" aria-label="知识访问控制">
      <div className="kb-panel__access-head">
        <span className="kb-panel__access-title">访问控制</span>
        <label
          className="kb-panel__privacy"
          title={accessStatus?.sessionId ? "无痕会话对任何知识挂载零访问" : "当前没有活动会话，无法切换无痕"}
        >
          <input
            type="checkbox"
            checked={accessStatus?.incognito ?? false}
            disabled={!accessStatus?.sessionId}
            onChange={() => void toggleIncognito()}
            aria-label="本会话无痕（知识零访问）"
          />
          无痕会话
        </label>
      </div>
      <ul className="kb-panel__access-list">
        {mounts.map((mount) => {
          const status = accessStatus?.mounts.find((m) => m.id === mount.id);
          const denied = status?.owner.read.allowed === false;
          return (
            <li key={mount.id} className="kb-panel__access-row">
              <div className="kb-panel__access-mount">
                <span className="kb-panel__access-label" title={mount.path}>
                  {mount.label}
                </span>
                <span className={`kb-panel__access-kind kb-panel__access-kind--${mount.kind}`}>
                  {mount.kind === "space" ? "内置空间" : "文件夹"}
                </span>
                {mount.kind === "folder" && (
                  <button
                    type="button"
                    className="kb-panel__access-revoke"
                    onClick={() => void revokeMount(mount)}
                    aria-label={`撤销挂载 ${mount.label}`}
                    title="撤销此文件夹的访问授权（可重新添加恢复）"
                  >
                    撤销
                  </button>
                )}
              </div>
              <div className="kb-panel__access-grants">
                <span className="kb-panel__access-plane">本人</span>
                <span className={`kb-panel__access-pill${mount.owner.read ? " is-on" : ""}`}>读</span>
                <span className={`kb-panel__access-pill${mount.owner.write ? " is-on" : ""}`}>写</span>
                <span className="kb-panel__access-plane">模型</span>
                <button
                  type="button"
                  className={`kb-panel__access-pill kb-panel__access-toggle${mount.tool.read ? " is-on" : ""}`}
                  aria-pressed={mount.tool.read}
                  aria-label={`模型读取 ${mount.label}`}
                  onClick={() => void grantTool(mount, "read")}
                  title="允许模型读取此挂载"
                >
                  读
                </button>
                <button
                  type="button"
                  className={`kb-panel__access-pill kb-panel__access-toggle${mount.tool.write ? " is-on" : ""}`}
                  aria-pressed={mount.tool.write}
                  aria-label={`模型写入 ${mount.label}`}
                  onClick={() => void grantTool(mount, "write")}
                  title="允许模型写入此挂载（写入自动包含读取）"
                >
                  写
                </button>
              </div>
              {denied && <div className="kb-panel__access-denied">本人访问已被撤销，内容命令将拒绝</div>}
            </li>
          );
        })}
      </ul>
      {accessStatus?.incognito && (
        <div className="kb-panel__access-incognito" role="status">
          无痕会话已开启：对该会话的任何知识读取 / 检索 / 写入一律拒绝
        </div>
      )}
    </div>
  );
}
