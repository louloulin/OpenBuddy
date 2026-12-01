// Fixture OpenAI-compatible streaming server for the Electron UI check. Owns the scripted
// replies for every `__*_FIXTURE__` prompt so the main scenario file stays readable.
// `releaseHeld` lets the scenario release a deliberately-held stream (worker/abort tests).
import { createServer } from 'node:http';
import { appFlowReply } from './app-flows.mjs';

/** @param {Array<{provider:string,model:string,input:any}>} requests shared request log (mutated). */
export function createUiFixtureServer(requests) {
  let releaseHeldResponse;
  let activityCalls = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(404); res.end(); return; }
    let body = ''; for await (const bytes of req) body += bytes;
    const input = JSON.parse(body);
    const provider = req.url.startsWith('/a/') ? 'a' : req.url.startsWith('/b/') ? 'b' : 'c';
    requests.push({ provider, model: input.model, input });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'ui-fixture', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    chunk({ role: 'assistant' });
    // 应用平台流程 (UP-7.1)：推荐 → 行情工具 → 回答。
    const appStep = appFlowReply(input);
    if (appStep?.tool) {
      chunk({ tool_calls: [{ index: 0, id: `app-${requests.length}`, type: 'function', function: { name: appStep.tool, arguments: JSON.stringify(appStep.args) } }] });
      chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
    }
    if (appStep?.text) { chunk({ content: appStep.text }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return; }
    const lastUser = input.messages.findLast(message => message.role === 'user')?.content;
    const lastUserText = typeof lastUser === 'string' ? lastUser : Array.isArray(lastUser) ? lastUser.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
    // 20261128-ui §7.6: one real read-only tool call, then an answer.
    if (lastUserText.includes('__TOOL_FIXTURE__')) {
      if (input.messages.at(-1)?.role !== 'tool') {
        chunk({ tool_calls: [{ index: 0, id: `ls-${requests.length}`, type: 'function', function: { name: 'ls', arguments: JSON.stringify({ path: '.' }) } }] });
        chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
      }
      chunk({ content: 'fixture tool done' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // 20261128-ui §10.1: one turn writes a markdown and an html file, then answers.
    if (lastUserText.includes('__ARTIFACT_FIXTURE__')) {
      const lastUserIndex = input.messages.findLastIndex(message => message.role === 'user');
      const toolTurns = input.messages.slice(lastUserIndex).filter(message => message.role === 'tool').length;
      const step = [
        ['write', { path: 'ui-inline.md', content: '# 内联预览\n\n第一行内容\n' }],
        ['write', { path: 'ui-inline.html', content: '<!doctype html><html><body><h1 id="hi">内联 HTML</h1></body></html>' }],
      ][toolTurns];
      if (step) {
        chunk({ tool_calls: [{ index: 0, id: `w-${requests.length}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }] });
        chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
      }
      chunk({ content: 'fixture artifacts done' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // 20261128-ui wave2 §10.1/§10.5: 用独立文件名，避免与上方 baseline §10.1 块已写入的 ui-inline.*
    // 冲突——同名再写会被判为「改动」而不是「产物」，导致回合尾没有「产物 N 份」、也不出内联预览。
    if (lastUserText.includes('__ARTIFACT_WAVE2_FIXTURE__')) {
      const lastUserIndex = input.messages.findLastIndex(message => message.role === 'user');
      const toolTurns = input.messages.slice(lastUserIndex).filter(message => message.role === 'tool').length;
      const step = [
        ['write', { path: 'ui-wave2.md', content: '# 内联预览\n\n第一行内容\n' }],
        ['write', { path: 'ui-wave2.html', content: '<!doctype html><html><body><h1 id="hi">内联 HTML</h1></body></html>' }],
      ][toolTurns];
      if (step) {
        chunk({ tool_calls: [{ index: 0, id: `w2-${requests.length}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }] });
        chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
      }
      chunk({ content: 'fixture artifacts done' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // ===== 20261128-ui wave2 fixtures =====
    const toolTurnsFor = () => {
      const lastUserIndex = input.messages.findLastIndex(message => message.role === 'user');
      return input.messages.slice(lastUserIndex).filter(message => message.role === 'tool').length;
    };
    const emitTool = (name, args, id) => {
      chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n');
    };
    // §7.2: 慢速首字节，用于观察首 token 前的三点占位与流式状态行。
    if (lastUserText.includes('__SLOW_FIXTURE__')) {
      await new Promise(r => setTimeout(r, 5000));
      chunk({ content: '慢慢来，先给你三个要点：' });
      await new Promise(r => setTimeout(r, 700));
      chunk({ content: '\n\n- 要点一\n- 要点二\n- 要点三' });
      chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §7.1: one read-only tool step then an answer (single step avoids loop risk).
    if (lastUserText.includes('__ACTIVITY_FIXTURE__')) {
      const n = toolTurnsFor();
      activityCalls += 1;
      console.log('ACTIVITY_REQ', n, 'call', activityCalls, 'msgs', input.messages.length);
      if (n === 0 && activityCalls <= 2) return emitTool('ls', { path: '.' }, `act-ls-${requests.length}`);
      chunk({ content: '目录看过了。' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §7.1 失败回合：读一个不存在的文件，再作答。
    if (lastUserText.includes('__FAIL_FIXTURE__')) {
      const n = toolTurnsFor();
      if (n === 0) return emitTool('read', { path: 'wave2-does-not-exist.txt' }, `fail-read-${requests.length}`);
      chunk({ content: '读取失败，我已记录。' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §7.4 审批：需确认的写文件（ask 模式下进入 DecisionDock）。
    if (lastUserText.includes('__PERM_FIXTURE__')) {
      const n = toolTurnsFor();
      if (n === 0) return emitTool('write', { path: 'wave2-perm.txt', content: 'hello\n' }, `perm-w-${requests.length}`);
      chunk({ content: '文件已写入。' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §8 AI2UI：通过 ob_render_ui 内置工具返回一块合法 surface，再作答。
    if (lastUserText.includes('__AI2UI_FIXTURE__')) {
      const n = toolTurnsFor();
      if (n === 0) return emitTool('ob_render_ui', {
        version: 1, surfaceId: 'wave2-demo', title: '筛选条件', root: 'root',
        dataModel: { form: { region: 'east' } },
        components: [
          { id: 'root', type: 'Column', children: ['h', 'region', 'submit'] },
          { id: 'h', type: 'Heading', props: { text: '筛选条件', level: 2 } },
          { id: 'region', type: 'Select', props: { label: '区域', value: { $bind: '/form/region' }, options: [{ label: '华东', value: 'east' }, { label: '华北', value: 'north' }] } },
          { id: 'submit', type: 'Button', props: { label: '提交筛选', variant: 'primary', action: { name: '筛选条件', kind: 'submit' } } },
        ],
      }, `ai2ui-${requests.length}`);
      chunk({ content: '已为你准备好筛选卡片。' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    if (lastUserText.includes('__AI2UI_BAD_FIXTURE__')) {
      const n = toolTurnsFor();
      if (n === 0) return emitTool('ob_render_ui', { version: 2, surfaceId: 'wave2-bad', root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'x' } }] }, `ai2ui-bad-${requests.length}`);
      chunk({ content: '卡片参数已修正。' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §8 代码块回退：正文里直接给一块 ```ai2ui。
    if (lastUserText.includes('__AI2UI_BLOCK_FIXTURE__')) {
      const surface = { version: 1, surfaceId: 'wave2-block', title: '代码块卡片', root: 'root', components: [
        { id: 'root', type: 'Column', children: ['h', 't'] },
        { id: 'h', type: 'Heading', props: { text: '代码块卡片', level: 2 } },
        { id: 't', type: 'Text', props: { text: '来自 ai2ui 代码块。' } },
      ] };
      chunk({ content: '下面是一块代码块卡片：\n\n```ai2ui\n' + JSON.stringify(surface) + '\n```' });
      chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §7.5 / §10.2：正文包含表格、html/mermaid 代码块、独立成行的链接。
    if (lastUserText.includes('__VISUAL_FIXTURE__')) {
      const lines = [
        '## 视觉走查样本',
        '',
        '| 指标 | 数值 | 同比 |',
        '| --- | --- | --- |',
        '| 收入 | 12800 | +12% |',
        '| 成本 | 6400 | -3% |',
        '| 利润 | 6400 | +20% |',
        '',
        '```html',
        '<!doctype html><html><body><h1 id="vp">预览成功</h1></body></html>',
        '```',
        '',
        '```mermaid',
        'graph TD; A-->B;',
        '```',
        '',
        'https://example.com/doc',
        '',
        '句中还有一个内联链接 [内联](https://example.com/inline) 不应变成卡片。',
      ];
      chunk({ content: lines.join('\n') }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    // §10.2：未闭合的 html 代码块只显示代码，不出预览切换。流式中（complete=false）
    // 才是不出预览的真实条件，所以这里发完内容先 hold，让断言在流式窗口内跑，再释放收尾。
    if (lastUserText.includes('__UNCLOSED_FIXTURE__')) {
      chunk({ content: '未闭合示例：\n\n```html\n<div>还在写' });
      releaseHeldResponse = () => { chunk({}, 'stop'); res.end('data: [DONE]\n\n'); releaseHeldResponse = undefined; };
      return;
    }
    if (lastUserText.includes('__HOLD_FIXTURE__')) {
      chunk({ content: 'fixture waiting for queued input' });
      releaseHeldResponse = () => { chunk({ content: ' fixture resumed' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n'); releaseHeldResponse = undefined; };
      return;
    }
    chunk({ content: `fixture ${provider.toUpperCase()} answered` }); chunk({}, 'stop'); res.end('data: [DONE]\n\n');
  });
  return {
    server,
    listen: () => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)),
    port: () => server.address().port,
    /** Release a stream held by __UNCLOSED_FIXTURE__ / __HOLD_FIXTURE__ (no-op if none). */
    releaseHeld: () => { releaseHeldResponse?.(); },
    hasHeld: () => typeof releaseHeldResponse === 'function',
  };
}
