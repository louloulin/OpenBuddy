/**
 * 执行后端（20261207 BR-3 / BR-5）：三档策略 + 受管 Chrome 档案与启动/停止。
 *
 * 所有事实都来自 `browser_use_backends`：这里不推断「能不能用」，只把宿主返回的
 * `installed` / `running` / `reason` 如实翻译成中文并给出下一步。
 */
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldQuestion } from "@/shared/icons/lucide";
import {
  browserUseBackends,
  browserUseManagedLaunch,
  browserUseManagedStop,
  browserUseProfilesCreate,
  browserUseProfilesDelete,
  browserUseProfilesRename,
  browserUseSetPolicy,
  type BrowserBackendState,
  type BrowserPolicy,
} from "@openbuddy/client/api/native";
import {
  DEFAULT_BROWSER_POLICY,
  type BrowserManagedBackendStatus,
} from "@openbuddy/protocol/browser-backend";
import { useCapability } from "@/app/state/capabilities-store";
import { Button, Select, Tag } from "@/shared/ui";
import { SettingGroup, SettingRow } from "./shared";
import "./device-connections.css";

interface PolicyOption {
  value: BrowserPolicy;
  label: string;
  desc: string;
}

/** 三档策略的稳定顺序（默认「必需」）；文案只描述真实行为，不夸大。 */
export const POLICY_OPTIONS: readonly PolicyOption[] = [
  {
    value: "required",
    label: "必需（仅扩展）",
    desc: "只用 Chrome 扩展。扩展没连上就拒绝执行，不会悄悄换成别的浏览器。",
  },
  {
    value: "preferred",
    label: "优先（只读可回退）",
    desc: "扩展优先。扩展没连上时，只有只读观察能回退受管 Chrome；导航、点击等写操作仍拒绝。",
  },
  {
    value: "allow-cdp",
    label: "允许 CDP（全部可回退）",
    desc: "扩展优先。扩展没连上时读和写都可回退受管 Chrome；受管实例是独立浏览器，登录态与你的 Chrome 不同。",
  },
];

/** 当前策略的展示名（未知值按默认处理，与宿主 fail-closed 一致）。 */
export function policyLabel(policy: BrowserPolicy | undefined): string {
  return POLICY_OPTIONS.find((option) => option.value === policy)?.label ?? POLICY_OPTIONS[0].label;
}

/** 受管 Chrome 的状态徽标：只描述用户能改变的事实。 */
export function managedChromeBadge(
  managed: BrowserManagedBackendStatus | null | undefined,
): { label: string; tone: "default" | "success" | "warning" } {
  if (!managed) return { label: "不可用", tone: "default" };
  if (!managed.installed) return { label: "未安装 Chrome", tone: "warning" };
  if (!managed.running) return { label: "未启动", tone: "default" };
  return { label: "运行中", tone: "success" };
}

/** 为什么受管 Chrome 还不可用；技术原因原样保留，便于排障。 */
export function managedChromeReason(managed: BrowserManagedBackendStatus | null | undefined): string {
  if (!managed) return "当前宿主不提供受管 Chrome 后端；桌面版才能创建独立档案并启动。";
  const detail = managed.reason ? `（${managed.reason}）` : "";
  if (!managed.installed) return `没有在本机找到 Chrome，受管后端无法启动。安装 Chrome 后回到这里刷新。${detail}`;
  if (!managed.running) return `已检测到 Chrome，但受管实例尚未启动。${detail}`;
  return "受管 Chrome 正在运行；CDP 只在受管实例内可见，不会接管你日常用的浏览器。";
}

