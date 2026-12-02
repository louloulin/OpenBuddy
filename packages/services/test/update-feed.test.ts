// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_GITCODE_REPO, DEFAULT_UPDATE_REPO, resolveBetaFeed, resolveGitCodeFeed, stableFeedUrl } from "../src/update/feed";

const json = (body: unknown, init: ResponseInit = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, ...init }));

const release = (over: Record<string, unknown> = {}) => ({
  tag_name: "v1.2.0-beta.1",
  draft: false,
  prerelease: true,
  assets: [{ name: "latest.json", browser_download_url: "https://example.com/beta/latest.json" }],
  ...over,
});

describe("默认更新源 (A3)", () => {
  it("points stable at the newest Release's latest.json", () => {
    expect(stableFeedUrl()).toBe(`https://github.com/${DEFAULT_UPDATE_REPO}/releases/latest/download/latest.json`);
    expect(stableFeedUrl("owner/repo")).toBe("https://github.com/owner/repo/releases/latest/download/latest.json");
  });

  it("resolves the newest published prerelease that ships latest.json", async () => {
    const fetchImpl = json([
      release({ tag_name: "v2.0.0", prerelease: false, assets: [{ name: "latest.json", browser_download_url: "https://example.com/stable/latest.json" }] }),
      release({ draft: true }),
      release({ tag_name: "v1.9.0-beta.2", assets: [{ name: "latest.json", browser_download_url: "https://example.com/beta2/latest.json" }] }),
    ]);
    await expect(resolveBetaFeed("owner/repo", fetchImpl)).resolves.toBe("https://example.com/beta2/latest.json");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/owner/repo/releases?per_page=30",
      expect.objectContaining({ headers: expect.objectContaining({ accept: "application/vnd.github+json" }) }),
    );
  });

  it("reports a readable error when there is no beta release or the API fails", async () => {
    await expect(resolveBetaFeed("owner/repo", json([release({ prerelease: false })]))).rejects.toThrow(/update_beta_feed_unavailable/);
    await expect(resolveBetaFeed("owner/repo", json([]))).rejects.toThrow(/update_beta_feed_unavailable/);
    await expect(resolveBetaFeed("owner/repo", vi.fn(async () => new Response("rate limited", { status: 403 })))).rejects.toThrow(
      /update_beta_feed_http_403/,
    );
    await expect(resolveBetaFeed("owner/repo", vi.fn(async () => new Response("{not json", { status: 200 })))).rejects.toThrow(
      /update_beta_feed_unavailable/,
    );
  });
});

describe("GitCode 镜像源", () => {
  it("resolves latest.json from the newest release's assets", async () => {
    expect(DEFAULT_GITCODE_REPO).toBe("catorai/Openbuddy");
    const fetchImpl = json({
      assets: [
        { name: "OpenBuddy-1.2.3-mac-arm64.dmg", browser_download_url: "https://gitcode.com/example/dmg" },
        { name: "latest.json", browser_download_url: "https://gitcode.com/example/latest.json" },
      ],
    });
    await expect(resolveGitCodeFeed("catorai/Openbuddy", fetchImpl)).resolves.toBe("https://gitcode.com/example/latest.json");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gitcode.com/api/v5/repos/catorai/Openbuddy/releases/latest",
      expect.objectContaining({ headers: expect.objectContaining({ "user-agent": "OpenBuddy-updater" }) }),
    );
  });

  it("reports a readable error when the release has no latest.json or the API fails", async () => {
    await expect(resolveGitCodeFeed("owner/repo", json({ assets: [] }))).rejects.toThrow(/update_gitcode_feed_unavailable/);
    await expect(resolveGitCodeFeed("owner/repo", json({}))).rejects.toThrow(/update_gitcode_feed_unavailable/);
    await expect(resolveGitCodeFeed("owner/repo", vi.fn(async () => new Response("nope", { status: 403 })))).rejects.toThrow(
      /update_gitcode_feed_http_403/,
    );
    await expect(resolveGitCodeFeed("owner/repo", vi.fn(async () => new Response("{not json", { status: 200 })))).rejects.toThrow(
      /update_gitcode_feed_unavailable/,
    );
  });
});
