import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative } from 'node:path';
import { Readable } from 'node:stream';

/**
 * `ob-preview://local/<path segments>` (20261115-ui §5.5, D2): serves files
 * inside the workspaces the agent works in, so HTML and PDF artifacts render
 * in a sandboxed iframe on their own origin — never the app's.
 */
export const PREVIEW_SCHEME = 'ob-preview';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', pdf: 'application/pdf',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', xml: 'text/plain; charset=utf-8',
};

/**
 * Scripts and styles may come from the file's folder or a CDN (generated
 * reports often use one), but the page can't fetch, frame or post anything.
 */
export const PREVIEW_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${PREVIEW_SCHEME}: https:`,
  `style-src 'unsafe-inline' ${PREVIEW_SCHEME}: https:`,
  `img-src ${PREVIEW_SCHEME}: data: blob: https:`,
  `font-src ${PREVIEW_SCHEME}: data: https:`,
  `media-src ${PREVIEW_SCHEME}: data: blob:`,
  "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');

/** URL → absolute path. Windows drive letters come through as the first segment. */
export function previewPath(url: string, platform: NodeJS.Platform = process.platform): string | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== `${PREVIEW_SCHEME}:` || parsed.hostname !== 'local') return null;
  let segments: string[];
  try { segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return null; }
  if (!segments.length || segments.some(s => s === '..' || s === '.' || s.includes('/') || s.includes('\\') || s.includes('\0'))) return null;
  const path = platform === 'win32' ? segments.join('\\') : '/' + segments.join('/');
  return (platform === 'win32' ? /^[a-zA-Z]:\\/.test(path) : isAbsolute(path)) ? path : null;
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
};

/** Resolve symlinks on both sides, so a link inside a workspace can't point outside it. */
export async function allowedPreviewPath(path: string, roots: string[]): Promise<string | null> {
  let real: string;
  try { real = await realpath(path); } catch { return null; }
  for (const root of roots) {
    try { if (inside(await realpath(root), real)) return real; } catch { /* missing root */ }
  }
  return null;
}

/**
 * `ob-preview://inline/doc?html=…` (20261128-ui §10.3): runs HTML that only exists in
 * the chat (a code block, a generated snippet) on the same isolated origin as file
 * previews. srcdoc/blob/data frames would inherit the app's CSP and be blocked, so
 * the document has to come from this scheme. Nothing outside the page is reachable.
 */
export const INLINE_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  'img-src data: blob: https:',
  'font-src data: https:',
  'media-src data: blob:',
  "connect-src 'none'", "frame-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');

/** Longest inline document served (characters of HTML). */
export const INLINE_PREVIEW_LIMIT = 512 * 1024;

/**
 * Reports height, uncaught errors and console errors to the embedding frame. The host
 * only accepts these from the iframe it created (`event.source`), so the shape is all
 * that is needed here.
 */
