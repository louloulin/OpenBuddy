// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { OPENBUDDY_EXTENSION_ID } from '../src/native/browser-extension/native-host.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 端到端验证 native host 垫片：Chrome 侧是长度前缀帧，桌面侧是 NDJSON。
 * 这条链路没有真实 Chrome 也能测，因为 Chrome 的协议就是这种字节格式。
 */
const shimPath = fileURLToPath(new URL('../resources/browser-extension/openbuddy-native-host.cjs', import.meta.url));

function chromeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

function parseChromeFrames(buffer: Buffer): unknown[] {
  const frames: unknown[] = [];
  let offset = 0;
  while (offset + 4 <= buffer.byteLength) {
    const size = buffer.readUInt32LE(offset);
    if (offset + 4 + size > buffer.byteLength) break;
    frames.push(JSON.parse(buffer.subarray(offset + 4, offset + 4 + size).toString('utf8')));
    offset += 4 + size;
  }
  return frames;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('native host shim', () => {
  it('登记的扩展 ID 与 Chrome 从清单公钥推导的 ID 一致', () => {
    const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
    const manifest = readJson('../browser-extension/manifest.json');
    const sample = readJson('../browser-extension/native-host/com.openbuddy.chrome.example.json');
    const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
      .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
    expect(OPENBUDDY_EXTENSION_ID).toBe(id);
    expect(sample.allowed_origins).toEqual([`chrome-extension://${id}/`]);
  });
  it('relays Chrome frames to the desktop socket and NDJSON back to Chrome', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openbuddy-shim-'));
    const socketPath = join(dir, 'host.sock');
    const discoveryFile = join(dir, 'host.json');
    writeFileSync(discoveryFile, JSON.stringify({ socketPath, token: 'shim-token' }));

    const received: string[] = [];
    let peer: Socket | undefined;
    const server = createServer((socket) => {
      peer = socket;
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => received.push(chunk));
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    const child = spawn(process.execPath, [shimPath, discoveryFile], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = Buffer.alloc(0);
    child.stdout.on('data', (chunk: Buffer) => { stdout = Buffer.concat([stdout, chunk]); });

    try {
      // 垫片连上后先握手；这条只给桌面端，不该转给 Chrome。
      await wait(400);
      expect(received.join('')).toContain('"method":"host.hello"');
      expect(received.join('')).toContain('shim-token');
      expect(stdout.byteLength).toBe(0);

      // Chrome → 垫片 → 桌面：长度前缀帧变成 NDJSON。
      child.stdin.write(chromeFrame({ id: 'x1', method: 'tabs.query', payload: { query: {} } }));
      await wait(300);
      expect(received.join('')).toContain('"method":"tabs.query"');

      // 桌面 → 垫片 → Chrome：NDJSON 变回长度前缀帧。
      peer?.write(`${JSON.stringify({ id: 'x1', ok: true, result: [{ id: 7 }] })}\n`);
      await wait(300);
      const frames = parseChromeFrames(stdout);
      expect(frames.some((frame) => JSON.stringify(frame).includes('"id":7'))).toBe(true);
    } finally {
      child.kill();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
