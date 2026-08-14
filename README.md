# crossplug — AI 编程工具插件互转桥

在主流 AI 编程工具之间**双向转换插件**：DSH（DeepSeek Harness）、mcode（MiniMax Code）、
以及未来的 Claude Code（cc）、Codex 等。目前实现 DSH ↔ mcode，架构上按"多工具互转"设计，
后续工具（如 cc ↔ dsh、cc ↔ mcode）以新增适配器的方式接入。

转换器本身可以安装到 **任一侧**：DSH 侧是一个 agent preset（`crossplug`），mcode 侧是一个本地插件（`crossplug`，含转换技能）。

> 注意：技能（skills）在多数工具间已通过 `~/.agents/skills` 共享，本工具**不处理技能**，只处理插件。
> mcode 的"插件市场"官方插件（恒生、企查查等）是服务端付费产品，无法本地转换；
> 本工具转换的是**可本地装载的插件**：
> - DSH 侧：agent preset（`preset.yml` + `agent.cordis.yml`）或插件源码（.js）
> - mcode 侧：**agent-plugins.org 1.0.0 标准插件包**（`plugin.json` + `skills/`，即 MCode `/plugins` Local 插件）、MiniMax 原生包（`.minimax-plugin/plugin.json`）、Claude Code 兼容包（`.claude-plugin/plugin.json`）、pi extension

---

## 快速开始

```bash
# 转换器本身安装到两侧
node bin/convert.mjs install dsh       # → ~/.dsh/.agent-presets/crossplug/（agent preset）
node bin/convert.mjs install dsh-host  # → ~/.dsh/profiles/<profile>/plugins/dsh-crossplug/（宿主组合插件，推荐）
                                       #   + 在 profile 的 cordis.patch.yml 挂载，重启 DSH 后所有会话可用
node bin/convert.mjs install mcode     # → ~/.minimax/plugins/crossplug/（MCode 插件）
                                       # + ~/.pi/agent/extensions/crossplug/（pi extension）
node bin/convert.mjs install dsh-host --src <host模式转换产物>  # 安装转换产物为宿主组合插件

# 转换（也支持 --install 一步到位）
node bin/convert.mjs dsh2mcode <DSH preset目录|插件源码文件> --install mcode
node bin/convert.mjs mcode2dsh <MCode插件包目录|pi extension文件> --install dsh
node bin/convert.mjs mcode2dsh <pi extension> --host --install dsh-host   # 宿主组合插件（所有会话可用）

# 查看两侧插件
node bin/convert.mjs list
```

### 在 DSH 里用（当前会话）
可加载动态插件（`convert_plugin` / `convert_list` 工具）；
或安装 `crossplug` preset 后重启会话，在启动器中选择该 preset。
**推荐**：`node bin/convert.mjs install dsh-host` 装为宿主组合插件（源码见
`adapters/dsh-host/`），重启 DSH 进程后 `convert_plugin` / `convert_list` 常驻，
所有会话可用，不依赖预设。

### 在 MiniMax Code 里用
1. 安装后打开 `/plugins` → **Local** 标签页 → 找到 **crossplug** → 按 Enter 安装/启用（Ctrl+R 刷新）。
2. 转换能力通过技能暴露，两种触发方式：
   - **斜杠命令**：`/convert-plugin dsh2mcode <源路径> [--out <目录>]`（安装时已注册为用户技能）
   - **自然语言**：「把 xxx 转成 mcode 插件」

> **技能即命令**：MiniMax Code 会把 `~/.minimax/skills/` 下的每个技能自动注册为斜杠命令
> （`/技能名`）。crossplug 转换出的插件装到 `~/.minimax/plugins/` 时，其技能会**自动注册**
> 到用户技能目录，所以转换结果立刻获得斜杠命令（如 `/convert-plugin`、`/search-notes`）。
> `~/.minimax/plugins/crossplug/` 的 `core/run.js` 也可直接手动执行（见下）。

```
node "<插件目录>/core/run.js" dsh2mcode <DSH preset目录|插件源码文件> [--out <目录>]
node "<插件目录>/core/run.js" mcode2dsh <MCode插件包目录|pi extension文件> [--out <目录>]
```

（pi extension 方式另提供 `/convert-dsh` / `/convert-mcode` / `/convert-list` 命令。
⚠️ **2026-08-15 实证**（mcode-plugin-spec.md §1.1）：mcode CLI **不加载 pi extension**，
`~/.minimax/settings.json` 的 `extensions` 数组是死配置——`install mcode` 不再写入（`--pi-settings` 显式开启，仅独立 pi CLI 场景）。
**mcode CLI 用户侧唯一生效的扩展机制是 agent-plugins 插件包**（`~/.minimax/plugins/<name>/` 的 MCP 服务器与 skills）。）

---

## 两种转换方向

### DSH → mcode（`dsh2mcode`）

| 输入 | 输出 |
| --- | --- |
| DSH agent preset 目录（`preset.yml` + `agent.cordis.yml` [+ `skills/`]） | **agent-plugins.org 1.0.0 插件包**：`plugin.json` + `skills/`（persona、原 preset 技能、转换说明）+ `CONVERSION-REPORT.md`，直接安装到 `~/.minimax/plugins/<name>/` |
| DSH 插件源码文件（动态 Cordis 插件 / preset 本地插件） | pi extension 包：`package.json` + `extension.js`（工具注册、typebox 参数 schema、execute 逻辑原样内联）+ `typebox-shim.js` + `vendor/` 原源码 |

