// test/bridge-test.mjs — 端到端验证 mcode2dsh 生成的桥接 preset
//
// 用法: node test/bridge-test.mjs [preset输出目录]
// 默认测试 out/test-preset（由 `node core/run.js mcode2dsh examples/mcode-plugin --out out/test-preset` 生成）。

import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const presetDir = process.argv[2] || path.join(process.cwd(), 'out', 'test-preset');
const bridgeFile = path.join(presetDir, 'plugins', 'bridge.js');
if (!fs.existsSync(bridgeFile)) {
  console.error('桥接文件不存在: ' + bridgeFile);
  console.error('请先运行: node core/run.js mcode2dsh examples/mcode-plugin --out out/test-preset');
  process.exit(1);
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log('  ✔ ' + msg);
  } else {
    failed++;
    console.error('  ✘ ' + msg);
  }
}

// ── 模拟 DSH ctx ──
const registeredTools = new Map();
const registeredCommands = new Map();
const calls = [];

const mockTools = {
  register(def) {
    registeredTools.set(def.name, def);
    return () => registeredTools.delete(def.name);
  },
};
const mockCommands = {
  register(def) {
    registeredCommands.set(def.name, def);
    return () => registeredCommands.delete(def.name);
  },
};
const mockCtx = {
  get(name) {
    calls.push(name);
    if (name === 'tools') return mockTools;
    if (name === 'commands') return mockCommands;
    return undefined;
  },
};

// ── 加载桥接插件 ──
const mod = await import(pathToFileURL(bridgeFile).href);
const bridge = mod.default;
await bridge.apply(mockCtx);

console.log('== 注册结果 ==');
assert(registeredTools.has('demo_search'), '工具 demo_search 已注册');
assert(registeredTools.has('demo_ping'), '工具 demo_ping 已注册');
assert(registeredCommands.has('demo-hello'), '命令 demo-hello 已注册');
assert(registeredTools.size === 2, '工具总数 = 2（实际 ' + registeredTools.size + '）');

console.log('== schema 转换 ==');
const searchDef = registeredTools.get('demo_search');
assert(
  searchDef.parameters && searchDef.parameters.type === 'object' && searchDef.parameters.properties.keyword.type === 'string' && searchDef.parameters.properties.limit.type === 'integer',
  'demo_search 参数已从 typebox 转为 JSON Schema（keyword: string, limit: integer）',
);
assert(searchDef.output && typeof searchDef.output.render === 'function', 'output.render 存在');

console.log('== 执行桥接 ==');
const result = await searchDef.execute({ keyword: '测试', limit: 5 }, { callId: 'c1', signal: undefined });
assert(
  result && Array.isArray(result.content) && result.content[0].text.includes('演示搜索结果：测试'),
  'execute 桥接调用原 pi 逻辑成功（内容: ' + JSON.stringify(result.content[0].text) + '）',
);
assert(result.details && result.details.keyword === '测试', 'details 透传成功');

const pingResult = await registeredTools.get('demo_ping').execute({}, { callId: 'c2', signal: undefined });
assert(pingResult.content[0].text === 'pong', 'demo_ping 执行成功');

console.log('== 命令桥接 ==');
const cmdDef = registeredCommands.get('demo-hello');
assert(cmdDef.description.includes('演示命令'), '命令描述透传');
// 原 pi handler 通过 ctx.ui.notify 输出（无返回值）→ 结果应为 success，文本可为空
const cmdOut = await cmdDef.handler({ rawInput: ' 桥接测试 ' });
assert(cmdOut.kind === 'success', '命令 handler 桥接成功（kind=success，输出经 ui.notify，见上方日志）');

console.log('== vendor 重写 ==');
const vendorSrc = fs.readFileSync(path.join(presetDir, 'vendor', 'extension.js'), 'utf8');
assert(vendorSrc.includes('./typebox-shim.js'), 'vendor extension.js 的 typebox 导入已重写为本地垫片');
assert(fs.existsSync(path.join(presetDir, 'vendor', 'typebox-shim.js')), 'typebox 垫片文件存在');

console.log('');
console.log(`结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
