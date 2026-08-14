# mcode 插件体系详细规范（MCode Plugin Specification）

> **文档定位**：crossplug 转换器的 mcode 侧知识底座。本文档事无巨细地记录 mcode（MiniMax Code）
> 插件体系的运行时内核、扩展（extension）格式、事件总线、工具/命令注册、技能系统、
> agent-plugins 插件包格式与校验规则，供 `mcode2dsh` / `dsh2mcode` 转换逻辑对照，
> 也供插件开发者直接查阅。与 `dsh-plugin-spec.md`（DSH 侧）互为镜像。
>
> **信息来源**：
> - 官方引擎文档 `@earendil-works/pi-coding-agent/docs/extensions.md`（2336+ 行）——**pi 侧**权威描述，见 §1.1 关于适用范围的更正
> - 当前会话实证（2026-08-15，mcode CLI `C:\Users\32115\.minimax-code\node_modules\@minimax-ai\code\cli.js`，22.7MB 单文件 bundle，内嵌 pi-coding-agent v0.79.1 代码）：反汇编检索 `loadExtensions` / `discoverAndLoadExtensions` / `extensionPaths` / `before_agent_start` 全部 NOT FOUND
> - MiniMax Code 桌面端 `D:\programming\ides\MiniMax Code\resources\app.asar`（431MB）——**仅作参考，与本会话（CLI）无加载关系**
> - 本机实况 `~/.minimax/`（settings.json、plugins/、agents/、skills/、hooks/ 实测）与 `~/.pi/agent/extensions/`
> - crossplug 项目 `core/`（yaml.js / mapping.js / extract.js / schema.js / install.js / dsh2mcode.js / mcode2dsh.js）
> - crossplug 项目 `adapters/mcode/`（extension.js + plugin.json + skills/convert-plugin）与 `out/` 转换产物实况

> **⚠️ 实证更正（2026-08-15）**：本文档 **2026-08-14 版的核心前提已被推翻**。
> 旧版断言"mcode 是 pi 的发行版，通过 `~/.minimax/settings.json` 的 `extensions` 数组加载
> `~/.pi/agent/extensions/*/extension.js`"——**错误**。实证结论：
> 1. **mcode CLI 不加载任何 pi extension**（`~/.pi/agent/extensions/*`、`~/.pi/agent/settings.json`、
>    `~/.minimax/settings.json` 的 extensions 数组均无消费逻辑；cli.js 全文无 pi 扩展加载器）。
> 2. **mcode CLI 用户侧真实生效的扩展机制只有 agent-plugins 插件包**（`~/.minimax/plugins/<name>/`
>    的 `plugin.json` + `mcp.json` + MCP stdio 服务器）——hindsight-client 的 MCP 工具（recall）可用的原因。
> 3. mcode CLI 自带两套**事件**机制，但均有边界：
>    - extension API hook 白名单 `["turn_start","turn_end","on_history_changed","before_llm_call","after_llm_call","before_tool_call","after_tool_call","on_step_end"]`（cli.js @8820）——**只能 product 代码内注册**（如 `local-v1-user-hooks`），用户无磁盘级注册入口。
>    - Claude Code 兼容 `hooks.json`：解析白名单 8 事件（SessionStart/SessionEnd/UserPromptSubmit/PreToolUse/PostToolUse/MessageComplete/StreamChunk/StreamChunkThreshold，@19600390），但**运行时真实 execute 调用点只有 PreToolUse / PostToolUse**（@19624027/@19624546）；加载目录 `<dataDir>/hooks/` + `<dataDir>/agents/<agent>/hooks/`，hook 为 command 型脚本（不能调 LLM 做语义判断）。
> 4. **pi extension 事件（before_agent_start / turn_start / turn_end / …）在 mcode CLI 下不可用**，
>    §5/§15 的事件词汇均为 pi 侧语义；`dsh2mcode` 若只输出 pi extension 包，在 mcode CLI 下**不生效**，
>    必须输出 agent-plugins MCP 包（见 §13/§15.2）。

---

## 1. 总体架构

### 1.1 mcode 与 pi 的关系：代码同源，运行时独立（实证更正）

**mcode CLI 不是 pi 的"发行版"，不加载 pi extension**。代码同源 ≠ 加载机制相同。

| 证据 | 位置 |
| --- | --- |
| cli.js 单文件 bundle 内嵌 pi-coding-agent v0.79.1 代码 | `C:\Users\32115\.minimax-code\node_modules\@minimax-ai\code\cli.js`（22.7MB，本会话宿主） |
| **无 pi extension 加载器** | cli.js 内 `loadExtensions` / `createExtensionAPI` / `discoverAndLoadExtensions` / `extensionPaths` / `before_agent_start` 全部 NOT FOUND |
| **无 `~/.pi/agent/settings.json` 消费** | 无 `agent/extensions` 路径读取逻辑 |
| **无 `~/.minimax/settings.json` extensions 数组消费** | cli.js 全文 `settings.json` 仅出现在 shell 提示字符串（@8107829），扩展字段无人读取 |
| mcode 自带 extension 体系 | `Registry.initExtensions` + `createExtensionApi` = `{registerTool, contributeSystemPrompt, contributeUserPromptPrefix, registerReminderProvider, on(hook)}`；hook 白名单见文首更正；`normalExtensions` 来自 product 侧代码注册（@21000426 `local-v1-user-hooks`、@22128016），**无用户磁盘注册入口** |
| mcode 自带 hooks.json 机制 | Claude Code 兼容格式（`hook-config-parser` @19600390），但运行时仅 PreToolUse/PostToolUse 真实触发（@19624027/@19624546） |

结论：**pi 官方文档（extensions.md）描述的是 pi 侧语义，仅作为转换器"输入格式"的参考
（mcode2dsh 的输入源仍是 pi extension 文件）；它不描述 mcode CLI 实际执行的能力**。
DSH 侧规范第 9 节事件表右列的"pi 侧对应"也仅指 pi 语义，不代表 mcode CLI 会触发这些事件。

### 1.2 扩展模型（Extension Model）

与 DSH 的 Cordis"插件行 + 组合文件"不同，**pi extension（及 mcode 内嵌的 product extension）
是一个导出工厂函数的模块**（示例为 pi 侧语法；mcode CLI 用户侧不加载此类文件，见 §1.1 更正）：

```ts
// ~/.pi/agent/extensions/my-ext/index.ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.notify("Extension loaded!", "info");
  });
  pi.registerTool({ name: "greet", ... });
  pi.registerCommand("hello", { description: "...", handler: async (args, ctx) => {...} });
}
```

能力分类（"一切能力来自哪里"的判据）——**按 mcode CLI 实证**：

| 平面 | 归属 | 内容 | 生命周期 |
| --- | --- | --- | --- |
| **内置能力** | 运行时自带 | read / write / edit / bash / grep / find / ls 等内置工具、斜杠命令（/model、/settings…）、技能/模板/prompt 加载 | 进程级 |
| **插件包（agent-plugins）** | MCode 插件市场 | `plugin.json`（manifest）+ `skills/` + `mcp.json`（MCP 服务器声明），经 `/plugins` → Local 安装到 `~/.minimax/plugins/<name>/`。**mcode CLI 用户侧唯一真实生效的扩展机制**（MCP stdio 通道） | 安装/启用/停用由 MCode 管理 |
| **product 代码注册的 extension** | 运行时内置 | `createExtensionApi` 注册的工具/钩子（如 `local-v1-user-hooks` 桥接 hooks.json 的 PreToolUse/PostToolUse）；**用户无磁盘级注册入口** | 进程级 |
| **hooks.json（Claude Code 兼容）** | 用户/项目 | `<dataDir>/hooks/hooks.json` + `<dataDir>/agents/<agent>/hooks/hooks.json`，command 型脚本；**仅 PreToolUse / PostToolUse 真实触发** | 启动时加载 |
| ~~**pi extension**~~ | ~~用户/项目~~ | ~~`pi.registerTool` / `pi.registerCommand` / `pi.on` 等注册的一切~~ | ~~加载时注册；`/reload` 热重载~~ **mcode CLI 不加载，全部不生效** |