**映射语义**：MCode 插件承载 **skills / MCP / apps**，DSH 的工具行无法自动变成插件工具。
已知 `@deepseek-ai/dsh-*` 行按 `core/mapping.js` 分类（builtin / tool / command / persona / warn / note），
逐行结论写入 `CONVERSION-REPORT.md`；persona 文本进入 `skills/persona/SKILL.md`。

### mcode → DSH（`mcode2dsh`）

| 输入 | 输出 |
| --- | --- |
| MCode 插件包目录（`plugin.json` / `.minimax-plugin/plugin.json` / `.claude-plugin/plugin.json`） | 自包含 DSH agent preset：`preset.yml` + `agent.cordis.yml`（persona 行 + `dsh-skill-filesystem` 挂载 `skills/`）+ `skills/` 复制 |
| pi extension 文件（`.js`/`.ts`）或 pi 插件包（含 `vendor/` 相对导入依赖） | 桥接 preset：`plugins/bridge.js` 用 pi-API 垫片直接调用原 extension 工厂（逻辑零移植，typebox 重写为本地垫片；`vendor/` 依赖与辅助文件自动复制并修正相对导入）。**加 `--host` 输出宿主组合插件**（`lib/index.js` + `vendor/`，所有会话可用、不依赖 preset 选择） |

> 插件包中的 **MCP 服务器**不随 preset 迁移（DSH 侧需另行配置），报告会列出。

**事件映射**：以两侧权威事件词汇为准（`doc/dsh-plugin-spec.md` §9 / `doc/mcode-plugin-spec.md` §5.2）：

- **1:1 桥接**：`system-prompt/assemble` ↔ `before_agent_start`（system prompt 增补）；`session/event`(turn/end) ↔ `turn_end`
- **弱/只读转发**（mcode2dsh）：`turn_start` / `tool_call` / `tool_result` / `message_start` / `message_end` → `session/event` 子事件（pi 的 block/结果改写能力不生效）
- **stub / 丢失**：其余事件生成桩或在报告标注（含 deprecated 旧名 `tools/pre-execute`、`tools/result`、`message/send`）
- 待 mcode 确认的语义细节：`doc/event-mapping-questions.md`

---

## 项目结构

```
crossplug/
├── core/                  # 转换核心（零 npm 依赖，纯 Node）
│   ├── run.js             # 引擎入口：dsh2mcode / mcode2dsh / list / install（--json 输出）
│   ├── dsh2mcode.js       # DSH → mcode（agent-plugins 包 / pi extension 两种输出）
│   ├── mcode2dsh.js       # mcode → DSH（插件包路径 + pi extension 桥接路径）
│   ├── yaml.js            # DSH preset YAML 子集解析/生成（含 !!js 标签、嵌套 config）
│   ├── schema.js          # JSON Schema ↔ typebox 转换 + 垫片
│   ├── extract.js         # JS 源码调用/对象字面量提取（词法级）
│   ├── mapping.js         # @deepseek-ai/dsh-* 行 ↔ mcode 能力映射表
│   └── install.js         # 安装器（DSH preset / mcode 插件 + pi extension）
├── adapters/
│   ├── dsh/               # DSH 侧适配器（preset + plugins/convert.js，工具注册）
│   └── mcode/             # mcode 侧适配器（plugin.json + skills/convert-plugin + extension.js）
├── bin/convert.mjs        # 用户友好 CLI
├── examples/              # 测试样例（dsh-preset / mcode-plugin / dsh-plugin.js）
├── test/bridge-test.mjs      # pi 桥接端到端测试（13 项断言）
├── test/event-bridge-test.mjs # 事件桥接测试（session/event 分发 + StringEnum 往返）
├── test/schema-test.mjs       # StringEnum 生成/往返单测
├── test/hindsight-roundtrip-test.mjs # hindsight 往返端到端测试（真实服务调用）
├── doc/
│   ├── dsh-plugin-spec.md          # DSH 插件体系详细规范（权威事件词汇见 §9）
│   ├── mcode-plugin-spec.md        # mcode 插件体系详细规范（mcode 侧输出）
│   └── event-mapping-questions.md  # 事件映射疑问清单（待 mcode 确认）
└── README.md
```

> 新增工具方向的路线：在 `core/` 增加 `<tool>2<tool>.js`（或复用 yaml/extract 解析器），
> 在 `adapters/` 增加对应侧适配器，接入 `run.js` 的命令分发即可。

## 测试与验证（已实测）

- `node test/bridge-test.mjs`：13/13 通过（pi extension 桥接注册/schema/执行/命令/垫片）
- `node test/event-bridge-test.mjs`：10/10 通过（session/event 子事件分发、StringEnum 往返、system-prompt 注入）
- `node test/schema-test.mjs`：7/7 通过（StringEnum 生成/往返、INLINE 提取）
- 真实转换 DSH 自带 cordis preset（17 行全部映射）
- **herdr + MCode CLI 全链路实测**：转换产物装入 `~/.minimax/plugins/dsh-preset/` 后，
  MCode `/plugins` 识别为 Local 插件并 Enabled，技能 `dsh-preset:demo-skill` 可被调用；
  crossplug 插件安装后，MCode 通过 `crossplug:convert-plugin` 技能自主完成了一次真实转换。

## 关键路径（本机）

| 侧 | 安装位置 |
| --- | --- |
| DSH preset | `~/.dsh/.agent-presets/crossplug/` |
| MCode 插件（Local） | `~/.minimax/plugins/crossplug/` |
| pi extension | `~/.pi/agent/extensions/crossplug/` |
| MiniMax Code settings | `~/.minimax/settings.json`（`extensions` 数组） |
