import type { CdpClient } from './cdp.js';
import { keyEventParameters, mouseEvents, type MouseAction, type Point } from './input.js';

/**
 * 受管 Chrome 的 frame 动作（20261207 BR-3）。
 *
 * 输入事件走真实 CDP：点击/悬停/拖拽用 `DOM.getBoxModel` 定位后
 * `Input.dispatchMouseEvent`；输入用 focus + `Input.insertText`；按键用
 * `Input.dispatchKeyEvent`。`select` / `clip` 用 `Runtime` 兜底。
 * 失败统一返回 `{ ok: false, error }`，由上层包成工具失败结果。
 */

export interface FrameActionContext {
  cdp: CdpClient;
  session: string;
  /** 标签页主文档的 CDP frameId。 */
  rootId: string;
  parentMap: Map<string, string>;
  /** 本次动作目标 frame 的 CDP id。 */
  cdpFrameId: string;
  /** 模型看到的数字 frameId（主文档为 0）。 */
  frameId: number;
}

export interface FrameActionRequest {
  selector: string;
  kind: string;
  params: Record<string, unknown>;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rectOfValue(value: unknown): Rect | null {
  if (!isRecord(value)) return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const w = Number(value.w);
  const h = Number(value.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x, y, w, h };
}

function centerOfQuad(quad: number[] | undefined): Point | null {
  if (!quad || quad.length < 8) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let index = 0; index + 1 < quad.length; index += 2) {
    xs.push(quad[index]);
    ys.push(quad[index + 1]);
  }
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

function near(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2;
}

export async function runFrameAction(
  context: FrameActionContext,
  request: FrameActionRequest,
): Promise<Record<string, unknown>> {
  const { cdp, session, rootId, parentMap, cdpFrameId, frameId } = context;
  const { selector, kind, params } = request;
  if (!selector) return { ok: false, error: 'act requires a selector' };

  const createContext = async (): Promise<number> => {
    const world = await cdp.send<{ executionContextId?: number }>(
      'Page.createIsolatedWorld',
      { frameId: cdpFrameId, worldName: 'openbuddy' },
      session,
    );
    if (typeof world?.executionContextId !== 'number') {
      throw new Error('isolated_world_failed: 无法创建页面隔离世界');
    }
    return world.executionContextId;
  };

  const evaluateIn = async (contextId: number, expression: string): Promise<unknown> => {
    const result = await cdp.send<{ result?: { value?: unknown } }>(
      'Runtime.evaluate',
      { expression, contextId, returnByValue: true, awaitPromise: true },
      session,
    );
    return result?.result?.value;
  };

  const resolveSelector = async (contextId: number, value: string): Promise<string | null> => {
    const result = await cdp.send<{ result?: { objectId?: string } }>(
      'Runtime.evaluate',
      { expression: `document.querySelector(${JSON.stringify(value)})`, contextId, returnByValue: false },
      session,
    );
    return result?.result?.objectId ?? null;
  };

  const callOn = async (objectId: string, body: string): Promise<unknown> => {
    const result = await cdp.send<{ result?: { value?: unknown } }>(
      'Runtime.callFunctionOn',
      { objectId, functionDeclaration: body, returnByValue: true, awaitPromise: true },
      session,
    );
    return result?.result?.value;
  };

  const scrollAndRect = async (objectId: string): Promise<Rect | null> => {
    const value = await callOn(
      objectId,
      'function(){ this.scrollIntoView({block:"center",inline:"center"}); var r=this.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height}; }',
    );
    return rectOfValue(value);
  };

  const boxCenter = async (objectId: string): Promise<Point | null> => {
    try {
      const result = await cdp.send<{ model?: { content?: number[] } }>('DOM.getBoxModel', { objectId }, session);
      return centerOfQuad(result?.model?.content);
    } catch {
      return null;
    }
  };

  const sameOriginOffset = async (contextId: number): Promise<Point | null> => {
    try {
      const value = await evaluateIn(
        contextId,
        '(function(){var x=0,y=0,w=window;while(w!==window.top){var fe;try{fe=w.frameElement}catch(e){return null}if(!fe)return null;var r=fe.getBoundingClientRect();x+=r.left;y+=r.top;w=w.parent}return {x:x,y:y}})()',
      );
      return isRecord(value) && Number.isFinite(Number(value.x)) && Number.isFinite(Number(value.y))
        ? { x: Number(value.x), y: Number(value.y) }
        : null;
    } catch {
      return null;
    }
  };

  /** 跨域 frame 的备用偏移：逐级读取 frame owner 的 box model。 */
  const ownerChainOffset = async (): Promise<Point | null> => {
    let current = cdpFrameId;
    let x = 0;
    let y = 0;
    for (let guard = 0; current !== rootId && guard < 32; guard++) {
      const parent = parentMap.get(current);
      if (!parent) return null;
      try {
        const owner = await cdp.send<{ backendNodeId?: number }>('DOM.getFrameOwner', { frameId: current }, session);
        if (typeof owner?.backendNodeId !== 'number') return null;
        const model = await cdp.send<{ model?: { content?: number[] } }>(
          'DOM.getBoxModel',
          { backendNodeId: owner.backendNodeId },
          session,
        );
        const quad = model?.model?.content;
        if (!quad || quad.length < 8) return null;
        x += Math.min(quad[0], quad[2], quad[4], quad[6]);
        y += Math.min(quad[1], quad[3], quad[5], quad[7]);
      } catch {
        return null;
      }
      current = parent;
    }
    return { x, y };
  };

  const pointFor = async (contextId: number, objectId: string, rect: Rect): Promise<Point> => {
    const local: Point = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    const box = await boxCenter(objectId);
    if (frameId === 0) return local;
    const offset = (await sameOriginOffset(contextId)) ?? (await ownerChainOffset());
    if (!offset) return box ?? local;
    const base = box && near(box, local) ? box : local;
    return { x: base.x + offset.x, y: base.y + offset.y };
  };

  try {
    const contextId = await createContext();
    const objectId = await resolveSelector(contextId, selector);
    if (!objectId) return { ok: false, error: 'element_not_found: 指定元素已失效，请重新执行 snapshot' };
    const rect = await scrollAndRect(objectId);
    if (!rect) return { ok: false, error: 'element_not_found: 元素没有可用的布局盒' };

    switch (kind) {
      case 'click':
      case 'double_click':
      case 'hover': {
        const point = await pointFor(contextId, objectId, rect);
        for (const event of mouseEvents(kind as MouseAction, point)) {
          await cdp.send('Input.dispatchMouseEvent', { ...event }, session);
        }
        return {
          ok: true,
          message: kind === 'hover' ? 'Hovered' : kind === 'double_click' ? 'Double clicked' : 'Clicked',
        };
      }
      case 'drag': {
        const targetSelector = typeof params.targetSelector === 'string' ? params.targetSelector : '';
        if (!targetSelector) return { ok: false, error: 'act.drag requires targetSelector' };
        const targetObjectId = await resolveSelector(contextId, targetSelector);
        if (!targetObjectId) return { ok: false, error: '拖拽目标元素已失效，请重新执行 snapshot' };
        const source = await pointFor(contextId, objectId, rect);
        const targetRect = await scrollAndRect(targetObjectId);
        if (!targetRect) return { ok: false, error: '拖拽目标元素没有可用的布局盒' };
        const target = await pointFor(contextId, targetObjectId, targetRect);
        for (const event of mouseEvents('drag', source, target)) {
          await cdp.send('Input.dispatchMouseEvent', { ...event }, session);
        }
        return { ok: true, message: 'Dragged' };
      }
      case 'fill': {
        const value = typeof params.text === 'string' ? params.text : '';
        await callOn(objectId, 'function(){ this.focus(); if (typeof this.select === "function") this.select(); }');
        await cdp.send('Input.insertText', { text: value }, session);
        return { ok: true, message: 'Filled' };
      }
      case 'select': {
        const raw = Array.isArray(params.values) ? params.values[0] : params.value;
        if (raw === undefined || raw === null) return { ok: false, error: 'act.select requires value' };
        await evaluateIn(
          contextId,
          `(function(){var el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('element_not_found');el.value=${JSON.stringify(String(raw))};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`,
        );
        return { ok: true, message: 'Selected' };
      }
      case 'press': {
        const key = typeof params.key === 'string' ? params.key : '';
        if (!key) return { ok: false, error: 'act.press requires key' };
        await callOn(objectId, 'function(){ this.focus(); }');
        const { down, up } = keyEventParameters(key);
        await cdp.send('Input.dispatchKeyEvent', down, session);
        await cdp.send('Input.dispatchKeyEvent', up, session);
        return { ok: true, message: `Pressed ${key}` };
      }
      case 'clip': {
        const value = await callOn(
          objectId,
          'function(){ var r=this.getBoundingClientRect(); return {x:Math.max(0,r.left+window.scrollX),y:Math.max(0,r.top+window.scrollY),width:Math.max(1,r.width),height:Math.max(1,r.height),scale:1}; }',
        );
        return { ok: true, message: 'Clip resolved', clip: value };
      }
      default:
        return { ok: false, error: `Unsupported frame action: ${kind}` };
    }
  } catch (error) {
    return { ok: false, error: toMessage(error) };
  }
}
