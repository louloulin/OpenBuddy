import type { BrowserExtensionHost } from './browser-extension/host-server.js';
import {
  installNativeHost,
  nativeHostPaths,
  nativeHostStatus,
  resolveShimPath,
  writeDiscoveryFile,
  type NativeHostPaths,
} from './browser-extension/native-host.js';
import type { BrowserBackendHost } from './browser-backend.js';

/**
 * 扩展后端适配（20261207 BR-3 / BR-5）。
 *
 * 把「用户 Chrome + native messaging」的既有逻辑从 `browser-service` 抽出来：
 * 连接状态、版本协商、本机宿主登记与状态查询。请求面与受管后端同形，
 * 服务侧只按后端选择 `request`，不再关心垫片与发现文件。
 */
export interface BrowserExtensionBackend extends BrowserBackendHost {
  readonly kind: 'extension';
  /** 已协商到的扩展版本；断开后清空。 */
  extensionVersion(): string | undefined;
  /** 不可用的真实原因（模型 / 工具面向的中文引导）；可用时返回空串。 */
  unavailableReason(): string;
  /** 设置页展示用的英文技术原因（UI 侧做中文映射并原样展示）。 */
  statusReason(): string;
  /** 连接状态变化订阅；返回取消函数。 */
  onConnectionChange(listener: (connected: boolean) => void): () => void;
  /** 扩展是否可用（native messaging 已握手）。 */
  available(): boolean;
  /** 登记 native host（写发现文件 + 清单）；扩展本身仍需用户手动加载。 */
  installHost(): { manifestFile: string; launcherFile: string };
  /** 本机宿主与扩展目录的排障信息，供状态命令展示。 */
  info(): { nativeHostInstalled: boolean; nativeHostCurrent: boolean; nativeHostManifest: string; extensionDirectory: string; shimPath: string };
}

export interface BrowserExtensionBackendOptions {
  host: BrowserExtensionHost;
  userData: string;
  socketPath: string;
  token: string;
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  electronPath: string;
  log?: (event: string, data: Record<string, unknown>) => void;
}

export function createBrowserExtensionBackend(options: BrowserExtensionBackendOptions): BrowserExtensionBackend {
  const paths: NativeHostPaths = nativeHostPaths(options.userData);
  const shimPath = resolveShimPath(options.packaged, options.resourcesPath, options.appPath);
  const host = options.host;
  let version: string | undefined;

  host.onConnectionChange((connected) => {
    options.log?.('browser-extension', { state: connected ? 'connected' : 'disconnected' });
    if (!connected) {
      version = undefined;
      return;
    }
    void host.request('hello', {}).then((result) => {
      const record = result as { extensionVersion?: string } | undefined;
      if (record?.extensionVersion) version = record.extensionVersion;
    }).catch(() => undefined);
  });

  return {
    kind: 'extension',
    get connected() {
      return host.connected;
    },
    available() {
      return host.connected;
    },
    extensionVersion() {
      return version;
    },
    unavailableReason() {
      return host.connected
        ? ''
        : '浏览器扩展未连接。请确认 Chrome 正在运行、已加载 OpenBuddy 扩展，并已登记本机宿主。';
    },
    statusReason() {
      return host.connected ? '' : 'OpenBuddy extension is not connected (no active native-messaging client).';
    },
    request<T = unknown>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
      return host.request(method, payload) as Promise<T>;
    },
    onConnectionChange(listener) {
      return host.onConnectionChange(listener);
    },
    installHost() {
      writeDiscoveryFile(paths.discoveryFile, options.socketPath, options.token);
      const result = installNativeHost({ paths, electronPath: options.electronPath, shimPath });
      options.log?.('browser-extension', { event: 'native-host-installed', manifestFile: result.manifestFile });
      return { manifestFile: result.manifestFile, launcherFile: result.launcherFile };
    },
    info() {
      const status = nativeHostStatus(paths, options.electronPath, shimPath);
      return {
        nativeHostInstalled: status.installed,
        nativeHostCurrent: status.current,
        nativeHostManifest: status.manifestFile,
        extensionDirectory: options.packaged
          ? `${options.resourcesPath}/browser-extension`
          : `${options.appPath}/apps/desktop/browser-extension`,
        shimPath,
      };
    },
  };
}