> **pi extension 平面已从 mcode CLI 能力表中删除**。2026-08-14 版将扩展注册进
> `pi.getAllTools()` 的描述仅对 pi 运行时成立，mcode CLI 无此加载路径。

### 1.3 加载与发现（实证更正）

**pi extension 的自动发现位置在 mcode CLI 下不适用**（`~/.pi/agent/extensions/*`、`.pi/extensions/*`
、`~/.minimax/settings.json` 的 extensions/packages 数组均无加载器）。以下表格保留仅作
**pi 侧语义参考**（mcode2dsh 的输入格式仍是 pi extension 文件），不代表 mcode CLI 会加载：

| 位置（pi 侧） | 作用域 |
| --- | --- |
| `~/.pi/agent/extensions/*.ts` / `*.js` | 全局（所有项目） |
| `~/.pi/agent/extensions/*/index.ts` / `index.js` | 全局（子目录包） |
| `.pi/extensions/*.ts` / `*.js` | 项目本地（仅项目被信任后加载） |
| `.pi/extensions/*/index.ts` / `index.js` | 项目本地（子目录包） |

**mcode CLI 实际生效的加载路径**：

| 机制 | 位置 | 说明 |
| --- | --- | --- |
| agent-plugins 插件包 | `~/.minimax/plugins/<name>/` | `plugin.json` + `skills/` + `mcp.json`；MCP 服务器经 stdio 通道加载，**这是用户侧工具/技能的唯一生效路径**（实证：hindsight-client recall 可用） |
| hooks.json（Claude Code 兼容） | `<dataDir>/hooks/hooks.json`、`<dataDir>/agents/<agent>/hooks/hooks.json`（dataDir 默认 `~/.minimax`） | command 型脚本；**运行时仅 PreToolUse / PostToolUse 触发**（@19624027/@19624546）；实测两目录当前均不存在，机制未被使用 |
| product 代码内 extension | 运行时内嵌 | `normalExtensions`（@21000426 `local-v1-user-hooks` 等）；plugin.json 的 `extensions` 字段仅校验不执行（`MANIFEST_EXTENSIONS_IGNORED` @21260934） |

- ~~额外路径：`settings.json` 的 `extensions` 数组（mcode 即用此机制，crossplug 安装器也写入此数组）与 `packages` 数组（npm/git 包）。~~ **mcode CLI 无此消费逻辑。**
- 加载器：~~jiti（TS 免编译直接加载）~~ 仅 pi 侧；mcode CLI 无 TS 扩展加载器。
- 安全：~~扩展以完整系统权限运行~~ 仅 pi 侧；mcode CLI 的插件包能力经 MCP 服务器进程暴露。
- 生命周期约束（pi 侧）：工厂可能运行在从不启动会话的调用（invocation）里，**不得从工厂直接
  启动后台资源**（进程/ socket / watcher / timer）；延迟到 `session_start` 或具体
  命令/工具/事件里启动，并用幂等的 `session_shutdown` handler 清理。**mcode CLI 侧暂无等价文档化约束**。

---

## 2. 目录与路径

### 2.1 MiniMax Code 运行时根（`~/.minimax`，即 `MINIMAX_HOME`）

| 路径 | 内容 |
| --- | --- |
| `settings.json` | **⚠️ 不再视为扩展加载清单**（2026-08-15 实证：cli.js 无消费逻辑，`extensions` 数组是死配置）。本机实况残留 3 条 pi extension.js 路径（convert-bridge / crossplug / hindsight-client），**均未生效** |
| `plugins/` | **agent-plugins 插件目录**：每个插件一个子目录（`plugin.json` + `skills/` + `mcp.json`），`/plugins` → Local 标签页可见、可安装/启用；**mcode CLI 用户侧唯一真实生效的扩展机制（MCP stdio）** |
| `skills/` | 用户级技能根；MCode 会把每个技能目录注册为**斜杠命令**（`/技能名`），技能作为消息交给 agent 执行 |
| `agents/` | 本机 agent 配置（mavis 等）与内存；`agents/<name>/hooks/` 是 hooks.json 候选加载目录（实测不存在） |
| `hooks/` | hooks.json 全局候选目录（Claude Code 兼容；**实测不存在**，机制未被使用） |
| `mcp/`、`mcp.json` | MCP 服务器配置 |
| `v2/` | 运行时数据（sessions、sqlite、plugin-cache 等） |
| `access-control.yaml`、`config.yaml` 等 | 权限与配置 |

### 2.2 pi 兼容扩展根（`~/.pi`）

| 路径 | 内容 |
| --- | --- |
| `~/.pi/agent/extensions/` | 全局扩展目录（**pi 侧语义；mcode CLI 不加载，2026-08-15 实证**） |
| `~/.pi/agent/...` | pi 的 agent 配置（mcode CLI 不消费） |

> **转换意义（实证更正）**：crossplug 的 mcode 安装器（`core/install.js`）此前同时写两个位置——
> ① 插件包装到 `~/.minimax/plugins/<name>/`（MCode `/plugins` Local 可见）——**这条有效**；
> ② extension.js 装到 `~/.pi/agent/extensions/<name>/` **并把绝对路径写入
> `~/.minimax/settings.json` 的 `extensions` 数组**——**这条无效**（mcode CLI 无消费逻辑）。
> 因此 hindsight-client 的 MCP 工具（recall）可用，而事件桥接（before_agent_start / turn_end）不生效。
> **安装器应停止写入 ② 死配置；转换输出以 agent-plugins MCP 包为准**（见 §15.2）。

### 2.3 共享技能根（`~/.agents`，即 `$DSH_AGENTS_HOME` 同源）

技能跨工具共享目录（DSH / mcode / Claude Code 共用 `~/.agents/skills`），
这是 crossplug "技能不转换、走共享目录" 结论的基础（与 dsh-plugin-spec.md §2.3 一致）。

### 2.4 项目本地

`.pi/extensions/`（项目扩展）、`.pi/skills`（项目技能）、`.pi/prompts`、`.pi/themes`。
项目本地资源仅在项目被信任后生效（`project_trust`）。—— **pi 侧语义；mcode CLI 无 `.pi` 项目目录消费**。

---

## 3. 扩展（extension）规范

> **⚠️ 适用范围（2026-08-15 实证更正）**：**§3–§12 描述的均为 pi extension 规范**——
> `pi.*` API、事件、工具、命令、ctx.ui 等。这些内容在 **pi 运行时**（mcode2dsh 的
> **输入格式**来源）成立，但 **mcode CLI 不加载 pi extension**，因此 §3–§12 中
> "扩展" 相关机制在 mcode CLI 下**全部不生效**。转换器的正确姿势：
> 把 pi extension 的**能力**（工具/命令/skills）转换为 §13 的 agent-plugins MCP 包，
> 而非期望 mcode CLI 加载 pi extension 文件。
> 本规范保留 §3–§12 作输入解析与能力映射的参考。

