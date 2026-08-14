// extension.js — 事件桥接测试样例：注册 pi 事件监听，验证 mcode2dsh 逆向事件桥接
import { Type } from "typebox";

export default function (pi) {
  // StringEnum 参数工具：验证 typebox 枚举 → JSON Schema enum 的往返
  pi.registerTool({
    name: "demo_enum",
    label: "演示枚举",
    description: "演示工具：StringEnum 参数（mcode-plugin-spec.md §6.2）。",
    parameters: Type.Object({
      mode: Type.StringEnum(["fast", "slow"], { description: "运行模式" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      return { content: [{ type: "text", text: "mode=" + params.mode }], details: { mode: params.mode } };
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    // 在每轮 agent 循环前注入一段 system prompt
    const base = (event && typeof event.systemPrompt === "string") ? event.systemPrompt : "";
    return { systemPrompt: base + (base ? "\n\n" : "") + "[event-bridge] injected prompt" };
  });

  pi.on("turn_end", async (event, _ctx) => {
    // 每轮结束：记录轮次（模拟 auto-retain 触发器）
    globalThis.__bridgeTest = globalThis.__bridgeTest || { turns: 0, toolCalls: 0, toolResults: 0 };
    globalThis.__bridgeTest.turns += 1;
  });

  pi.on("tool_call", async (event, _ctx) => {
    globalThis.__bridgeTest = globalThis.__bridgeTest || { turns: 0, toolCalls: 0, toolResults: 0 };
    globalThis.__bridgeTest.toolCalls += 1;
    globalThis.__bridgeTest.lastToolCall = { toolCallId: event.toolCallId, toolName: event.toolName, input: event.input };
  });

  pi.on("tool_result", async (event, _ctx) => {
    globalThis.__bridgeTest = globalThis.__bridgeTest || { turns: 0, toolCalls: 0, toolResults: 0 };
    globalThis.__bridgeTest.toolResults += 1;
    globalThis.__bridgeTest.lastToolResult = { toolCallId: event.toolCallId, toolName: event.toolName, content: event.content, isError: event.isError };
  });
}