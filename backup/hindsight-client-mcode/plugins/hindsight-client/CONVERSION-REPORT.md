# 转换报告：DSH 插件源码 → mcode 插件包

- 来源: D:\programming\projects\dsh_worlspace\hindsight-dsh\host-plugin\lib\index.js
- 源 plugin name: hindsight-client
- 生成时间: 2026-08-14T13:29:55.022Z

## 工具（2）

- `hindsight_recall`（execute 走 vendor 模拟 ctx 调用，闭包保留）：从 Hindsight 长期记忆召回与查询相关的内容(observation 类型)。返回按相关性排序的记忆条目,帮助回答关于用户历史、偏好与先前会话的问题。
- `hindsight_retain`（execute 走 vendor 模拟 ctx 调用，闭包保留）：把一条事实/观察写入 Hindsight 长期记忆(observation)。用于记住用户偏好、项目上下文等持久信息,后续会话可召回。

## 事件（2）

- `system-prompt/assemble` → pi.before_agent_start
- `session/event` → ❌ 丢失（无 mcode/pi 对应）

## 丢失能力

- ctx.on('session/event', ...)：mcode 无对应事件，自动触发该能力在转换后丢失（请改手动调用工具或保留 DSH 侧挂载）

## 产物

- agent-plugins MCP 包：`plugin.json` + `mcp.json` + `mcp-server.js`（2 个 MCP 工具）→ 复制到 ~/.minimax/plugins/hindsight-client/，MCode /plugins → Local 安装
- vendor：原 DSH 插件源码 `vendor/dsh-plugin.js`（被 mcp-server.js / extension.js 加载）
- pi extension：`extension.js` + `typebox-shim.js`（装到 ~/.pi/agent/extensions/ 或 pi settings extensions 列表）

## 警告

- 源插件声明 inject: [tools]；本次只模拟 ["tools"]，其他服务（agents / effect / on）调用将不工作
- 事件 system-prompt/assemble → before_agent_start（DSH 是 host 平面 listener；pi 的 before_agent_start 在每轮 agent 循环前触发，可改 systemPrompt + 注入 message（语义最接近））
- 事件 session/event 无 mcode 对应，转换后该能力丢失

