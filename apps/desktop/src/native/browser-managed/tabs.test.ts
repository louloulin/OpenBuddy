// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { FrameIdRegistry, TabIdRegistry } from './tabs.js';

describe('TabIdRegistry', () => {
  it('同一 targetId 保持同一个数字 id，不同 target 从 1 递增', () => {
    const registry = new TabIdRegistry();
    expect(registry.idFor('T-A')).toBe(1);
    expect(registry.idFor('T-B')).toBe(2);
    expect(registry.idFor('T-A')).toBe(1);
    expect(registry.targetFor(1)).toBe('T-A');
    expect(registry.targetFor(2)).toBe('T-B');
    expect(registry.entries()).toEqual([
      { tabId: 1, targetId: 'T-A' },
      { tabId: 2, targetId: 'T-B' },
    ]);
  });

  it('forget 后 target 可重新分配新 id，旧 id 失效', () => {
    const registry = new TabIdRegistry();
    const first = registry.idFor('T-A');
    registry.forget(first);
    expect(registry.targetFor(first)).toBeUndefined();
    expect(registry.idFor('T-A')).not.toBe(first);
  });

  it('peek 不分配新 id', () => {
    const registry = new TabIdRegistry();
    expect(registry.peek('T-X')).toBeUndefined();
    expect(registry.entries()).toHaveLength(0);
  });
});

describe('FrameIdRegistry', () => {
  it('主文档固定为 0，子 frame 从 1 递增且稳定', () => {
    const registry = new FrameIdRegistry();
    expect(registry.bindRoot('ROOT')).toBe(0);
    expect(registry.toNumeric('ROOT')).toBe(0);
    expect(registry.toNumeric('FRAME-1')).toBe(1);
    expect(registry.toNumeric('FRAME-2')).toBe(2);
    expect(registry.toNumeric('FRAME-1')).toBe(1);
    expect(registry.toCdp(0)).toBe('ROOT');
    expect(registry.toCdp(2)).toBe('FRAME-2');
  });

  it('未绑定的主文档返回 undefined', () => {
    const registry = new FrameIdRegistry();
    expect(registry.toCdp(0)).toBeUndefined();
    expect(registry.toCdp(9)).toBeUndefined();
  });

  it('导航后新 root 覆盖 0，旧子 frame 编号保留', () => {
    const registry = new FrameIdRegistry();
    registry.bindRoot('ROOT-1');
    expect(registry.toNumeric('CHILD-1')).toBe(1);
    registry.bindRoot('ROOT-2');
    expect(registry.toCdp(0)).toBe('ROOT-2');
    expect(registry.toNumeric('CHILD-1')).toBe(1);
  });
});
