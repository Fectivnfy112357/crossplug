// test/hindsight-roundtrip-test.mjs — 端到端验证 mcode hindsight → DSH 往返转换
//
// 用法: node test/hindsight-roundtrip-test.mjs [preset输出目录]
// 默认 out/hindsight-rt（由 node core/run.js mcode2dsh ~/.pi/agent/extensions/hindsight-client --out out/hindsight-rt 生成）
// 会真实调用 hindsight 服务（textvision.top:9600，vendor 内原逻辑）。

import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const presetDir = process.argv[2] || path.join(process.cwd(), 'out', 'hindsight-rt');
// 兼容两种产物：preset 模式（plugins/bridge.js）与 host 模式（lib/index.js）
const bridgeFile = path.join(presetDir, 'lib', 'index.js');
const altBridgeFile = path.join(presetDir, 'plugins', 'bridge.js');
if (!fs.existsSync(bridgeFile) && !fs.existsSync(altBridgeFile)) {
  console.error('桥接文件不存在: ' + bridgeFile);
  process.exit(1);
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✔ ' + msg); }
  else { failed++; console.error('  ✘ ' + msg); }
}

// ── 模拟 DSH ctx ──
const registeredTools = new Map();
const registeredCommands = new Map();
const dshListeners = {};
const mockTools = { register(def) { registeredTools.set(def.name, def); return () => registeredTools.delete(def.name); } };
const mockCommands = { register(def) { registeredCommands.set(def.name, def); return () => registeredCommands.delete(def.name); } };
const mockCtx = {
  get(name) {
    if (name === 'tools') return mockTools;
    if (name === 'commands') return mockCommands;
    return undefined;
  },
  on(event, handler) { (dshListeners[event] || (dshListeners[event] = [])).push(handler); },
};

const mod = await import(pathToFileURL(fs.existsSync(bridgeFile) ? bridgeFile : altBridgeFile).href);
await mod.default.apply(mockCtx);

console.log('== 工具注册 ==');
assert(registeredTools.has('hindsight_recall'), 'hindsight_recall 已注册');
assert(registeredTools.has('hindsight_retain'), 'hindsight_retain 已注册');
const recallDef = registeredTools.get('hindsight_recall');
assert(recallDef.parameters && recallDef.parameters.type === 'object' && recallDef.parameters.properties.query && recallDef.parameters.properties.query.type === 'string' && (recallDef.parameters.required || []).includes('query'), 'hindsight_recall 参数 schema（query: string, required）');
assert(typeof recallDef.execute === 'function', 'execute 可调用');

console.log('== 真实执行：hindsight_recall（连 textvision.top:9600）==');
try {
  const res = await recallDef.execute({ query: '用户最近的任务和偏好' }, { callId: 'rt1', signal: undefined });
  const text = res && res.content && res.content[0] ? res.content[0].text : '';
  assert(typeof text === 'string' && text.length > 0, 'recall 返回内容（长度 ' + text.length + '，前 80 字: ' + text.slice(0, 80).replace(/\n/g, ' ') + '）');
  console.log('  召回全文预览: ' + text.slice(0, 300).replace(/\n/g, '\n  '));
} catch (e) {
  assert(false, 'recall 执行失败: ' + (e && e.message ? e.message : String(e)));
}

console.log('== 事件桥接：system-prompt/assemble → 记忆注入 ==');
const assembly = { sections: [] };
await dshListeners['system-prompt/assemble'][0](assembly, { scope: {} }, () => {});
assert(assembly.sections.length > 0, 'assembly.sections 已注入记忆段落（' + assembly.sections.length + ' 段）');
if (assembly.sections.length > 0) {
  const s = assembly.sections[0];
  console.log('  段落名: ' + s.name + '，文本前 120 字: ' + String(s.text).slice(0, 120).replace(/\n/g, '\n  '));
  assert(s.name.startsWith('mcode-bridge:'), '段落名带 mcode-bridge: 前缀');
  assert(String(s.text).length > 0, '段落文本非空');
}

console.log('== vendor 自包含 ==');
assert(fs.existsSync(path.join(presetDir, 'vendor', 'dsh-plugin.js')), 'vendor/dsh-plugin.js（原 DSH 插件源码）存在');
assert(fs.existsSync(path.join(presetDir, 'vendor', 'typebox-shim.js')), 'vendor/typebox-shim.js 存在');

console.log('');
console.log(`结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);