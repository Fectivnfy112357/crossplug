# DSH 插件体系详细规范（DSH Plugin Specification）

> **文档定位**：crossplug 转换器的 DSH 侧知识底座。本文档事无巨细地记录 DSH（DeepSeek Harness）插件体系的
> 目录布局、Agent preset 格式、Cordis 组合/装载语义、动态插件源码 API、技能系统、事件总线与校验规则，
> 供 `dsh2mcode` / `mcode2dsh` 转换逻辑对照，也供插件开发者直接查阅。
>
> **信息来源**（均为权威一手素材，2026-08-14 收集）：
> - 部署包 `@deepseek-ai/dsh@0.1.0-rc.6`（`config/agent-presets/` 自带 preset）
> - `@deepseek-ai/dsh-agent-presets`、`@deepseek-ai/dsh-skill`、`@deepseek-ai/dsh-skill-filesystem`、
>   `@deepseek-ai/dsh-persona`、`@deepseek-ai/dsh-commands`、`@deepseek-ai/cordis-plugin-include` 的类型定义与实现
> - `~/.dsh/profiles/<web|cc-tui|headless>/` 本机实况（cordis.yml / cordis.patch.yml / package.json bundles）
> - `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 的 `cordis.patch.yml`（宿主组合）
> - 本机宿主插件 `plugins/dsh-crossplug/lib/index.js`（动态插件权威样本）
> - crossplug 项目 `core/`（yaml.js / mapping.js / extract.js / schema.js / install.js / dsh2mcode.js / mcode2dsh.js）

---

## 1. 总体架构

### 1.1 Cordis 组合式运行时

DSH 的能力体系建立在 **Cordis** 组合模型上：**一切能力都是一个"插件行"（plugin row）**，
行声明在 `cordis.yml`（组合文件）中，由 Loader 按"服务可用性"驱动激活（行顺序不承载加载语义）。

一个组合文件就是一个**顶层行列表**（YAML 数组），例如：

```yaml
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    text: |-
      You are a coding agent...
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
  disabled: !!js process.platform === 'win32'
