// plugins/convert.js — DSH 侧插件转换桥（零 npm 依赖）
//
// 作为 agent preset 的本地插件行（name: ./plugins/convert.js）加载。
// 使用 node 内置模块与 DSH 的 ctx 服务（tools）注册两个模型工具：
//   - convert_plugin：双向转换插件
//   - convert_list：列出两侧插件
// 转换核心位于本 preset 目录的 core/ 下（由安装器复制）。

import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const CORE_RUN = path.join(SELF_DIR, '..', 'core', 'run.js');

function runCore(args, signal) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(CORE_RUN)) {
      reject(new Error(`转换核心缺失: ${CORE_RUN}（请重新运行 install --side dsh）`));
      return;
    }
    const child = spawn(process.execPath, [CORE_RUN, ...args, '--json'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const onAbort = () => { try { child.kill(); } catch { /* 忽略 */ } };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    child.on('error', (e) => reject(e));
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (code === 0) {
        try {
          resolve(JSON.parse(out));
        } catch (e) {
          reject(new Error('转换核心输出不是合法 JSON: ' + e.message + '\n' + out.slice(0, 500)));
        }
      } else {
        reject(new Error(err.trim() || `转换核心退出码 ${code}`));
      }
    });
  });
}

function textRender(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function toolDef(tools) {
  return {
    name: 'convert_plugin',
    description:
      '在 DSH 与 mcode（MiniMax Code / pi）之间转换插件。' +
      'direction=dsh2mcode：source 传 DSH agent preset 目录（含 preset.yml + agent.cordis.yml）或 DSH 插件源码文件（.js），' +
      '输出 mcode 插件包（package.json + extension.js + 转换报告）。' +
      'direction=mcode2dsh：source 传 pi extension 文件（.js/.ts）或 mcode 插件包目录，' +
      '输出自包含的 DSH agent preset（preset.yml + agent.cordis.yml + plugins/bridge.js + vendor/）。' +
      '转换是脚手架+映射：无法映射的能力生成带说明的桩，报告 CONVERSION-REPORT.md 记录每项结论。' +
      '可用 installSide=dsh|mcode 把转换结果直接安装到目标侧。',
    parameters: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['dsh2mcode', 'mcode2dsh'],
          description: '转换方向：dsh2mcode = DSH 插件转 mcode；mcode2dsh = mcode 插件转 DSH。',
        },
        source: {
          type: 'string',
          description: '源插件路径：DSH preset 目录 / DSH 插件源码文件 / pi extension 文件 / mcode 插件包目录。',
        },
        out: {
          type: 'string',
          description: '可选输出目录；缺省为 ./out/<方向>-<源名>。',
        },
        installSide: {
          type: 'string',
          enum: ['dsh', 'mcode', 'none'],
          description: '可选：转换后直接安装到目标侧（dsh = ~/.dsh/.agent-presets；mcode = ~/.pi/agent/extensions + ~/.minimax/settings.json）。',
        },
      },
      required: ['direction', 'source'],
    },
    output: {
      schema: {},
      render: textRender,
    },
    async execute(args, exec) {
      const direction = args.direction;
      const source = args.source;
      const out = args.out;
      const installSide = args.installSide || 'none';
      if (!direction || !source) {
        throw new Error('缺少 direction 或 source');
      }
      const coreArgs = [direction, source];
      if (out) coreArgs.push('--out', out);
      const conv = await runCore(coreArgs, exec.signal);
      let installed = null;
      if (installSide !== 'none') {
        installed = await runCore(['install', '--side', installSide, '--force'], exec.signal);
      }
      return { conversion: conv, installed };
    },
  };
}

function listDef() {
  return {
    name: 'convert_list',
    description:
      '列出 DSH 与 mcode 两侧的插件：DSH 侧为 ~/.dsh/.agent-presets 与部署自带 presets；' +
      'mcode 侧为 ~/.minimax/plugins 与 ~/.pi/agent/extensions。',
    parameters: {
      type: 'object',
      properties: {
        side: {
          type: 'string',
          enum: ['dsh', 'mcode', 'both'],
          description: '列出哪一侧；缺省 both。',
        },
      },
    },
    output: {
      schema: {},
      render: textRender,
    },
    async execute(args, exec) {
      const side = args.side || 'both';
      const result = {};
      if (side === 'dsh' || side === 'both') {
        const r = await runCore(['list', '--side', 'dsh'], exec.signal);
        result.dsh = r.plugins;
      }
      if (side === 'mcode' || side === 'both') {
        const r = await runCore(['list', '--side', 'mcode'], exec.signal);
        result.mcode = r.plugins;
      }
      return result;
    },
  };
}

export default {
  apply(ctx) {
    const tools = ctx.get('tools');
    if (tools === undefined) return;
    for (const def of [toolDef(), listDef()]) {
      try {
        tools.register(def);
      } catch (e) {
        console.error('[convert-bridge] 注册工具失败 ' + def.name + ': ' + e.message);
      }
    }
  },
};
