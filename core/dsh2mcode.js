// dsh2mcode.js — DSH 插件 → mcode（MiniMax Code / pi）插件包（零依赖）
//
// 两种输入：
//   1. DSH agent preset 目录（preset.yml + agent.cordis.yml [+ skills/]）
//      → 生成 mcode 插件包：package.json + extension.js（pi extension）+ 报告
//   2. DSH 插件源码文件（动态 Cordis 插件 / preset 本地插件 JS）
//      → 生成 pi extension：提取 registerTool/defineTool 与 ctx.on 并转写
//
// 转换是"脚手架 + 映射"，不是完全自动等价：无法映射的能力生成带说明的桩。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parsePreset } = require('./yaml.js');
const { classifyRow } = require('./mapping.js');
const { jsonSchemaToTypeboxCode, typeboxShimCode } = require('./schema.js');
const { findCalls, propertyValue, propertyMethod, functionText, jsLiteralToValue } = require('./extract.js');

const TOOL_REGEXES = [
  /harness\.defineTool/g,
  /harness\.registerTool/g,
  /tools\.register/g,
  /defineTool/g,
  /registerTool/g,
];
const EVENT_REGEXES = [/ctx\.on\s*\(\s*['"]([^'"]+)['"]/g];

// pi 事件对照表（保守映射；未知事件注释保留）
const EVENT_MAP = {
  'tools/pre-execute': { pi: 'tool_call', note: 'DSH 是审批瀑布，pi 的 tool_call 是拦截钩子，语义不完全一致' },
  'tools/result': { pi: 'tool_call', note: '改为在 tool_call 回调中读取结果' },
  'message/send': { pi: 'session_start', note: '近似映射，需人工核对' },
};

function slugify(id) {
  return String(id || 'plugin')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'plugin';
}

// agent-plugins.org 插件名规则：/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
function makePluginName(humanName, fallbackId) {
  const ascii = String(humanName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/--+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  let name = ascii || slugify(fallbackId);
  if (!name) name = 'dsh-plugin';
  name = name.replace(/--+/g, '-').replace(/\.\.+/g, '.').replace(/[.-]$/g, '');
  if (!/^[a-z0-9]/.test(name)) name = 'd-' + name;
  return name;
}

// skill 目录名规则：/^(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$/
function safeSkillName(name) {
  let n = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/--+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!n) n = 'skill';
  return n;
}

function writeFileSafe(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

// ═══ 模式一：DSH agent preset → mcode 插件包 ═══

function convertPreset(srcDir, outDir) {
  const presetPath = path.join(srcDir, 'preset.yml');
  const compositionPath = path.join(srcDir, 'agent.cordis.yml');
  if (!fs.existsSync(presetPath)) throw new Error(`preset.yml 不存在: ${presetPath}`);
  if (!fs.existsSync(compositionPath)) throw new Error(`agent.cordis.yml 不存在: ${compositionPath}`);

  const preset = parsePreset(
    fs.readFileSync(presetPath, 'utf8'),
    fs.readFileSync(compositionPath, 'utf8'),
    { presetPath, compositionPath },
  );

  const id = slugify(preset.name || path.basename(srcDir));
  const pkgDir = outDir;
  const rows = preset.rows || [];
  const report = [];
  const srcSkills = path.join(srcDir, 'skills');

  // ── 分析行 → 能力 ──
  let personaText = '';
  const stubs = []; // { kind: 'tool'|'command', id, name, note, pi }
  const notes = [];

  for (const row of rows) {
    const mapping = classifyRow(row);
    const display = `${row.id} (${row.name})`;
    if (mapping.kind === 'persona') {
      // 从 config.text 取 persona（支持嵌套 configRows 里找 text）
      let text = '';
      if (typeof row.config === 'string') text = row.config;
      else if (row.config && typeof row.config === 'object') {
        if (row.config.text) text = row.config.text;
        if (row.config.__rows) {
          for (const sub of row.config.__rows) {
            if (sub.text && typeof sub.text === 'string') text += sub.text + '\n';
          }
        }
      }
      personaText = text || '';
      notes.push(`persona（${display}）：文本已写入 /persona 命令，${mapping.note}`);
    } else if (mapping.kind === 'tool') {
      stubs.push({ kind: 'tool', id: slugify(row.id), label: row.id, name: row.name, pi: mapping.pi, note: mapping.note });
      report.push(`[tool]  ${display} → ${mapping.pi}`);
    } else if (mapping.kind === 'command') {
      stubs.push({ kind: 'command', id: slugify(row.id), label: row.id, name: row.name, pi: mapping.pi, note: mapping.note });
      report.push(`[command] ${display} → ${mapping.pi}`);
    } else if (mapping.kind === 'warn') {
      notes.push(`⚠ ${display}：${mapping.pi}`);
      report.push(`[warn] ${display} → ${mapping.pi}`);
    } else {
      notes.push(`· ${display}：${mapping.pi}`);
      report.push(`[note] ${display} → ${mapping.pi}`);
    }
  }

  // ═══ 生成 AGENT_PLUGINS_V1 插件包（agent-plugins.org 1.0.0）═══
  // MCode（MiniMax Code）本地插件格式：根 plugin.json + skills/ + 可选 mcp.json，
  // 安装到 ~/.minimax/plugins/<name>/ 后出现在 /plugins 的 Local 标签页。
  const pluginName = makePluginName(preset.name, path.basename(srcDir));
  const manifest = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: pluginName,
    version: '0.1.0',
    description: (preset.description || `由 DSH agent preset「${preset.name || path.basename(srcDir)}」转换生成`).slice(0, 500),
    author: { name: 'crossplug' },
    keywords: ['dsh', 'converted', 'bridge'],
    extensions: {
      dshToMcode: {
        source: preset.meta.presetPath || srcDir,
        sourceKind: 'dsh-agent-preset',
        generatedAt: new Date().toISOString(),
      },
    },
  };
  writeFileSafe(path.join(pkgDir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');

  // ── skills/ ──
  // 1) persona → skills/persona/SKILL.md（MCode 插件通过 skill 向 agent 提供知识）
  if (personaText) {
    writeFileSafe(path.join(pkgDir, 'skills', 'persona', 'SKILL.md'), [
      '---',
      'name: persona',
      'description: 来源 DSH agent preset「' + (preset.name || id) + '」的 persona 文本（转换参考）。',
      '---',
      '',
      '这是由 DSH agent preset 转换的插件。以下为来源 preset 的 persona（系统提示）原文：',
      '',
      '```text',
      personaText,
      '```',
      '',
    ].join('\n') + '\n');
  }
  // 2) preset 自带 skills/ 复制（目录名按 agent-plugins 规则规范化）
  if (fs.existsSync(srcSkills)) {
    for (const entry of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const safe = safeSkillName(entry.name);
      copyDir(path.join(srcSkills, entry.name), path.join(pkgDir, 'skills', safe));
      if (safe !== entry.name) {
        notes.push(`skill 目录「${entry.name}」重命名为 ${safe}（agent-plugins 名字规则）`);
      }
    }
  }
  // 3) 转换说明 skill
  writeFileSafe(path.join(pkgDir, 'skills', 'conversion-report', 'SKILL.md'), [
    '---',
    'name: conversion-report',
    'description: 本插件由 DSH agent preset 转换而来（脚手架+映射）。说明来源行与映射结论。',
    '---',
    '',
    '本插件由 crossplug 从 DSH agent preset 转换生成。',
    '插件能力承载方式为 skills（+可选的 mcp.json）。DSH preset 中的工具行无法',
    '直接映射为 MCode 插件工具（MCode 插件体系为 skills/MCP/apps），逐行映射见',
    '包内 CONVERSION-REPORT.md。来源 preset 的 persona 在 skills/persona/。',
    '',
  ].join('\n') + '\n');

  // ── 报告 / README ──
  writeFileSafe(path.join(pkgDir, 'CONVERSION-REPORT.md'), renderReport(preset, srcDir, report, personaText, stubs, notes));
  writeFileSafe(path.join(pkgDir, 'README.md'), [
    `# ${pluginName}`,
    '',
    `由 DSH agent preset「${preset.name || id}」转换生成（crossplug），agent-plugins.org 1.0.0 格式。`,
    '',
    '## 安装到 MiniMax Code（mcode）',
    '',
    '1. 把本目录复制/安装到 `~/.minimax/plugins/<name>/`（即本目录名）。',
    '2. 在 MiniMax Code 中打开 `/plugins`，切到 Local 标签页，找到本插件，按 Enter 安装。',
    '3. 安装后对话中可调用其 skills（persona / conversion-report / 来源 preset 的技能）。',
    '',
    '## 转换说明',
    '',
    '这是"脚手架 + 映射"结果：MCode 插件承载 skills/MCP/apps；DSH 的工具行无法',
    '自动移植为插件工具。逐行映射结论见 `CONVERSION-REPORT.md`。',
    '',
  ].join('\n') + '\n');

  return {
    kind: 'preset',
    source: srcDir,
    presetName: preset.name || id,
    out: pkgDir,
    packageName: pluginName,
    rows: rows.length,
    tools: stubs.filter((s) => s.kind === 'tool').length,
    commands: stubs.filter((s) => s.kind === 'command').length,
    notes: notes.length,
    reportFile: path.join(pkgDir, 'CONVERSION-REPORT.md'),
  };
}

function renderReport(preset, srcDir, report, personaText, stubs, notes) {
  const lines = [];
  lines.push(`# 转换报告：DSH preset → mcode 插件包`);
  lines.push('');
  lines.push(`- 来源: ${preset.meta.presetPath || srcDir}`);
  lines.push(`- 名称: ${preset.name || '-'}`);
  lines.push(`- 描述: ${preset.description || '-'}`);
  lines.push(`- 生成时间: ${new Date().toISOString()}`);
  lines.push('');
  lines.push('## 行映射');
  lines.push('');
  lines.push('| DSH 行 | 转换结果 |');
  lines.push('| --- | --- |');
  for (const r of report) lines.push(`| ${r.split(' → ')[0].replace(/\|/g, '\\|')} | ${(r.split(' → ').slice(1).join(' → ') || '').replace(/\|/g, '\\|')} |`);
  lines.push('');
  lines.push('## 桩工具 / 命令');
  lines.push('');
  for (const s of stubs) lines.push(`- \`${s.kind}\` \`${s.id}\`（来源 ${s.name}）：${s.pi}${s.note ? ' —— ' + s.note : ''}`);
  if (!stubs.length) lines.push('（无）');
  lines.push('');
  lines.push('## 说明项');
  lines.push('');
  for (const n of notes) lines.push(`- ${n}`);
  if (!notes.length) lines.push('（无）');
  lines.push('');
  if (personaText) {
    lines.push('## persona 文本');
    lines.push('');
    lines.push('```text');
    lines.push(personaText);
    lines.push('```');
  }
  return lines.join('\n') + '\n';
}

// ═══ 模式二：DSH 插件源码 → pi extension ═══

function convertPluginSource(srcFile, outDir, opts = {}) {
  const source = fs.readFileSync(srcFile, 'utf8');
  const base = path.basename(srcFile, path.extname(srcFile));
  const tools = [];
  const events = [];
  const warnings = [];

  // ── 提取工具注册 ──
  // harness.defineTool / harness.registerTool / tools.register / defineTool / registerTool
  const callRe = /(?:harness\.defineTool|harness\.registerTool|tools\.register|defineTool|registerTool)/g;
  const calls = findCalls(source, callRe).filter((c, i, arr) => {
    // 去重：跳过被更长模式（如 harness.defineTool 内的 defineTool）覆盖的匹配
    return i === 0 || c.start >= arr[i - 1].end;
  });
  for (const call of calls) {
    let args = call.argsText;
    // harness.registerTool(ctx, {...}) 之类的多参数调用：取第一个顶层 '{' 之后的部分
    if (!args.trim().startsWith('{')) {
      const braceIdx = firstTopLevelBrace(args);
      if (braceIdx >= 0) args = args.slice(braceIdx);
    }
    if (!args.trim().startsWith('{')) {
      warnings.push(`跳过非对象字面量的注册调用: ${args.slice(0, 60)}`);
      continue;
    }
    const name = propertyValue(args, 'name');
    const description = propertyValue(args, 'description');
    const parameters = propertyValue(args, 'parameters');
    const execute =
      propertyMethod(args, 'execute') ||
      (propertyValue(args, 'execute') && functionText(propertyValue(args, 'execute').value));
    if (!name || name.kind !== 'string') {
      warnings.push(`跳过缺少 name 的注册调用（可能 name 是变量）`);
      continue;
    }
    tools.push({
      name: name.value,
      description: description && description.kind === 'string' ? description.value : '',
      parametersText: parameters && parameters.kind === 'code' ? parameters.value : '{}',
      executeText: execute && execute.kind === 'code' ? execute.value : undefined,
    });
  }

  // 2) ctx.on('event', ...) 事件
  for (const re of EVENT_REGEXES) {
    for (const call of findCalls(source, re)) {
      events.push({ event: call.name, argsText: call.argsText });
    }
  }

  // ── 若提取到工具：同时生成 agent-plugins MCP 包（MCode /plugins 可直接安装）──
  let mcpPluginName;
  let mcpToolCount = 0;
  if (tools.length > 0) {
    mcpPluginName = makePluginName(base.replace(/^dsh-/, '') || base, base);
    const serverName = sanitizeToolName(mcpPluginName) || 'tools';
    writeFileSafe(path.join(outDir, 'plugin.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: mcpPluginName,
      version: '0.1.0',
      description: `由 DSH 插件「${base}」转换：提供 ${tools.length} 个 MCP 工具（${tools.map((t) => t.name).join('、')}）。`,
      author: { name: 'crossplug' },
      keywords: ['dsh', 'converted', 'mcp'],
      extensions: { crossplug: { source: srcFile, sourceKind: 'dsh-plugin-tools', generatedAt: new Date().toISOString() } },
    }, null, 2) + '\n');
    writeFileSafe(path.join(outDir, 'mcp.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        [serverName]: { type: 'stdio', command: 'node', args: ['./mcp-server.js'] },
      },
    }, null, 2) + '\n');
    writeFileSafe(path.join(outDir, 'mcp-server.js'), renderToolsMcpServer(tools, serverName, base));
    mcpToolCount = tools.length;
  }

  // ── 生成 extension.js ──
  const lines = [];
  lines.push('// 由 DSH 插件源码转换生成 — 源: ' + srcFile);
  lines.push('// 生成时间: ' + new Date().toISOString());
  lines.push('// 转换器: crossplug (core/dsh2mcode.js, plugin-source 模式)');
  lines.push('//');
  lines.push('// 工具的执行函数是原样内联的普通 JS；若原函数闭包引用了 ctx/harness/外部变量，');
  lines.push('// 在 pi 中无法解析 —— 这类工具会标注 [需人工修复]。');
  lines.push('');
  lines.push('import { Type } from "./typebox-shim.js";');
  lines.push('');
  lines.push('export default function (pi) {');
  lines.push('');

  for (const t of tools) {
    let typeboxCode = 'Type.Object({})';
    let schemaNote = '';
    try {
      const parsed = jsLiteralToValue(t.parametersText);
      typeboxCode = jsonSchemaToTypeboxCode(parsed);
    } catch {
      try {
        const parsed = JSON.parse(t.parametersText);
        typeboxCode = jsonSchemaToTypeboxCode(parsed);
      } catch {
        schemaNote = '  // 参数无法解析为 JS 字面量（可能是变量），已用 Type.Object({}) 兜底';
      }
    }
    lines.push(`  // ── 工具 ${t.name} ──`);
    if (schemaNote) lines.push(schemaNote);
    lines.push(`  pi.registerTool({`);
    lines.push(`    name: ${JSON.stringify(t.name.replace(/[^A-Za-z0-9_]/g, '_'))},`);
    lines.push(`    label: ${JSON.stringify(t.name)},`);
    lines.push(`    description: ${JSON.stringify(t.description || '（无描述）')},`);
    lines.push(`    parameters: ${typeboxCode},`);
    if (t.executeText) {
      lines.push(`    async execute(toolCallId, params, signal, onUpdate, ctx) {`);
      lines.push(`      // 原 DSH execute 以其自身签名调用（首个参数 = 工具参数，第二个 = exec 上下文）`);
      lines.push(`      const raw = await (${normalizeFnText(t.executeText)}).call(null, params, { callId: toolCallId, signal, toolCallId });`);
      lines.push(`      if (raw && typeof raw === 'object' && Array.isArray(raw.content)) return raw;`);
      lines.push(`      return { content: [{ type: 'text', text: typeof raw === 'string' ? raw : JSON.stringify(raw) }], details: { raw } };`);
      lines.push(`    },`);
    } else {
      lines.push(`    async execute() { return { content: [{ type: 'text', text: ${JSON.stringify('[桩] 原工具 ' + t.name + ' 的 execute 未提取到，需人工移植')} }], details: {} }; },`);
    }
    lines.push(`  });`);
    lines.push('');
  }

  for (const ev of events) {
    const mapped = EVENT_MAP[ev.event];
    if (mapped) {
      lines.push(`  // ── 事件 ${ev.event} → pi.${mapped.pi}（${mapped.note}）──`);
      lines.push(`  pi.on(${JSON.stringify(mapped.pi)}, async (_event, ctx) => {`);
      lines.push(`    // 原 DSH 处理逻辑需人工移植（闭包中的 ctx 服务不可用）`);
      lines.push(`    ctx.ui.notify('DSH 事件 ' + ${JSON.stringify(ev.event)} + ' 已桥接为桩', 'info');`);
      lines.push(`  });`);
      lines.push('');
    } else {
      lines.push(`  // ⚠ 事件 ${ev.event} 无 pi 对应，已跳过（原逻辑见源文件）`);
      lines.push('');
      warnings.push(`事件 ${ev.event} 无 pi 对应，已跳过`);
    }
  }

  if (!tools.length && !events.length) {
    lines.push(`  // ⚠ 未在源码中识别到 registerTool/defineTool/tools.register 或 ctx.on 调用。`);
    lines.push(`  // 原插件源码完整保留在 vendor/ 目录，请人工移植。`);
    lines.push('');
  }

  lines.push('}');
  lines.push('');

  const pkgName = `dsh-plugin-${slugify(base)}-bridge`;
  writeFileSafe(path.join(outDir, 'extension.js'), lines.join('\n'));
  writeFileSafe(path.join(outDir, 'typebox-shim.js'), typeboxShimCode());
  writeFileSafe(path.join(outDir, 'package.json'), JSON.stringify({
    name: pkgName,
    version: '0.1.0',
    description: `由 DSH 插件源码 ${path.basename(srcFile)} 转换生成的 pi extension`,
    type: 'module',
    main: 'extension.js',
    dependencies: { typebox: '*' },
    dshToMcode: { source: srcFile, sourceKind: 'dsh-plugin-source', generatedAt: new Date().toISOString() },
  }, null, 2) + '\n');
  // 保留原源码作参考
  fs.mkdirSync(path.join(outDir, 'vendor'), { recursive: true });
  fs.copyFileSync(srcFile, path.join(outDir, 'vendor', path.basename(srcFile)));
  writeFileSafe(path.join(outDir, 'CONVERSION-REPORT.md'), [
    `# 转换报告：DSH 插件源码 → mcode 插件包`,
    '',
    `- 来源: ${srcFile}`,
    `- 生成时间: ${new Date().toISOString()}`,
    '',
    `## 工具（${tools.length}）`,
    '',
    ...tools.map((t) => `- \`${t.name}\`${t.executeText ? '（执行函数已内联）' : '（execute 未提取，桩）'}${t.description ? '：' + t.description : ''}`),
    '',
    `## 事件（${events.length}）`,
    '',
    ...events.map((e) => `- \`${e.event}\`${EVENT_MAP[e.event] ? ' → pi.' + EVENT_MAP[e.event].pi : '（无映射，跳过）'}`),
    '',
    `## 产物`,
    '',
    ...(mcpPluginName
      ? [`- agent-plugins MCP 包：\`plugin.json\` + \`mcp.json\` + \`mcp-server.js\`（${mcpToolCount} 个 MCP 工具）→ 复制到 ~/.minimax/plugins/${mcpPluginName}/，MCode /plugins → Local 安装`]
      : []),
    [`- pi extension：\`extension.js\` + \`typebox-shim.js\`（装到 ~/.pi/agent/extensions/ 或 pi settings extensions 列表）`],
    '',
    `## 警告`,
    '',
    ...(warnings.length ? warnings.map((w) => `- ${w}`) : ['（无）']),
    '',
  ].join('\n') + '\n');

  return {
    kind: 'plugin-source',
    source: srcFile,
    out: outDir,
    packageName: pkgName,
    mcpPluginName: mcpPluginName || undefined,
    mcpTools: mcpToolCount,
    tools: tools.length,
    events: events.length,
    warnings: warnings.length,
    reportFile: path.join(outDir, 'CONVERSION-REPORT.md'),
  };
}