```

### 1.2 双层平面（two planes）

| 平面 | 归属 | 内容 | 生命周期 |
| --- | --- | --- | --- |
| **宿主组合（HOST）** | 部署/进程 | 注册表与服务：`tools`、`systemPrompt`、`agents`、`agent-loop`、`sessions`、持久化、沙箱与审批栈、模型路由、子代理注册表 | 进程级，一个实例 |
| **Agent preset（AGENT）** | 单个会话 | 一个会话贡献的工具、persona、prompt 段落、技能 | 每次会话创建时挂载，随 agent 卸载 |

关键判据（来自 `cordis` preset 的权威注释）：
- 一个"发布服务"的行属于宿主组合，或属于 `isolate` realm（若该服务确实归该 preset 独有）；
- 一个"模型可见"的行（工具/提示）属于 preset。

### 1.3 profile：bundle + patch 组装

每个 profile（`web` / `cc-tui` / `headless`）是一个独立的 Cordis 应用实例：

```text
~/.dsh/profiles/<mode>/
├── cordis.yml            # 顶层组合：固定为 []（空列表），"由 patch 组成树"
├── cordis.patch.yml      # 用户 patch 层（唯一应手编的文件）
├── package.json          # dsh.profile.bundles：先装的 bundle 列表
├── plugins/              # 本地插件目录（./plugins/<name>/lib/index.js）
└── node_modules/         # 依赖（pnpm workspace）
```

**组装顺序**（后层覆盖前层，按行 id 定位）：
1. `cordis.yml` 空根
2. `package.json` 的 `dsh.profile.bundles` 逐个 bundle 的 `cordis.patch.yml`（如 `@deepseek-ai/dsh-base` → `@deepseek-ai/dsh-web-app` → `@dsh-external/dsh-vision-toolkit`）
3. profile 自己的 `cordis.patch.yml`
4. 命令行 `--patch` 覆盖层

web profile 的 package.json 实况：

```json
{
  "name": "dsh-profile-web",
  "private": true,
  "dsh": { "profile": { "bundles": [
    "@deepseek-ai/dsh-base",
    "@deepseek-ai/dsh-web-app",
    "@dsh-external/dsh-vision-toolkit"
  ] } },
  "dependencies": { "@dsh-external/dsh-vision-toolkit": "^0.1.4" }
}
```

### 1.4 插件行（entry）模型

行的 `name` 有三种形态：

| 形态 | 示例 | 说明 |
| --- | --- | --- |
| npm 包名 | `'@deepseek-ai/dsh-tool-fs'` | 从 profile 的 node_modules 解析 |
| 本地相对路径 | `'./plugins/dsh-crossplug/lib/index.js'` | 相对 profile 根目录 |
| 内置组 | `'cordis:group'` | 组行（见 4.3），其 `config` 是嵌套行列表 |

同 id 的包还可以带子入口：`'@deepseek-ai/dsh-tool-subagent-control/list-agents'`
（同一插件包的多个加载入口，用 `/` 分隔）。

---

## 2. 目录与路径

### 2.1 DSH_HOME（`$DSH_HOME`，缺省 `~/.dsh`）

| 路径 | 内容 |
| --- | --- |
| `settings.yaml` | 用户设置文档（热重载）：`agent-presets.default`、`permission.defaultPreset`、`llm-*`、`ui-*` 等命名空间 |
| `.credentials.yaml` | 托管凭据（模型密钥等，绝不写入进程环境） |
| `.agent-presets/` | **用户 preset 根**（`USER_PRESET_DIR`），每 preset 一个子目录 |
| `profiles/<mode>/` | profile 应用（见 1.3） |
| `skills/` | 用户级技能根（`<dshHome>/skills`） |
| `sessions/` | 会话持久化（JSONL） |
| `storages/` | 存储域数据 |
| `attachments/`、`cache/` | 附件与缓存 |
| `dsh-web.log` 等 | 运行日志 |

### 2.2 部署自带 preset（shipped / system trust）

`<npm全局根>/@deepseek-ai/dsh/config/agent-presets/<id>/`，含 `standard`、`code`、`minimal`、`cordis` 四个，
每个为 `preset.yml` + `agent.cordis.yml`（`cordis` 还带 `skills/`）。
**升级会被覆盖，绝不直接编辑**；要改就复制到用户根再改。

### 2.3 共享技能根（`~/.agents`，即 `$DSH_AGENTS_HOME`）

技能跨工具共享目录（DSH / mcode / Claude Code 等共用 `~/.agents/skills`），
这是 crossplug "技能不转换、走共享目录" 结论的基础。

### 2.4 宿主插件安装形态（crossplug 安装器写入）

`~/.dsh/profiles/<mode>/plugins/dsh-crossplug/`（`lib/index.js` + `core/` + `package.json`），
并在 profile 的 `cordis.patch.yml` 追加 insert 行。`core/` 内声明 `"type": "commonjs"`
隔离 ESM 插件主体。

---

## 3. Agent Preset 规范

### 3.1 preset 目录与 id

- **一个 preset 就是一个目录**；目录名即 preset id。
- id 规则（`PRESET_ID`）：`/^[a-z0-9][a-z0-9-]*$/` —— 这是**路径包含边界**而非风格规则，
  `..`、分隔符、绝对路径形态都会被拒。
- 目录必须含 `agent.cordis.yml`（`COMPOSITION_FILE`）才算 preset。

### 3.2 preset.yml（显示元数据，可选）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 展示名；缺省回退到 id |
| `description` | string | 一句话说明用途 |
| `order` | number | 组内排序；缺省排在所有声明 order 的 preset 之后，再按 id 字典序 |

读取失败（缺失/坏 YAML/形状错）一律降级为空元数据——**展示不是能力**，坏名字不能阻止 agent 启动。
`id` 与 `trust` 不可在此写入（id 来自目录名，trust 来自发现根）。

部署实况：

```yaml
# standard/preset.yml
name: 标准模式
description: 功能完整的编码 Agent，支持文件编辑、Shell、文件与网页检索、Skills、计划、目标、子代理和工作流。
order: 1
```

### 3.3 agent.cordis.yml（组合文件，必需）

- 顶层必须是**行列表**（`- id: ...` 条目）；解析用 Loader 自己的 YAML 方言
  （`entryListSchema`，支持 `!!js` 表达式，见 4.4）。
- 健康检查（`compositionProblem`）：文件可读、YAML 可解析、形状合法（每行是含 `name` 的 map，
  组行的 `config` 递归为行列表）。

### 3.4 发现、信任与健康

- 发现根（`roots`）：每个根带 `trust`（`system` = 部署自带 / `user` = 本地创作），
  按配置顺序扫描，**前根胜出**（重复 id）；最后追加用户根 `<dshHome>/.agent-presets`（除非 `includeUserRoot: false`）。
- 发现**每次调用都重读**磁盘：运行中新建的 preset 立即可见。
- 健康：目录占用 id 但组合缺失/坏 → 报告为 `broken` 行（不跳过），所有挂载路径先拒绝它；
  目录名不合 `PRESET_ID` → 直接跳过。

### 3.5 挂载与 scope

- 一个 preset 的组合**每个进程只挂载一次**（standing mount，单飞确保），挂在其独立 scope key 下；
  每个命名它的 agent 通过 scope 父链**加入**（`bindScopeParent`），子 agent 通过 `composeFrom`
  加入与父 agent **同一个实例**（同一代组合，不重读文件）。
- 组合文件 mtime 变化 → 下一次新会话用新一代；已加入的会话保持其世代。
- 挂载入口：agent 工厂的 `setup(agentCtx)` 钩子调用 `mountPreset`，失败整体回滚 agent 创建。

### 3.6 创作（authoring）

- 仅支持**整目录复制**（`copyComposition`）：复制源 preset 目录（组合/元数据/技能/资源全带走），
  symlink 解引用；复制后重写元数据（保留 description，name 缺省回退 id，order 移除）。
- 写入目标：第一个 `user` 根；已占用报 `PresetExistsError`；从不覆盖。
- 删除：拒绝 `system` preset；**不拒绝**正在被会话挂载的 preset（组合只读一次）。

### 3.7 错误与拒绝

| 错误 | 条件 |
| --- | --- |
| `UnknownPresetError` | 无根提供该 id（附带可用 id 列表） |
| `PresetMountError` | preset 存在但组合不可安装 |
| `InvalidPresetIdError` | id 不匹配 `PRESET_ID` |
| mount 拒绝 | 行未达到可用状态（等不到声明服务）；或某行把服务发布进 **root realm**（进程级，二次会话冲突） |

---

## 4. agent.cordis.yml 行结构

### 4.1 行字段全表

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✓ | 行唯一 id（loader entry id）；重复 id 启动即失败（"duplicate loader entry id"）。可用 `包名/子入口` 形式 |
| `name` | string | ✓ | npm 包名 / `./plugins/.../lib/index.js` / `cordis:group` |
| `config` | any | | 插件配置（schemastery schema 校验）；组行为嵌套行列表 |
| `disabled` | boolean | | `true` 或 `!!js` 表达式（如平台判断） |
| `group` | boolean | | `true` = 组行；`config` 必须是行列表 |
| `isolate` | object | | 仅组行：声明 entry-local realm 的键对象（见 4.3） |
| `inject` | string[] | | 声明式硬依赖：等这些服务就绪才激活（插件源码的声明式写法） |
| `intercept` | any | | patch 专用（PatchOptions 字段） |

### 4.2 config 语义

- **patch 覆盖 = 整行替换 `config`**，不合并（所以 bundle 中每行必须完整重述自己拥有的键）。
- `!!js` 表达式在行激活时求值，config 里可引用 `ctx`、`process`、`dshHomePath` 等运行时对象。

### 4.3 组行与 realm（隔离语义）

```yaml
- id: planning
  name: cordis:group
  group: true
  isolate:
    planMode: true        # 键名 = 本组要私有化的服务
  config:
    - id: plan-mode
      name: '@deepseek-ai/dsh-plan-mode'
      config:
        section: |-
          ...