### 3.1 模块形态

ESM 模块，默认导出一个工厂函数（可 async）：

```ts
export default function (pi: ExtensionAPI) { ... }        // 同步
export default async function (pi: ExtensionAPI) { ... }  // 异步：startup 前完成
```

工厂返回 Promise 时，pi 会 await 后再继续启动（`session_start`、`resources_discover`
之前），因此可做一次性启动工作（拉取远端配置、动态发现模型后 `registerProvider`）。

### 3.2 三种样式

| 样式 | 结构 | 说明 |
| --- | --- | --- |
| 单文件 | `extensions/my-ext.ts` | 小扩展最简形态 |
| 目录（index） | `extensions/my-ext/{index.ts, tools.ts, utils.ts}` | 多文件，入口导出默认工厂 |
| 带依赖的包 | `extensions/my-ext/{package.json, src/index.ts}` | npm 依赖在包目录 `npm install`；运行时依赖必须进 `dependencies`（pi install 用 `--omit=dev` 生产安装） |

包样式在 `package.json` 声明入口：

```json
{
  "name": "my-extension",
  "dependencies": { "zod": "^3.0.0" },
  "pi": { "extensions": ["./src/index.ts"] }
}
```

### 3.3 可用导入

| 包 | 用途 |
| --- | --- |
| `@earendil-works/pi-coding-agent` | 扩展类型（ExtensionAPI / ExtensionContext / 事件类型）、`isToolCallEventType`、`withFileMutationQueue`、截断工具、`createBashTool` 等 |
| `typebox` | 工具参数 schema |
| `@earendil-works/pi-ai` | `StringEnum`（Google 兼容枚举）、Provider 工厂 |
| `@earendil-works/pi-tui` | TUI 组件（自定义渲染、custom UI） |
| node 内置 | `node:fs` / `node:path` 等 |

> **转换意义**：`typebox` 在跨工具桥接时被重写为本地垫片（见 §14）；
> `@earendil-works/*` 运行时导入在 DSH 侧无对应，mcode2dsh 的 vendor 重写会移除。

### 3.4 热重载与生命周期

> ⚠️ **pi 侧语义**：mcode CLI 无扩展加载器，无 `/reload` 热重载扩展的机制
> （`local-v1-user-hooks` 等 product 扩展随进程常驻）。以下仅适用于 pi 运行时。

- 自动发现位置的扩展可 `/reload` 热重载（`session_shutdown` → 资源重载 →
  `session_start { reason: "reload" }` + `resources_discover { reason: "reload" }`）。
- 会话切换（`/new` `/resume` `/fork` `/clone`）触发旧扩展实例 `session_shutdown`、
  新会话重绑后 `session_start`——**扩展状态须在 `session_start` 重建**（见 §9）。

---

## 4. ExtensionAPI 方法全表（`pi.*`）

| 方法 | 签名要点 | 说明 |
| --- | --- | --- |
| `pi.on` | `(event, handler)` | 订阅事件（见 §5 事件表） |
| `pi.registerTool` | `(def)` | 注册模型可调工具（见 §6）；**加载期与运行期都可调用**，注册后立即刷新进 `pi.getAllTools()`，无需 `/reload` |
| `pi.registerCommand` | `(name, {description, handler, getArgumentCompletions?})` | 注册 `/命令`；同名重复注册按加载顺序加数字后缀（`/review:1`、`/review:2`） |
| `pi.getCommands` | `()` | 当前会话可调命令（扩展 + 模板 + 技能），每项带 `sourceInfo` 溯源 |
| `pi.registerShortcut` | `(key, {description, handler})` | 键盘快捷键（如 `ctrl+shift+p`） |
| `pi.registerFlag` | `(name, {description, type, default})` | CLI flag；`pi.getFlag(name)` 取值 |
| `pi.sendMessage` | `(msg, {deliverAs?, triggerTurn?})` | 注入**自定义消息**（进 LLM context）；`deliverAs: "steer" \| "followUp" \| "nextTurn"` |
| `pi.sendUserMessage` | `(content, options?)` | 注入**用户消息**（如同用户输入，总是触发 turn；流式中必须给 `deliverAs`） |
| `pi.appendEntry` | `(customType, data?)` | 持久化自定义条目（**不进** LLM context；跨重启存活；配 `registerEntryRenderer` 渲染） |
| `pi.setSessionName` / `pi.getSessionName` | `(name?)` / `()` | 会话显示名（会话选择器显示） |
| `pi.setLabel` | `(entryId, label?)` | 给条目打标签（/tree 导航书签），持久化 |
| `pi.registerMessageRenderer` | `(customType, renderer)` | 自定义消息 TUI 渲染（消息进 LLM context） |
| `pi.registerMarkdownTransformer` | `(fn)` | 管道式 Markdown 变换（仅显示，不改会话/模型内容） |
| `pi.registerEntryRenderer` | `(customType, renderer)` | 自定义条目渲染（仅 TUI，不进 LLM context） |
| `pi.exec` | `(command, args, {signal, timeout})` | 执行 shell 命令 → `{stdout, stderr, code, killed}` |
| `pi.getActiveTools` / `pi.getAllTools` / `pi.setActiveTools` | `()` / `()` / `(names)` | 活动工具名 / 全部工具元数据（含 sourceInfo）/ 设活动集（支持动态加载） |
| `pi.setModel` | `(model)` | 切换模型；无 key 返回 `false` |
| `pi.getThinkingLevel` / `pi.setThinkingLevel` | `()` / `(level)` | 思维级别（off/minimal/low/medium/high/xhigh/max），变更发 `thinking_level_select` |
| `pi.events` | `{on, emit}` | 扩展间共享事件总线 |
| `pi.registerProvider` | `(name, config)` | 注册/覆盖模型 provider（代理、自定义端点、OAuth）；工厂期调用排队，之后立即生效；`refreshModels` 动态目录；可用 pi-ai `createProvider` 完整对象 |
| `pi.unregisterProvider` | `(name)` | 移除 provider 并恢复被覆盖的内置模型 |

> 注：`pi.sendMessage` 与 `pi.appendEntry` 的差异是转换器判断"能力进不进模型上下文"的依据；
> `pi.events` 是扩展间通信，跨工具无对应。

---

## 5. 事件表

> **⚠️ 实证更正（2026-08-15）**：**§5 全部为 pi 侧事件词汇**（`before_agent_start`、
> `turn_start`、`turn_end`、`message_*`、`tool_call`、`tool_result` 等），在 **mcode CLI 下不触发**——
> cli.js 无 pi 扩展加载器，这些事件无任何可注入的扩展订阅者。
> **mcode CLI 自身的事件机制**见 §5.3（extension hook 白名单 + hooks.json，均与 pi 词汇不同）。

### 5.0 pi 侧生命周期总览（仅 pi 运行时；mcode CLI 不加载 pi extension）

