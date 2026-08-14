// 对照实验：原 DSH 插件（vendor/dsh-plugin.js）直接跑 auto-retain，验证 hindsight 服务端行为
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const vendorFile = path.resolve('out/hindsight-host/vendor/dsh-plugin.js');
const mod = await import(pathToFileURL(vendorFile).href);
const plugin = mod.default;

const listeners = {};
const mockCtx = {
  get(name) {
    if (name === 'tools') return { register() {} };
    if (name === 'agents') return { currentInitiator: () => null };
    return undefined;
  },
  on(event, handler) { (listeners[event] || (listeners[event] = [])).push(handler); },
  effect() {},
};
plugin.apply(mockCtx, {});

console.log('原插件注册事件:', Object.keys(listeners).join(', '));

const session = {
  id: 'crossplug-original-control',
  deriveMessages: () => [
    { role: 'user', content: [{ type: 'text', text: '[原插件对照] 用户的测试消息，可删除' }] },
    { role: 'assistant', content: [{ type: 'text', text: '[原插件对照] 助手的测试回复，可删除' }] },
  ],
};
const handler = listeners['session/event'][0];
for (let i = 1; i <= 10; i++) {
  handler(session, { type: 'turn/end', seq: i, time: Date.now(), data: { turn: i, reason: { kind: 'completed' } } });
}
console.log('10 轮已触发，等待 15s…');
await new Promise((r) => setTimeout(r, 15000));

// recall 查询
for (let attempt = 1; attempt <= 3; attempt++) {
  const res = await fetch('http://textvision.top:9600/v1/default/banks/hermes-agent/memories/recall', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: '原插件对照', budget: 'medium', max_tokens: 2000, min_scores: { final: 0 } }),
  });
  const parsed = await res.json();
  const results = parsed.results || [];
  const hit = results.some((r) => r && r.text && r.text.includes('[原插件对照]'));
  console.log('attempt ' + attempt + ': results=' + results.length + ' hit=' + hit);
  if (hit) break;
  await new Promise((r) => setTimeout(r, 5000));
}
