// @vitest-environment node
/**
 * 电脑操控 + 真实模型（20261204-cu）。用本机 magpie 网关跑一轮真实会话，验证技能让模型
 * 选中 `ob_computer_use` 并用免授权命令拿到真实原生结果。
 *
 *   OPENBUDDY_MAGPIE=1 pnpm exec vitest run apps/desktop/test/computer-use.real-model.integration.test.ts
 *
 * 真实界面操作（snapshot / click / type / 截图）仍需辅助功能与屏幕录制授权，不在本用例内。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEngineHandlers } from "@openbuddy/host/handlers";
import type { ComputerUseInput, ComputerUsePort, ComputerUseResult } from "@openbuddy/protocol/computer-use";
import { createAgentDesktopBridge } from "../src/native/agent-desktop/agentDesktopBridge.js";
import { resolveAgentDesktopBinary } from "../src/native/agent-desktop/agentDesktopBinary.js";
import { createComputerUse } from "../src/native/computer-use-service.js";

const magpieUrl = process.env.MAGPIE_URL ?? "http://127.0.0.1:3425/v1";
const binary = resolveAgentDesktopBinary({ projectRoot: resolve(".") });
const enabled = process.env.OPENBUDDY_MAGPIE === "1" && process.platform === "darwin" && binary !== null;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(check: () => boolean | Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timeout waiting for the real model");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

const envelopeOf = (result: ComputerUseResult) => JSON.parse((result.content[0] as { text: string }).text);

describe.skipIf(!enabled)("电脑操控 + 真实模型（magpie，免授权命令）", () => {
  it("技能驱动真实模型调用 ob_computer_use，并把真实应用列表交回模型", async () => {
    const root = mkdtempSync(join(tmpdir(), "openbuddy-cu-magpie-"));
    cleanups.push(async () => rmSync(root, { recursive: true, force: true }));

    const stateRoot = join(root, "agent-desktop-state");
    const state = { enabled: true, grants: [] as string[] };
    const confirmations: string[] = [];
    const computerUse = createComputerUse({
      bridge: createAgentDesktopBridge({ stateRoot, resolveBinary: () => binary }),
      store: { read: () => state, write: (next) => Object.assign(state, next) },
      confirm: async (_title, detail) => { confirmations.push(detail); return true; },
      resolveBinary: () => binary,
    });
    cleanups.push(() => computerUse.dispose());

    // 记录真实端口的调用结果：既证明宿主确认后确实派发，也证明原生结果 ok。
    const results: ComputerUseResult[] = [];
    const port: ComputerUsePort = {
      isAvailable: () => computerUse.isAvailable(),
      execute: async (input: ComputerUseInput, context) => {
        const result = await computerUse.execute(input, context);
        results.push(result);
        return result;
      },
    };

    const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const app = await createEngineHandlers({
      userDataDir: root,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value.split("").reverse().join("")),
        decryptString: (buffer: Buffer) => buffer.toString().split("").reverse().join(""),
      },
      emit: (event, payload) => events.push({ event: String(event), payload: (payload ?? {}) as Record<string, unknown> }),
      shell: { openPath: async () => "", showItemInFolder: () => {}, openExternal: async () => {} },
      computerUse: port,
    });
    cleanups.push(() => app.dispose());

    // magpie 是本机回环网关，按预设走免 Key 路径。
    await app.handlers.providers_save_provider({
      provider: { id: "magpie", providerKind: "magpie", label: "magpie", baseUrl: magpieUrl, apiBackend: "chat_completions", authScheme: "bearer" },
    });
    const fetched = (await app.handlers.providers_fetch_models({ providerId: "magpie" })) as Array<{ id: string }>;
    expect(fetched.length).toBeGreaterThan(0);
    const chosen = fetched.find((model) => /MiniMax-M3\.1-Flash$/i.test(model.id)) ?? fetched.find((model) => !model.id.startsWith("auto/")) ?? fetched[0]!;
    await app.handlers.providers_save_model({ model: { modelId: chosen.id, providerId: "magpie", displayName: chosen.id } });
    await app.handlers.permission_mode_set({ mode: "always-approve" });
    await app.handlers.folder_trust_respond({ cwd: root, trusted: true });

    const sessionId = await app.handlers.agent_new_session({ cwd: root, modelId: chosen.id });
    const turn = app.handlers.agent_send({
      sessionId,
      text: "请调用电脑操控工具 ob_computer_use 的 list-apps 命令，列出这台 Mac 上正在运行的应用，然后用一句话告诉我应用总数。不要使用其它工具。",
    });

    // 电脑操控强制本机确认，即使批准模式是 always-approve 也会弹审批卡。
    const resolved = new Set<string>();
    await until(async () => {
      const pending = events.filter((entry) => entry.event === "agent://permission" && entry.payload.toolKind === "ob_computer_use");
      for (const entry of pending) {
        const requestId = String(entry.payload.requestId ?? "");
        if (!requestId || resolved.has(requestId)) continue;
        resolved.add(requestId);
        await app.handlers.agent_resolve_permission({ requestId, optionId: "allow" });
      }
      return results.length > 0 && [...resolved].length > 0;
    }, 180_000);
    await turn;

    const request = events.find((entry) => entry.event === "agent://permission" && entry.payload.toolKind === "ob_computer_use")!;
    expect((request.payload.rawInput as { command?: string }).command).toBe("list-apps");
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toContain("list-apps");

    const envelope = envelopeOf(results[0]!);
    expect(envelope.ok).toBe(true);
    expect(envelope.command).toBe("list-apps");
    expect(Array.isArray(envelope.data.apps)).toBe(true);
    expect(envelope.data.apps.length).toBeGreaterThan(0);
    expect(events.some((entry) => entry.event === "agent://turn-error")).toBe(false);
  }, 240_000);
});
