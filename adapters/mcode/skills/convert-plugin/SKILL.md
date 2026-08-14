---
name: convert-plugin
description: 在 DSH 与 mcode 之间转换插件。用法：/convert-plugin <dsh2mcode|mcode2dsh> <源路径> [输出目录]。由 dsh_to_mcode 安装。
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

插件目录即本技能所在插件的根目录（在 MiniMax Code 的 Local 插件中显示为 convert-bridge）。

## 方向说明

- **dsh2mcode**：源是 DSH agent preset 目录（含 `preset.yml` + `agent.cordis.yml`）或 DSH 插件源码文件（.js）。
  输出为 agent-plugins.org 1.0.0 插件包（`plugin.json` + `skills/`），可直接安装到 `~/.minimax/plugins/<name>/`。
- **mcode2dsh**：源是 MCode 插件包目录（`plugin.json` / `.minimax-plugin/plugin.json` / `.claude-plugin/plugin.json`）
  或 pi extension 文件。输出为自包含的 DSH agent preset（复制到 `~/.dsh/.agent-presets/<id>/` 后重启 DSH 会话即可）。
- **list**：列出两侧插件（DSH: `~/.dsh/.agent-presets` + 部署自带；mcode: `~/.minimax/plugins` + `~/.pi/agent/extensions`）。

## 注意事项

- 转换是"脚手架 + 映射"：DSH 的工具行无法自动变成 MCode 插件工具（MCode 插件承载 skills/MCP/apps），
  逐行映射结论在输出包的 CONVERSION-REPORT.md 中。
- 技能（skills）双方通过 `~/.agents/skills` 共享，无需转换。
- 转换结果安装后需要刷新插件列表（`/plugins` 中 Ctrl+R）或重启相应工具。