```

- **realm**：Cordis 服务存储的作用域。无 `isolate` 的 provider 存到 root realm（进程全局）；
  组行带 `isolate: {<服务名>: true}` 时，组内行发布的服务存到 entry-local（组私有）realm。
- 作用：① 防止两个 preset 各自挂载时同名服务冲突；② 组内服务对外不可见
  （host 读不到——需经 `serviceForAgent` 按 agent 反查）。
- **注意**：共享标签不池化实例；同一 realm symbol 下二次 `provide()` 抛错。
- preset 行中发布服务的行**必须**在带 `isolate` 的组内，否则 mount 被拒（root realm 泄漏）。
  模型可见的行（工具/提示/技能注册）无需 realm——它们注册进 preset 自己 scope 的注册表层。

### 4.4 !!js 表达式方言（entryListSchema）

- `cordis-plugin-include` 导出 `entryListSchema`：js-yaml schema 扩展，
  `!!js` 标量作为表达式节点，**在 entry 激活时求值**；`dsh --dump-config` 用同一方言解析打印。
- 常见用法：

```yaml
disabled: !!js process.platform === 'win32'
config:
  mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
  root: !!js dshHomePath('sessions')
  trustedHosts: !!js ctx.webRuntime.trustedHosts
  customSkillDirs:
    - !!js "process.getBuiltinModule('node:url').fileURLToPath(new URL('skills/', baseUrl))"
```

- 求值环境暴露 `process`、`ctx`（注入的服务）、`baseUrl`（当前文件目录 URL）、
  `dshHomePath` 等助手。
- crossplug 的 `core/yaml.js` 是这一方言的**子集解析器**（零依赖）：支持顶层 `- id:` 行、
  嵌套 `name:/group:/isolate:/disabled:/config:`、`|-` 字面块、config 嵌套行列表；
  `!!js` 值**原样保留为字符串**（不解析求值），无法处理的 YAML 结构抛错并给行号。

---

## 5. profile 与 patch 体系

### 5.1 patch 语法（cordis.patch.yml）

`cordis.patch.yml` 是**顶层 patch 列表**（不是行列表），元素类型：

| 形态 | 语义 |
| --- | --- |
| `- id: <行id>` + `config: {...}` / `disabled: true` | 按 id 覆盖目标行的整行 config（或禁用） |
| `- insert:` + 行列表 | 插入新行（列表顺序即索引顺序） |
| 其他 PatchOptions 字段 | `name`、`group`、`inject`、`intercept`、`isolate` 等，见 `PatchOptions` |

patch 语义要点（来自 `cordis-plugin-include`）：
- 输入永不被修改，结果总是脱离开（热重载可回退）；
- 插入的行按添加顺序编号，同列表后续 patch 可定位前面刚插入的行；
- 匹配不到任何行的 patch 记警告并跳过；
- 每个 bundle 的 patch 作为一个 `insert` 应用，后层按 id 覆盖前层。

本机 `profiles/web/cordis.patch.yml` 实例（用户层）包含：SearXNG 搜索 provider 插入、
`web` 行 config 覆盖（searchProvider）、`web-search-deepseek` 禁用、`sandbox-policy` 覆盖
（mode: danger-full-access）、`dsh-crossplug` / `agent-hub` / `hindsight-client` 插入、
`vision-toolkit` 覆盖，末尾 `# reload marker: <timestamp>`。

