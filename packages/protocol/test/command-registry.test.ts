/**
 * 命令注册表（20261206 ARCH-4）：加一个能力只改注册表一处，其余三处（协议命令表、桌面原生命令表、
 * 手机端作用域）都从这里推导。这里守住推导的正确性与「漏登记即失败」。
 */
import { describe, expect, it } from "vitest";
import { COMMANDS, isCommand } from "../src/commands.js";
import {
  COMMAND_REGISTRY,
  commandNames,
  commandsWithOrigin,
  mobileAccessOf,
  type CommandName,
} from "../src/command-registry.js";

const entries = Object.entries(COMMAND_REGISTRY) as Array<[CommandName, (typeof COMMAND_REGISTRY)[CommandName]]>;

describe("命令注册表（ARCH-4 单一来源）", () => {
  it("每条命令都有实现方与手机端范围", () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, spec] of entries) {
      expect(["host", "desktop"], `${name} 的 origin`).toContain(spec.origin);
      expect(["read", "write", "approve", "denied"], `${name} 的 mobile`).toContain(spec.mobile);
    }
  });

  it("协议命令表 = 注册表的键，且无重复", () => {
    expect(COMMANDS).toEqual(commandNames());
    expect(new Set(COMMANDS).size).toBe(COMMANDS.length);
    expect(isCommand("agent_init")).toBe(true);
    expect(isCommand("not_a_command")).toBe(false);
  });

  it("两个实现方构成命令表的一个划分", () => {
    const desktop = commandsWithOrigin("desktop");
    const host = commandsWithOrigin("host");
    expect(desktop.length + host.length).toBe(COMMANDS.length);
    expect(desktop.filter((name) => host.includes(name))).toEqual([]);
  });

  it("手机端范围可推导，未知命令按最严格处理", () => {
    expect(mobileAccessOf("agent_list_sessions")).toBe("read");
    expect(mobileAccessOf("agent_send")).toBe("write");
    expect(mobileAccessOf("agent_resolve_permission")).toBe("approve");
    // 桌面原生能力：手机端一律拒绝。
    expect(mobileAccessOf("window_minimize")).toBe("denied");
    expect(mobileAccessOf("computer_use_stop")).toBe("denied");
    expect(mobileAccessOf("browser_use_stop")).toBe("denied");
    expect(mobileAccessOf("write_text_file")).toBe("denied");
    // 未知命令 fail closed。
    expect(mobileAccessOf("not_a_command")).toBe("denied");
  });

  it("桌面原生命令在手机端最多只读，绝不写或审批", () => {
    for (const name of commandsWithOrigin("desktop")) {
      expect(COMMAND_REGISTRY[name].origin).toBe("desktop");
      expect(["denied", "read"], `${name} 的手机端范围`).toContain(COMMAND_REGISTRY[name].mobile);
    }
    // 桌面自己的设置类能力（托盘常驻）手机端一律拒绝。
    expect(mobileAccessOf("tray_get")).toBe("denied");
    expect(mobileAccessOf("tray_set")).toBe("denied");
  });
});
