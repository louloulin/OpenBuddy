import { Download, ExternalLink, FolderOpen, Github, RefreshCw } from "@/shared/icons/lucide";
import { useState } from "react";
import { APP_VERSION } from "@/app/app-version";
import { useUpdateStore } from "@/app/state/update-store";
import logoUrl from "@/assets/openbuddy-logo.png";
import { openPath, openUrl, revealInFolder } from "@openbuddy/client/api/files";
import { updateDownload, type UpdateDownloadResult } from "@openbuddy/client/api/update";
import { useLocale } from "../../../shared/i18n";
import { SectionShell } from "./shared";

/**
 * 关于 (20261116-pii W6.3 / A3)：版本、引擎与更新检查。
 *
 * 「检查更新」是真实请求：宿主默认读本项目 GitHub Release 的 latest.json（正式通道），测试
 * 通道解析最新预发布；OPENBUDDY_UPDATE_FEED 仍可覆盖成本地镜像。应用不会静默安装：清单与
 * 安装包都经过 HTTPS / sha256 / size 校验，下载后由用户手动打开安装包。
 */
const ENGINE_PACKAGE = "@earendil-works/pi-coding-agent";

const REASON: Record<string, string> = {
  update_feed_unconfigured: "未配置更新源（OPENBUDDY_UPDATE_FEED）",
  invalid_feed_url: "更新源地址无效",
  insecure_feed_url: "更新源必须使用 HTTPS（本机调试除外）",
  update_feed_timeout: "更新源连接超时",
  update_feed_http_404: "更新清单不存在（404）",
  update_channel_mismatch: "更新通道不匹配",
  invalid_manifest: "更新清单格式不正确",
  invalid_manifest_version: "更新清单版本号无效",
  invalid_manifest_download: "更新清单缺少下载地址",
  invalid_manifest_sha256: "更新清单校验值无效",
  invalid_manifest_json: "更新清单不是有效 JSON",
  update_manifest_too_large: "更新清单过大",
  update_no_asset_for_platform: "该版本没有适用于当前系统的安装包",
  update_beta_feed_unavailable: "暂未找到可用的测试版发布",
  update_beta_feed_timeout: "查询测试版发布超时",
  update_download_failed: "下载失败，请检查网络后重试",
  update_download_timeout: "下载超时",
  update_download_empty: "下载内容为空",
  update_download_too_large: "安装包超过大小上限",
  update_size_mismatch: "安装包大小与清单不一致，已删除下载文件",
  update_checksum_mismatch: "安装包校验失败，已删除下载文件",
};
const explain = (error: unknown) => {
  const message = String(error instanceof Error ? error.message : error ?? "").replace(/^Error:\s*/, "");
  return REASON[message] ?? message.replace(/^update_(?:feed|download|beta_feed)_http_/, "更新源返回 HTTP ");
};

