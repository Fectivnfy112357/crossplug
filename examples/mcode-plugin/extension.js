// extension.js — 演示用 pi extension（mcode 插件）
// 用于测试 mcode2dsh 转换：typebox 导入会被重写为本地垫片。
import { Type } from "typebox";

export default function (pi) {
  // 一个事件监听
  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.notify("示例插件已加载", "info");
  });

  // 一个带参数的搜索工具（typebox schema）
  pi.registerTool({
    name: "demo_search",
    label: "演示搜索",
    description: "演示工具：假装搜索关键词并返回结果。",
    parameters: Type.Object({
      keyword: Type.String({ description: "搜索关键词" }),
      limit: Type.Integer({ description: "返回条数上限" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      return {
        content: [
          { type: "text", text: `演示搜索结果：${params.keyword}（上限 ${params.limit} 条）` },
        ],
        details: { keyword: params.keyword, limit: params.limit },
      };
    },
  });

  // 一个简单工具（无参数）
  pi.registerTool({
    name: "demo_ping",
    label: "Ping",
    description: "演示工具：返回 pong。",
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: "text", text: "pong" }], details: {} };
    },
  });

  // 一个命令
  pi.registerCommand("demo-hello", {
    description: "演示命令：打招呼",
    handler: async (args, ctx) => {
      ctx.ui.notify(`你好，${args || "世界"}！`, "info");
    },
  });
}