---

## 6. 宿主组合行清单（dsh-base + dsh-web-app）

以下为 `@deepseek-ai/dsh-base/cordis.patch.yml` 的行（进程级注册表/服务），按职责分组：

| 职责 | 行 id → 包名 |
| --- | --- |
| 基础 | `timer` → cordis-plugin-timer；`hmr` → cordis-plugin-hmr（config.root: ['.']） |
| LLM 路由 | `llm` → dsh-llm；`llm-retry` → dsh-llm-retry；`llm-deepseek` → dsh-llm-deepseek；`llm-pi-ai` → dsh-llm-pi-ai（休眠，settings 给 provider 才激活）；`agent-default-model` → dsh-agent-default-model |
| 会话 | `session` → dsh-session；`session-persistence-jsonl` → dsh-session-persistence-jsonl（root: !!js dshHomePath('sessions')）；`session-query-sqlite` → dsh-session-query-sqlite（openAt: never 默认）；`session-projection` → dsh-session-projection；`session-telemetry-otel` → dsh-session-telemetry-otel（默认 DISABLED）；`session-checkpoint-policy` → dsh-session-checkpoint-policy；`session-title` / `session-title-llm` |
| 凭据/设置 | `settings` → dsh-settings-file；`credentials` → dsh-credentials-local；`user-questions` → dsh-user-questions |
| 存储 | `storage`、`storage-json`（web bundle）、`storage-domain`（web bundle） |
| Agent | `agent` → dsh-agent；`agent-instructions` → dsh-agent-instructions（maxBytes: 65536）；`agent-loop` → dsh-agent-loop（agents: []）；`subagent` / `subagent-spawn-in-process` / `subagent-fork-in-process` |
| 沙箱/审批 | `sandbox` → dsh-sandbox-local；`sandbox-policy` → dsh-sandbox-policy（mode: !!js env ?? 'workspace-write'）；`bash-sandbox` / `pwsh-sandbox`（平台禁用）；`approval` → dsh-user-approval；`permission` → dsh-permission-presets（read-only / workspace-write / danger-full-access）；`fs-sandbox` → dsh-fs-sandbox；`fs-observation-policy` |
| 工具注册表 | `tools` → dsh-tools（presentation mode）；`tool-bash` / `tool-pwsh`（平台互斥）；`tool-jobs` → dsh-tool-jobs；`tool-fs` / `tool-fs-search`；`tool-skill` → dsh-tool-skill；`tool-web`（fetch: false, searchTimeoutMs: 60000）；`tool-str-replace-editor`；`tool-todo`；`tool-goal`；`tool-ralph`（subagentProvider: spawn, maxRounds: 64）；`tool-subagent` / `tool-subagent-fork` / `tool-subagent-control` / `tool-subagent-list-agents` / `tool-subagent-report`；`tool-workflow` → dsh-tool-workflow；`workflow-worker-thread`；`tool-call-timeout-policy` → timeout-policy；`repeat-tool-reminder` |
| 压缩/溢出 | `compaction-basic`；`token-meter`；`command-compact`；`tool-result-pruner`（thresholdChars: 8192, headChars: 4096, tailChars: 1024）；`spill-local` / `spill-policy`（maxInlineBytes: 50000） |
| 命令 | `commands` → dsh-commands；`command-feedback`；`command-goal` → dsh-command-goal |
| 目标 | `goal` → dsh-goal；`goal-round-driver` → dsh-goal-round-driver |
| 计划模式 | `plan-mode` → dsh-plan-mode（config.section 长文） |
| 技能 | `skill` → dsh-skill；`skill-filesystem` → dsh-skill-filesystem；`skill-badge`（disabled: true） |
| 网络 | `web` → dsh-web（searchProvider: deepseek-official）；`web-search-deepseek`（apiKeyEnv: DEEPSEEK_API_KEY） |
| 系统提示 | `system-prompt` → dsh-system-prompt（config.persona: ''，部署默认） |
| 其他 | `subprocess` → dsh-subprocess-local；`shell-env` → dsh-shell-env；`typert` / `typert-loader` / `typert-gateway` → dsh-typert-registry / dsh-typert-loader / dsh-api-gateway；`attachment-local` → dsh-attachment-local；`jobs` → dsh-jobs-local |

`@deepseek-ai/dsh-web-app/cordis.patch.yml` 追加 web 专属行：`code-runtime`、`storage`/`storage-json`/`storage-domain`、`message-feedback`、`session-log-download`、`workspace`、`session-projection-cache`、`session-stats`、`directory-picker`、`plugin-inventory`、`api-gateway`（dsh-host-apiproxy）、`cordis-host-runner`、`web-startup`（dsh-web-app/startup）、`webserver`（dsh-host-webserver，inject: [webStartup]）、`web-runtime`（dsh-web-app，inject: [webStartup]）、`client-hmr`、`modules`（dsh-client-modules，浏览器 roster）、`connection`（dsh-client-connection）、`api-remotes`、`client-runtime`、`cordis-client-runner`、`ui-theme`、`locale`、`ui-layout`、`ui-sidebar`、`ui-settings*`、`ui-conversation` 等，并覆盖 `system-prompt`（persona 默认文本）、`hmr`（disabled）、`session-query-sqlite`（:memory:）、`tools`（DSH_TOOLS_MODE）。

