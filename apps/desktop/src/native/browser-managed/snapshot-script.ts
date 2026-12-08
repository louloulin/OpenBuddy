/**
 * 受管 Chrome 的注入式快照（20261207 BR-3 受管后端）。
 *
 * 与扩展侧 `collectOpenBuddyFrameSnapshot` 保持同一套语义：可交互元素 +
 * 语义标签，role/text/selector/attrs 形状一致，ref 从 1 递增、上限 300。
 * 脚本以源码字符串形式随 `Runtime.evaluate` 注入隔离世界，因此不依赖
 * 页面的任何全局变量；解析与限流在 Node 侧再做一次，坏数据不进入快照。
 */

export const MAX_SNAPSHOT_ELEMENTS = 300;

export interface FrameSnapshotElement {
  ref: number;
  role: string;
  text: string;
  selector: string;
  attrs: Record<string, unknown>;
}

export interface FrameSnapshotData {
  url: string;
  title: string;
  elements: FrameSnapshotElement[];
  truncated: boolean;
}

/** 与扩展侧一致的元素收集脚本（自包含，注入任意 frame 的隔离世界都可用）。 */
const COLLECTOR_SOURCE = String.raw`function collectOpenBuddyFrameSnapshot(maxElements) {
  var MAX_TEXT_LEN = 100;
  var refs = [];
  var refId = 0;
  var cap = Math.max(1, Math.min(Number(maxElements) || 300, 300));
  var interactiveSelectors = [
    'a[href]', 'button', 'input', 'select', 'textarea',
    '[role="button"]', '[role="link"]', '[role="textbox"]',
    '[role="checkbox"]', '[role="radio"]', '[role="tab"]',
    '[role="menuitem"]', '[role="option"]', '[role="switch"]',
    '[contenteditable="true"]', '[tabindex]'
  ];
  var semanticTags = {
    h1: true, h2: true, h3: true, h4: true, h5: true, h6: true, p: true,
    li: true, td: true, th: true, label: true, img: true, nav: true, main: true,
    header: true, footer: true, section: true, article: true, aside: true,
    form: true, table: true, caption: true, figcaption: true
  };
  var escapeIdent = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape : function (value) {
    return String(value).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\' + ch; });
  };

  function canAccessTopDocument() {
    if (window.self === window.top) return true;
    try {
      void window.top.document;
      return true;
    } catch (error) {
      return false;
    }
  }

  function isVisible(el) {
    if (!el.getBoundingClientRect) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    var style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    return true;
  }

  function isInteractive(el) {
    for (var i = 0; i < interactiveSelectors.length; i++) {
      try {
        if (el.matches(interactiveSelectors[i])) return true;
      } catch (error) {
        // 选择器在旧浏览器上可能不被支持，忽略即可。
      }
    }
    return false;
  }

  function getRole(el) {
    var role = el.getAttribute('role');
    if (role) return role;
    var tag = el.tagName.toLowerCase();
    var typeAttr = el.getAttribute('type');
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'input') {
      if (typeAttr === 'checkbox') return 'checkbox';
      if (typeAttr === 'radio') return 'radio';
      if (typeAttr === 'submit' || typeAttr === 'button') return 'button';
      return 'textbox';
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'img') return 'img';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    return tag;
  }

  function getText(el) {
    var ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) return ariaLabel.trim().substring(0, MAX_TEXT_LEN);
    var alt = el.getAttribute('alt');
    if (alt) return alt.trim().substring(0, MAX_TEXT_LEN);
    var title = el.getAttribute('title');
    if (title && !el.children.length) return title.trim().substring(0, MAX_TEXT_LEN);
    var text = el.innerText || el.textContent || '';
    return text.trim().substring(0, MAX_TEXT_LEN);
  }

  function buildUniqueSelector(el) {
    if (el.id) return '#' + escapeIdent(el.id);
    var path = [];
    var current = el;
    while (current && current !== document.body && path.length < 5) {
      var selector = current.tagName.toLowerCase();
      if (current.id) {
        path.unshift('#' + escapeIdent(current.id) + ' > ' + selector);
        break;
      }
      if (current.className && typeof current.className === 'string') {
        var classes = current.className.trim().split(/\s+/).slice(0, 2);
        if (classes.length && classes[0]) {
          selector += '.' + classes.map(escapeIdent).join('.');
        }
      }
      var parent = current.parentElement;
      if (parent) {
        var siblings = Array.prototype.filter.call(parent.children, function (child) {
          return child.tagName === current.tagName;
        });
        if (siblings.length > 1) selector += ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')';
      }
      path.unshift(selector);
      current = current.parentElement;
    }
    return path.join(' > ');
  }

  var MAX_WALK_DEPTH = 1000;
  function walk(el, depth, rawDepth) {
    if (refId >= cap || rawDepth > MAX_WALK_DEPTH) return;
    if (!el || !el.tagName) return;
    if (!isVisible(el)) return;
    var tag = el.tagName.toLowerCase();
    if (tag === 'iframe') return;
    var interactive = isInteractive(el);
    var semantic = semanticTags[tag] === true;
    if (interactive || semantic) {
      refId++;
      var attrs = {};
      var rect = el.getBoundingClientRect();
      attrs.bounds = [rect.left, rect.top, rect.width, rect.height].map(function (n) { return Math.round(n); }).join(',');
      if (window.self !== window.top) attrs.frame = 'iframe';
      if (el.href) attrs.url = el.href;
      if (el.value !== undefined && el.value !== '') attrs.value = String(el.value);
      if (el.placeholder) attrs.placeholder = el.placeholder;
      if (el.name) attrs.name = el.name;
      if (el.type) attrs.type = el.type;
      if (el.checked !== undefined) attrs.checked = el.checked;
      if (el.disabled) attrs.disabled = true;
      if (el.readOnly) attrs.readonly = true;
      if (/^h[1-6]$/.test(tag)) attrs.level = parseInt(tag[1], 10);
      refs.push({
        ref: refId,
        depth: depth,
        role: getRole(el),
        text: getText(el),
        selector: buildUniqueSelector(el),
        attrs: attrs
      });
    }
    var children = el.children;
    for (var i = 0; i < children.length; i++) {
      walk(children[i], depth + (interactive || semantic ? 1 : 0), rawDepth + 1);
    }
  }

  if (document.body) walk(document.body, 0, 0);
  return {
    url: location.href,
    title: document.title,
    topAccessible: canAccessTopDocument(),
    viewport: { w: window.innerWidth, h: window.innerHeight },
    elements: refs,
    truncated: refId >= cap
  };
}`;

