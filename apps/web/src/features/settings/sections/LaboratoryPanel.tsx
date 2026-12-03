/**
 * 实验室 (20261202-buddy C5-11)。
 *
 * 每个开关都对应一处真实行为，默认值与正式功能不同；随时可以回滚，且只影响本机。
 * 设置写在 `apps/web/src/app/state/experiments-store.ts`（localStorage）。
 */
import { FlaskConical, RotateCcw } from "@/shared/icons/lucide";
import { Alert, Button, Switch, Tag } from "@/shared/ui";
import { EXPERIMENT_DEFAULTS, EXPERIMENT_LABELS, useExperiments, type Experiments } from "@/app/state/experiments-store";
import { SectionShell, SettingGroup, SettingRow } from "./shared";
import "./laboratory.css";

const KEYS = Object.keys(EXPERIMENT_DEFAULTS) as Array<keyof Experiments>;

export function LaboratoryPanel() {
  const experiments = useExperiments();
  const setExperiment = useExperiments((s) => s.setExperiment);
  const reset = useExperiments((s) => s.reset);
  const changed = KEYS.some((key) => experiments[key] !== EXPERIMENT_DEFAULTS[key]);

  return (
    <SectionShell
      title="实验室"
      desc="实验特性可能调整或移除；每个开关都可随时回滚，只影响本机界面。"
    >
      <Alert tone="info" title="关于实验特性">
        这里的能力不一定进入正式版本。默认值与正式功能不同，恢复默认后立即回到出厂状态。
      </Alert>

      <SettingGroup>
        {KEYS.map((key) => {
          const meta = EXPERIMENT_LABELS[key];
          return (
            <SettingRow
              key={key}
              icon={<FlaskConical size={16} />}
              title={
                <>
                  {meta.title}
                  <Tag tone={meta.defaultOn ? "success" : "default"}>{meta.defaultOn ? "默认开" : "默认关"}</Tag>
                </>
              }
              desc={meta.desc}
              control={
                <Switch
                  checked={experiments[key]}
                  onChange={(next) => setExperiment(key, next)}
                  label={meta.title}
                />
              }
            />
          );
        })}
      </SettingGroup>

      <div className="laboratory__foot">
        <span className="data-card__hint">{changed ? "已修改部分实验开关。" : "当前均为默认状态。"}</span>
        <Button variant="ghost" size="sm" leadingIcon={<RotateCcw size={14} />} onClick={reset} disabled={!changed}>
          恢复默认
        </Button>
      </div>
    </SectionShell>
  );
}
