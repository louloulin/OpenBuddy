// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  mapConsoleEvent,
  mapDownloadProgress,
  mapExceptionEvent,
  mapNetworkResponse,
  normalizeObserveKind,
  ObserveBuffers,
  parseDownloadBegin,
} from './observe-buffer.js';

describe('观察通道：事件映射', () => {
  it('console 事件取 level 与参数文本', () => {
    expect(
      mapConsoleEvent({
        type: 'error',
        args: [{ type: 'string', value: 'boom' }, { type: 'object', description: 'Error: x' }, { type: 'number' }],
      }),
    ).toEqual({ level: 'error', text: '"boom" Error: x number' });
  });

  it('exception 事件拼接 text 与堆栈描述', () => {
    expect(
      mapExceptionEvent({
        exceptionDetails: { text: 'Uncaught', url: 'https://example.com/app.js', exception: { description: 'TypeError: x' } },
      }),
    ).toEqual({ level: 'exception', text: 'Uncaught - TypeError: x', url: 'https://example.com/app.js' });
  });

  it('network 只记录响应', () => {
    expect(
      mapNetworkResponse({ response: { url: 'https://example.com/a.js', status: 200, mimeType: 'text/javascript' } }),
    ).toEqual({ level: '200', text: 'https://example.com/a.js (text/javascript)', url: 'https://example.com/a.js' });
  });

  it('download 事件解析并只在完成/取消时产出条目', () => {
    const info = parseDownloadBegin({ guid: 'g1', url: 'https://example.com/f', suggestedFilename: 'f.zip' });
    expect(info).toEqual({ guid: 'g1', filename: 'f.zip', url: 'https://example.com/f' });
    expect(parseDownloadBegin({ suggestedFilename: 'x' })).toBeNull();

    const completed = mapDownloadProgress({ guid: 'g1', state: 'completed' }, info!, '/tmp/downloads');
    expect(completed).toMatchObject({ level: 'completed', url: 'https://example.com/f' });
    expect(completed!.text).toContain('/tmp/downloads/f.zip');
    expect(mapDownloadProgress({ guid: 'g1', state: 'inProgress' }, info!, '/tmp/downloads')).toBeNull();
    const canceled = mapDownloadProgress({ guid: 'g1', state: 'canceled' }, info!, '/tmp/downloads');
    expect(canceled).toMatchObject({ level: 'canceled' });
  });

  it('未知 observe kind 抛错，别名归一化', () => {
    expect(normalizeObserveKind('page_errors')).toBe('pageErrors');
    expect(normalizeObserveKind('download')).toBe('downloads');
    expect(() => normalizeObserveKind('bogus')).toThrow(/Unsupported observe kind/);
  });
});

describe('观察通道：环形缓冲', () => {
  it('按容量淘汰最旧条目', () => {
    const buffers = new ObserveBuffers(2);
    buffers.push('console', { at: 1, level: 'log', text: 'a' });
    buffers.push('console', { at: 2, level: 'log', text: 'b' });
    buffers.push('console', { at: 3, level: 'log', text: 'c' });
    expect(buffers.read('console').map((entry) => entry.text)).toEqual(['b', 'c']);
  });

  it('since 是排他游标，tabId 只匹配带该标签页的条目', () => {
    const buffers = new ObserveBuffers(10);
    buffers.push('network', { at: 10, level: '200', text: 'a', tabId: 1 });
    buffers.push('network', { at: 20, level: '200', text: 'b', tabId: 2 });
    buffers.push('network', { at: 30, level: '200', text: 'c' });
    expect(buffers.read('network', 10).map((entry) => entry.text)).toEqual(['b', 'c']);
    expect(buffers.read('network', 0, 2).map((entry) => entry.text)).toEqual(['b']);
    expect(buffers.read('network', 0, 1).map((entry) => entry.text)).toEqual(['a']);
  });

  it('各通道互不干扰，clear 清空全部', () => {
    const buffers = new ObserveBuffers();
    buffers.push('console', { at: 1, level: 'log', text: 'a' });
    buffers.push('pageErrors', { at: 2, level: 'exception', text: 'b' });
    expect(buffers.read('console')).toHaveLength(1);
    expect(buffers.read('pageErrors')).toHaveLength(1);
    buffers.clear();
    expect(buffers.read('console')).toHaveLength(0);
    expect(buffers.read('pageErrors')).toHaveLength(0);
  });
});