```
pi 启动
  ├─► project_trust（仅 user/global/CLI 扩展；可决定 trust）
  ├─► session_start { reason: "startup" }
  └─► resources_discover { reason: "startup" }（可贡献 skill/prompt/theme 路径）

用户输入
  ├─►（扩展命令先查；命中则执行并跳过后续）
  ├─► input（可 intercept / transform / handle）
  ├─►（skill / template 展开，若未被处理）
  ├─► before_agent_start（可注入 message、改 systemPrompt）
  ├─► agent_start
  │    ┌── turn（LLM 调用工具时循环）──┐
  │    ├─► turn_start                   │
  │    ├─► context（可改 messages）     │
  │    ├─► before_provider_headers      │
  │    ├─► before_provider_request      │
  │    ├─► after_provider_response      │
  │    │   LLM 响应，可能调工具：        │
  │    │     tool_execution_start       │
  │    │     tool_call（可 block）      │
  │    │     tool_execution_update      │
  │    │     tool_result（可改结果）    │
  │    │     tool_execution_end         │
  │    └─► turn_end                     │
  ├─► agent_end
  └─► agent_settled（无 retry/compaction/follow-up 剩余）

/new /resume /fork /clone /reload /退出
  ├─► session_before_switch / session_before_fork（可 cancel）
  ├─► session_shutdown
  ├─► session_start（reason: new|resume|fork|reload）+ resources_discover
  └─► （退出时为纯 session_shutdown）

/compact → session_before_compact（可 cancel/自定义）→ session_compact
/model → thinking_level_select → model_select
```

### 5.2 事件全表与 DSH 对应（转换用）—— **pi 侧语义**

| 事件 | 语义 | 关键返回/变更 | DSH 侧对应（mcode2dsh 用） |
| --- | --- | --- | --- |
| `project_trust` | 信任决策前（仅全局扩展） | `{trusted: "yes"\|"no"\|"undecided"}` | —（DSH 无信任层） |
| `resources_discover` | 贡献技能/prompt/主题路径 | `{skillPaths, promptPaths, themePaths}`（skillPaths 为**绝对目录**，内含 `<name>/SKILL.md`） | `skills/change`（技能目录变更失效通知，弱对应；字面量路径可静态提取挂 `customSkillDirs`，动态路径不可桥接） |
| `session_start` | 会话启动/加载/重载 | `reason: startup\|reload\|new\|resume\|fork`（new/resume/fork 带 `previousSessionFile`） | —（无对等事件；**已废弃**旧的 `message/send` 弱对应——DSH 会话创建在 agent 工厂 setup 阶段，`system-prompt/assemble` 首轮可作弱标记） |
| `session_info_changed` | 会话改名 | `event.name` | — |
| `session_before_switch` | /new /resume 前 | `{cancel: true}` 可取消 | — |
| `session_before_fork` | /fork /clone 前 | `{cancel: true}` 可取消 | — |
| `session_before_compact` | 压缩前 | 可取消 / 自定义 summary | `compaction` 组（概念对应） |
| `session_compact` | 压缩完成 | `compactionEntry, reason` | — |
| `session_before_tree` / `session_tree` | /tree 导航 | 可取消 / 自定义 summary | — |
| `session_shutdown` | 会话运行时拆除 | `reason: quit\|reload\|new\|resume\|fork` | 会话卸载（概念对应） |
| `before_agent_start` | 每轮 agent 循环前 | **可改 `systemPrompt` + 注入 `message`**；`event.systemPromptOptions` 结构化只读 | `system-prompt/assemble`（1:1，见 §14.3） |
| `agent_start` / `agent_end` / `agent_settled` | 低层 run 起止 / 最终落定 | `agent_end.event.messages` | — |
| `turn_start` / `turn_end` | 每轮（1 LLM 响应 + 工具调用） | `turn_end.event.toolResults` | `session/event`（turn/end 监听，auto-retain 触发器，1:1） |
| `message_start` / `message_update` / `message_end` | 消息生命周期（user/assistant/toolResult 三类都触发；message_update 仅 assistant 流式） | `event.message`（AgentMessage：role + content 块数组 + usage 等）；`message_end` 可 **return `{message}`** 替换（须同 role） | `session/event(user/message)` / `session/event(assistant/message)`（弱；建议按 `event.message.role` 过滤：user→user/message、assistant→assistant/message、toolResult 不发） |
| `tool_execution_start` / `_update` / `_end` | 工具执行生命周期 | `{toolCallId, toolName, args, result?, isError?}` | —（执行级事件；结果语义经 `tool_result` → `session/event(tool/result)`） |
| `context` | 每次 LLM 调用前 | `{messages}` 可改（深拷贝） | — |
| `before_provider_headers` | 请求头组装后 | mutate `event.headers` | — |
| `before_provider_request` | payload 构建后、发送前 | 返回新 payload 替换 | — |
| `after_provider_response` | 响应到达、流消费前 | `status, headers` | — |
| `model_select` | 模型切换 | `model, previousModel, source` | `agent-preset/selected`（弱对应） |
| `thinking_level_select` | 思维级别变化 | `level, previousLevel` | — |
| `tool_call` | 工具执行前 | **return** `{block, reason, terminate}` 阻断（不是改 event）；**就地 mutate `event.input`** 改参数（不重新校验）；`isToolCallEventType("name", event)` 类型化；字段 `{toolCallId, toolName, input}` | `session/event(tool/call)`（弱/只读；DSH 是 append-only 日志，pi 的 block/input 改写不生效） |
| `tool_result` | 工具结果产生后 | **middleware 链式 return 部分补丁**（`{content?, details?, isError?, usage?}`，省略保持现值）；字段 `{toolCallId, toolName, input, content, details, isError, usage?}` | `session/event(tool/result)`（弱/只读；pi 的结果改写不生效；DSH payload 无 callId/name，从 `data.message` 回溯） |
| `user_bash` | 用户 `!`/`!!` 命令 | 可拦截 / 自定义 operations / 直接返回结果 | — |
| `input` | 用户输入（命令检查后、技能/模板展开前） | `continue \| transform \| handled` | `command/run` 前的输入（弱对应） |
| `command/run`、`command/done`（DSH 侧） | 命令生命周期日志 | — | **pi 无命令生命周期事件**；扩展命令直接执行 handler |

> 转换注意：pi 事件远多于 DSH。mcode2dsh 桥接时 `pi.on()` 收集 **7 个事件**并分发：
> ① `before_agent_start` → `system-prompt/assemble`（1:1，systemPrompt 增补）；
> ② `turn_end` / `turn_start` / `tool_call` / `tool_result` / `message_start` / `message_end`
> → `session/event` 子事件（弱/只读转发；pi 的 block（tool_call）与结果改写（tool_result）能力不生效）。
> 其余事件记录为"能力丢失，逻辑保留在 vendor 文件"。事件字段的 mcode 侧精确形状见
> `event-mapping-questions.md`（已回填 2026-08-15）。
>
> ⚠️ 上述桥接的**目标运行时是 pi / DSH**，不是 mcode CLI。**mcode CLI 下这些事件无消费者**。

### 5.3 mcode CLI 实际事件机制（2026-08-15 实证）

mcode CLI 有两套事件机制，与 pi 词汇完全不同，且**用户侧注册入口受限**：

#### 5.3.1 extension API hooks（product 代码内注册）

`Registry.initExtensions` + `createExtensionApi`（cli.js @20674172/@20675798），
hook 白名单 **`["turn_start","turn_end","on_history_changed","before_llm_call","after_llm_call","before_tool_call","after_tool_call","on_step_end"]`**（@8820），
扩展 API 面为 `{registerTool, contributeSystemPrompt, contributeUserPromptPrefix, registerReminderProvider, on(hook)}`。

| 事实 | 位置 |
| --- | --- |
| hook 白名单 | @8820 |
| `createExtensionApi` | @20675798 |
| `initExtensions` | @20674172 |
| extension 组装 `B9t({base: t.normalExtensions ?? []})` → `xCi` → `KCi` | @20680398 / @21940841 / @21971726 |
| `normalExtensions` 来自 product 侧（`local-v1-user-hooks` 等） | @21000426 / @22128016 |
| plugin.json 的 `extensions` 字段仅校验、不执行 JS extension | `MANIFEST_EXTENSIONS_IGNORED` @21260934 |

