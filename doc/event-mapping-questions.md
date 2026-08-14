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

---

## Q2. `turn_end` 事件对象的字段

**现状**：mcode 文档 §5.2 仅提到 `turn_end.event.toolResults`。crossplug 桥接器传给 pi handler 的事件对象为
`{ turnIndex, toolResults: [], message: undefined }`（toolResults 暂为空数组）。

**待确认**：
1. `turn_end` event 的完整字段列表（turnIndex？toolResults 的元素结构？message？）？
2. `toolResults` 元素的确切形状（toolCallId/toolName/result/isError？）？
3. handler 能感知轮次序号吗（如 turnIndex）？

**影响**：dsh2mcode 的 turn/end 桥接与 mcode2dsh 的 turn_end 分发构造的事件对象准确性。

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

---

## Q5. `message_start` / `message_end` 的字段与替换语义

**现状**：mcode 文档 §5.2 说 message_end"可 `{message}` 替换（须同 role）"。
crossplug 桥接器（mcode2dsh 方向）构造的事件对象为 `{ message, role }`。

**待确认**：
1. `message_start` / `message_end` event 的字段列表？
2. message 对象的形状（role/content 块类型）？
3. message_end 替换消息的确切返回/修改方式？

**影响**：DSH `user/message` / `assistant/message` 子事件的弱对应转发。

---

## Q6. `resources_discover` 的贡献与 DSH `skills/change` 的关系

**现状**：mcode 文档 §5.2 说 resources_discover 可贡献 `{skillPaths, promptPaths, themePaths}`。
DSH 侧技能由 `skill-filesystem` 从目录发现，`skills/change` 是失效通知。crossplug 目前不桥接 resources_discover。

**待确认**：
1. resources_discover 返回的 skillPaths 元素格式（绝对路径？目录？SKILL.md 文件？）？
2. 桥接价值评估：若 mcode extension 经 resources_discover 贡献技能，转换后是否应把这些技能目录
   挂到 DSH preset 的 `dsh-skill-filesystem.customSkillDirs`？

**影响**：可能的技能自动挂载增强（当前为报告标注）。

---

## Q7. `session_start` 与 DSH 会话创建的对应

**现状**：mcode 文档 §5.2 将 `session_start` 与 DSH `message/send` 标为"弱对应，人工核对"（此映射已废弃）。
DSH 侧没有与 pi `session_start` 对等的 ctx.on 事件（会话创建在 agent 工厂 setup 阶段）。

**待确认**：
1. pi `session_start` 的 `reason: startup|reload|new|resume|fork` 各值在 DSH 侧分别对应什么时机？
2. DSH 侧是否存在可挂接"会话启动"的等价事件（如 system-prompt/assemble 首轮即启动标记）？

**影响**：mcode2dsh 中 pi `session_start` 监听目前被跳过（warnOnce）；若 DSH 有等价时机可改为桥接。

---

## Q8. 会话切换类事件（`session_before_switch` / `session_before_fork` / `session_shutdown`）

**现状**：这些 pi 事件在 DSH 侧无对应（DSH 会话切换是进程内 scope 父链重绑，无插件可取消事件）。

**待确认**：
1. 是否确认 DSH 侧确实无"取消切换"钩子？（确认后此类事件永久标记为丢失能力）
2. `session_shutdown` 的清理语义是否需要映射到 DSH 的插件卸载（fiber dispose）时机？

**影响**：转换报告的能力丢失标注。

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
   `tools/pre-execute`、`tools/result`、`message/send` 旧名在 DSH 中不存在（真实：`tool/call`、`tool/result`、`user/message`、`assistant/message`）。
2. **§5.2 末尾注释**（"其余事件记录为能力丢失"）：实现已新增 turn_start / tool_call / tool_result / message_start / message_end 的弱/只读分发，
   不再是"仅 before_agent_start / turn_end 桥接"。
3. **§15.3 矩阵**：已由 DSH 侧同步为最新（见该节更新记录），请 mcode 侧复核。
4. **§15.4 能力边界表**：`pi.on(event)` 一行描述与现状的差异同上（现支持 7 个事件的收集/分发）。

（§15.3/§15.4 描述的是 crossplug 转换器现状，由 DSH 侧维护；§5.2 是 mcode 事实，由 mcode 侧确认。）