> 转换意义：宿主行是**部署自有**的，mcode 转换时按 `core/mapping.js` 分类（builtin/tool/command/persona/note/warn），
> 不进入转换产物；preset 行才描述"这个 agent 的个性化能力"。

---

## 7. 部署自带 preset 行级清单

### 7.1 standard（标准模式，order 1）——完整编码 agent

行：`persona`（dsh-persona，config.text 模板含 `{{model}}` / `{{cwd}}`）、`agent-instructions`（maxBytes 65536）、
`tool-bash`（win32 禁用）、`tool-pwsh`（非 win32 禁用）、`tool-fs`、`tool-fs-search`（sampleOverCapGlobResults: false）、
`tool-jobs`、`skill-filesystem`、`tool-skill`、`tool-goal`、
`planning`（组，isolate: {planMode: true}，内含 `plan-mode` 带完整 section 长文）、
`compaction`（组，isolate: {compaction: true, toolResultPruner: true}，内含 `compaction-basic` / `command-compact` / `tool-result-pruner`）、
`delegation`（组，isolate: {workflowEngine: true}，内含 `tool-subagent-control` / `tool-subagent-list-agents` /
`tool-subagent`（provider: spawn, toolName: subagent, backgroundMode: continuable）/ `tool-subagent-fork`（provider: fork, toolName: subagent_fork）/
`tool-subagent-codex`（disabled: true）/ `tool-subagent-claude-code`（disabled: true）/ `workflow-worker-thread` / `tool-workflow` / `tool-ralph`（maxRounds: 64））、
`tool-ask-user`、`tool-todo`（allowParallelInProgress: true）、`tool-web`（fetch: false, searchTimeoutMs: 60000）。

### 7.2 code（PTC 模式，order 2）

同 standard 全部能力 + Code Mode SDK 呈现工具（TypeScript 程序组合多步操作）。

### 7.3 minimal（极简模式，order 3）

仅持久 bash + str_replace_editor 双工具。

### 7.4 cordis（创造模式，order 4）——用于创作 preset 自身

standard 全部 + `tool-cordis`（dsh-tool-cordis：读实时运行时、临时挂载/卸载插件）、
`skill-filesystem` 带 `customSkillDirs`（指向 preset 自己的 `skills/`，用 `baseUrl` 定位）、
自带技能 `cordis-plugin-development` / `editing-cordis-compositions`。
TRUST 警告：`cordis_mount` 会执行模型写的 JS，视同 shell 权限。

---

## 8. 动态插件（插件源码）格式

> 这是 `dsh2mcode` 的第二类输入（.js 插件源码），也是宿主组合插件（`./plugins/<name>/lib/index.js`）的格式。

### 8.1 模块形态

ESM，默认导出一个插件对象：

```js
export default {
  inject: ['tools', 'subprocess'],   // 可选：声明式硬依赖
  apply(ctx) {
    // 注册工具 / 命令 / 事件 / 技能 / 服务
  },
};
```

- `inject`：服务名数组。Cordis 在列出的服务就绪后才激活本 entry（替代 `ctx.get` 猜测时机）。
- `apply(ctx)`：激活回调；`ctx` 是当前 scope 的 Cordis Context。

### 8.2 工具注册：`ctx.tools.register(def)`

```js
tools.register({
  name: 'convert_plugin',
  description: '...',
  parameters: {
    type: 'object',
    properties: {
      direction: { type: 'string', enum: ['dsh2mcode', 'mcode2dsh'], description: '...' },
      source:   { type: 'string', description: '...' },
    },
    required: ['direction', 'source'],
  },
  output: { schema: {}, render: (args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
  async execute(args, exec) {
    // args：校验后的参数；exec：{ agent, session, signal, ... }
    return { ... };
  },
});
```

字段要点：
- `parameters`：标准 **JSON Schema**（object 形态）。
- `output`：`schema` + `render`（把返回值渲染成模型可见内容，如 text 块）。
- `execute(args, exec)`：执行体，可 async；抛错即工具失败。
- 注册表按 scope 分层（host 全局层 + 各 preset 层），重复注册抛错（宿主插件用 try/catch 包裹）。
- 工具描述与参数是**模型可见**的；跨工具转换时（dsh2mcode 的 pi extension 输出），
  typebox 参数 schema 由 `core/schema.js` 的 `jsonSchemaToTypeboxCode` 转换。

**参数 schema 的 DSH 形态（非标准写法）**：DSH 插件的 `parameters` 属性允许属性级 `required` 标志：

```js
parameters: {
  type: 'object',
  properties: {
    query: { type: 'string', required: true },   // DSH 形态：属性自带 required
  },
}
```

`core/schema.js` 的 `normalizeDshSchema` 将其规范化为标准 JSON Schema：

```json
{ "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] }
```

（若已有 `type` 字段则视为已是标准 JSON Schema 原样通过。）

### 8.3 命令注册：`ctx.commands.register(def)`

