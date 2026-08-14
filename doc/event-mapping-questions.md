# 事件映射疑问清单（待 mcode 侧确认）

> **用途**：crossplug 双向转换器已按两份规范（`dsh-plugin-spec.md` / `mcode-plugin-spec.md`）落地事件映射。
> 以下问题是在实现中发现的两侧事件语义差异/未明确处，**需要 mcode 侧（在 MiniMax Code 中）查询确认**。
> 确认后回填本文档（保留原问题 + 答案），并同步更新两份规范与 `core/dsh2mcode.js` / `core/mcode2dsh.js`。
> 创建日期：2026-08-14。

---

## Q1. `before_agent_start` 修改 systemPrompt 与注入 message 的确切方式

**现状**：mcode 文档 §5.2 说 before_agent_start"可改 `systemPrompt` + 注入 `message`"，且 `event.systemPromptOptions` 结构化只读。
crossplug 桥接器当前假设**返回** `{ systemPrompt: '...' }` 即生效（dsh2mcode 方向生成此返回；mcode2dsh 方向读取 handler 返回值）。

**待确认**：
1. 修改 system prompt 是靠 handler 返回 `{ systemPrompt }`，还是直接改 `event.systemPrompt`？
2. 注入 message 的确切方式：`event.messages.push(...)`？message 对象的字段（role/content/type）？
3. `event.systemPromptOptions` 的只读结构是什么（字段列表）？
4. 返回 `{ systemPrompt }` 与改 `event` 是否二选一、优先级如何？

**影响**：桥接 wrapper 的 systemPrompt 增补逻辑；若方式不同，需改 `core/dsh2mcode.js` 的 assembly 分支与 `core/mcode2dsh.js` 的 system-prompt/assemble 分支。

**答复（2026-08-15）**：已从 pi 官方 `docs/extensions.md`（before_agent_start 节）确认：
1. **靠 handler 返回 `{ systemPrompt }`**（不是改 `event.systemPrompt`）。`event.systemPrompt` 是"当前链式 system prompt"只读视角：前面的 before_agent_start handler 的改动对后面的 handler 可见（`event.systemPrompt` 与 `ctx.getSystemPrompt()` 均反映链式结果）。返回的 `systemPrompt` 会**替换**本轮 system prompt（链式跨 handler）。
2. 注入 message：**同样靠返回** `{ message: { customType, content, display } }`——自定义类型消息，持久存入会话并发送给 LLM（`customType` 标识扩展，`display: true` 在 TUI 显示）。
3. `event.systemPromptOptions` 字段（结构化只读输入，用于感知已加载内容）：`customPrompt`（--system-prompt / SYSTEM.md / 自定义模板）、`selectedTools`（当前活动工具）、`toolSnippets`（每个工具的单行描述）、`promptGuidelines`（自定义 guideline 条目）、`appendSystemPrompt`（--append-system-prompt 文本）、`cwd`、`contextFiles`（AGENTS.md 等）、`skills`。
4. 返回 `{ systemPrompt }` 与 `{ message }` **可同时返回**（官方示例即同时返回两者），不是二选一；没有"改 event"通道。**语义差异注意**：pi 的返回是"覆盖链"，DSH 的 `assembly.sections.push` 是"追加段落"。现有桥接方向正确——dsh2mcode 把 sections 拼成文本返回（覆盖语义近似组装结果）；mcode2dsh 把返回文本 push 为一段（追加语义，非全量替换），属合理近似，保持现状。

**同步**：本次仅回填，未改代码（现有桥接逻辑方向与文档一致）。

---

## Q2. `turn_end` 事件对象的字段

**现状**：mcode 文档 §5.2 仅提到 `turn_end.event.toolResults`。crossplug 桥接器传给 pi handler 的事件对象为
`{ turnIndex, toolResults: [], message: undefined }`（toolResults 暂为空数组）。

**待确认**：
1. `turn_end` event 的完整字段列表（turnIndex？toolResults 的元素结构？message？）？
2. `toolResults` 元素的确切形状（toolCallId/toolName/result/isError？）？
3. handler 能感知轮次序号吗（如 turnIndex）？

