// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSnapshotExpression,
  MAX_SNAPSHOT_ELEMENTS,
  normalizeMaxElements,
  parseFrameSnapshot,
} from './snapshot-script.js';

const originalRect = Element.prototype.getBoundingClientRect;

function stubLayout(): void {
  Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return { x: 0, y: 0, left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10, toJSON: () => ({}) } as DOMRect;
  };
}

function runCollector(maxElements: number): unknown {
  const expression = buildSnapshotExpression(maxElements);
  // eslint-disable-next-line no-new-func
  return new Function(`return (${expression});`)();
}

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
  document.body.innerHTML = '';
});

describe('快照脚本：表达式', () => {
  it('限制元素上限到 1..300', () => {
    expect(normalizeMaxElements(undefined)).toBe(MAX_SNAPSHOT_ELEMENTS);
    expect(normalizeMaxElements(0)).toBe(1);
    expect(normalizeMaxElements(9999)).toBe(MAX_SNAPSHOT_ELEMENTS);
    expect(normalizeMaxElements(42)).toBe(42);
    expect(buildSnapshotExpression(9999)).toContain(`(${MAX_SNAPSHOT_ELEMENTS})`);
    expect(buildSnapshotExpression(9999)).toContain('document.body');
  });
});

describe('快照脚本：在 DOM 上收集元素', () => {
  it('收集可交互与语义元素，ref 从 1 递增，形状可被 parseFrameSnapshot 解析', () => {
    stubLayout();
    document.title = '示例页';
    document.body.innerHTML = [
      '<button id="go">Go</button>',
      '<a href="/next">Next</a>',
      '<h1>Title</h1>',
      '<input name="q" placeholder="Search" />',
      '<div style="display:none"><button>Hidden</button></div>',
    ].join('');

    const raw = runCollector(50);
    const parsed = parseFrameSnapshot(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('示例页');
    expect(parsed!.truncated).toBe(false);

    const refs = parsed!.elements.map((element) => element.ref);
    expect(refs[0]).toBe(1);
    expect(refs).toEqual([...refs].sort((a, b) => a - b));
    expect(new Set(refs).size).toBe(refs.length);

    const button = parsed!.elements.find((element) => element.text === 'Go');
    expect(button).toMatchObject({ role: 'button', selector: '#go' });
    expect(parsed!.elements.some((element) => element.role === 'link')).toBe(true);
    expect(parsed!.elements.some((element) => element.role === 'heading')).toBe(true);
    expect(parsed!.elements.some((element) => element.attrs.placeholder === 'Search')).toBe(true);
    expect(parsed!.elements.some((element) => element.text === 'Hidden')).toBe(false);
  });

  it('达到上限后截断', () => {
    stubLayout();
    document.body.innerHTML = '<button>1</button><button>2</button><button>3</button>';
    const parsed = parseFrameSnapshot(runCollector(2));
    expect(parsed!.elements).toHaveLength(2);
    expect(parsed!.truncated).toBe(true);
  });
});

describe('快照脚本：结果归一化', () => {
  it('丢弃没有有效 ref 或形状不对的元素', () => {
    const parsed = parseFrameSnapshot({
      url: 'https://example.com/',
      title: 'T',
      elements: [
        { ref: 1, role: 'button', text: 'ok', selector: '#a', attrs: { url: 'x' } },
        { ref: 0, role: 'button', text: 'bad', selector: '#b' },
        { ref: 2, text: 'no selector' },
        'nope',
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.elements).toHaveLength(2);
    expect(parsed!.elements[1]).toMatchObject({ ref: 2, role: '', selector: '', attrs: {} });
    expect(parsed!.url).toBe('https://example.com/');
  });

  it('非对象输入返回 null', () => {
    expect(parseFrameSnapshot(null)).toBeNull();
    expect(parseFrameSnapshot('x')).toBeNull();
    expect(parseFrameSnapshot([])).toBeNull();
  });
});