```js
ctx.commands.register({
  name: 'convert-dsh',          // 小写、不含前导斜杠
  description: '把 DSH 插件转换为 mcode 插件包。用法: /convert-dsh <源> [输出目录]',
  input: { /* 可选输入提示 */ },
  recordInput: true,            // 是否在会话日志记录 rawInput
  async handler(invocation) {   // invocation: { commandId, agent, rawInput, signal }
    return { /* CommandResult */ };
  },
});
```

- 斜杠命令直接执行 handler，**不发给模型**；生命周期事件 `command/run` → `command/done` 记入会话日志。
- 全局注册 vs agent 作用域 shadow（经命令注入的 agent 子 ctx 注册可遮蔽全局）。

### 8.4 事件监听：`ctx.on('event-name', handler)`

见第 9 节事件表。示例（来自 dsh2mcode 的 EVENT_MAP 注释）：

```js
ctx.on('system-prompt/assemble', (payload) => { /* 注入提示段落 */ });
ctx.on('session/event', (payload) => { /* 会话事件流 */ });
ctx.on('tools/pre-execute', (payload) => { /* 审批/拦截 */ });
```

### 8.5 技能注册：`ctx.skills.register(...)`

```js
ctx.skills.register({
  name: 'my-skill',             // kebab-case
  description: '...',
  whenToUse: '...',             // 可选
  content: '...markdown 正文...',
  // invocation?: { modelInvocable, userInvocable }
});
```

### 8.6 服务获取

`ctx.get('serviceName')`（如 `ctx.get('agentPresets')`）、声明式 `inject`、`ctx.subprocess`
（spawn 子进程、resolveExecutable、stdout/stderr 收集、graceMs、signal）。

### 8.7 权威样本：`plugins/dsh-crossplug/lib/index.js`

结构解剖（crossplug 宿主插件，本机已安装）：
- `inject: ['tools', 'subprocess']`
- `apply(ctx)`：定位 `core/run.js`（自带 core/ 优先，回退 `agentPresets` 名册里的 crossplug preset）；
  用 `ctx.subprocess` spawn node 执行转换引擎（与沙箱/权限无关）；
  会话 cwd 取自 `exec.agent.session.header.cwd`，回退 `process.cwd()`；
  注册 `convert_plugin`、`convert_list` 两个工具（try/catch 包裹，失败只记日志）。

---

## 9. 事件表（权威：KNOWN_SESSION_EVENT_TYPES + ctx.on 总线事件）

DSH 事件分两类（2026-08-14 对照部署源码 `@deepseek-ai/dsh-session/lib/types` 实测确认）：

### 9.1 ctx.on 总线事件（插件直接监听）

| 事件 | handler 签名（实测） | 语义 |
| --- | --- | --- |
| `system-prompt/assemble` | `(assembly, context, next)` | 每会话首轮组装系统提示；`assembly.sections.push({name, text})` 注入段落；`context.scope` 是会话 scope；结尾调 `next()`。宿主平面全局监听（hindsight-client 实证） |
| `session/event` | `(session, event)` | 会话事件流：`event.type` 是 9.2 的子事件名，`event.data` 是 payload，`event.seq` / `event.time` 信封字段；`session` 提供 `id`、`deriveMessages()` 等（hindsight-client 实证：按 `event.type === 'turn/end'` 过滤） |
| `skills/change` | `()` | 技能目录/注册变更失效通知（emit 模式，消费方重新拉取目录） |

### 9.2 session/event 子事件词汇（KNOWN_SESSION_EVENT_TYPES，payload 在 event.data）

| 子事件 type | payload（event.data） | 语义 |
| --- | --- | --- |
| `turn/start` | `{ turn }` | 开轮 |
| `turn/end` | `{ turn, reason }`（reason 含 kind: completed/aborted/blocked/error/max-tokens/interrupted） | 关轮 |
| `step/start` / `step/end` | `{ turn, step }` | 步（一次模型调用 + 其工具执行）起止 |
| `user/message` | UserMessage | 用户消息落库（含 agent.inject 合成上下文、goal 轮） |
| `assistant/chunk` | `{ turn, step, chunk }` | 原始流块 |
| `assistant/message` | `{ turn, step, message, usage? }` | 组装后的助手消息 |
| `tool/call` | `{ turn, step, callId, name, arguments }`（arguments 是模型原始 JSON **字符串**） | 模型请求一次工具调用 |
| `tool/result` | `{ turn, step, message, error?, meta? }` | 工具结果（message 是 ToolResultMessage；error 含 name/code；meta 是工具私有展示 payload） |
| `todo/write` | `{ todos }` | 任务清单整体快照 |
| `request/header` / `request/context` | header/reason / route 元数据 | 请求头快照与路由变更（log-only） |
| `agent-preset/selected` | `{ agentPreset }` | 会话创建后切换 preset（log-only） |
| `command/run` / `command/done` | 命令 id 等 | 命令生命周期（log-only） |
| `compaction/start` / `compaction/end` / `compaction/summary` / `compaction/prune` | 压缩上下文 | 压缩生命周期（log-only） |
| `session/end-seed` | `{}` | 构造种子结束标记（log-only） |

> 全部词汇见 `@deepseek-ai/dsh-session/lib/types/known-event-types.js`；其他（out-of-repo）插件事件不在词汇内。

