// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { keyEventParameters, mouseEvents } from './input.js';

describe('鼠标事件序列', () => {
  it('click 是 move + press + release，坐标一致', () => {
    const events = mouseEvents('click', { x: 12, y: 34 });
    expect(events.map((event) => event.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    expect(events.every((event) => event.x === 12 && event.y === 34)).toBe(true);
    expect(events[1]).toMatchObject({ button: 'left', buttons: 1, clickCount: 1 });
    expect(events[2]).toMatchObject({ button: 'left', buttons: 0, clickCount: 1 });
  });

  it('double_click 使用两轮 clickCount 1/2', () => {
    const events = mouseEvents('double_click', { x: 0, y: 0 });
    expect(events.filter((event) => event.type === 'mousePressed').map((event) => event.clickCount)).toEqual([1, 2]);
  });

  it('hover 只有 move', () => {
    expect(mouseEvents('hover', { x: 5, y: 6 })).toEqual([
      { type: 'mouseMoved', x: 5, y: 6, button: 'none', buttons: 0, clickCount: 0 },
    ]);
  });

  it('drag 从起点按下、经过插值点、在终点释放', () => {
    const events = mouseEvents('drag', { x: 0, y: 0 }, { x: 30, y: 30 });
    expect(events[0]).toMatchObject({ type: 'mouseMoved', x: 0, y: 0 });
    expect(events[1]).toMatchObject({ type: 'mousePressed', x: 0, y: 0, buttons: 1 });
    const last = events[events.length - 1];
    expect(last).toMatchObject({ type: 'mouseReleased', x: 30, y: 30, buttons: 0 });
    expect(events.length).toBeGreaterThan(4);
  });
});

describe('键盘事件参数', () => {
  it('Enter 带虚拟键码与回车文本', () => {
    const { down, up } = keyEventParameters('Enter');
    expect(down).toMatchObject({ type: 'keyDown', key: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    expect(up).toMatchObject({ type: 'keyUp', key: 'Enter', windowsVirtualKeyCode: 13 });
    expect(up).not.toHaveProperty('text');
  });

  it('Tab / Escape / 方向键有键码', () => {
    expect(keyEventParameters('Tab').down).toMatchObject({ key: 'Tab', windowsVirtualKeyCode: 9 });
    expect(keyEventParameters('Escape').down).toMatchObject({ key: 'Escape', windowsVirtualKeyCode: 27 });
    expect(keyEventParameters('ArrowDown').down).toMatchObject({ key: 'ArrowDown', windowsVirtualKeyCode: 40 });
  });

  it('可打印字符只带 key 和 text', () => {
    const { down } = keyEventParameters('a');
    expect(down).toEqual({ type: 'keyDown', key: 'a', text: 'a' });
  });
});
