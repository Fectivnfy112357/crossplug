// extension.js — mcode（MiniMax Code / pi）侧插件转换桥
//
// 以 pi extension 形式安装（~/.pi/agent/extensions/convert-bridge/ 或
// MiniMax Code settings.json 的 extensions 数组）。
// 提供三个命令：
//   /convert-dsh    <DSH preset目录或插件源码文件> [输出目录]
//   /convert-mcode  <pi extension文件或插件包目录> [输出目录]
//   /convert-list   [dsh|mcode]
// 转换核心位于本目录的 core/ 下（由安装器复制），零 npm 依赖。

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const CORE_RUN = path.join(SELF_DIR, 'core', 'run.js');

function runCore(args) {
  if (!fs.existsSync(CORE_RUN)) {
    throw new Error(`转换核心缺失: ${CORE_RUN}（请重新运行 install --side mcode）`);
  }
  const r = execFileSync(process.execPath, [CORE_RUN, ...args, '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(r);
}

function parseArgs(input) {
  return String(input || '')
    .split(/\s+/)
    .filter(Boolean);
}

export default function (pi) {
  pi.registerCommand('convert-dsh', {
    description:
      '把 DSH 插件转换为 mcode 插件包。用法: /convert-dsh <DSH preset目录或插件源码文件> [输出目录]',
    handler: async (args, ctx) => {
      const parts = parseArgs(args);
      if (!parts[0]) {
        ctx.ui.notify('用法: /convert-dsh <DSH preset目录或插件源码文件> [输出目录]', 'error');
        return;
      }
      try {
        const cli = ['dsh2mcode', parts[0]];
        if (parts[1]) cli.push('--out', parts[1]);
        const r = runCore(cli);
        ctx.ui.notify(`转换完成 → ${r.out}（工具 ${r.tools ?? 0}，命令 ${r.commands ?? 0}，详见 CONVERSION-REPORT.md）`, 'info');
      } catch (e) {
        ctx.ui.notify('转换失败: ' + e.message, 'error');
      }
    },
  });

  pi.registerCommand('convert-mcode', {
    description:
      '把 mcode 插件转换为 DSH agent preset。用法: /convert-mcode <pi extension文件或插件包目录> [输出目录]',
    handler: async (args, ctx) => {
      const parts = parseArgs(args);
      if (!parts[0]) {
        ctx.ui.notify('用法: /convert-mcode <pi extension文件或插件包目录> [输出目录]', 'error');
        return;
      }
      try {
        const cli = ['mcode2dsh', parts[0]];
        if (parts[1]) cli.push('--out', parts[1]);
        const r = runCore(cli);
        ctx.ui.notify(`转换完成 → ${r.out}（preset id: ${r.presetId}，工具 ${r.tools}，命令 ${r.commands}）`, 'info');
      } catch (e) {
        ctx.ui.notify('转换失败: ' + e.message, 'error');
      }
    },
  });

  pi.registerCommand('convert-list', {
    description: '列出 DSH 与 mcode 两侧的插件。用法: /convert-list [dsh|mcode]',
    handler: async (args, ctx) => {
      const parts = parseArgs(args);
      const side = parts[0] || 'both';
      try {
        const out = [];
        if (side === 'dsh' || side === 'both') {
          const r = runCore(['list', '--side', 'dsh']);
          out.push(`DSH（${r.plugins.length}）: ` + r.plugins.map((p) => p.id).join(', '));
        }
        if (side === 'mcode' || side === 'both') {
          const r = runCore(['list', '--side', 'mcode']);
          out.push(`mcode（${r.plugins.length}）: ` + r.plugins.map((p) => p.id).join(', '));
        }
        ctx.ui.notify(out.join(' | '), 'info');
      } catch (e) {
        ctx.ui.notify('列举失败: ' + e.message, 'error');
      }
    },
  });
}
