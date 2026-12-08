/**
 * 受控标签页的元素快照（20261206 BR-7 拆出）。
 *
 * 快照有 TTL、只保留最近几版，引用（t<tab>.f<frame>.r<ref>）必须能在快照里定位到；
 * 引用失效时允许一次自愈：先在历史快照里找回原元素，再重拍按角色 + 文本匹配。
 * 抽成独立类，让 browser-service 保持在 600 行以内。
 */
const MAX_SNAPSHOT_ELEMENTS = 300;
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_HISTORY = 3;

export interface SnapshotElement {
  ref: number;
  role: string;
  text: string;
  selector: string;
  attrs: Record<string, unknown>;
}

export interface SnapshotFrame {
  frameId: number;
  url: string;
  title: string;
  elements: SnapshotElement[];
}

export interface TabSnapshot {
  at: number;
  tabId: number;
  url: string;
  title: string;
  frames: SnapshotFrame[];
}

/** 向扩展发请求的最小接口；测试里可注入假实现。 */
export type SnapshotRequester = (method: string, payload: Record<string, unknown>) => Promise<unknown>;

export class BrowserSnapshots {
  private readonly byTab = new Map<number, TabSnapshot[]>();

  constructor(private readonly request: SnapshotRequester) {}

  latest(tabId: number): TabSnapshot | undefined {
    return this.byTab.get(tabId)?.[0];
  }

  isFresh(snapshot: TabSnapshot | undefined): boolean {
    return !!snapshot && Date.now() - snapshot.at <= SNAPSHOT_TTL_MS;
  }

  async take(tabId: number): Promise<TabSnapshot> {
    const frames = (await this.request('frames.snapshot', { tabId, maxElements: MAX_SNAPSHOT_ELEMENTS })) as unknown as Array<Record<string, unknown>>;
    const parsed: SnapshotFrame[] = [];
    for (const frame of frames ?? []) {
      const elements = Array.isArray(frame.elements) ? frame.elements : [];
      parsed.push({
        frameId: Number(frame.frameId ?? 0),
        url: typeof frame.url === 'string' ? frame.url : '',
        title: typeof frame.title === 'string' ? frame.title : '',
        elements: elements.map((element) => {
          const record = element as Record<string, unknown>;
          return {
            ref: Number(record.ref ?? 0),
            role: typeof record.role === 'string' ? record.role : '',
            text: typeof record.text === 'string' ? record.text : '',
            selector: typeof record.selector === 'string' ? record.selector : '',
            attrs: (record.attrs && typeof record.attrs === 'object' ? record.attrs : {}) as Record<string, unknown>,
          };
        }),
      });
    }
    const top = parsed[0];
    const snapshot: TabSnapshot = { at: Date.now(), tabId, url: top?.url ?? '', title: top?.title ?? '', frames: parsed };
    const history = this.byTab.get(tabId) ?? [];
    history.unshift(snapshot);
    this.byTab.set(tabId, history.slice(0, SNAPSHOT_HISTORY));
    return snapshot;
  }

  render(snapshot: TabSnapshot): string {
    const lines: string[] = [];
    lines.push(`页面标题：${snapshot.title || '(无标题)'}`);
    lines.push(`页面地址：${snapshot.url || '(未知)'}`);
    for (const frame of snapshot.frames) {
      if (frame.elements.length === 0) continue;
      lines.push(frame.frameId === 0 ? '主文档元素：' : `子框架 ${frame.frameId} 元素：`);
      for (const element of frame.elements) {
        const ref = `t${snapshot.tabId}.f${frame.frameId}.r${element.ref}`;
        const label = element.text ? ` "${element.text.slice(0, 60)}"` : '';
        lines.push(`  [${ref}] ${element.role}${label}`);
      }
    }
    if (lines.length === 2) lines.push('（该页面没有可交互元素）');
    return lines.join('\n');
  }

  locate(snapshot: TabSnapshot, frameId: number, ref: number): SnapshotElement | undefined {
    const frame = snapshot.frames.find((item) => item.frameId === frameId);
    return frame?.elements.find((element) => element.ref === ref);
  }

  /** 引用失效时的一次自愈：历史快照找回原元素，重拍后按角色 + 文本匹配。 */
  async heal(tabId: number, frameId: number, ref: number): Promise<SnapshotElement | undefined> {
    const history = this.byTab.get(tabId) ?? [];
    let role = '';
    let textValue = '';
    for (const snapshot of history) {
      const element = this.locate(snapshot, frameId, ref);
      if (element) {
        role = element.role;
        textValue = element.text;
        break;
      }
    }
    if (!role) return undefined;
    const fresh = await this.take(tabId);
    for (const frame of fresh.frames) {
      if (frame.frameId !== frameId) continue;
      for (const element of frame.elements) {
        if (element.role === role && element.text === textValue && element.text.length > 0) return element;
      }
    }
    return undefined;
  }

  clear(tabId: number): void {
    this.byTab.delete(tabId);
  }

  clearAll(): void {
    this.byTab.clear();
  }
}