/** 规范化快照元素上限（1..300）。 */
export function normalizeMaxElements(value: number | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return MAX_SNAPSHOT_ELEMENTS;
  return Math.max(1, Math.min(Math.floor(numeric), MAX_SNAPSHOT_ELEMENTS));
}

/** 构造可直接交给 `Runtime.evaluate` 的表达式（立即执行收集脚本）。 */
export function buildSnapshotExpression(maxElements: number | undefined): string {
  return `(${COLLECTOR_SOURCE})(${normalizeMaxElements(maxElements)})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toInteger(value: unknown): number {
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : 0;
}

/**
 * 解析注入脚本的返回值。无法识别的结构返回 null；单个元素形状不对时丢弃该元素，
 * 不让一两个坏节点拖垮整帧快照。
 */
export function parseFrameSnapshot(raw: unknown): FrameSnapshotData | null {
  if (!isRecord(raw)) return null;
  const elementsRaw = Array.isArray(raw.elements) ? raw.elements : [];
  const elements: FrameSnapshotElement[] = [];
  for (const entry of elementsRaw) {
    if (!isRecord(entry)) continue;
    const ref = toInteger(entry.ref);
    if (ref <= 0) continue;
    elements.push({
      ref,
      role: typeof entry.role === 'string' ? entry.role : '',
      text: typeof entry.text === 'string' ? entry.text : '',
      selector: typeof entry.selector === 'string' ? entry.selector : '',
      attrs: isRecord(entry.attrs) ? entry.attrs : {},
    });
  }
  return {
    url: typeof raw.url === 'string' ? raw.url : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    elements,
    truncated: raw.truncated === true,
  };
}
