// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { updateModule } from "./update";
import type { HostContext } from "../module";
import { DEFAULT_UPDATE_REPO, stableFeedUrl } from "@openbuddy/services/update/feed";

const STABLE_URL = stableFeedUrl(DEFAULT_UPDATE_REPO);

const stableManifest = {
  version: "1.2.0",
  channel: "stable",
  download: { url: "https://example.com/OpenBuddy-1.2.0-mac-arm64.dmg", sha256: "a".repeat(64), size: 1024 },
  downloads: { "darwin-arm64": { url: "https://example.com/OpenBuddy-1.2.0-mac-arm64.dmg", sha256: "a".repeat(64), size: 1024 } },
};

const betaManifest = { ...stableManifest, version: "1.3.0-beta.1", channel: "beta" };

function setup(fetchImpl: typeof fetch) {
  const ctx = {
    options: { userDataDir: "/tmp/ob-update-test", appVersion: "1.0.0", fetchImpl },
  } as unknown as HostContext;
  return updateModule(ctx).commands;
}

describe("更新检查默认源 (A3)", () => {
  it("stable 通道优先读取 GitCode 的 latest.json", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.gitcode.com/")) {
        return new Response(
          JSON.stringify({ assets: [{ name: "latest.json", browser_download_url: "https://example.com/gitcode/latest.json" }] }),
          { status: 200 },
        );
      }
      expect(url).toBe("https://example.com/gitcode/latest.json");
      return new Response(JSON.stringify(stableManifest), { status: 200 });
    }) as unknown as typeof fetch;
    const result = (await setup(fetchImpl).update_check({ channel: "stable" })) as { status: string; channel: string; version: string };
    expect(result).toMatchObject({ status: "available", channel: "stable", version: "1.2.0" });
  });

  it("GitCode 不可用时 stable 回退 GitHub", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.gitcode.com/")) return new Response("nope", { status: 404 });
      expect(url).toBe(STABLE_URL);
      return new Response(JSON.stringify(stableManifest), { status: 200 });
    }) as unknown as typeof fetch;
    const result = (await setup(fetchImpl).update_check({ channel: "stable" })) as { status: string; channel: string };
    expect(result).toMatchObject({ status: "available", channel: "stable" });
  });

  it("beta 有预发布时优先使用测试版", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.github.com/")) {
        return new Response(
          JSON.stringify([
            {
              draft: false,
              prerelease: true,
              assets: [{ name: "latest.json", browser_download_url: "https://example.com/beta/latest.json" }],
            },
          ]),
          { status: 200 },
        );
      }
      expect(url).toBe("https://example.com/beta/latest.json");
      return new Response(JSON.stringify(betaManifest), { status: 200 });
    }) as unknown as typeof fetch;
    const result = (await setup(fetchImpl).update_check({ channel: "beta" })) as { channel: string; version: string };
    expect(result).toMatchObject({ channel: "beta", version: "1.3.0-beta.1" });
  });

  it("beta 没有任何预发布时回退到正式通道，而不是报错", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.github.com/")) {
        return new Response(JSON.stringify([{ draft: false, prerelease: false, assets: [] }]), { status: 200 });
      }
      if (url.startsWith("https://api.gitcode.com/")) return new Response("nope", { status: 404 });
      expect(url).toBe(STABLE_URL);
      return new Response(JSON.stringify(stableManifest), { status: 200 });
    }) as unknown as typeof fetch;
    const result = (await setup(fetchImpl).update_check({ channel: "beta" })) as { channel: string; status: string };
    expect(result).toMatchObject({ channel: "stable", status: "available" });
  });
});