### 9.3 转换映射（crossplug EVENT_MAP，2026-08-14 修正）

| DSH 事件 | pi 事件 | 映射级别 | 说明 |
| --- | --- | --- | --- |
| `system-prompt/assemble` | `before_agent_start` | **1:1 桥接** | dsh2mcode：wrapper 组装 assembly → 返回 `{ systemPrompt }`；mcode2dsh：返回的 systemPrompt push 进 assembly.sections |
| `session/event`(turn/end) | `turn_end` | **1:1 桥接** | 每轮结束；dsh2mcode 构造 turn/end 子事件调原 handler |
| `session/event`(turn/start) | `turn_start` | 弱/只读 | session/event 分发 |
| `session/event`(tool/call) | `tool_call` | 弱/只读 | DSH 是 append-only 日志；pi 的 block 能力不生效 |
| `session/event`(tool/result) | `tool_result` | 弱/只读 | pi 的结果改写能力不生效 |
| `session/event`(user/message) | `message_start` | 弱 | 消息生命周期 |
| `session/event`(assistant/message) | `message_end` | 弱 | 消息生命周期 |
| `skills/change` | `resources_discover` | 弱 | 目录级 vs 变更级 |
| `session/event`(agent-preset/selected) | `model_select` | 弱 | — |
| `session/event`(compaction/start, compaction/end) | `session_before_compact` / `session_compact` | 概念 | — |
| `session/event`(command/run, command/done) | — | 丢失 | pi 无命令生命周期事件 |

> **修正记录**：旧版映射（`tools/pre-execute`、`tools/result`、`message/send`）在 DSH 中**不存在**；
> 真实事件是 `tool/call`、`tool/result`、`user/message`、`assistant/message`（session/event 子事件）。
> 转换器保留旧名为 deprecated 兼容别名（见 `core/dsh2mcode.js` EVENT_MAP）。
> 未知事件在 dsh2mcode 中标记为"丢失能力"（桩 + 报告说明）。
>
> 事件语义的待确认项见 [`event-mapping-questions.md`](event-mapping-questions.md)——**2026-08-15 已由 mcode 侧全部回填**（Q1–Q8，含 pi 事件字段结构与行为；实现已按答复对齐，见 `core/dsh2mcode.js` / `core/mcode2dsh.js`）。

---

## 10. 技能系统

### 10.1 注册表分层

`ctx.skills`（SkillRegistry）按 scope 分层：host 行/仓库插件进全局层，preset standing mount 注册进该
preset 层；读时合并全局层 + 查看 scope 链，**最近层直接胜出**，同层内按 rank。

来源桶（`SkillSource`，提示可见元数据）：`project-dsh` / `project-agents` / `runtime` / `user-dsh` /
`user-agents` / `custom` / `bundled`。

### 10.2 provider：skill-filesystem

本地文件系统 provider（`@deepseek-ai/dsh-skill-filesystem`），配置项：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `providerName` | `local` | provider 唯一名 |
| `includeDefaultRoots` | true | 是否包含项目/用户根 |
| `dshHome` | `$DSH_HOME` 或 `~/.dsh` | DSH 配置根 |
| `agentsHome` | `$DSH_AGENTS_HOME` 或 `~/.agents` | 共享 agent 根 |
| `customSkillDirs` | [] | 额外技能根（preset 可用 `baseUrl` 指向自己的 skills/） |
| `watch` | — | 是否监视目录变更 |
| `bundledSkillDir` | `$DSH_BUNDLED_SKILL_DIR` | 打包技能根（BUNDLED_SKILL_RANK = 600） |

根目录扫描顺序：bundled → project（cwd 下的 `.dsh/skills` / `.agents/skills`）→ user（`<dshHome>/skills`、
`~/.agents/skills`）→ custom。

### 10.3 SKILL.md 格式与 frontmatter

技能 = 目录包（`<name>/SKILL.md`）或扁平 Markdown 文件。frontmatter 字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | ✓ | kebab-case 技能名（`isSkillName` 校验：小写字母数字与单连字符） |
| `description` | ✓ | 短路由描述（何时激活） |
| `whenToUse` | | 额外路由指引 |
| `invocation` | | `{ modelInvocable, userInvocable }`；旧键 `disableModelInvocation` / `modelInvocable` 被拒（legacy） |

- frontmatter 缺失/非法/缺 name+description → 技能被忽略并记警告。
- 正文通过 `renderSkillContent` 渲染为 `<skill_content>` 块（name 转义属性，正文原样嵌入）。
- 调用路径：`skill` 工具（模型查目录/加载）或用户显式斜杠调用（注入 `skill-invocation` 指令消息）。

> 转换意义：DSH 侧技能可经 `~/.agents/skills` 与 mcode 共享（crossplug 不转换技能本身）；
> mcode2dsh 输出会把插件包的 `skills/` 复制进 preset 目录，并用 `dsh-skill-filesystem` 行
> （`customSkillDirs` + `baseUrl`）挂载（cordis preset 同款写法）。

---

## 11. persona 与 system prompt

- `dsh-system-prompt` 拥有全局 persona 注册（宿主行，`config.persona: ''` 部署默认）；
  提示注册表按 section 分层（`deployment:persona` 等）。