function describeError(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export function BrowserBackendSection() {
  const hasBackends = useCapability("browser_use_backends");
  const [state, setState] = useState<BrowserBackendState | null>(null);
  const [profileId, setProfileId] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [headless, setHeadless] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profiles = state?.profiles ?? [];
  const managed = state?.status.managed;
  const extension = state?.status.extension;
  const policy = state?.policy ?? DEFAULT_BROWSER_POLICY;

  const load = useCallback(async () => {
    if (!hasBackends) return;
    setBusy(true);
    try {
      setState(await browserUseBackends());
      setError(null);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }, [hasBackends]);

  useEffect(() => {
    void load();
  }, [load]);

  // 选中的 profile 失效时（首次加载 / 删除后）收敛到活动实例或第一项。
  useEffect(() => {
    if (!profiles.length) {
      if (profileId) setProfileId("");
      return;
    }
    if (profileId && profiles.some((profile) => profile.id === profileId)) return;
    const active = managed?.profileId;
    setProfileId(active && profiles.some((profile) => profile.id === active) ? active : profiles[0].id);
  }, [profiles, managed?.profileId, profileId]);

  // 选中项变化时把输入框预填为该档案名，重命名不用重新输入。
  useEffect(() => {
    const selected = profiles.find((profile) => profile.id === profileId);
    setNameDraft(selected ? (selected.label ?? selected.id) : "");
  }, [profileId, profiles]);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setState(await browserUseBackends());
      setError(null);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const name = nameDraft.trim();

  const choosePolicy = (next: BrowserPolicy) => {
    if (next === policy || busy) return;
    void run(() => browserUseSetPolicy(next));
  };

  const createProfile = () => {
    if (!name || busy) return;
    void run(async () => {
      const created = await browserUseProfilesCreate(name);
      setProfileId(created.id);
    });
  };

  const renameProfile = () => {
    if (!profileId || !name || busy) return;
    void run(() => browserUseProfilesRename(profileId, name));
  };

  const removeProfile = () => {
    if (!profileId || busy) return;
    void run(async () => {
      await browserUseProfilesDelete(profileId);
      setProfileId("");
      setConfirmDelete(false);
    });
  };

  const launch = () => {
    if (busy) return;
    void run(() => browserUseManagedLaunch({ profileId: profileId || undefined, headless }));
  };

  const stop = () => {
    if (busy) return;
    void run(() => browserUseManagedStop(profileId || undefined));
  };

  if (!hasBackends) {
    return (
      <SettingGroup title="执行后端">
        <SettingRow
          icon={<ShieldQuestion size={16} />}
          title="受管 Chrome"
          desc="当前宿主不提供受管浏览器后端；桌面版才能创建独立 Chrome 档案并启动。"
          control={<Tag>不可用</Tag>}
        />
      </SettingGroup>
    );
  }

  const badge = managedChromeBadge(managed);
  const selected = profiles.find((profile) => profile.id === profileId);

  return (
    <SettingGroup title="执行后端">
      <SettingRow
        icon={<ShieldQuestion size={16} />}
        title="Chrome 扩展"
        desc={
          !state
            ? "正在读取扩展状态…"
            : extension?.available
              ? "扩展已连接，策略允许时优先走它（使用你的登录态）。"
              : extension?.available === false
                ? "扩展未连接。请确认 Chrome 正在运行、已加载 OpenBuddy 扩展，并在「设备连接」登记本机宿主。"
                : "扩展未连接；扩展不可用时按下面的策略处理。"
        }
        control={
          <div className="device-connections__computer-actions">
            <Tag tone={!state ? "default" : extension?.available ? "success" : "warning"}>
              {!state ? "读取中" : extension?.available ? "已连接" : "未连接"}
            </Tag>
            <Button size="sm" variant="ghost" leadingIcon={<RefreshCw size={14} />} loading={busy} onClick={() => void load()}>
              刷新
            </Button>
          </div>
        }
      />

      <SettingRow title="执行策略" desc="扩展连不上时怎么办。默认「必需」，不会悄悄换后端。" />

      <div className="device-connections__policies" role="radiogroup" aria-label="浏览器执行策略">
        {POLICY_OPTIONS.map((option) => {
          const active = option.value === policy;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              aria-pressed={active}
              className={"device-connections__policy" + (active ? " is-active" : "")}
              disabled={!state || busy}
              onClick={() => choosePolicy(option.value)}
            >
              <span className="device-connections__policy-label">{option.label}</span>
              <span className="device-connections__policy-desc">{option.desc}</span>
            </button>
          );
        })}
      </div>

      {state ? (
        <SettingRow
          title="受管 Chrome"
          desc={managedChromeReason(managed)}
          control={<Tag tone={badge.tone}>{badge.label}</Tag>}
        />
      ) : (
        <SettingRow title="受管 Chrome" desc="正在读取受管浏览器状态…" control={<Tag>读取中</Tag>} />
      )}

      {state && managed?.installed ? (
        <>
          <SettingRow
            title="档案"
            desc="每个档案是独立的 Chrome 用户目录，登录态互不影响。"
            control={
              <Select
                aria-label="受管 Chrome 档案"
                value={profileId}
                disabled={busy || profiles.length === 0}
                onChange={(event) => {
                  setProfileId(event.target.value);
                  setConfirmDelete(false);
                }}
              >
                {profiles.length === 0 ? (
                  <option value="">（还没有档案）</option>
                ) : (
                  profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.label ?? profile.id}
                      {profile.running ? "（运行中）" : ""}
                    </option>
                  ))
                )}
              </Select>
            }
          />

          <div className="device-connections__profile-actions">
            <input
              className="device-connections__profile-input"
              value={nameDraft}
              maxLength={40}
              placeholder="档案名称（1–40 字）"
              aria-label="档案名称"
              disabled={busy}
              onChange={(event) => setNameDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  createProfile();
                }
              }}
            />
            <Button size="sm" disabled={!name || busy} onClick={createProfile}>
              新建
            </Button>
            <Button size="sm" variant="ghost" disabled={!selected || !name || busy} onClick={renameProfile}>
              重命名
            </Button>
            {selected && confirmDelete ? (
              <>
                <Button size="sm" variant="danger" disabled={busy} onClick={removeProfile}>
                  确认删除
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
                  取消
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" disabled={!selected || busy} onClick={() => setConfirmDelete(true)}>
                删除
              </Button>
            )}
          </div>

          <SettingRow
            title="启动与停止"
            desc={
              managed.running
                ? `受管实例运行中${selected ? `（${selected.label ?? selected.id}）` : ""}；停止后释放 CDP 端点。`
                : "启动会用所选档案打开一个独立的受管 Chrome 窗口。"
            }
            control={
              <div className="device-connections__computer-actions">
                <label className="device-connections__checkbox">
                  <input
                    type="checkbox"
                    checked={headless}
                    disabled={busy || managed.running}
                    onChange={(event) => setHeadless(event.target.checked)}
                  />
                  无头运行
                </label>
                <Button size="sm" disabled={managed.running || busy} onClick={launch}>
                  启动
                </Button>
                <Button size="sm" variant="ghost" disabled={!managed.running || busy} onClick={stop}>
                  停止
                </Button>
              </div>
            }
          />
        </>
      ) : state ? (
        <SettingRow
          title="安装 Chrome"
          desc="受管后端依赖本机 Chrome。安装后回到这里刷新，即可新建档案并启动。"
          control={
            <Button size="sm" variant="ghost" leadingIcon={<RefreshCw size={14} />} loading={busy} onClick={() => void load()}>
              刷新
            </Button>
          }
        />
      ) : null}

      {error && <div className="device-connections__error" role="alert">{error}</div>}
    </SettingGroup>
  );
}
