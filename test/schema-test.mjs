// test/schema-test.mjs — schema.js 的 StringEnum 生成与往返验证
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { jsonSchemaToTypeboxCode, typeboxToJsonSchema, INLINE_BRIDGE_HELPERS } = require('../core/schema.js');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✔ ' + msg); }
  else { failed++; console.error('  ✘ ' + msg); }
}

console.log('== dsh2mcode 方向：JSON Schema enum → typebox 代码 ==');
const code = jsonSchemaToTypeboxCode({ type: 'string', enum: ['a', 'b'], description: '模式' });
assert(code.includes('Type.StringEnum'), 'enum 生成 Type.StringEnum（实际: ' + code + '）');
assert(!code.includes('Type.Union') && !code.includes('Type.Literal'), '不再生成 Type.Union/Literal');
assert(code.includes('"a", "b"') || code.includes("'a', 'b'"), 'enum 值保留');
const codeDesc = jsonSchemaToTypeboxCode({ type: 'string', enum: ['x'], description: 'd' });
assert(codeDesc.includes('description: "d"'), 'description 保留（实际: ' + codeDesc + '）');

console.log('== mcode2dsh 方向：typebox StringEnum → JSON Schema enum ==');
const tbEnum = { type: 'String', anyOf: [{ const: 'fast' }, { const: 'slow' }], description: '模式' };
const js = typeboxToJsonSchema(tbEnum);
assert(js.type === 'string' && JSON.stringify(js.enum) === JSON.stringify(['fast', 'slow']), 'typebox StringEnum → {type:string, enum:[fast,slow]}（实际: ' + JSON.stringify(js) + '）');

console.log('== INLINE_BRIDGE_HELPERS（bridge.js 运行时）==');
const fn = new Function(INLINE_BRIDGE_HELPERS + '; return tbToJsonSchema;')();
const inline = fn(tbEnum);
assert(inline.type === 'string' && JSON.stringify(inline.enum) === JSON.stringify(['fast', 'slow']), 'inline tbToJsonSchema 同样提取 enum（实际: ' + JSON.stringify(inline) + '）');
const nested = fn({ type: 'Object', properties: { mode: tbEnum, plain: { type: 'String' } }, required: ['mode'] });
assert(nested.properties.mode.enum && !nested.properties.plain.enum, '嵌套对象中 enum 正确提取、普通 String 不受影响');

console.log('');
console.log(`结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
