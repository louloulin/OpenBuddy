/**
 * Default update feeds on GitHub Releases.
 *
 * Stable installs read `latest.json` from the latest non-prerelease Release; GitHub's
 * `releases/latest/download/<asset>` alias makes that a single, cacheable URL.
 *
 * Beta installs need the newest *prerelease*, which GitHub has no stable alias for. We ask the
 * public Releases API for the recent list and take the first published (non-draft) prerelease
 * that carries a `latest.json` asset. This is read-only, unauthenticated, and cached by the host
 * (checks happen at startup and on demand), so the 60 req/h anonymous limit is not a concern.
 *
 * An explicit `OPENBUDDY_UPDATE_FEED` still overrides both, so E2E runs and local mirrors keep
 * working without touching the network.
 */

export const DEFAULT_UPDATE_REPO = "louloulin/OpenBuddy";

/** GitCode mirror of the same project, used first for faster downloads in mainland China. */
export const DEFAULT_GITCODE_REPO = "catorai/Openbuddy";

const GITCODE_API = "https://api.gitcode.com/api/v5";

/** `latest.json` attached to the newest stable Release. */
export function stableFeedUrl(repo = DEFAULT_UPDATE_REPO): string {
  return `https://github.com/${repo}/releases/latest/download/latest.json`;
}

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubRelease {
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

const BETA_TIMEOUT_MS = 10_000;

/**
 * Resolve the manifest URL of the newest published prerelease.
 *
 * Throws serialisable `update_beta_feed_*` errors: a stable-only project, an offline host, or a
 * rate-limited API all surface as a readable message in the About panel rather than a stack.
 */
export async function resolveBetaFeed(
  repo = DEFAULT_UPDATE_REPO,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = BETA_TIMEOUT_MS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
      signal: controller.signal,
      headers: { accept: "application/vnd.github+json", "user-agent": "OpenBuddy-updater" },
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error("update_beta_feed_timeout");
    throw new Error("update_beta_feed_unavailable");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`update_beta_feed_http_${response.status}`);

  let releases: unknown;
  try {
    releases = await response.json();
  } catch {
    throw new Error("update_beta_feed_unavailable");
  }
  if (!Array.isArray(releases)) throw new Error("update_beta_feed_unavailable");

  for (const item of releases as GitHubRelease[]) {
    if (!item || item.draft || !item.prerelease) continue;
    const asset = item.assets?.find((a) => a.name === "latest.json" && typeof a.browser_download_url === "string");
    if (asset?.browser_download_url) return asset.browser_download_url;
  }
  throw new Error("update_beta_feed_unavailable");
}

/**
 * Resolve the `latest.json` URL of the newest stable Release on GitCode.
 *
 * GitCode has no `releases/latest/download/<asset>` alias, so we read the newest Release through
 * its v5 API and take the `latest.json` asset's `browser_download_url`. Read-only and cached by
 * the host like the GitHub path; a missing asset, offline host or non-2xx all surface as
 * `update_gitcode_feed_*` so the caller can fall back to GitHub.
 */
export async function resolveGitCodeFeed(
  repo = DEFAULT_GITCODE_REPO,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = BETA_TIMEOUT_MS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${GITCODE_API}/repos/${repo}/releases/latest`, {
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "OpenBuddy-updater" },
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error("update_gitcode_feed_timeout");
    throw new Error("update_gitcode_feed_unavailable");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`update_gitcode_feed_http_${response.status}`);

  let release: unknown;
  try {
    release = await response.json();
  } catch {
    throw new Error("update_gitcode_feed_unavailable");
  }
  const assets = (release as { assets?: GitHubAsset[] } | null)?.assets;
  const asset = Array.isArray(assets)
    ? assets.find((a) => a?.name === "latest.json" && typeof a.browser_download_url === "string")
    : undefined;
  if (!asset?.browser_download_url) throw new Error("update_gitcode_feed_unavailable");
  return asset.browser_download_url;
}