**用户无法从磁盘注册此类 extension**（无加载器、无配置入口）——这是"自动注入记忆"
（before_agent_start 等价物）在 mcode CLI 下不可行的根因之一。

#### 5.3.2 hooks.json（Claude Code 兼容，command 型脚本）

`hook-config-parser`（@19600390）白名单：`SessionStart|SessionEnd|UserPromptSubmit|PreToolUse|PostToolUse|MessageComplete|StreamChunk|StreamChunkThreshold`。
加载目录：`<dataDir>/hooks/` + `<dataDir>/agents/<agent>/hooks/`（dataDir 默认 `~/.minimax`，@19607613 `loadHooks`）。
**但运行时真实的 `execute` 调用点只有 `PreToolUse`（@19624027，工具调用前可改 toolArgs/阻断）与 `PostToolUse`（@19624546，可改 toolResult）**；
`SessionStart`/`UserPromptSubmit`/`MessageComplete` 等仅存在于解析器白名单，会话流程从未触发（全 bundle 检索无 execute 调用点）。

hook 形态为 command 型脚本（`{command, cwd, timeout}`，@19622529 `ccJsonHandlerFactory`），
**不能调 LLM 做语义判断**——无法实现 pi `before_agent_start` 的 systemPrompt 注入语义
或 `turn_end` 的 auto-retain 语义。可用场景：PreToolUse 做工具级守卫/改写、PostToolUse 做结果改写。

> **结论**：mcode CLI 目前**没有**用户可写的"会话级/turn 级"事件注入入口。
> 自动注入记忆在 mcode CLI 下不可行；hooks.json 只能提供工具调用级（PreToolUse/PostToolUse）
> 的机械脚本钩子。

---

## 6. 工具注册规范（`pi.registerTool`）

### 6.1 定义字段全表

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | ✓ | 工具名（惯例 snake_case；模型可见；可含前导 `@` 需自行规范化） |
| `label` | | 展示名（TUI） |
| `description` | | 工具说明（模型可见，写清何时用） |
| `promptSnippet` | | `Available tools` 段单行条目（省略则自定义工具不进该段） |
| `promptGuidelines` | | `Guidelines` 段追加条目（**必须点名工具名**，如 "Use my_tool when…"，不写 "Use this tool…"）；仅工具激活时包含 |
| `parameters` | | typebox schema（`Type.Object({...})`）；枚举用 `StringEnum`（Google 兼容） |
| `prepareArguments` | | 可选：schema 校验前兼容垫片（旧会话参数形状迁移）；保持公开 schema 严格 |
| `execute(toolCallId, params, signal, onUpdate, ctx)` | ✓ | 执行体；**抛错 = isError**（返回任何值都不置错）；`onUpdate` 流式进度；返回 `{content, details}`，可选 `usage`（嵌套 LLM 用量）与 `terminate: true`（本批全部 terminating 时提前结束） |
| `renderCall(args, theme, context)` | | 自定义调用渲染（TUI；须返回 Component） |
| `renderResult(result, options, theme, context)` | | 自定义结果渲染（TUI；须返回 Component） |
| `renderShell` | | `"self"` = 自绘外壳（默认 Box 外框） |

### 6.2 参数 schema 与枚举

```ts
import { StringEnum } from "@earendil-works/pi-ai";
parameters: Type.Object({
  action: StringEnum(["list", "add"] as const),   // Google API 兼容枚举
  text: Type.Optional(Type.String()),
}),
```

`Type.Union` / `Type.Literal` 的字符串枚举在 Google API 不工作 → 必须 `StringEnum`。

### 6.3 错误、终止与用量

- 错误：`execute` **抛错** → 结果 `isError: true` 并报告给 LLM，agent 继续。
- 提前终止：返回 `terminate: true`（仅当该批所有工具结果都 terminating 才生效）。
- 用量：`execute` 内嵌套 LLM 调用 → 返回 `usage`，计入 `/session` 与 RPC 会话总额。

### 6.4 覆盖内置工具与远程执行

- 同名注册可**覆盖内置工具**（read/bash/edit/write/grep/find/ls）；交互模式有警告。
  渲染按 slot 继承（未提供 renderCall/renderResult 则用内置渲染）；`promptSnippet` /
  `promptGuidelines` 不继承，需显式声明；结果形状（含 details 类型）必须与内置一致。
- 可用 `--no-builtin-tools` 只留扩展工具。
- 远程执行：`createReadTool` / `createBashTool(cwd, {operations, spawnHook, exposeSessionEnvironment})`
  → 内置工具可委托到 SSH/容器；`user_bash` 可用 `createLocalBashOperations()` 复用本地 shell 后端。
- bash 会话环境变量：`PI_SESSION_ID` / `PI_SESSION_FILE` / `PI_PROVIDER` / `PI_MODEL` /
  `PI_REASONING_LEVEL`（spawnHook 前注入）。

### 6.5 输出截断（必须）

工具**必须截断输出**：内置上限 **50KB（~10k tokens）/ 2000 行**（先到为准）。
工具集：`truncateHead` / `truncateTail` / `truncateLine` / `formatSize` /
`DEFAULT_MAX_BYTES` / `DEFAULT_MAX_LINES`。截断时告知 LLM 全量输出位置（temp file）。

### 6.6 文件变更队列与动态加载

- 自定义工具若改文件，用 `withFileMutationQueue(absolutePath, fn)` 与内置 edit/write
  进入**同一 per-file 队列**（并行工具模式防丢失更新）。
- 动态加载：`session_start` 时 `setActiveTools` 保持少量活动 + 一个 loader 工具
  （如 `search_tools`），loader `execute` 内**纯增量** `setActiveTools([...active, ...matched])`；
  pi 在下次请求时加载新定义（Anthropic 4.5+ `defer_loading` / OpenAI gpt-5.4+
  `tool_search_call` 原生支持；其余模型走完整列表回退）。

### 6.7 状态与共享

多工具共享状态（连接池等）：扩展闭包变量 + `session_shutdown` 清理；
**分支支持的状态**须存在工具结果 `details` 里，`session_start` 时沿 `getBranch()` 重建。

---

## 7. 命令、快捷键与 CLI flag

### 7.1 命令（`pi.registerCommand`）

```ts
pi.registerCommand("deploy", {
  description: "Deploy to an environment",
  getArgumentCompletions: (prefix) => [{ value: "dev", label: "dev" }],  // 参数自动补全
  handler: async (args, ctx) => {
    // args: 命令名后的原文（含分隔空白）；ctx: ExtensionCommandContext
    ctx.ui.notify("Deploying: " + args, "info");
  },
});
```

- 命令**直接执行 handler，不发给模型**；同名重复注册按加载顺序加 `:1`、`:2` 数字后缀。
- `pi.getCommands()` 返回可调用命令（扩展 + 模板 + 技能），每项 `sourceInfo`
  （path/source/scope/origin）是溯源权威字段。
- 内置交互命令（`/model`、`/settings`）不在此列（仅交互模式可用）。

### 7.2 快捷键与 flag

```ts
pi.registerShortcut("ctrl+shift+p", { description: "Toggle plan mode", handler: async (ctx) => {...} });
pi.registerFlag("plan", { description: "Start in plan mode", type: "boolean", default: false });
if (pi.getFlag("plan")) { ... }
```

