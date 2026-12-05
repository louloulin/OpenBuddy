#!/usr/bin/env node
// OpenBuddy 浏览器扩展的 native messaging 垫片（20261206 BR-4）。
//
// Chrome 只允许 native messaging 交给一个操作系统可执行文件；OpenBuddy 是 Electron 应用，
// 所以这里用 `ELECTRON_RUN_AS_NODE=1` 把应用二进制当成纯 Node 运行时来跑本脚本。
//
// 脚本本身不做任何策略判断，只做字节搬运：
//   Chrome 的 stdin/stdout  <->  长度前缀 JSON（native messaging 规定）
//   桌面主进程的套接字      <->  NDJSON（一行一条 JSON）
//
// 发现文件（路径由宿主以参数传入）给出套接字路径与握手 token。

"use strict";

const fs = require("node:fs");
const net = require("node:net");

const discoveryPath = process.argv[2] || process.env.OPENBUDDY_BROWSER_HOST_FILE || "";

let discovery = null;
try {
  discovery = JSON.parse(fs.readFileSync(discoveryPath, "utf8"));
} catch (error) {
  process.stderr.write(`openbuddy-native-host: cannot read discovery file ${discoveryPath}\n`);
  process.exit(1);
}

const socketPath = discovery && typeof discovery.socketPath === "string" ? discovery.socketPath : "";
if (!socketPath) {
  process.stderr.write("openbuddy-native-host: discovery file has no socketPath\n");
  process.exit(1);
}

const socket = net.createConnection({ path: socketPath });
let socketBuffer = Buffer.alloc(0);
let stdinBuffer = Buffer.alloc(0);

/** 把一条 JSON 信封写成 Chrome 期望的长度前缀帧。 */
function writeToChrome(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.byteLength, 0);
  process.stdout.write(header);
  process.stdout.write(body);
}

socket.on("connect", () => {
  // 握手只发给桌面端：token 让它确认连上来的确实是本机的这个扩展。
  // 这条消息不转发给 Chrome —— 扩展只认 extension.* 与浏览器命令，
  // 把 host.hello 送过去会触发一条无意义的「不支持的命令」错误。
  socket.write(`${JSON.stringify({ id: "host-hello", method: "host.hello", protocolVersion: 1, payload: { token: discovery.token } })}\n`);
});

socket.on("data", (chunk) => {
  socketBuffer = Buffer.concat([socketBuffer, chunk]);
  let index = socketBuffer.indexOf(0x0a);
  while (index >= 0) {
    const line = socketBuffer.subarray(0, index).toString("utf8").trim();
    socketBuffer = socketBuffer.subarray(index + 1);
    if (line.length > 0) {
      try {
        writeToChrome(JSON.parse(line));
      } catch {
        // 非法行直接丢弃；桌面端会把错误回给扩展，不在这里终止进程。
      }
    }
    index = socketBuffer.indexOf(0x0a);
  }
});

socket.on("error", () => process.exit(0));
socket.on("close", () => process.exit(0));

// Chrome → 垫片：长度前缀帧。
process.stdin.on("data", (chunk) => {
  stdinBuffer = Buffer.concat([stdinBuffer, chunk]);
  while (stdinBuffer.byteLength >= 4) {
    const size = stdinBuffer.readUInt32LE(0);
    if (stdinBuffer.byteLength < 4 + size) break;
    const body = stdinBuffer.subarray(4, 4 + size).toString("utf8");
    stdinBuffer = stdinBuffer.subarray(4 + size);
    try {
      const parsed = JSON.parse(body);
      socket.write(`${JSON.stringify(parsed)}\n`);
    } catch {
      // 忽略非法 JSON。
    }
  }
});

process.stdin.on("end", () => process.exit(0));