export const SANDBOX_RUNTIME = `<script>(function(){
var post=function(m){m.source="ob-sandbox";try{parent.postMessage(m,"*")}catch(e){}};
var last=0,size=function(){var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0));if(h!==last){last=h;post({type:"height",height:h})}};
addEventListener("error",function(e){post({type:"error",message:String(e.message||"脚本错误"),line:e.lineno||0})});
addEventListener("unhandledrejection",function(e){var r=e.reason;post({type:"error",message:String(r&&r.message||r||"未处理的 Promise 拒绝")})});
var ce=console.error;console.error=function(){try{post({type:"console",level:"error",text:Array.prototype.map.call(arguments,String).join(" ").slice(0,2000)})}catch(e){}return ce.apply(console,arguments)};
addEventListener("load",function(){size();if(window.ResizeObserver&&document.body)new ResizeObserver(size).observe(document.body)});
document.addEventListener("DOMContentLoaded",size);
/* 选中修改 (20261128-ui §10.4): 仅在父窗口显式开启时高亮并拾取元素，关闭即完全停用。 */
var pick=false,lastEl=null,pickStyle=null;
var esc=function(v){return (window.CSS&&CSS.escape)?CSS.escape(v):String(v).replace(/[^a-zA-Z0-9_-]/g,"\\\\$&")};
var cssPath=function(el){
  if(!el||el.nodeType!==1)return "";
  var parts=[];
  while(el&&el.nodeType===1&&parts.length<8){
    var sel=el.tagName.toLowerCase();
    if(el.id){parts.unshift(sel+"#"+esc(el.id));break;}
    var cls=(el.getAttribute("class")||"").trim().split(/\\s+/).filter(Boolean).slice(0,2);
    if(cls.length)sel+="."+cls.map(esc).join(".");
    var p=el.parentElement;
    if(p){var same=Array.prototype.filter.call(p.children,function(c){return c.tagName===el.tagName});if(same.length>1)sel+=":nth-of-type("+(Array.prototype.indexOf.call(same,el)+1)+")";}
    parts.unshift(sel);el=p;
  }
  return parts.join(" > ");
};
var highlight=function(el){
  if(!pickStyle){
    pickStyle=document.createElement("style");
    pickStyle.textContent=".__ob_pick_hover{outline:2px solid #3875c7!important;outline-offset:1px!important;cursor:crosshair!important}";
    (document.head||document.documentElement).appendChild(pickStyle);
  }
  if(lastEl&&lastEl.classList)lastEl.classList.remove("__ob_pick_hover");
  lastEl=el&&el.nodeType===1?el:null;
  if(lastEl&&lastEl.classList)lastEl.classList.add("__ob_pick_hover");
};
var setPick=function(on){
  pick=!!on;
  if(document.documentElement)document.documentElement.style.cursor=pick?"crosshair":"";
  if(!pick)highlight(null);
};
addEventListener("message",function(e){
  if(e.source!==window.parent)return;
  var d=e.data;
  if(!d||d.source!=="ob-sandbox-parent"||d.type!=="picker")return;
  setPick(d.enabled);
});
addEventListener("mouseover",function(e){if(pick)highlight(e.target)});
addEventListener("mouseout",function(e){if(pick&&e.target===lastEl)highlight(null)});
addEventListener("click",function(e){
  if(!pick)return;
  e.preventDefault();e.stopPropagation();
  var el=e.target;
  if(!el||el.nodeType!==1)return;
  var text=String(el.textContent||"").replace(/\\s+/g," ").trim().slice(0,500);
  var cls=(el.getAttribute("class")||"").trim().split(/\\s+/).filter(Boolean).join(".");
  var label=(el.tagName.toLowerCase()+(el.id?"#"+el.id:"")+(cls?"."+cls:"")).slice(0,80);
  post({type:"select",selector:cssPath(el),label:label,text:text});
},true);
})();</script>`;

/** Put the runtime first so it sees errors thrown by the page's own scripts. */
export function withSandboxRuntime(html: string): string {
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + SANDBOX_RUNTIME + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + SANDBOX_RUNTIME + html.slice(doctype[0].length);
  return SANDBOX_RUNTIME + html;
}

export function inlinePreviewResponse(url: string): Response {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return new Response('bad request', { status: 400 }); }
  if (parsed.hostname !== 'inline' || parsed.pathname !== '/doc') return new Response('bad request', { status: 400 });
  const html = parsed.searchParams.get('html');
  if (html === null) return new Response('bad request', { status: 400 });
  if (html.length > INLINE_PREVIEW_LIMIT) return new Response('too large', { status: 413 });
  const body = withSandboxRuntime(html);
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': INLINE_PREVIEW_CSP,
    },
  });
}

export async function previewResponse(url: string, roots: string[]): Promise<Response> {
  if (url.startsWith(`${PREVIEW_SCHEME}://inline/`)) return inlinePreviewResponse(url);
  const requested = previewPath(url);
  if (!requested) return new Response('bad request', { status: 400 });
  const path = await allowedPreviewPath(requested, roots);
  if (!path) return new Response('forbidden', { status: 403 });
  let info;
  try { info = await stat(path); } catch { return new Response('not found', { status: 404 }); }
  if (!info.isFile()) return new Response('not found', { status: 404 });
  const type = MIME[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Content-Length': String(info.size),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': PREVIEW_CSP,
  };
  const body = Readable.toWeb(createReadStream(path)) as unknown as ReadableStream;
  return new Response(body, { status: 200, headers });
}