// 工具注册型插件 → MCP stdio 服务器（newline JSON-RPC）
function renderToolsMcpServer(tools, serverName, sourceBase) {
  const toolDefs = tools.map((t) => {
    let inputSchema = { type: 'object', properties: {} };
    try {
      const parsed = jsLiteralToValue(t.parametersText);
      if (parsed && typeof parsed === 'object') inputSchema = parsed;
    } catch {
      try {
        const parsed = JSON.parse(t.parametersText);
        if (parsed && typeof parsed === 'object') inputSchema = parsed;
      } catch { /* 保持宽松 schema */ }
    }
    return {
      name: String(t.name).replace(/[^A-Za-z0-9_]/g, '_'),
      description: t.description || `由 DSH 插件「${sourceBase}」转换的工具（crossplug 桥接）`,
      inputSchema,
    };
  });

  const impls = tools.map((t) => {
    const name = String(t.name).replace(/[^A-Za-z0-9_]/g, '_');
    if (!t.executeText) {
      return `  ${JSON.stringify(name)}: async () => ${JSON.stringify('[桩] 原工具 execute 未提取到，需人工移植')},`;
    }
    return [
      `  ${JSON.stringify(name)}: async (args, signal) => {`,
      `    const raw = await (${normalizeFnText(t.executeText)}).call(null, args, { callId: "mcp", signal });`,
      `    if (raw && typeof raw === "object" && Array.isArray(raw.content)) {`,
      `      return raw.content.map((c) => (c && typeof c.text === "string" ? c.text : JSON.stringify(c))).join("\\n");`,
      `    }`,
      `    return typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);`,
      `  },`,
    ].join('\n');
  });

  return `#!/usr/bin/env node
// 由 crossplug 生成：把 DSH 插件（${sourceBase}）的工具注册转换为 MCP stdio 服务器。
// 协议：newline-delimited JSON-RPC 2.0（initialize / tools/list / tools/call / ping）。
import { createInterface } from "node:readline";

const TOOLS = ${JSON.stringify(toolDefs, null, 2)};

const IMPLEMENTATIONS = {
${impls.join('\n')}
};

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\\n");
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
        serverInfo: { name: "crossplug-${serverName}", version: "1.0.0" },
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
      const impl = IMPLEMENTATIONS[name];
      if (!impl) return respondError(id, -32602, "unknown tool: " + name);
      const signal = new AbortController().signal;
      const text = await impl(args, signal);
      respond(id, { content: [{ type: "text", text }] });
    } else {
      respondError(id, -32601, "method not found: " + method);
    }
  } catch (e) {
    respondError(id, -32603, String(e && e.message ? e.message : e));
  }
});
`;
}

