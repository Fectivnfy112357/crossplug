// 由 DSH 插件源码转换生成 — 源: D:\programming\projects\dsh_worlspace\hindsight-dsh\host-plugin\lib\index.js
// 生成时间: 2026-08-14T13:29:55.018Z
// 转换器: crossplug (core/dsh2mcode.js, plugin-source 模式)
//
// 工具执行走 vendor/dsh-plugin.js 加载 + 模拟 ctx 路径，
// 闭包（cfg / recall / formatRecall 等）保留在原 apply() 作用域里，行为真实。

import dshPlugin from "./vendor/dsh-plugin.js";
import { Type } from "./typebox-shim.js";

// DSH 工具注册的元数据缓存（mockCtx.tools.register 时写入）
const mockTools = {
  registered: new Map(),
  register(spec) {
    this.registered.set(spec.name, spec);
    return () => this.registered.delete(spec.name);
  },
};

// 模拟 DSH ctx：tools 真注册；on() 记录 handler（不丢弃），供 before_agent_start 等桥接 wrapper 调
const mockCtx = {
  get(name) {
    if (name === "tools") return mockTools;
    if (name === "agents") return { currentInitiator: () => null };
    return undefined;
  },
  _listeners: {},
  on(event, handler) {
    (this._listeners[event] || (this._listeners[event] = [])).push(handler);
  },
  effect(fn) { try { fn(); } catch {} },
}

// 触发原 DSH 插件 apply，populate mockTools
try {
  // ESM 命名空间对象：真实默认导出在 .default；要兼容：default 是函数 / default 是 { apply } / 直接是函数 / 直接是 { apply }
  const target = (dshPlugin && dshPlugin.default) ? dshPlugin.default : dshPlugin;
  if (typeof target === "function") target(mockCtx, {});
  else if (target && typeof target.apply === "function") target.apply(mockCtx, {});
  else throw new Error("vendor 没有 default 导出且无 apply 方法（既不是函数也不是带 apply 的对象）");
} catch (err) {
  console.error("[crossplug] vendor apply 抛错: " + (err && err.message ? err.message : err));
}

export default function (pi) {

  // ── 工具 hindsight_recall ──
  pi.registerTool({
    name: "hindsight_recall",
    label: "hindsight_recall",
    description: "从 Hindsight 长期记忆召回与查询相关的内容(observation 类型)。返回按相关性排序的记忆条目,帮助回答关于用户历史、偏好与先前会话的问题。",
    parameters: Type.Object({
    "query": Type.String({ description: "召回查询:描述你想找到的记忆主题。" })
  }, { required: ["query"] }),
    async execute(toolCallId, params, _signal, _onUpdate, _ctx) {
      // 从 mockTools 拿原 DSH 工具 spec（vendor apply 已注册），派发到原 execute(args)
      const spec = mockTools.registered.get("hindsight_recall");
      if (!spec || typeof spec.execute !== "function") {
        return { content: [{ type: "text", text: "[crossplug] 原工具 hindsight_recall 在 vendor 加载阶段未注册到 tools" }], details: {} };
      }
      try {
        const raw = await spec.execute(params);
        // 适配 DSH 的 output.render（如有）或直接走 text 通道
        if (spec.output && typeof spec.output.render === "function") {
          const rendered = spec.output.render(params, raw);
          if (Array.isArray(rendered)) return { content: rendered, details: { raw } };
        }
        if (raw && typeof raw === "object" && Array.isArray(raw.content)) return { content: raw.content, details: raw.details || {} };
        const text = raw && typeof raw === "object" && typeof raw.text === "string" ? raw.text : (typeof raw === "string" ? raw : JSON.stringify(raw, null, 2));
        return { content: [{ type: "text", text }], details: { raw } };
      } catch (err) {
        return { content: [{ type: "text", text: "[crossplug] hindsight_recall 执行失败: " + (err && err.message ? err.message : String(err)) }], details: {} };
      }
    },
  });

  // ── 工具 hindsight_retain ──
  pi.registerTool({
    name: "hindsight_retain",
    label: "hindsight_retain",
    description: "把一条事实/观察写入 Hindsight 长期记忆(observation)。用于记住用户偏好、项目上下文等持久信息,后续会话可召回。",
    parameters: Type.Object({
    "content": Type.String({ description: "要记住的内容(陈述句,如\"用户偏好 X\")。" }),
    "context": Type.String({ description: "上下文说明,帮助服务端提取事实。" }),
    "tags": Type.Array(Type.String(), { description: "标签(如 session:xxx)。" })
  }, { required: ["content"] }),
    async execute(toolCallId, params, _signal, _onUpdate, _ctx) {
      // 从 mockTools 拿原 DSH 工具 spec（vendor apply 已注册），派发到原 execute(args)
      const spec = mockTools.registered.get("hindsight_retain");
      if (!spec || typeof spec.execute !== "function") {
        return { content: [{ type: "text", text: "[crossplug] 原工具 hindsight_retain 在 vendor 加载阶段未注册到 tools" }], details: {} };
      }
      try {
        const raw = await spec.execute(params);
        // 适配 DSH 的 output.render（如有）或直接走 text 通道
        if (spec.output && typeof spec.output.render === "function") {
          const rendered = spec.output.render(params, raw);
          if (Array.isArray(rendered)) return { content: rendered, details: { raw } };
        }
        if (raw && typeof raw === "object" && Array.isArray(raw.content)) return { content: raw.content, details: raw.details || {} };
        const text = raw && typeof raw === "object" && typeof raw.text === "string" ? raw.text : (typeof raw === "string" ? raw : JSON.stringify(raw, null, 2));
        return { content: [{ type: "text", text }], details: { raw } };
      } catch (err) {
        return { content: [{ type: "text", text: "[crossplug] hindsight_retain 执行失败: " + (err && err.message ? err.message : String(err)) }], details: {} };
      }
    },
  });

  // ── 事件 system-prompt/assemble → pi.before_agent_start（桥接：调原 DSH handler）──
  pi.on("before_agent_start", async (event, _ctx) => {
    const handlers = (mockCtx._listeners && mockCtx._listeners["system-prompt/assemble"]) || [];
    if (!handlers.length) return;
    // 模拟 DSH 的 assembly：原 handler 会往 assembly.sections.push({name, text})
    const assembly = { sections: [] };
    const fakeContext = { scope: { _marker: true } };
    for (const handler of handlers) {
      try {
        await handler(assembly, fakeContext, () => {});
      } catch (err) {
        console.error("[crossplug] system-prompt/assemble handler 抛错: " + (err && err.message ? err.message : err));
      }
    }
    if (!assembly.sections.length) return;
    // 把 DSH 注入的 sections 合并成 system prompt 增补
    const injected = assembly.sections.map((s) => s.text || "").join("\n\n");
    const base = (event && typeof event.systemPrompt === "string") ? event.systemPrompt : "";
    return { systemPrompt: base + (base ? "\n\n" : "") + injected };
  });

  // ⚠ 事件 session/event 无 mcode/pi 对应，已跳过（能力在转换后丢失）

}