**影响**：dsh2mcode 的 turn/end 桥接与 mcode2dsh 的 turn_end 分发构造的事件对象准确性。

**答复（2026-08-15）**：已从 pi 类型定义（`dist/core/extensions/types.d.ts` TurnEndEvent，`@earendil-works/pi-agent-core` 引用）确认：
1. `turn_end` event 完整字段：`{ type: "turn_end", turnIndex: number, message: AgentMessage, toolResults: ToolResultMessage[] }`；`turn_start` 为 `{ type: "turn_start", turnIndex: number, timestamp: number }`。
2. `toolResults` 元素 = `ToolResultMessage`（`@earendil-works/pi-ai` `dist/types.d.ts:311`）：`{ role: "toolResult", toolCallId: string, toolName: string, content: (TextContent|ImageContent)[], details?: TDetails, usage?: Usage, addedToolNames?: string[], isError: boolean, timestamp: number }`。
3. handler **能**感知轮次序号（`event.turnIndex`）。现行 mcode2dsh 构造 `{ turnIndex, toolResults: [], message: undefined }` 形状正确但 toolResults 恒为空——可改为在 session/event(turn/end) 时从 `data` 携带结果（DSH 侧 payload 为 `{ turn, reason }`，无 toolResults，保持空数组属正确近似）。

**同步**：本次仅回填；构造逻辑已在 DSH 侧实现（`core/mcode2dsh.js` session/event 分发），无需改动。

---

## Q3. `tool_call` 事件的字段与 block 返回格式

**现状**：mcode 文档 §5.2 说 tool_call"可 block（`{block, reason, terminate}`）；`event.input` 可变；`isToolCallEventType` 类型化"。
crossplug 桥接器（mcode2dsh 方向）构造的事件对象为 `{ toolCallId, toolName, args, input }`（args 为解析后的参数对象）。

**待确认**：
1. `tool_call` event 的字段列表（toolCallId？toolName？input 的确切含义与形状？）？
2. `isToolCallEventType` 的判断依据（event.type 的值域）？
3. block 返回的 `{block: true, reason}` 是直接 return 还是改 event？`terminate` 的语义（仅对阻断调用有效）？
4. 事件名是 `tool_call` 还是 `tool_call_start`（文档 §5.1 生命周期图里写 tool_call，但工具执行事件另有 tool_execution_start/update/end）？

**影响**：mcode2dsh 的 session/event(tool/call) → tool_call 只读转发的事件对象形状。

**答复（2026-08-15）**：已从 pi 类型定义确认：
1. **事件名就是 `tool_call`**（不是 tool_call_start）。字段（`ToolCallEventBase` + 具体子接口）：`{ type: "tool_call", toolCallId: string, toolName: "bash"|"read"|"edit"|"write"|"grep"|"find"|"ls"|string, input: <工具参数对象> }`。`ToolCallEvent` 是 8 个子类型联合（Bash/Read/Edit/Write/Grep/Find/Ls/Custom）。
2. `isToolCallEventType` 以**工具名**为判据收窄类型：`isToolCallEventType("bash", event)`（内置工具无需类型参数）或 `isToolCallEventType<"my_tool", MyToolInput>("my_tool", event)`（自定义工具，收窄后 `event.input` 类型化）。
3. block 是 **return** `{ block: true, reason?: string, terminate?: boolean }`（不是改 event）。`terminate` 仅对**被阻断**的调用有效，且 agent 仅当该批所有最终化结果都 terminating 时才提前停止。
4. **改参数是就地 mutate `event.input`**：影响实际执行；后注册的 handler 看到前面 handler 的改动；mutation 后不重新校验。
5. 并行模式注意：同批兄弟调用先顺序 preflight 再并发执行，`tool_call` 不保证看到同批兄弟的 tool_result（`ctx.sessionManager` 只更新到当前 assistant tool-calling 消息）。
现行 mcode2dsh 构造 `{ toolCallId: data.callId, toolName: data.name, args, input: args }` 字段对齐（DSH `tool/call` payload 的 `callId`/`name` ↔ pi `toolCallId`/`toolName`；DSH `arguments` 是 JSON 字符串，转换器已解析为对象赋给 `input`），形状正确。

