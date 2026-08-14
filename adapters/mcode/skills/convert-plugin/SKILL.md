---
name: convert-plugin
description: 在 DSH 与 mcode 之间转换插件。用法：/convert-plugin <dsh2mcode|mcode2dsh> <源路径> [输出目录]。由 crossplug 安装。
---

# 插件转换（DSH ↔ mcode）

本插件教 Agent 如何在 MiniMax Code 中执行 DSH 与 mcode 之间的插件转换。
转换核心（core/run.js）随本插件安装在插件目录的 `core/` 下，零依赖。

## 转换命令

```
node "<插件目录>/core/run.js" dsh2mcode <DSH preset目录|插件源码文件> [--out <目录>]
node "<插件目录>/core/run.js" mcode2dsh <MCode插件包目录|pi extension文件> [--out <目录>]
node "<插件目录>/core/run.js" list --side dsh|mcode
```

插件目录即本技能所在插件的根目录（在 MiniMax Code 的 Local 插件中显示为 crossplug）。

## 方向说明

- **dsh2mcode**：源是 DSH agent preset 目录（含 `preset.yml` + `agent.cordis.yml`）或 DSH 插件源码文件（.js）。
  输出为 agent-plugins.org 1.0.0 插件包（`plugin.json` + `skills/`），可直接安装到 `~/.minimax/plugins/<name>/`。
- **mcode2dsh**：源是 MCode 插件包目录（`plugin.json` / `.minimax-plugin/plugin.json` / `.claude-plugin/plugin.json`）
  或 pi extension 文件。输出为自包含的 DSH agent preset（复制到 `~/.dsh/.agent-presets/<id>/` 后重启 DSH 会话即可）。
- **list**：列出两侧插件（DSH: `~/.dsh/.agent-presets` + 部署自带；mcode: `~/.minimax/plugins` + `~/.pi/agent/extensions`）。

## 触发方式

两种方式任选：

1. **斜杠命令**：`/convert-plugin dsh2mcode <源路径> [--out <目录>]`（或 mcode2dsh / list）。
   转换器安装时会把本技能注册为 MiniMax Code 用户技能（`~/.minimax/skills/convert-plugin/`），
   因此 `/convert-plugin` 直接可用；输入后 Agent 加载本技能并按参数执行。
2. **自然语言**：直接说「把 xxx 转成 mcode 插件」，Agent 会加载本技能执行。

> 说明：MiniMax Code 会把用户技能目录（`~/.minimax/skills/`）中的每个技能自动注册为
> 斜杠命令（`/技能名`）。转换出的插件技能也会在安装到 `~/.minimax/plugins/` 时自动注册。
> 注意 `/convert-dsh` 等命令仅存在于独立 pi CLI（MCode 不加载 pi extension）。

## 注意事项

- 转换是"脚手架 + 映射"：DSH 的工具行无法自动变成 MCode 插件工具（MCode 插件承载 skills/MCP/apps），
  逐行映射结论在输出包的 CONVERSION-REPORT.md 中。
- 技能（skills）双方通过 `~/.agents/skills` 共享，无需转换。
- 转换结果安装后需要刷新插件列表（`/plugins` 中 Ctrl+R）或重启相应工具。