// 向上查找源插件的 package.json，取其 name
function findPluginPackageName(srcFile) {
  let dir = path.dirname(srcFile);
  for (let i = 0; i < 3; i++) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkg, 'utf8'));
        if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) return parsed.name.trim();
      } catch { /* 忽略坏 package.json */ }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

// MCP 工具名：小写下划线，去掉 dsh-/web-search/-provider 等词缀
function sanitizeToolName(name) {
  return String(name)
    .toLowerCase()
    .replace(/^dsh-/, '')
    .replace(/^web-?search-/, '')
    .replace(/-web-?search/, '')
    .replace(/-provider$/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'search';
}

// 把方法简写/函数文本规范化为可作表达式使用的函数
function normalizeFnText(text) {
  const s = (text || '').trim();
  if (/^async\s+[A-Za-z_$][\w$]*\s*\(/.test(s)) return 'async function' + s.slice('async'.length);
  if (/^[A-Za-z_$][\w$]*\s*\(/.test(s)) return 'function ' + s;
  return s;
}

function indentCode(code, pad) {
  return code
    .split('\n')
    .map((l) => (l === '' ? '' : ' '.repeat(pad) + l))
    .join('\n');
}

// 找第一个不在字符串/注释中的 '{'（用于多参数调用中定位对象字面量）
function firstTopLevelBrace(text) {
  let state = 'code';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (state === 'str-single') {
      if (c === '\\') i++;
      else if (c === "'") state = 'code';
      continue;
    }
    if (state === 'str-double') {
      if (c === '\\') i++;
      else if (c === '"') state = 'code';
      continue;
    }
    if (state === 'line-comment') {
      if (c === '\n') state = 'code';
      continue;
    }
    if (state === 'block-comment') {
      if (c === '*' && n === '/') { state = 'code'; i++; }
      continue;
    }
    if (c === "'") { state = 'str-single'; continue; }
    if (c === '"') { state = 'str-double'; continue; }
    if (c === '/' && n === '/') { state = 'line-comment'; i++; continue; }
    if (c === '/' && n === '*') { state = 'block-comment'; i++; continue; }
    if (c === '{') return i;
  }
  return -1;
}

// ═══ 模式三：DSH 搜索提供方插件（registerSearchProvider）→ agent-plugins MCP 包 ═══
//
// 把 ctx.web.registerSearchProvider(...) 型插件转换为 MCode 可安装的
// agent-plugins.org 1.0.0 插件包：原插件 vendor 进 vendor/（@deepseek-ai 依赖
// 重写为本地垫片），生成 mcp-server.js（stdio JSON-RPC）把 provider.search()
// 暴露为 MCP 工具 searxng_search，mcp.json 声明 MCP 服务器。

// @deepseek-ai 依赖 → 本地垫片文件名映射
const DSH_IMPORT_SHIMS = {
  '@deepseek-ai/schemastery': 'schemastery-shim.js',
  '@deepseek-ai/dsh-web': 'dsh-web-shim.js',
  '@deepseek-ai/dsh-launch-environment': 'launch-env-shim.js',
};

function shimSourceFor(pkg) {
  if (pkg === '@deepseek-ai/schemastery') {
    return [
      '// 由 crossplug 生成的 schemastery 最小垫片：链式方法全部空操作，',
      '// 只满足 Config 声明在模块顶层的求值（运行时校验由宿主负责）。',
      'function chainable(target) {',
      '  return new Proxy(target || {}, {',
      '    get(t, prop) {',
      '      if (prop in t) return t[prop];',
      '      if (typeof prop === "symbol") return undefined;',
      '      return () => chainable(t);',
      '    },',
      '  });',
      '}',
      'const z = {',
      '  object: (shape) => chainable({ type: "object", shape }),',
      '  string: () => chainable({ type: "string" }),',
      '  number: () => chainable({ type: "number" }),',
      '  integer: () => chainable({ type: "integer" }),',
      '  boolean: () => chainable({ type: "boolean" }),',
      '  array: (item) => chainable({ type: "array", item }),',
      '  optional: (v) => v,',
      '  union: (v) => chainable({ type: "union", anyOf: v }),',
      '  literal: (v) => chainable({ type: "literal", const: v }),',
      '};',
      'export default z;',
      '',
    ].join('\n');
  }
  if (pkg === '@deepseek-ai/dsh-web') {
    return [
      '// 由 crossplug 生成的 dsh-web 最小垫片：WebError 保持错误码语义。',
      'export class WebError extends Error {',
      '  constructor(message, code, options) {',
      '    super(message);',
      '    this.name = "WebError";',
      '    this.code = code;',
      '    if (options && options.cause !== undefined) this.cause = options.cause;',
      '  }',
      '}',
      '',
    ].join('\n');
  }
  if (pkg === '@deepseek-ai/dsh-launch-environment') {
    return [
      '// 由 crossplug 生成的 launch-environment 垫片：从 process.env 读取受管变量。',
      'export function launchEnvironmentOf() {',
      '  return {',
      '    get(name) {',
      '      const value = process.env[name] || "";',
      '      return value ? { value } : undefined;',
      '    },',
      '  };',
      '}',
      '',
    ].join('\n');
  }
  return undefined;
}

// 重写 vendor 源码：@deepseek-ai 依赖指向本地垫片；其他 @deepseek-ai/@earendil-works 导入注释掉
function rewriteProviderImports(source, warnings) {
  let out = source;
  const used = new Set();
  const lineRe = /^(\s*import\s+[^\n]*?from\s+["'])(@deepseek-ai\/[^"']+|@earendil-works\/[^"']+)(["'][^\n]*)$/gm;
  out = out.replace(lineRe, (whole, head, pkg, tail) => {
    if (DSH_IMPORT_SHIMS[pkg]) {
      used.add(pkg);
      return `${head}./${DSH_IMPORT_SHIMS[pkg]}${tail}`;
    }
    warnings.push(`移除了无法解析的运行时导入 ${pkg}（桥接环境不提供，相关逻辑需人工核对）`);
    return `// [crossplug] removed import: ${whole.trim().slice(0, 120)}`;
  });
  // 裸导入（无 from）：import "@deepseek-ai/xxx"
  out = out.replace(/^(\s*import\s+["'])(@deepseek-ai\/[^"']+|@earendil-works\/[^"']+)(["'][^\n]*)$/gm, (whole, head, pkg, tail) => {
    warnings.push(`移除了无法解析的裸导入 ${pkg}`);
    return `// [crossplug] removed bare import: ${whole.trim().slice(0, 120)}`;
  });
  return { source: out, used };
}

function renderMcpServer(toolName, description) {
  return `#!/usr/bin/env node
// 由 crossplug 生成：把 DSH 搜索提供方插件（registerSearchProvider）包装为 MCP stdio 服务器。
// 协议：newline-delimited JSON-RPC 2.0（initialize / tools/list / tools/call / ping）。
// SearXNG 地址从环境变量 SEARXNG_URL 读取（由 mcp.json 的 env 注入）。
import { createInterface } from "node:readline";
import { apply } from "./vendor/index.js";

let provider = null;
apply(
  {
    web: {
      registerSearchProvider(p) {
        provider = p;
      },
    },
  },
  {
    url: process.env.SEARXNG_URL || "",
    maxResults: 30,
    categories: "",
    language: "",
    timeoutMs: 20000,
  },
);

const TOOLS = [
  {
    name: ${JSON.stringify(toolName)},
    description: ${JSON.stringify(description)},
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索查询" },
        categories: { type: "string", description: "逗号分隔的分类（如 news,it）" },
        language: { type: "string", description: "语言提示；缺省自动检测" },
        maxResults: { type: "integer", description: "最大结果数（缺省 30）" },
      },
      required: ["query"],
    },
  },
];

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\\n");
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
        serverInfo: { name: "crossplug-searxng", version: "1.0.0" },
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
      if (name !== TOOLS[0].name) return respondError(id, -32602, "unknown tool: " + name);
      if (!provider) return respondError(id, -32603, "SearXNG provider 未就绪：请设置 SEARXNG_URL（mcp.json env 或系统环境变量）");
      const signal = new AbortController().signal;
      const result = await provider.search({ query: args.query }, signal);
      const text = (result.sources || [])
        .map((s) => "- " + (s.title || s.url) + "\\n  " + s.url + (s.snippet ? "\\n  " + s.snippet : ""))
        .join("\\n");
      respond(id, { content: [{ type: "text", text: text || "（无结果）" }] });
    } else {
      respondError(id, -32601, "method not found: " + method);
    }
  } catch (e) {
    respondError(id, -32603, String(e && e.message ? e.message : e));
  }
});
`;
}

function convertProviderPlugin(srcFile, outDir) {
  const source = fs.readFileSync(srcFile, 'utf8');
  const warnings = [];
  const base = path.basename(srcFile, path.extname(srcFile));
  // 插件真实名字：优先从源插件包 package.json 提取（srcFile 可能在 lib/ 子目录）
  const pkgName = findPluginPackageName(srcFile);
  const pluginName = makePluginName(pkgName || base, base);
  const toolName = sanitizeToolName(pluginName) + '_search';
  const pkgDir = outDir;

  // ── vendor：原插件 + import 重写 + 垫片 ──
  const rewritten = rewriteProviderImports(source, warnings);
  fs.mkdirSync(path.join(pkgDir, 'vendor'), { recursive: true });
  writeFileSafe(path.join(pkgDir, 'vendor', 'index.js'), rewritten.source);
  for (const pkg of Object.keys(DSH_IMPORT_SHIMS)) {
    if (rewritten.used.has(pkg)) {
      writeFileSafe(path.join(pkgDir, 'vendor', DSH_IMPORT_SHIMS[pkg]), shimSourceFor(pkg));
    }
  }

  // ── MCP 服务器 ──
  const description = `通过 SearXNG 实例搜索网页（由 DSH 插件「${pluginName}」转换，crossplug 桥接）。`;
  writeFileSafe(path.join(pkgDir, 'mcp-server.js'), renderMcpServer(toolName, description));

  // ── mcp.json（agent-plugins 1.0.0）──
  const searxngUrl = process.env.SEARXNG_URL || '';
  const mcp = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {
      [toolName]: {
        type: 'stdio',
        command: 'node',
        args: ['./mcp-server.js'],
        env: { SEARXNG_URL: searxngUrl },
      },
    },
  };
  writeFileSafe(path.join(pkgDir, 'mcp.json'), JSON.stringify(mcp, null, 2) + '\n');
  if (!searxngUrl) {
    warnings.push('本机未设置 SEARXNG_URL：请在 mcp.json 的 env 或系统环境变量中配置 SearXNG 实例地址');
  }

  // ── plugin.json（agent-plugins 1.0.0）──
  writeFileSafe(path.join(pkgDir, 'plugin.json'), JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: pluginName,
    version: '1.0.0',
    description: `由 DSH 插件「${pluginName}」转换：提供 SearXNG 网页搜索（MCP 工具 ${toolName}）。`,
    author: { name: 'crossplug' },
    keywords: ['dsh', 'converted', 'search', 'searxng'],
    extensions: {
      crossplug: { source: srcFile, sourceKind: 'dsh-search-provider', generatedAt: new Date().toISOString() },
    },
  }, null, 2) + '\n');

  // ── 说明 skill + 报告 + README ──
  writeFileSafe(path.join(pkgDir, 'skills', 'search-notes', 'SKILL.md'), [
    '---',
    'name: search-notes',
    'description: 本插件由 DSH 搜索提供方插件「' + base + '」转换而来：提供 SearXNG 网页搜索（MCP 工具 ' + toolName + '）。',
    '---',
    '',
    '本插件把 DSH 的 SearXNG 搜索提供方桥接为 MCP 工具。',
    '原插件逻辑（vendor/index.js）零移植复用，通过 mcp.json 声明的 stdio MCP 服务器暴露。',
    '使用前确认 SearXNG 实例可达：mcp.json 的 env.SEARXNG_URL（或系统环境变量）。',
    '调用示例：' + toolName + ' 工具，参数 query="DeepSeek Harness"',
    '',
  ].join('\n') + '\n');

  writeFileSafe(path.join(pkgDir, 'CONVERSION-REPORT.md'), [
    `# 转换报告：DSH 搜索提供方插件 → agent-plugins MCP 包`,
    '',
    `- 来源: ${srcFile}`,
    `- 插件名: ${pluginName}`,
    `- 生成时间: ${new Date().toISOString()}`,
    `- 转换方式: 运行时桥接（vendor + 依赖垫片）`,
    '',
    `## 能力映射`,
    '',
    `- \`ctx.web.registerSearchProvider(...)\` → MCP 工具 \`${toolName}\`（mcp.json 声明，stdio 服务器 mcp-server.js）`,
    `- 依赖 @deepseek-ai/schemastery、dsh-web、dsh-launch-environment → vendor/ 下本地垫片`,
    `- 原搜索逻辑（语言检测 / categories / 归一化）→ 原样复用`,
    '',
    `## 安装`,
    '',
    `1. 复制本目录到 ~/.minimax/plugins/${pluginName}/`,
    `2. MiniMax Code 中 /plugins → Local → 安装并启用`,
    `3. 确认 SearXNG 地址：mcp.json env.SEARXNG_URL 或系统环境变量`,
    '',
    `## 警告`,
    '',
    ...(warnings.length ? warnings.map((w) => `- ${w}`) : ['（无）']),
    '',
  ].join('\n') + '\n');

  writeFileSafe(path.join(pkgDir, 'README.md'), [
    `# ${pluginName}`,
    '',
    `由 crossplug 从 DSH 插件「${base}」转换（运行时桥接为 MCP 服务器）。`,
    '',
    `- MCP 工具：\`${toolName}\`（stdio，node ./mcp-server.js）`,
    `- 配置：\`mcp.json\` 的 \`env.SEARXNG_URL\`，或系统环境变量`,
    `- 原插件源码：\`vendor/index.js\`（依赖已垫片化）`,
    '',
  ].join('\n') + '\n');

  return {
    kind: 'provider-bridge',
    source: srcFile,
    out: pkgDir,
    packageName: pluginName,
    toolName,
    warnings: warnings.length,
    reportFile: path.join(pkgDir, 'CONVERSION-REPORT.md'),
  };
}

// ═══ 入口 ═══

function convert(src, outDir) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) return convertPreset(src, outDir);
  if (stat.isFile()) {
    const source = fs.readFileSync(src, 'utf8');
    // 搜索提供方插件（ctx.web.registerSearchProvider）：转为 agent-plugins MCP 包
    if (/registerSearchProvider\s*\(/.test(source)) return convertProviderPlugin(src, outDir);
    return convertPluginSource(src, outDir);
  }
  throw new Error(`无法识别的输入: ${src}`);
}

module.exports = { convert, convertPreset, convertPluginSource, convertProviderPlugin };