**同步**：本次仅回填；构造逻辑已在 DSH 侧实现，无需改动。

---

## Q4. `tool_result` 事件的字段与结果改写格式

**现状**：mcode 文档 §5.2 说 tool_result"可改 result（content/details/isError/usage 部分补丁，middleware 链式）"。
crossplug 桥接器（mcode2dsh 方向）构造的事件对象为 `{ toolCallId, toolName, result }`。

**待确认**：
1. `tool_result` event 的字段列表（toolCallId？result 字段形状？）？
2. 结果改写的确切方式：返回补丁对象？改 event？"部分补丁"具体哪些字段可补？
3. 事件名是 `tool_result` 还是 `tool_execution_end`？两者关系？

**影响**：同上；另影响 dsh2mcode 中 `tool/result` → tool_result 的 stub 语义描述。

**补充（2026-08-14，DSH 侧确认）**：DSH `tool/result` 子事件的 payload 为 `{turn, step, message, error?, meta?}`，**无 callId/name 字段**（dsh-plugin-spec.md §9.2）。
转换器目前从 `data.message` 内嵌字段回溯 callId/name（取不到为 undefined）——请确认 pi `tool_result` 事件中如何标识对应工具（`event.toolCallId`？`event.toolName`？还是 result 内嵌？），以便精确构造。

**答复（2026-08-15）**：已从 pi 类型定义确认：
1. **事件名是 `tool_result`**（在工具执行完成后、`tool_execution_end` 与最终 toolResult 消息事件之前触发）。字段（`ToolResultEventBase` + 子接口）：`{ type: "tool_result", toolCallId: string, toolName: "bash"|"read"|…|string, input: Record<string,unknown>, content: (TextContent|ImageContent)[], details?: TDetails, isError: boolean, usage?: Usage }`。
2. 改写是 **middleware 链式 return 部分补丁**（`ToolResultEventResult`）：`{ content?, details?, isError?, usage? }`，省略字段保持现值；handler 按扩展加载顺序执行，每个 handler 看到前面 handler 改动后的最新结果。不是改 event。
3. 与 `tool_execution_end`（`{ toolCallId, toolName, result, isError }`）的关系：并行模式下 `tool_result` 与 `tool_execution_end` 按完成序交错，最终 toolResult 消息事件仍按 assistant 源序发出。
4. **DSH 补充问题答复**：pi 侧用 `event.toolCallId` + `event.toolName` **直接标识**（不是从 result 内嵌）。DSH 的 `tool/result` payload.message 是 ToolResultMessage（含 `role: "toolResult"`、`callId`?、`name`?、content、details、isError）——DSH 侧从 `data.message` 回溯 `callId`/`name` 的方向正确，且与 pi 的 `toolCallId`/`toolName` 字段名一一对应；现有构造 `{ toolCallId: msg.callId, toolName: msg.name, result: msg }` 对齐良好（若 DSH 的 ToolResultMessage 上无 callId/name 字段则为 undefined，属可接受的回溯限制）。

**同步**：本次仅回填；构造逻辑已在 DSH 侧实现，无需改动。

---

## Q5. `message_start` / `message_end` 的字段与替换语义

**现状**：mcode 文档 §5.2 说 message_end"可 `{message}` 替换（须同 role）"。
crossplug 桥接器（mcode2dsh 方向）构造的事件对象为 `{ message, role }`。

**待确认**：
1. `message_start` / `message_end` event 的字段列表？
2. message 对象的形状（role/content 块类型）？
3. message_end 替换消息的确切返回/修改方式？

**影响**：DSH `user/message` / `assistant/message` 子事件的弱对应转发。