export function AboutSettingsPanel() {
  const { t } = useLocale();
  const status = useUpdateStore((s) => s.status);
  const result = useUpdateStore((s) => s.result);
  const error = useUpdateStore((s) => s.error);
  const channel = useUpdateStore((s) => s.channel);
  const autoCheck = useUpdateStore((s) => s.autoCheck);
  const lastCheckedAt = useUpdateStore((s) => s.lastCheckedAt);
  const check = useUpdateStore((s) => s.check);
  const setChannel = useUpdateStore((s) => s.setChannel);
  const setAutoCheck = useUpdateStore((s) => s.setAutoCheck);
  const dismiss = useUpdateStore((s) => s.dismiss);

  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState<UpdateDownloadResult | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const checking = status === "checking";
  const statusText =
    status === "checking"
      ? t("about.checking")
      : status === "available" && result
        ? t("about.available", { version: result.version })
        : status === "up-to-date"
          ? t("about.upToDate", { version: result?.currentVersion ?? APP_VERSION })
          : status === "error"
            ? explain(error)
            : null;

  const download = async () => {
    if (!result || result.status !== "available" || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    setDownloaded(null);
    try {
      setDownloaded(await updateDownload(result.download));
    } catch (err) {
      setDownloadError(explain(err));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <SectionShell title={t("about.title")} desc={t("about.desc")}>
      <div className="about-card">
        <div className="about-card__brand">
          <img className="about-card__logo" src={logoUrl} alt="" width={46} height={46} />
          <div>
            <div className="about-card__name">OpenBuddy</div>
            <div className="about-card__version">v{APP_VERSION} · {t("about.tagline")}</div>
          </div>
        </div>
        <dl className="about-card__facts">
          <div>
            <dt>{t("about.engine")}</dt>
            <dd>
              <code>{ENGINE_PACKAGE}</code>
            </dd>
          </div>
          <div>
            <dt>{t("about.updateChannel")}</dt>
            <dd>
              <div className="about-card__channels" role="group" aria-label={t("about.updateChannel")}>
                <button
                  type="button"
                  className={`sec-btn${channel === "stable" ? " sec-btn--ink" : ""}`}
                  aria-pressed={channel === "stable"}
                  onClick={() => setChannel("stable")}
                >
                  {t("about.channel.stable")}
                </button>
                <button
                  type="button"
                  className={`sec-btn${channel === "beta" ? " sec-btn--ink" : ""}`}
                  aria-pressed={channel === "beta"}
                  onClick={() => setChannel("beta")}
                >
                  {t("about.channel.beta")}
                </button>
              </div>
            </dd>
          </div>
          <div>
            <dt>{t("about.update")}</dt>
            <dd>
              <button type="button" className="sec-btn" onClick={() => void check({ force: true })} disabled={checking}>
                <RefreshCw size={14} /> {checking ? t("about.checking") : t("about.check")}
              </button>
              {statusText && <span className="about-card__status" role="status">{statusText}</span>}
            </dd>
          </div>
          <div>
            <dt>{t("about.autoCheckLabel")}</dt>
            <dd>
              <label className="about-card__pref">
                <input type="checkbox" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
                {t("about.autoCheck")}
              </label>
              <span className="about-card__status">
                {lastCheckedAt ? t("about.lastChecked", { time: new Date(lastCheckedAt).toLocaleString() }) : t("about.neverChecked")}
              </span>
            </dd>
          </div>
          <div>
            <dt>{t("about.license")}</dt>
            <dd>{t("about.licenseValue")}</dd>
          </div>
          <div>
            <dt>{t("about.docs")}</dt>
            <dd>
              <a href="https://github.com/badlogic/pi-mono/" target="_blank" rel="noreferrer">
                <ExternalLink size={12} /> Pi SDK
              </a>
            </dd>
          </div>
          <div>
            <dt>{t("about.feedback")}</dt>
            <dd>
              {t("about.feedbackValue")}<Github size={12} />
            </dd>
          </div>
        </dl>
        {result?.status === "available" && (
          <div className="about-card__update" role="region" aria-label="可用更新">
            <div className="about-card__update-head">
              <strong>v{result.version}</strong>
              {result.publishedAt && <span>{new Date(result.publishedAt).toLocaleDateString()}</span>}
              <span>{result.channel === "beta" ? t("about.channel.beta") : t("about.channel.stable")}</span>
            </div>
            {result.notes && <p className="about-card__notes">{result.notes}</p>}
            <div className="about-card__actions">
              <button type="button" className="sec-btn sec-btn--ink" onClick={() => void download()} disabled={downloading}>
                <Download size={14} /> {downloading ? t("about.downloading") : t("about.downloadInstaller")}
              </button>
              <button type="button" className="sec-btn" onClick={() => void openUrl(result.download.url)}>
                <ExternalLink size={14} /> {t("about.download")}
              </button>
              <button type="button" className="sec-btn" onClick={() => dismiss(result.version)}>
                {t("about.dismiss")}
              </button>
            </div>
            {downloadError && <p className="sec-error" role="alert">{downloadError}</p>}
            {downloaded && (
              <div className="about-card__downloaded">
                <p className="about-card__status" role="status">
                  {t("about.downloaded")} · {downloaded.bytes} B · sha256 {downloaded.sha256.slice(0, 12)}…
                </p>
                <p className="sec-footnote about-card__path">{downloaded.path}</p>
                <div className="about-card__actions">
                  <button type="button" className="sec-btn sec-btn--ink" onClick={() => void openPath(downloaded.path)}>
                    <ExternalLink size={14} /> {t("about.openInstaller")}
                  </button>
                  <button type="button" className="sec-btn" onClick={() => void revealInFolder(downloaded.path)}>
                    <FolderOpen size={14} /> {t("about.openFolder")}
                  </button>
                </div>
              </div>
            )}
            <p className="sec-footnote">{t("about.downloadReady")}</p>
          </div>
        )}
      </div>
    </SectionShell>
  );
}
