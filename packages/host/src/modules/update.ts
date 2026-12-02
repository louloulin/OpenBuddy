import { join } from "node:path";
import type { HostModuleFactory } from "../module.js";
import { UpdateService, type UpdateChannel } from "@openbuddy/services/update/update";
import { DEFAULT_GITCODE_REPO, DEFAULT_UPDATE_REPO, resolveBetaFeed, resolveGitCodeFeed, stableFeedUrl } from "@openbuddy/services/update/feed";

/**
 * 更新检查 (A3): a real manifest fetch, never a silent install.
 *
 * With no explicit feed the host defaults to this project's GitHub Releases: stable reads the
 * newest Release's `latest.json`, beta resolves the newest published prerelease through the
 * Releases API. `OPENBUDDY_UPDATE_FEED` (desktop env) and a per-call `feedUrl` still override
 * that, so E2E runs keep pointing at a local mirror. `update_download` fetches the installer into
 * `<userData>/updates` and verifies size + sha256 before revealing it.
 */
export const updateModule: HostModuleFactory = (ctx) => {
  const fetchImpl = ctx.options.fetchImpl ?? fetch;
  const service = new UpdateService({
    currentVersion: ctx.options.appVersion ?? "0.0.0-dev",
    ...(ctx.options.updateFeed ? { feedUrl: ctx.options.updateFeed } : {}),
    ...(ctx.options.fetchImpl ? { fetchImpl: ctx.options.fetchImpl } : {}),
  });
  return {
    id: "update",
    commands: {
      update_check: async (payload) => {
        const channel: UpdateChannel = payload.channel === "beta" ? "beta" : "stable";
        if (payload.channel !== undefined && payload.channel !== "beta" && payload.channel !== "stable") {
          throw new Error("invalid_payload: channel");
        }
        const requested = typeof payload.feedUrl === "string" && payload.feedUrl.trim() ? payload.feedUrl.trim() : undefined;
        const override = requested ?? ctx.options.updateFeed;
        if (override) return service.check({ feedUrl: override, channel });
        if (channel === "beta") {
          try {
            const betaUrl = await resolveBetaFeed(DEFAULT_UPDATE_REPO, fetchImpl);
            return await service.check({ feedUrl: betaUrl, channel: "beta" });
          } catch (error) {
            // 没有任何带 latest.json 的预发布时退回正式通道，避免「检查更新」变成死路。
            if ((error as Error)?.message !== "update_beta_feed_unavailable") throw error;
          }
        }
        // 国内优先 GitCode（下载更快），不可用时回退 GitHub。beta 无预发布时也走这条。
        try {
          const gitcodeUrl = await resolveGitCodeFeed(DEFAULT_GITCODE_REPO, fetchImpl);
          return await service.check({ feedUrl: gitcodeUrl, channel: "stable" });
        } catch {
          return service.check({ feedUrl: stableFeedUrl(DEFAULT_UPDATE_REPO), channel: "stable" });
        }
      },
      update_download: (payload) =>
        service.download({
          url: typeof payload.url === "string" ? payload.url : "",
          ...(typeof payload.sha256 === "string" ? { sha256: payload.sha256 } : {}),
          ...(typeof payload.size === "number" ? { size: payload.size } : {}),
          dir: join(ctx.options.userDataDir ?? process.cwd(), "updates"),
        }),
    },
  };
};
