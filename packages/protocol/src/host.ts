/**
 * `host_stats` (20261202-buddy C5-11): a live snapshot of this computer, read by the
 * settings · 资源监控 panel. Numbers are sampled on demand — nothing is stored or uploaded.
 */
export interface HostStats {
  /** When the sample was taken (ISO 8601). */
  at: string;
  process: {
    /** Resident set size (whole app process), MB. */
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  cpu: {
    count: number;
    /** 1 / 5 / 15 minute load average; 0 on platforms that do not report it. */
    load1: number;
    load5: number;
    load15: number;
    model?: string;
  };
  system: {
    platform: string;
    arch: string;
    node: string;
    electron?: string;
    /** Seconds since the OS booted. */
    uptimeSec: number;
  };
  /** Free/total space of the app data volume, or null when it cannot be read. */
  disk: { path: string; freeMb: number; totalMb: number } | null;
}

/** `host_capabilities` (20261115-md R1/R4, pii W0.1): what the connected host actually serves. */
export interface HostCapabilities {
  protocolVersion: number;
  /** "desktop" for Electron; "unknown" when the embedding app did not say. */
  platform: string;
  /** Command names the host answers (host modules plus the embedding app's native ones). */
  commands: string[];
  /** Event names the host may emit. */
  events: string[];
  features: string[];
}