> 转换意义：`registerShortcut` / `registerFlag` 是 pi 的终端交互能力，DSH 侧无对应，
> mcode2dsh 桥接时记录为安全空操作（warnOnce）。

---

## 8. 技能系统

### 8.1 加载与来源

- 技能 = 目录包（`<name>/SKILL.md`）或扁平 Markdown 文件；来自项目 `.pi/skills`、
  `~/.agents/skills`（跨工具共享）、`~/.pi/agent/skills` 等根，以及扩展经
  `resources_discover` 贡献的 `skillPaths`。
- 发现路径可热重载（`/reload` → `resources_discover { reason: "reload" }`）。

### 8.2 SKILL.md frontmatter（与 DSH 同源格式）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | ✓ | kebab-case 技能名 |
| `description` | ✓ | 短路由描述（何时激活） |
| `whenToUse` | | 额外路由指引 |
| `invocation` | | `{ modelInvocable, userInvocable }`（旧键 `disableModelInvocation` 被拒） |

### 8.3 MiniMax Code 的技能即命令

mcode 把用户技能根（`~/.minimax/skills/<name>/`）下每个技能**自动注册为斜杠命令**
（`/技能名`），技能内容作为消息交给 agent 执行（crossplug 安装器 `registerPluginSkills`
即利用此机制，把插件包 `skills/` 注册为用户技能，让转换结果立刻获得斜杠命令）。

> 转换意义：技能内容**不转换**，经 `~/.agents/skills` 共享（与 dsh-plugin-spec.md §10.3 一致）；
> mcode2dsh 把插件包 `skills/` 复制进 preset 并用 `dsh-skill-filesystem` 行挂载。

---

## 9. 会话、状态与持久化

### 9.1 ctx.sessionManager（只读会话状态）

`getEntries()` / `getBranch()` / `buildContextEntries()` / `getLeafId()` /
`getSessionFile()` / `getSessionId()` / `getLabel(entryId)`；
`SessionManager.list(cwd)` / `listAll()` 静态发现会话文件。

### 9.2 状态重建模式（分支安全）

状态存工具结果 `details`；`session_start` 沿 `getBranch()` 反查 `toolResult` 消息重建。
`pi.appendEntry(customType, data)` 存跨重启数据（不进 LLM context），
`pi.setSessionName` / `pi.setLabel` 做会话/条目标记。

### 9.3 ExtensionCommandContext 会话控制

仅命令 handler 可用（事件里调用会死锁）：`ctx.getSystemPromptOptions()`、
`ctx.waitForIdle()`、`ctx.newSession({parentSession, setup, withSession})`、
`ctx.fork(entryId, {position})`、`ctx.navigateTree(targetId, options)`、
`ctx.switchSession(path, {withSession})`、`ctx.reload()`。
**footgun**：`withSession` 回调运行在旧闭包但拿到新会话 ctx——旧 `pi` / 旧 `ctx` /
旧 `sessionManager` 在替换后失效会抛错，只能用回调参数里的新 ctx。

### 9.4 通用 ctx 成员（ExtensionContext）

| 成员 | 说明 |
| --- | --- |
| `ctx.ui` | 用户交互（见 §11） |
| `ctx.mode` | `"tui" \| "rpc" \| "json" \| "print"` |
| `ctx.hasUI` | tui/rpc 为 true；print/json 为 false（提示前先判断） |
| `ctx.cwd` | 当前工作目录 |
| `ctx.isProjectTrusted()` | 项目信任状态（含临时决策与 CLI 覆盖） |
| `ctx.sessionManager` | 会话只读状态（§9.1） |
| `ctx.modelRegistry` / `ctx.model` / `ctx.thinkingLevel` / `ctx.scopedModels` | 模型/Provider 访问 |
| `ctx.signal` | 当前 agent 中止信号（tool_call/tool_result 等活跃 turn 期间定义；空闲上下文通常 undefined） |
| `ctx.isIdle()` / `ctx.abort()` / `ctx.hasPendingMessages()` | 控制流 |
| `ctx.shutdown()` | 优雅退出（发出 session_shutdown） |
| `ctx.getContextUsage()` | 上下文用量 |
| `ctx.compact({customInstructions, onComplete, onError})` | 触发压缩 |
| `ctx.getSystemPrompt()` | 当前系统提示字符串（before_agent_start 链式可见） |

---

## 10. 模型与 Provider

- `pi.registerProvider(name, config)`：注册/覆盖 provider。对象形态支持 pi-ai 完整
  `Provider`（auth/getModels/refreshModels/filterModels/stream/streamSimple）。
  简写配置：`name`、`baseUrl`、`apiKey`（`$ENV_VAR` 插值或 `!command`）、`api`
  （anthropic-messages / openai-completions / openai-responses 等）、`headers`、
  `models`、`refreshModels`、`oauth`。
- 工厂期调用排队，启动时统一应用；之后调用立即生效（无需 `/reload`）。
- `pi.unregisterProvider(name)` 移除并恢复被覆盖的内建模型。
- `ctx.scopedModels`：当前会话可用模型（`--models` flag 与 `enabledModels` 设置，
  minimatch 匹配），未配置时为空 = 全部可用。
- 思维级别：`pi.getThinkingLevel()` / `pi.setThinkingLevel(level)`；非推理模型恒为 "off"；
  变更发 `thinking_level_select`。

> 转换意义：DSH 的 `llm-*` 行（llm / llm-retry / llm-deepseek / llm-pi-ai）是宿主部署自有，
> 不进转换；mcode2dsh 中 `registerProvider` 记为安全空操作。

---

## 11. 用户交互（ctx.ui）

### 11.1 对话框

| 方法 | 说明 |
| --- | --- |
| `ctx.ui.select(title, options)` | 单选；超时/取消返回 `undefined` |
| `ctx.ui.confirm(title, message?)` | 确认；超时返回 `false` |
| `ctx.ui.input(question, placeholder?)` | 单行输入；取消返回 `undefined` |
| `ctx.ui.editor(title, prefilled?)` | 多行编辑器 |
| `ctx.ui.notify(msg, level)` | 非阻塞通知（`info \| warning \| error`） |
| 超时/中止 | `{timeout: ms}` 带倒计时自动消除；`{signal}` 用 AbortSignal 区分超时与用户取消 |

### 11.2 状态、Widget 与外壳

- `setStatus(key, text?)`：footer 状态（持久，清空用 undefined）
- `setWorkingMessage` / `setWorkingVisible` / `setWorkingIndicator({frames, intervalMs})`：流式 loading
- `setWidget(key, lines?, {placement})`：编辑器上方（默认）/ 下方 widget；可传组件工厂
- `setFooter(fn?)` / `setTitle(text)`：整体替换 footer / 终端标题
- `setEditorText(text)` / `getEditorText()` / `pasteToEditor(text)`：编辑器文本
- `addAutocompleteProvider(fn)`：在**内置补全之上叠加**自定义补全（triggerCharacters；
  不匹配时委托 `current`）
- `setToolsExpanded(bool)` / `getToolsExpanded()`：工具输出展开
- `setEditorComponent(factory?)` / `getEditorComponent()`：自定义编辑器（vim 等；
  继承 `CustomEditor` 获得应用键位）
