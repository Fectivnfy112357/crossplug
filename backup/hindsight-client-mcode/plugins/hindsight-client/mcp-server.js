#!/usr/bin/env node
// 由 crossplug 生成：把 DSH 插件（hindsight-client）的工具注册桥接为 MCP stdio 服务器。
// 协议：newline-delimited JSON-RPC 2.0（initialize / tools/list / tools/call / ping / notifications/*）。
// 执行路径：vendor/dsh-plugin.js → mockCtx.tools.register → mockTools.registered → 本文件派发。
// 闭包（cfg / recall / formatRecall 等）保留在原 apply() 作用域里。
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// 加载原 DSH 插件（ESM）
const dshPlugin = await import(pathToFileURL(resolvePath(__dirname, "./vendor/dsh-plugin.js")).href);

// DSH 工具注册表（apply() 触发后填充）
const mockTools = {
  registered: new Map(),
  register(spec) {
    this.registered.set(spec.name, spec);
    return () => this.registered.delete(spec.name);
  },
};

// 模拟 DSH ctx：tools 真注册；on() 记录 handler（不丢弃），供桥接 wrapper 调用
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
};

// 触发原 DSH 插件 apply
// ESM 命名空间对象：真实默认导出在 .default；要兼容：default 是函数 / default 是 { apply } / 直接是函数 / 直接是 { apply }
try {
  const target = (dshPlugin && dshPlugin.default) ? dshPlugin.default : dshPlugin;
  if (typeof target === "function") target(mockCtx, {});
  else if (target && typeof target.apply === "function") target.apply(mockCtx, {});
  else throw new Error("vendor 没有 default 导出且无 apply 方法（既不是函数也不是带 apply 的对象）");
} catch (err) {
  process.stderr.write("[crossplug] vendor apply 抛错: " + (err && err.message ? err.message : err) + "\n");
}

const TOOLS = [
  {
    "name": "hindsight_recall",
    "description": "从 Hindsight 长期记忆召回与查询相关的内容(observation 类型)。返回按相关性排序的记忆条目,帮助回答关于用户历史、偏好与先前会话的问题。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "召回查询:描述你想找到的记忆主题。"
        }
      },
      "required": [
        "query"
      ]
    }
  },
  {
    "name": "hindsight_retain",
    "description": "把一条事实/观察写入 Hindsight 长期记忆(observation)。用于记住用户偏好、项目上下文等持久信息,后续会话可召回。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "content": {
          "type": "string",
          "description": "要记住的内容(陈述句,如\"用户偏好 X\")。"
        },
        "context": {
          "type": "string",
          "description": "上下文说明,帮助服务端提取事实。"
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "标签(如 session:xxx)。"
        }
      },
      "required": [
        "content"
      ]
    }
  }
];

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  try {
    if (method === "initialize") {
      respond(id, {
        protocolVersion: (params && params.protocolVersion) || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "crossplug-hindsight_client", version: "1.0.0" },
      });
    } else if (method === "notifications/initialized" || method === "notifications/cancelled") {
      // 通知类：无需回复
    } else if (method === "ping") {
      respond(id, {});
    } else if (method === "tools/list") {
      respond(id, { tools: TOOLS });
    } else if (method === "tools/call") {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      const spec = mockTools.registered.get(name);
      if (!spec || typeof spec.execute !== "function") {
        return respondError(id, -32602, "unknown tool or tool not registered by vendor: " + name);
      }
      try {
        const raw = await spec.execute(args);
        let text;
        if (spec.output && typeof spec.output.render === "function") {
          const rendered = spec.output.render(args, raw);
          if (Array.isArray(rendered)) {
            text = rendered.map((c) => (c && typeof c.text === "string" ? c.text : JSON.stringify(c))).join("\n");
          } else {
            text = JSON.stringify(rendered);
          }
        } else if (raw && typeof raw === "object" && typeof raw.text === "string") {
          text = raw.text;
        } else if (typeof raw === "string") {
          text = raw;
        } else {
          text = JSON.stringify(raw, null, 2);
        }
        respond(id, { content: [{ type: "text", text: text || "（空结果）" }] });
      } catch (err) {
        respondError(id, -32603, "[crossplug] tool execute failed: " + (err && err.message ? err.message : String(err)));
      }
    } else {
      respondError(id, -32601, "method not found: " + method);
    }
  } catch (e) {
    respondError(id, -32603, String(e && e.message ? e.message : e));
  }
});
