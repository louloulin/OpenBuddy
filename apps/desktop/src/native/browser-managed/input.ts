/**
 * 真实输入事件参数（20261207 BR-3）。
 *
 * 纯函数：把高层动作翻译成 `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent`
 * 的参数序列。后端只负责发送，时序与键位映射在这里可单测。
 */

export interface Point {
  x: number;
  y: number;
}

export interface MouseDispatch {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased';
  x: number;
  y: number;
  button: 'none' | 'left';
  buttons: number;
  clickCount: number;
}

function moved(point: Point): MouseDispatch {
  return { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0, clickCount: 0 };
}

function pressed(point: Point, clickCount: number): MouseDispatch {
  return { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount };
}

function released(point: Point, clickCount: number): MouseDispatch {
  return { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount };
}

export type MouseAction = 'click' | 'double_click' | 'hover' | 'drag';

/**
 * 动作 → 鼠标事件序列。`drag` 的 `target` 必填，中间插入两个插值点，
 * 让页面里的拖放逻辑（dragenter/dragover/drop）能收到连续移动。
 */
export function mouseEvents(action: MouseAction, point: Point, target?: Point): MouseDispatch[] {
  switch (action) {
    case 'hover':
      return [moved(point)];
    case 'click':
      return [moved(point), pressed(point, 1), released(point, 1)];
    case 'double_click':
      return [
        moved(point),
        pressed(point, 1),
        released(point, 1),
        pressed(point, 2),
        released(point, 2),
      ];
    case 'drag': {
      const end = target ?? point;
      const steps = 2;
      const events: MouseDispatch[] = [moved(point), pressed(point, 1)];
      for (let index = 1; index <= steps; index++) {
        events.push(
          moved({
            x: point.x + ((end.x - point.x) * index) / (steps + 1),
            y: point.y + ((end.y - point.y) * index) / (steps + 1),
          }),
        );
      }
      events.push({ ...moved(end), buttons: 1 });
      events.push(released(end, 1));
      return events;
    }
  }
}

const KEY_DEFINITIONS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

/** 按键 → keyDown/keyUp 参数；可打印字符只带 `key`/`text`，特殊键带虚拟键码。 */
export function keyEventParameters(key: string): { down: Record<string, unknown>; up: Record<string, unknown> } {
  const definition = KEY_DEFINITIONS[key];
  if (definition) {
    return {
      down: {
        type: 'keyDown',
        key: definition.key,
        code: definition.code,
        windowsVirtualKeyCode: definition.keyCode,
        nativeVirtualKeyCode: definition.keyCode,
        ...(definition.text ? { text: definition.text } : {}),
      },
      up: {
        type: 'keyUp',
        key: definition.key,
        code: definition.code,
        windowsVirtualKeyCode: definition.keyCode,
        nativeVirtualKeyCode: definition.keyCode,
      },
    };
  }
  const printable = key.length > 0 ? key : '';
  return {
    down: { type: 'keyDown', key: printable, ...(printable.length === 1 ? { text: printable } : {}) },
    up: { type: 'keyUp', key: printable },
  };
}