- `getAllThemes()` / `getTheme(name)` / `setTheme(name\|theme)` / `ctx.ui.theme`：主题
- `ctx.ui.custom(fn, {overlay?, overlayOptions?, onHandle?})`：**完整组件接管编辑器**
  （fn 收 `(tui, theme, keybindings, done)`，`done(value)` 关闭返回；`overlay: true` 浮动模态）

### 11.3 渲染钩子

- `pi.registerMessageRenderer(customType, renderer)`：自定义消息渲染（进 LLM context）
- `pi.registerEntryRenderer(customType, renderer)`：自定义条目渲染（仅 TUI）
- `pi.registerMarkdownTransformer(fn)`：Markdown 显示变换管道（不改会话内容）
- 工具 `renderCall` / `renderResult`：工具行自定义渲染（§6.1）；`keyHint(id, desc)`
  尊重用户键位配置；`highlightCode` / `getLanguageFromPath` 语法高亮

> 转换意义：`ctx.ui` 在 DSH 侧无等价 API。mcode2dsh 桥接给最小垫片
> （notify/setStatus/setWidget → 日志；confirm/input/select → 默认值/空；
> custom → 空操作），复杂交互需人工移植（见 §14.4）。

---

## 12. 错误处理与模式行为

### 12.1 错误语义

- 扩展 handler 抛错：记日志，agent 继续（fail-safe 偏向继续）。
- `tool_call` 返回 `{block: true, reason}`：阻断该工具（fail-safe 偏向阻断）。
- 工具 `execute` 抛错：结果 `isError: true` 报告给 LLM，执行继续。

### 12.2 模式行为

| 模式 | `ctx.mode` | `ctx.hasUI` | 说明 |
| --- | --- | --- | --- |
| 交互（默认） | `"tui"` | true | 完整终端 UI |
| RPC（`--mode rpc`） | `"rpc"` | true | 对话框/通知走 JSON 协议；`custom()` 返回 undefined |
| JSON（`--mode json`） | `"json"` | false | 事件流到 stdout；UI 方法 no-op |
| Print（`-p`） | `"print"` | false | 扩展运行但不能交互 |

TUI 专属功能（`custom()`、组件工厂、终端输入）先判 `ctx.mode === "tui"`；
对话框与通知方法用 `ctx.hasUI` 守卫。

---

## 13. agent-plugins.org 1.0.0 插件包格式（MCode /plugins）

> **⚠️ 实证更正（2026-08-15）**：**这是 mcode CLI 用户侧唯一真实生效的扩展机制**。
> agent-plugins 包经 `plugin.json` + `mcpServers` 走 MCP stdio 通道加载，
> 与 pi extension 完全无关——hindsight-client 的 MCP 工具（recall）可用的直接证据。
> **dsh2mcode 转换输出应以本格式为准**；pi extension 包格式输出在 mcode CLI 下不生效。
>
> mcode 的"插件市场"官方插件（恒生、企查查等）是服务端付费产品，无法本地转换；
> 本格式是可**本地装载**的插件包（crossplug 转换输出的目标格式）。

### 13.1 目录布局

```
~/.minimax/plugins/<name>/
├── plugin.json        # agent-plugins.org 1.0.0 manifest（必需）
├── skills/            # 技能目录（每技能一个子目录 + SKILL.md）
├── mcp.json           # 可选：MCP 服务器声明（mcpServers）
├── mcp-server.js      # 可选：stdio JSON-RPC MCP 服务器（mcp.json 引用）
└── README.md / CONVERSION-REPORT.md  # 文档
```

安装到 `~/.minimax/plugins/<name>/` 后，MCode `/plugins` → **Local** 标签页可见、
可安装/启用（crossplug 安装器也走此路径 + 注册技能到 `~/.minimax/skills/`）。

