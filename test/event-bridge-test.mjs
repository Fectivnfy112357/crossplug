// test/event-bridge-test.mjs — 验证 mcode2dsh 逆向事件桥接（session/event 分发 + system-prompt/assemble）
//
// 用法: node test/event-bridge-test.mjs [preset输出目录]
// 默认测试 out/test-preset-events（由 node core/run.js mcode2dsh examples/mcode-plugin-events --out out/test-preset-events 生成）。

import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const presetDir = process.argv[2] || path.join(process.cwd(), 'out', 'test-preset-events');
const bridgeFile = path.join(presetDir, 'plugins', 'bridge.js');
if (!fs.existsSync(bridgeFile)) {
  console.error('桥接文件不存在: ' + bridgeFile);
  console.error('请先运行: node core/run.js mcode2dsh examples/mcode-plugin-events --out out/test-preset-events');
  process.exit(1);
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✔ ' + msg); }
  else { failed++; console.error('  ✘ ' + msg); }
}

// ── 模拟 DSH ctx：tools / commands / on() 记录 ──
const registeredTools = new Map();
const registeredCommands = new Map();
const dshListeners = {}; // event -> [handler]

const mockTools = { register(def) { registeredTools.set(def.name, def); return () => registeredTools.delete(def.name); } };
const mockCommands = { register(def) { registeredCommands.set(def.name, def); return () => registeredCommands.delete(def.name); } };
const mockCtx = {
  get(name) {
    if (name === 'tools') return mockTools;
    if (name === 'commands') return mockCommands;
    return undefined;
  },
  on(event, handler) {
    (dshListeners[event] || (dshListeners[event] = [])).push(handler);
  },
};

// ── 加载桥接插件 ──
const mod = await import(pathToFileURL(bridgeFile).href);
const bridge = mod.default;
await bridge.apply(mockCtx);

// 全局计数器由 vendor 写入（globalThis.__bridgeTest）
globalThis.__bridgeTest = { turns: 0, toolCalls: 0, toolResults: 0 };

console.log('== 监听注册 ==');
assert(Array.isArray(dshListeners['system-prompt/assemble']) && dshListeners['system-prompt/assemble'].length === 1, 'system-prompt/assemble 监听已注册（before_agent_start → 1:1）');
assert(Array.isArray(dshListeners['session/event']) && dshListeners['session/event'].length === 1, 'session/event 监听已注册（turn_end/tool_call/tool_result 分发）');

console.log('== StringEnum 参数往返 ==');
assert(registeredTools.has('demo_enum'), 'StringEnum 工具 demo_enum 已注册');
const enumDef = registeredTools.get('demo_enum');
assert(
  enumDef.parameters && enumDef.parameters.type === 'object' && enumDef.parameters.properties.mode.type === 'string' && JSON.stringify(enumDef.parameters.properties.mode.enum) === JSON.stringify(['fast', 'slow']),
  'StringEnum 已转为 JSON Schema enum（mode.enum = [fast, slow]）',
);

console.log('== system-prompt/assemble 桥接 ==');
const assembly = { sections: [] };
const ctxStub = { scope: {} };
await dshListeners['system-prompt/assemble'][0](assembly, ctxStub, () => {});
assert(
  assembly.sections.some((s) => s.name.startsWith('mcode-bridge:') && s.text.includes('[event-bridge] injected prompt')),
  'before_agent_start 返回的 systemPrompt 已注入 assembly.sections（内容: ' + JSON.stringify(assembly.sections.map((s) => s.name)) + '）',
);

console.log('== session/event 分发 ==');
// DSH 权威事件形状：{ type, seq, time, data }（KNOWN_SESSION_EVENT_TYPES）
await dshListeners['session/event'][0]({ id: 's1' }, { type: 'turn/end', seq: 1, time: Date.now(), data: { turn: 3, reason: { kind: 'completed' } } });
assert(globalThis.__bridgeTest.turns === 1, 'turn/end → pi turn_end handler 已触发（turns=' + globalThis.__bridgeTest.turns + '）');

await dshListeners['session/event'][0]({ id: 's1' }, { type: 'tool/call', seq: 2, time: Date.now(), data: { turn: 3, step: 0, callId: 'c1', name: 'demo', arguments: '{"q":"x"}' } });
assert(globalThis.__bridgeTest.toolCalls === 1, 'tool/call → pi tool_call handler 已触发（toolCalls=' + globalThis.__bridgeTest.toolCalls + '）');
const lastCall = globalThis.__bridgeTest.lastToolCall;
assert(
  lastCall && lastCall.toolCallId === 'c1' && lastCall.toolName === 'demo' && JSON.stringify(lastCall.input) === JSON.stringify({ q: 'x' }),
  'tool_call 事件对象对齐 pi ToolCallEvent（{toolCallId, toolName, input}，input 为解析后对象）',
);

await dshListeners['session/event'][0]({ id: 's1' }, { type: 'tool/result', seq: 3, time: Date.now(), data: { turn: 3, step: 0, message: { role: 'tool', callId: 'c1', name: 'demo', content: [{ type: 'text', text: 'ok' }], isError: false } } });
assert(globalThis.__bridgeTest.toolResults === 1, 'tool/result → pi tool_result handler 已触发（toolResults=' + globalThis.__bridgeTest.toolResults + '）');
const lastRes = globalThis.__bridgeTest.lastToolResult;
assert(
  lastRes && lastRes.toolCallId === 'c1' && lastRes.toolName === 'demo' && lastRes.isError === false && Array.isArray(lastRes.content) && lastRes.content[0].text === 'ok',
  'tool_result 事件对象对齐 pi ToolResultEvent（{toolCallId, toolName, content, isError}，从 message 回溯）',
);

// 无关事件不误触发
await dshListeners['session/event'][0]({ id: 's1' }, { type: 'todo/write', seq: 4, time: Date.now(), data: { todos: [] } });
assert(globalThis.__bridgeTest.turns === 1 && globalThis.__bridgeTest.toolCalls === 1 && globalThis.__bridgeTest.toolResults === 1, '无关子事件（todo/write）不触发任何 pi handler');

console.log('== 报告 ==');
const report = fs.readFileSync(path.join(presetDir, 'CONVERSION-REPORT.md'), 'utf8');
assert(report.includes('before_agent_start') && report.includes('turn_end') && report.includes('tool_call') && report.includes('tool_result'), '报告列出全部桥接事件');

console.log('');
console.log(`结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);