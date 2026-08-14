// install.js — 把转换器适配器安装到 DSH 或 mcode（零依赖）

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.join(REPO_ROOT, 'adapters');
const CORE_DIR = __dirname;

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
function minimaxHome() {
  return path.join(os.homedir(), '.minimax');
}
function piHome() {
  return path.join(os.homedir(), '.pi');
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

// ── 安装到 DSH：~/.dsh/.agent-presets/<presetId>/ ──

function installDsh(opts = {}) {
  const presetId = opts.presetId || 'crossplug';
  const target = path.join(dshHome(), '.agent-presets', presetId);
  if (fs.existsSync(target) && !opts.force) {
    throw new Error(`目标已存在（使用 --force 覆盖）: ${target}`);
  }
  const srcPreset = path.join(ADAPTERS_DIR, 'dsh');
  if (!fs.existsSync(path.join(srcPreset, 'preset.yml'))) {
    throw new Error(`适配器缺失: ${path.join(srcPreset, 'preset.yml')}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  copyDir(srcPreset, target);
  copyDir(CORE_DIR, path.join(target, 'core'));
  return {
    ok: true,
    side: 'dsh',
    presetId,
    target,
    files: ['preset.yml', 'agent.cordis.yml', 'plugins/convert.js', 'core/'],
    next: '重启 DSH 会话或在启动器中选择该 preset；或在本会话中直接使用转换工具。',
  };
}

// ── 安装到 mcode：agent-plugins 插件（~/.minimax/plugins/crossplug/）+ pi extension ──

function installMcode(opts = {}) {
  const extName = opts.extName || 'crossplug';
  const srcExt = path.join(ADAPTERS_DIR, 'mcode');
  if (!fs.existsSync(path.join(srcExt, 'extension.js'))) {
    throw new Error(`适配器缺失: ${path.join(srcExt, 'extension.js')}`);
  }
  const installed = [];

  // 1) agent-plugins 格式插件（MCode /plugins 的 Local 标签页可见，可安装/启用）
  const pluginDir = opts.pluginDir || path.join(minimaxHome(), 'plugins', extName);
  if (fs.existsSync(pluginDir) && !opts.force) {
    throw new Error(`MCode 插件目录已存在（使用 --force 覆盖）: ${pluginDir}`);
  }
  fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const f of ['plugin.json', 'extension.js']) {
    const s = path.join(srcExt, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(pluginDir, f));
  }
  copyDir(path.join(srcExt, 'skills'), path.join(pluginDir, 'skills'));
  copyDir(CORE_DIR, path.join(pluginDir, 'core'));
  installed.push(`插件包: ${pluginDir}（/plugins → Local 可见）`);

  // 2) pi extension（~/.pi/agent/extensions/ 或自定义目录）+ settings.json
  const extDir = opts.extDir || path.join(piHome(), 'agent', 'extensions', extName);
  fs.mkdirSync(path.dirname(extDir), { recursive: true });
  if (fs.existsSync(extDir) && !opts.force) {
    throw new Error(`pi 扩展目录已存在（使用 --force 覆盖）: ${extDir}`);
  }
  fs.rmSync(extDir, { recursive: true, force: true });
  copyDir(srcExt, extDir);
  copyDir(CORE_DIR, path.join(extDir, 'core'));
  fs.rmSync(path.join(extDir, 'plugin.json'), { force: true }); // pi 侧不需要 manifest
  fs.rmSync(path.join(extDir, 'skills'), { recursive: true, force: true });
  installed.push(`pi extension: ${extDir}`);

  // 写入 MiniMax Code 的 settings.json（extensions 数组），若存在
  const mmSettings = path.join(minimaxHome(), 'settings.json');
  let settings = {};
  if (fs.existsSync(mmSettings)) {
    try { settings = JSON.parse(fs.readFileSync(mmSettings, 'utf8')); } catch { settings = {}; }
  }
  const extFile = path.join(extDir, 'extension.js');
  const extList = Array.isArray(settings.extensions) ? settings.extensions : [];
  if (!extList.includes(extFile)) extList.push(extFile);
  settings.extensions = extList;
  fs.mkdirSync(minimaxHome(), { recursive: true });
  fs.writeFileSync(mmSettings, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  installed.push(`settings: ${mmSettings}`);

  return {
    ok: true,
    side: 'mcode',
    extName,
    extDir,
    pluginDir,
    settingsFile: mmSettings,
    files: installed,
    next: '在 MiniMax Code 中打开 /plugins → Local 标签页，安装 crossplug 插件（Enter），Ctrl+R 刷新；pi 侧命令 /convert-dsh 与 /convert-mcode 需重启或 /reload。',
  };
}

// 把插件包内的 skills/ 注册为 MiniMax Code 用户技能（~/.minimax/skills/<name>/），
// 使 /技能名 作为斜杠命令可用（MCode 会把 skill 命令作为消息交给 agent 执行）。
function registerPluginSkills(pluginDir) {
  const skillsSrc = path.join(pluginDir, 'skills');
  if (!fs.existsSync(skillsSrc)) return { registered: [], skipped: [] };
  const userSkills = path.join(minimaxHome(), 'skills');
  fs.mkdirSync(userSkills, { recursive: true });
  const registered = [];
  const skipped = [];
  for (const child of fs.readdirSync(skillsSrc, { withFileTypes: true })) {
    if (!child.isDirectory()) continue;
    const name = String(child.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || child.name;
    const target = path.join(userSkills, name);
    if (fs.existsSync(target)) {
      skipped.push(name);
      continue;
    }
    copyDir(path.join(skillsSrc, child.name), target);
    registered.push(name);
  }
  return { registered, skipped };
}

module.exports = { installDsh, installMcode, registerPluginSkills, dshHome, minimaxHome, piHome };