- `dsh-persona` 行（`name: '@deepseek-ai/dsh-persona'`）是 **scope-only** 注册：
  挂进 preset 时遮蔽部署默认 persona，仅对该会话生效；全局挂载会与注册表自身冲突并失败。
- config：`text`（必填；含 `{{model}}` / `{{cwd}}` 模板变量，按 agent 自身路由/工作区解析）、
  `complete`（成为完整系统提示，抑制其他 section）、`includeRuntimeContext`（是否抑制动态运行时上下文快照）。
- 空 text 渲染时丢弃该 section。
- `dsh-agent-instructions` 行：`maxBytes` 指令大小上限。

> 转换意义：DSH 的 persona 在 mcode 无等价 API → dsh2mcode 写入 `skills/persona/SKILL.md`；
> mcode2dsh 把 `skills/persona/SKILL.md` 读回 `persona` 行的 `config.text`。

---

## 12. 命令系统细节

- 注册表：`ctx.commands`（`CommandRuntime`），全局定义 + agent 作用域 shadow。
- `CommandDefinition`：`name`（小写无斜杠）、`description`、`input?`（`CommandInputDescriptor`）、
  `recordInput?`（默认 true）、`handler(invocation)`。
- `CommandInvocation`：`commandId`（配对 id）、`agent`、`rawInput`（命令名后原文，含分隔空白）、`signal`。
- 解析：`parseCommand(line)` → `{ name, rawInput }`；执行：`commands.execute(agent, line, signal)`。
- 生命周期日志：`command/run`（执行前）→ `command/done`（结算后；错误结算为 `kind: 'error'`）；
  语法/未知名不记日志。

---

## 13. 校验规则速查

| 规则 | 依据 |
| --- | --- |
| preset id：`/^[a-z0-9][a-z0-9-]*$/` | `PRESET_ID`（dsh-agent-presets） |
| 组合顶层必须为行列表；行必须含非空 `name`；组行 config 递归为行列表 | `entryListProblem` |
| 组合必须用 `entryListSchema` 方言解析（`!!js`） | `compositionProblem` |
| 挂载拒绝：行未可用 / root realm 泄漏 / 解析失败 | `mountPreset` |
| 重复行 id：启动失败 "duplicate loader entry id" | Loader |
| 技能名：kebab-case；SKILL.md frontmatter 需 `name`+`description` | `isSkillName` / skill-filesystem |
| 插件源码工具注册：同名重复注册抛错 | `ctx.tools` 注册表 |

---

## 14. 与 crossplug 转换器的映射

### 14.1 dsh2mcode 输入格式

1. **DSH agent preset 目录**（`preset.yml` + `agent.cordis.yml` [+ `skills/`]）→ 输出 agent-plugins.org 1.0.0 包
   （`plugin.json` + `skills/`（persona、原技能、转换说明）+ `CONVERSION-REPORT.md`）；
   每一行按 `core/mapping.js` 分类，结论逐行进报告。
2. **DSH 插件源码文件**（.js 动态插件）→ 输出 pi extension 包（`package.json` + `extension.js` +
   `typebox-shim.js` + `vendor/`）；`core/extract.js` 词法提取
   `tools.register` / `defineTool` / `registerTool` 调用与 `ctx.on` 事件，逻辑原样内联。

### 14.2 mcode2dsh 输出格式

1. **MCode 插件包**（`plugin.json` / `.minimax-plugin/` / `.claude-plugin/`）→ 自包含 DSH preset：
   `preset.yml` + `agent.cordis.yml`（`persona` 行 + `dsh-skill-filesystem` 行挂载 `skills/`）+ `skills/` 复制。
2. **pi extension 文件** → 桥接 preset：`plugins/bridge.js` 用 pi-API 垫片直接调用原 extension 工厂
   （逻辑零移植，typebox 重写为本地垫片 `vendor/typebox-shim.js`）。
   MCP 服务器不随 preset 迁移（报告列出）。

### 14.3 ROW_MAP 分类（`core/mapping.js`）

| kind | 含义 | 转换动作 |
| --- | --- | --- |
| `builtin` | pi 自带能力 | 仅注释（tool-bash/tool-pwsh/tool-fs/tool-fs-search/tool-web 等） |
| `tool` | 生成同名桩 | 同名同描述、空参数（tool-todo/tool-ask-user） |
| `command` | 生成命令桩 | /compact、/plan |
| `persona` | persona 保留 | 文本进 skills/persona/ |
| `note` | 仅说明 | agent-instructions、planning、compaction、delegation、skill-* |
| `warn` | 无对应能力 | 带警告桩（tool-jobs/tool-goal/tool-subagent/tool-workflow/tool-ralph/tool-cordis） |
| 未知 `@deepseek-ai/dsh-*` 行 | warn | 人工评估 |

### 14.4 EVENT_MAP（`core/dsh2mcode.js`）

见第 9 节事件表右列。

---

## 15. 版本记录

| 日期 | 版本 | 说明 |
| --- | --- | --- |
| 2026-08-14 | 0.1.0-rc.6 素材 | 首次成文；覆盖 preset/patch/动态插件/技能/事件/校验/映射 |