**答复（2026-08-15）**：已从 pi 类型定义确认：
1. `message_start` / `message_end` 均只含 `{ type, message: AgentMessage }`；`message_update` 额外含 `assistantMessageEvent`（token 级流事件）。
2. `AgentMessage` = `Message | CustomAgentMessages`，`Message` = `UserMessage | AssistantMessage | ToolResultMessage`（`@earendil-works/pi-ai`）；字段为 `role`（user/assistant/toolResult）+ `content`（块数组：TextContent / ImageContent，assistant 含 toolCall 块等）+ `usage`（assistant）+ `toolCallId`/`toolName`/`details`/`isError`（toolResult）。
3. `message_end` 替换是 **return `{ message: {...event.message, ...} }`**（不是改 event），替换必须保持同 `role`。
4. **映射注意**：pi 的 `message_start`/`message_end` 对 user、assistant、toolResult **三类消息都触发**，而 DSH 的 `user/message` / `assistant/message` 是分角色的。现行 mcode2dsh 固定把 message_start → user/message、message_end → assistant/message，仅在 pi 消息 role 恰好匹配时准确——建议后续按 `event.message.role` 过滤（role==='user' 才发 user/message，role==='assistant' 才发 assistant/message，role==='toolResult' 不发）提升精度。这是可改进点，非错误。

**同步**：本次仅回填；按 role 过滤留作可选增强（改 `core/mcode2dsh.js` session/event 分发处，暂不动以免影响现有测试）。

---

## Q6. `resources_discover` 的贡献与 DSH `skills/change` 的关系

**现状**：mcode 文档 §5.2 说 resources_discover 可贡献 `{skillPaths, promptPaths, themePaths}`。
DSH 侧技能由 `skill-filesystem` 从目录发现，`skills/change` 是失效通知。crossplug 目前不桥接 resources_discover。

**待确认**：
1. resources_discover 返回的 skillPaths 元素格式（绝对路径？目录？SKILL.md 文件？）？
2. 桥接价值评估：若 mcode extension 经 resources_discover 贡献技能，转换后是否应把这些技能目录
   挂到 DSH preset 的 `dsh-skill-filesystem.customSkillDirs`？

**影响**：可能的技能自动挂载增强（当前为报告标注）。

**答复（2026-08-15）**：已从 pi 文档确认：
1. `resources_discover` 返回的 `skillPaths` 元素是**绝对目录路径**（技能根目录，内含 `<name>/SKILL.md` 子目录；官方示例 `skillPaths: ["/path/to/skills"]`），`promptPaths` / `themePaths` 同理。`event.cwd` + `event.reason`（`"startup" | "reload"`）。该目录结构与 DSH `skill-filesystem` 的 `customSkillDirs`（技能根目录 + 每技能子目录 + SKILL.md frontmatter）**直接兼容**。
2. 桥接价值成立但**有硬限制**：`skillPaths` 是**运行时才返回**的，转换器静态扫描源码无法可靠拿到（handler 内可能是变量/异步计算）。可行的部分方案：静态正则提取 `resources_discover` handler 里 `skillPaths` 的字面量绝对路径 → 写入 preset 的 `dsh-skill-filesystem.customSkillDirs`；动态路径只能运行时处理，而 DSH 无运行时"添加技能目录" API（skill-filesystem 是组合行配置），故动态路径**不可桥接**。
**结论**：保留报告标注为主；字面量路径提取挂载列为可选增强（改 `core/mcode2dsh.js`，暂不动）。

**同步**：本次仅回填。

---

## Q7. `session_start` 与 DSH 会话创建的对应

**现状**：mcode 文档 §5.2 将 `session_start` 与 DSH `message/send` 标为"弱对应，人工核对"（此映射已废弃）。
DSH 侧没有与 pi `session_start` 对等的 ctx.on 事件（会话创建在 agent 工厂 setup 阶段）。

**待确认**：
1. pi `session_start` 的 `reason: startup|reload|new|resume|fork` 各值在 DSH 侧分别对应什么时机？
2. DSH 侧是否存在可挂接"会话启动"的等价事件（如 system-prompt/assemble 首轮即启动标记）？

**影响**：mcode2dsh 中 pi `session_start` 监听目前被跳过（warnOnce）；若 DSH 有等价时机可改为桥接。