### 13.2 plugin.json（manifest）

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "...",
  "author": { "name": "..." },
  "keywords": ["..."],
  "extensions": { "crossplug": { "source": "...", "sourceKind": "dsh-agent-preset", "generatedAt": "..." } }
}
```

插件名规则（crossplug `makePluginName`）：`/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/`
（小写开头、无 `--` / `..`、48 字符内）；skill 目录名：`/^(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$/`。

### 13.3 兼容 manifest 形态

| 形态 | 路径 | 说明 |
| --- | --- | --- |
| agent-plugins 1.0.0 | `plugin.json` | 标准（crossplug 默认输出） |
| MiniMax 原生 | `.minimax-plugin/plugin.json` | mcode2dsh 可读 |
| Claude Code 兼容 | `.claude-plugin/plugin.json` | mcode2dsh 可读 |

### 13.4 mcp.json 与 MCP 服务器

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": { "server-name": { "type": "stdio", "command": "node", "args": ["./mcp-server.js"], "env": { "KEY": "value" } } }
}
```

MCP 服务器为 newline-delimited JSON-RPC 2.0（initialize / tools/list / tools/call / ping）。
crossplug 生成的 `mcp-server.js` 用 vendor 加载原插件 + 模拟 ctx 收集工具注册，再逐工具派发。

---

## 14. 校验规则速查

| 规则 | 依据 |
| --- | --- |
| 扩展必须默认导出工厂函数（同步/异步） | extensions.md "Writing an Extension" |
| `registerTool` 必须含 `name: string`；同名覆盖内置工具（交互模式警告） | §6.1 / §6.4 |
| 枚举参数用 `StringEnum`（`Type.Union`/`Type.Literal` 字符串枚举在 Google API 不工作） | §6.2 |
| 工具输出必须截断：50KB / 2000 行上限 | §6.5 |
| `execute` 抛错 = 失败（`isError: true`）；返回 `terminate: true` 可提前结束批次 | §6.3 |
| `tool_call` 返回 `{block: true, reason}` 阻断；`terminate` 仅对阻断调用有效 | §5.2 |
| 命令同名重复注册 → `:1`、`:2` 数字后缀；命令 handler 收 `ExtensionCommandContext` | §7.1 |
| 技能名 kebab-case；SKILL.md frontmatter 需 `name` + `description` | §8.2 |
| 插件名 `/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/`；skill 目录 `/^(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$/` | §13.2 |
| 扩展工厂不得直接启动后台资源；延迟到 `session_start`，`session_shutdown` 清理 | §1.3 |
| 项目本地 `.pi/extensions` 仅在项目被信任后加载（`project_trust` 可干预） | §1.3 / §5.2 |
| `withSession` 回调只能用新会话 ctx（旧 pi/ctx/sessionManager 已失效） | §9.3 |
| 状态存 `details` + `session_start` 重建；`appendEntry` 不进 LLM context | §6.7 / §9.2 |

---

## 15. 与 crossplug 转换器的映射

### 15.1 mcode2dsh 输入格式

1. **pi extension 文件**（.js/.ts）或 pi 插件包目录 → 桥接 preset：
   `preset.yml` + `agent.cordis.yml`（persona 行 + `./plugins/bridge.js` 行）+ `plugins/bridge.js` +
   `vendor/`（原 extension；TS 保守剥离类型 + typebox 导入重写为本地垫片）。
2. **mcode 插件包目录**（`plugin.json` / `.minimax-plugin/plugin.json` / `.claude-plugin/plugin.json`）
   → 自包含 DSH preset：`preset.yml` + `agent.cordis.yml`（persona 行 + `dsh-skill-filesystem`
   挂载 `skills/`）+ `skills/` 复制；MCP 服务器不随 preset 迁移（报告列出）。

### 15.2 dsh2mcode 的 mcode 侧输出

1. **DSH agent preset 目录** → agent-plugins.org 1.0.0 插件包
   （`plugin.json` + `skills/`（persona、原技能、转换说明）+ `CONVERSION-REPORT.md`）。**✅ 生效**
2. **DSH 插件源码文件** → **agent-plugins MCP 包**（`plugin.json` + `mcp.json` + `mcp-server.js`）——
   工具经 vendor 加载 + 模拟 ctx 派发。**✅ 生效（MCP stdio）**。
   ~~另附 pi extension 包（`package.json` + `extension.js` + `typebox-shim.js` + `vendor/dsh-plugin.js`）~~
   —— **⚠️ 2026-08-15 实证：mcode CLI 不加载 pi extension，此输出在 mcode CLI 下不生效**；
   仅当目标运行时是 pi 本身时保留。
3. **DSH 搜索提供方插件**（`registerSearchProvider`）→ agent-plugins MCP 包
   （vendor + @deepseek-ai 依赖垫片 + `searxng_search` 工具）。**✅ 生效**

> **转换器修正项（2026-08-15）**：dsh2mcode 应**停止**产出 pi extension 包作为 mcode CLI 的
> 生效载体；事件桥接（`pi.on` 的 before_agent_start / turn_end 等）在 mcode CLI 下**没有消费者**，
> 相关能力只能降级为 MCP 工具（由 agent 主动调用）或 hooks.json 工具级脚本（PreToolUse/PostToolUse）。

### 15.3 事件桥接矩阵（crossplug 实现）

> **⚠️ 适用范围（2026-08-15 实证更正）**：本矩阵是 **pi ↔ DSH** 之间的桥接（转换器的
> 双向映射依据）。**目标运行时是 pi 或 DSH，不是 mcode CLI**。mcode CLI 不加载 pi extension，
> 因此这些事件在 mcode CLI 下无消费者；mcode CLI 自身的事件机制见 §5.3（与 pi 词汇不同）。

> DSH 侧真实事件词汇（dsh-plugin-spec.md §9）：`system-prompt/assemble`、`session/event`（子事件 turn/*、tool/*、user/message、assistant/message 等）、`skills/change`。
> 旧名 `tools/pre-execute`、`tools/result`、`message/send` 在 DSH 中不存在，转换器保留为 deprecated 别名。

| DSH 事件 | pi 事件 | 桥接方向 | 现状 |
| --- | --- | --- | --- |
| `system-prompt/assemble` | `before_agent_start` | dsh2mcode：wrapper 调原 handler（assembly 组装）→ 返回 `{ systemPrompt }`；mcode2dsh：bridge.js 把 pi handler 返回的 systemPrompt push 进 assembly.sections | **1:1 双向** |
| `session/event`(turn/end) | `turn_end` | dsh2mcode：构造 turn/end 子事件调原 handler；mcode2dsh：session/event 分发 | **1:1 双向** |
| `session/event`(turn/start) | `turn_start` | mcode2dsh 只读转发 | 弱 |
| `session/event`(tool/call) | `tool_call` | mcode2dsh 只读转发（DSH 侧 append-only；pi 的 block 不生效） | 弱/只读 |
| `session/event`(tool/result) | `tool_result` | mcode2dsh 只读转发（pi 的结果改写不生效） | 弱/只读 |
| `session/event`(user/message) | `message_start` | mcode2dsh 只读转发 | 弱 |
| `session/event`(assistant/message) | `message_end` | mcode2dsh 只读转发 | 弱 |
| `skills/change` | `resources_discover` | 概念对应（技能路径贡献） | 报告标注 |
| `session/event`(agent-preset/selected) | `model_select` | 概念对应 | 报告标注 |
| `session/event`(compaction/start, compaction/end) | `session_before_compact` / `session_compact` | 概念对应 | 报告标注 |
| `session/event`(command/run, command/done) | —（pi 无命令生命周期事件） | 丢失 | 报告标注 |

> 事件字段的 mcode 侧精确形状（before_agent_start 返回方式、turn_end/tool_call/tool_result/message_* 字段、
> block/改写返回语义、resources_discover 路径格式）已由 mcode 侧查询 pi 官方文档与类型定义回填，
> 见 `event-mapping-questions.md`（2026-08-15）。矩阵与 dsh-plugin-spec.md §9.3 一致（2026-08-15 复核）。

### 15.4 桥接器能力边界（mcode2dsh bridge.js）

> ⚠️ **适用范围**：以下为 **pi → DSH** 桥接器（目标运行时是 DSH）的能力边界；
> 与 mcode CLI 运行无关。

| pi 能力 | DSH 映射 | 说明 |
| --- | --- | --- |
| `registerTool` | `ctx.tools.register` | 参数 schema 鸭子转换（typebox 大写 type 字段 → JSON Schema）；输出经 `output.render` |
| `registerCommand` | `ctx.commands.register` | handler 包装为 CommandResult（success/error） |
| `registerShortcut` / `registerFlag` / `registerProvider` / `appendEntry` | — | 安全空操作（warnOnce 记录） |
| `pi.on(event)` | — | 收集 **7 个事件**分发：`before_agent_start` → `system-prompt/assemble`（1:1）；`turn_end`/`turn_start`/`tool_call`/`tool_result`/`message_start`/`message_end` → `session/event` 子事件（弱/只读）；其余跳过（逻辑保留在 vendor） |
| `ctx.ui` | — | 最小垫片（notify/setStatus/setWidget → 日志；confirm/input/select → 默认值/空；custom → 空操作） |
| `execute` 内引用的 pi 运行时 API | — | 垫片最小实现，复杂交互需人工移植 |
| typebox schema | — | 本地垫片 `vendor/typebox-shim.js`（运行时对象形态与 typebox 一致） |

### 15.5 已知局限

- pi 的事件/API 面远大于 DSH（§5、§4），桥接只覆盖 1:1 能力，其余记"能力丢失"。
- 动态工具加载、自定义渲染（TUI）、provider 注册、快捷键/flag 无法 1:1 迁移。
- mcode 插件包的 MCP 服务器需在 DSH 侧手工配置（DSH 无插件包→MCP 自动迁移）。
- 技能内容不转换（`~/.agents/skills` 共享）；persona 文本经 `skills/persona/SKILL.md` 往返。
- **mcode CLI 不加载 pi extension（2026-08-15 实证）**：任何依赖 pi 事件（before_agent_start /
  turn_end 等）或 `pi.*` API 的能力在 mcode CLI 下**不生效**；事件桥接只能用于 pi/DSH 运行时。
  mcode CLI 侧自动注入（会话级/turn 级）无用户入口，只有 hooks.json 工具级（PreToolUse/PostToolUse）
  脚本钩子与 agent-plugins MCP 工具两种生效路径。

---

## 16. 版本记录

| 日期 | 版本 | 说明 |
| --- | --- | --- |
| 2026-08-14 | 0.1.0 | 首次成文；覆盖扩展/事件/工具/命令/技能/UI/agent-plugins 包/校验/桥接映射 |
| 2026-08-15 | 0.2.0 | **核心前提实证更正**：mcode CLI 不加载 pi extension（cli.js 反汇编证据）；`~/.minimax/settings.json` extensions 数组为死配置；用户侧生效机制仅 agent-plugins MCP 包 + hooks.json（仅 PreToolUse/PostToolUse 触发）+ product 代码内 extension；§1.1/§1.2/§1.3/§2.1/§2.2/§3/§3.4/§5/§13/§15 修订；§5.3 新增 mcode CLI 实际事件机制；dsh2mcode 输出策略修正（停止 pi extension 包作 mcode 载体） |

