// adapters/dsh-host/lib/index.js — DSH 侧插件转换桥（宿主组合插件）
//
// 本文件是 dsh-crossplug 宿主组合插件的**源码**，随 crossplug 项目维护。
// 安装：`node core/run.js install --side dsh-host [--profile web]` 会把它连同
// 转换核心（项目 core/）一起复制到 DSH profile 的 plugins/dsh-crossplug/，
// 并在 profile 的 cordis.patch.yml 中插入挂载行；重启 DSH 进程后生效。
//
// 插件为所有会话提供两个模型工具：
//   - convert_plugin：DSH ↔ mcode（MiniMax Code / pi）双向转换
//   - convert_list：列出两侧插件
//
// 转换核心位于插件目录的 core/ 下（安装器复制，自包含）。
// 子进程通过 ctx.subprocess 服务执行（与沙箱后端/权限模式无关）。

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const CORE_RUN = path.join(SELF_DIR, '..', 'core', 'run.js');

function textRender(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

export default {
  // 声明式硬依赖（与 dsh-web-search-searxng 的 inject: ['web'] 同款写法）：
  // cordis 在 tools/subprocess 就绪后才激活本 entry，不再依赖 ctx.get 猜测。
  inject: ['tools', 'subprocess'],
  apply(ctx) {
    const tools = ctx.tools;
    const subprocess = ctx.subprocess;
    console.error('[dsh-crossplug] apply: tools=' + (tools !== undefined) + ' subprocess=' + (subprocess !== undefined));

    // 定位转换核心：本插件自带的 core/ 优先；crossplug 预设若重新安装过则回退。
    async function corePath() {
      if (fs.existsSync(CORE_RUN)) return CORE_RUN;
      const presets = ctx.get('agentPresets');
      if (presets !== undefined) {
        try {
          const list = await presets.list();
          const cp = list.find((p) => p.id === 'crossplug');
          if (cp !== undefined) {
            const candidate = cp.path.replace(/agent\.cordis\.yml$/, 'core/run.js');
            if (fs.existsSync(candidate)) return candidate;
          }
        } catch (e) {
          console.error('[dsh-crossplug] preset roster 定位失败: ' + e.message);
        }
      }
      throw new Error('找不到转换核心 core/run.js（' + CORE_RUN + ' 不存在且 crossplug 预设未安装）');
    }

    // 会话工作目录：优先取调用 Agent 的 session.header.cwd，回退进程 cwd。
    function sessionCwd(exec) {
      const agent = exec !== undefined ? exec.agent : undefined;
      const session = agent !== undefined ? agent.session : undefined;
      const header = session !== undefined ? session.header : undefined;
      const cwd = header !== undefined ? header.cwd : undefined;
      if (typeof cwd === 'string' && cwd.length > 0) return cwd;
      return process.cwd();
    }

    async function runCore(args, signal, exec) {
      let nodePath;
      try {
        nodePath = await subprocess.resolveExecutable('node');
      } catch (e) {
        nodePath = await subprocess.resolveExecutable('node.exe');
      }
      const script = await corePath();
      const handle = subprocess.spawn({
        argv: [nodePath, script, ...args, '--json'],
        cwd: sessionCwd(exec),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 4 * 1024 * 1024, spill: { maxBytes: 64 * 1024 * 1024 } },
          stderr: { maxBytes: 1024 * 1024 },
        },
        graceMs: 3000,
        signal,
      });
      const outcome = await handle.done;
      const out = handle.collected.stdout !== undefined ? handle.collected.stdout.readFrom(0) : { text: '' };
      const err = handle.collected.stderr !== undefined ? handle.collected.stderr.readFrom(0) : { text: '' };
      if (outcome.exitCode !== 0) {
        throw new Error(err.text.trim() || '转换核心退出码 ' + outcome.exitCode);
      }
      try {
        return JSON.parse(out.text);
      } catch (e) {
        throw new Error('转换核心输出不是合法 JSON: ' + e.message + '\n' + out.text.slice(0, 500));
      }
    }

    function toolDef() {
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
              description: '可选输出目录；缺省为 ./out/<方向>-<源名>（相对会话工作区）。',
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
          if (!args.direction || !args.source) {
            throw new Error('缺少 direction 或 source');
          }
          const coreArgs = [args.direction, args.source];
          if (args.out) coreArgs.push('--out', args.out);
          const conversion = await runCore(coreArgs, exec.signal, exec);
          const installSide = args.installSide || 'none';
          let installed = null;
          if (installSide !== 'none') {
            installed = await runCore(['install', '--side', installSide, '--force'], exec.signal, exec);
          }
          return { conversion, installed };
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
            const r = await runCore(['list', '--side', 'dsh'], exec.signal, exec);
            result.dsh = r.plugins;
          }
          if (side === 'mcode' || side === 'both') {
            const r = await runCore(['list', '--side', 'mcode'], exec.signal, exec);
            result.mcode = r.plugins;
          }
          return result;
        },
      };
    }

    for (const def of [toolDef(), listDef()]) {
      try {
        tools.register(def);
      } catch (e) {
        console.error('[dsh-crossplug] 注册工具失败 ' + def.name + ': ' + e.message);
      }
    }
  },
};