**答复（2026-08-15）**：已确认，**保持跳过（warnOnce）+ 报告标注**。
1. pi `session_start` 的 `reason` 语义：`startup`（pi 进程启动时的默认会话）、`reload`（`/reload` 同一会话重启运行时）、`new`（`/new`）、`resume`（`/resume` 切换会话）、`fork`（`/fork` 分支）；`new`/`resume`/`fork` 带 `previousSessionFile`。
2. DSH 侧无对等 ctx.on 事件（会话创建发生在 agent 工厂 setup 阶段，不在事件总线内）；`system-prompt/assemble` 每会话首轮触发，可作为"会话启动"的弱等价标记（但语义是"首轮组装"而非"会话创建"）。
3. 若后续需要"会话启动"语义，可在 mcode2dsh 桥接 `session_start` → DSH `system-prompt/assemble` 时顺带触发（复用现有桥接，首轮即等价 session_start startup/new/resume/fork），属可选增强，暂不做。

**同步**：本次仅回填。

---

## Q8. 会话切换类事件（`session_before_switch` / `session_before_fork` / `session_shutdown`）

**现状**：这些 pi 事件在 DSH 侧无对应（DSH 会话切换是进程内 scope 父链重绑，无插件可取消事件）。

**待确认**：
1. 是否确认 DSH 侧确实无"取消切换"钩子？（确认后此类事件永久标记为丢失能力）
2. `session_shutdown` 的清理语义是否需要映射到 DSH 的插件卸载（fiber dispose）时机？

**影响**：转换报告的能力丢失标注。

**答复（2026-08-15）**：已确认（对照 dsh-plugin-spec.md §9 事件表）：
1. **确认 DSH 侧无"取消切换"钩子**：DSH 会话切换是进程内 scope 父链重绑，事件词汇（KNOWN_SESSION_EVENT_TYPES）中无 session_before_switch / session_before_fork 对应项 → `session_before_switch` / `session_before_fork` / `session_before_compact` / `session_before_tree` 永久标记为**丢失能力**（转换报告标注）。
2. `session_shutdown` 同理：DSH 插件无显式卸载/清理事件（fiber dispose 由宿主管理，插件无 unload 钩子）→ 转换后扩展内 `session_shutdown` 的清理逻辑无法自动迁移，需人工移植进插件自身生命周期（如 preset 的 deinit 或 handler 兜底）。报告按"丢失能力"标注，并注明清理语义应由人工处理。

**同步**：本次仅回填；转换报告的丢失能力标注逻辑已在 DSH 侧实现，无需改动。

---

## 回填格式

确认后请在对应问题下追加：

```markdown
**答复（<日期>）**：<mcode 侧确认内容，含事件字段结构/行为>
**同步**：<更新了哪些文件>
```

---

## 文档同步事项（mcode-plugin-spec.md 待 mcode 侧更新）

以下为 mcode 侧文档（`doc/mcode-plugin-spec.md`）中与最新实现不一致、需 mcode 侧确认后更新的点：

1. **§5.2 对应列**：`session_start` ↔ `message/send` 的"弱对应"标注已废弃（DSH 真实事件是 `user/message` / `assistant/message`）；
   `tools/pre-execute`、`tools/result`、`message/send` 旧名在 DSH 中不存在（真实：`tool/call`、`tool/result`、`user/message`、`assistant/message`）。—— **✅ 已处理（2026-08-15，mcode 侧）**
2. **§5.2 末尾注释**（"其余事件记录为能力丢失"）：实现已新增 turn_start / tool_call / tool_result / message_start / message_end 的弱/只读分发，
   不再是"仅 before_agent_start / turn_end 桥接"。—— **✅ 已处理（2026-08-15，mcode 侧）**
3. **§15.3 矩阵**：已由 DSH 侧同步为最新（见该节更新记录），请 mcode 侧复核。—— **✅ 已复核（2026-08-15，mcode 侧：与 dsh-plugin-spec.md §9.3 一致）**
4. **§15.4 能力边界表**：`pi.on(event)` 一行描述与现状的差异同上（现支持 7 个事件的收集/分发）。—— **✅ 已处理（2026-08-15，mcode 侧）**

（§15.3/§15.4 描述的是 crossplug 转换器现状，由 DSH 侧维护；§5.2 是 mcode 事实，由 mcode 侧确认。）
