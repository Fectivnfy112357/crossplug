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
    author: { name: 'dsh_to_mcode' },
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
    '本插件由 dsh_to_mcode 从 DSH agent preset 转换生成。',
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
    `由 DSH agent preset「${preset.name || id}」转换生成（dsh_to_mcode），agent-plugins.org 1.0.0 格式。`,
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

  // ── 生成 extension.js ──
  const lines = [];
  lines.push('// 由 DSH 插件源码转换生成 — 源: ' + srcFile);
  lines.push('// 生成时间: ' + new Date().toISOString());
  lines.push('// 转换器: dsh_to_mcode (core/dsh2mcode.js, plugin-source 模式)');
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
    `# 转换报告：DSH 插件源码 → pi extension`,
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
    tools: tools.length,
    events: events.length,
    warnings: warnings.length,
    reportFile: path.join(outDir, 'CONVERSION-REPORT.md'),
  };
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

// ═══ 入口 ═══

function convert(src, outDir) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) return convertPreset(src, outDir);
  if (stat.isFile()) return convertPluginSource(src, outDir);
  throw new Error(`无法识别的输入: ${src}`);
}

module.exports = { convert, convertPreset, convertPluginSource };
