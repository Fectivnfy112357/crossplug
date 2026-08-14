#!/usr/bin/env node
// bin/convert.mjs — crossplug 用户友好 CLI
//
//   node bin/convert.mjs dsh2mcode <src> [--out <dir>] [--install <dsh|mcode>]
//   node bin/convert.mjs mcode2dsh <src> [--out <dir>] [--install <dsh>]
//   node bin/convert.mjs list [dsh|mcode]
//   node bin/convert.mjs install [dsh|mcode|dsh-host] [--force] [--profile <web|cc-tui|headless>]
//
// 等价于调用 core/run.js，只是输出更友好并支持 --install 一步到位。

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'run.js');

function runCore(args) {
  const r = spawnSync(process.execPath, [CORE, ...args, '--json'], { encoding: 'utf8' });
  let data = null;
  try {
    data = JSON.parse(r.stdout || '{}');
  } catch {
    data = { ok: false, error: (r.stderr || r.stdout || '未知错误').trim().slice(0, 2000) };
  }
  return { status: r.status, data };
}

const B = {
  ok: (s) => s,
  fail: (s) => s,
  dim: (s) => s,
  head: (s) => '\n' + s + '\n' + '='.repeat(Math.min(s.length, 60)),
};
try {
  const { default: chalk } = await import('chalk').catch(() => ({ default: null }));
  if (chalk) {
    B.ok = (s) => chalk.green(s);
    B.fail = (s) => chalk.red(s);
    B.dim = (s) => chalk.dim(s);
    B.head = (s) => chalk.bold.cyan('\n' + s);
  }
} catch { /* 无 chalk 时纯文本 */ }

function usage() {
  return `crossplug — DSH 插件 ↔ mcode（MiniMax Code / pi）插件双向转换

用法:
  convert dsh2mcode <DSH preset目录|插件源码文件> [--out <dir>] [--install mcode|dsh]
  convert mcode2dsh <pi extension文件|插件包目录> [--out <dir>] [--host] [--install dsh|dsh-host]
  convert list [dsh|mcode]
  convert install [dsh|mcode|dsh-host] [--force] [--profile <web|cc-tui|headless>] [--src <host转换产物目录>]

示例:
  convert dsh2mcode ~/.dsh/.agent-presets/my-preset --install mcode
  convert mcode2dsh ./examples/mcode-plugin --out ./out/my-preset
  convert list
`;
}

function printConversion(r) {
  if (!r.data.ok) {
    console.log(B.fail('✖ 转换失败: ' + r.data.error));
    process.exitCode = 1;
    return false;
  }
  const d = r.data;
  console.log(B.ok('✔ 转换完成'));
  console.log('  来源: ' + B.dim(d.source));
  console.log('  输出: ' + B.dim(d.out));
  if (d.presetName) console.log('  名称: ' + d.presetName);
  if (d.packageName) console.log('  包名: ' + d.packageName);
  if (d.kind === 'mcode-extension') {
    console.log(`  识别: ${d.tools} 工具 / ${d.commands} 命令 / ${d.events} 事件 / ${d.warnings} 警告`);
  } else if (d.rows !== undefined) {
    console.log(`  识别: ${d.rows} 行 → ${d.tools} 桩工具 / ${d.commands} 桩命令 / ${d.notes} 说明`);
  }
  if (d.reportFile) console.log('  报告: ' + B.dim(d.reportFile));
  return true;
}

function printInstall(r) {
  if (!r.data.ok) {
    console.log(B.fail('✖ 安装失败: ' + r.data.error));
    process.exitCode = 1;
    return;
  }
  const d = r.data;
  const label = d.side === 'dsh' ? 'DSH' : d.side === 'dsh-host' ? 'DSH(宿主组合)' : 'mcode';
  console.log(B.ok(`✔ 已安装到 ${label}`));
  for (const f of d.files) console.log('  - ' + f);
  console.log('  目录: ' + B.dim(d.target || d.extDir));
  if (d.settingsFile) console.log('  settings: ' + B.dim(d.settingsFile));
  if (d.patchFile) console.log('  patch: ' + B.dim(d.patchFile) + `（${d.patchAction}）`);
  console.log('  下一步: ' + B.dim(d.next));
}

function printList(r) {
  if (!r.data.ok) {
    console.log(B.fail('✖ 列举失败: ' + r.data.error));
    process.exitCode = 1;
    return;
  }
  for (const side of ['dsh', 'mcode']) {
    const k = side === 'dsh' ? 'dsh' : 'mcode';
    if (!r.data.plugins && r.data[k]) {
      const list = r.data[k] || [];
      console.log(B.head(`【${side === 'dsh' ? 'DSH' : 'mcode'}】${list.length} 个插件`));
      for (const p of list) console.log(`  ${p.id}  ${B.dim('(' + p.scope + ')')}  ${p.dir}`);
    }
  }
}

const [cmd, ...rest] = process.argv.slice(2);

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(usage());
  process.exit(0);
}

try {
  if (cmd === 'dsh2mcode' || cmd === 'mcode2dsh') {
    const src = rest[0];
    if (!src) {
      console.log(B.fail('缺少源路径'));
      process.exit(1);
    }
    const outIdx = rest.indexOf('--out');
    const out = outIdx >= 0 ? rest[outIdx + 1] : undefined;
    const installIdx = rest.indexOf('--install');
    const installSide = installIdx >= 0 ? rest[installIdx + 1] : undefined;
    const coreArgs = [cmd, src];
    if (out) coreArgs.push('--out', out);
    // mcode2dsh --host：输出宿主组合插件（普通插件，所有会话可用）
    if (cmd === 'mcode2dsh' && rest.includes('--host')) coreArgs.push('--host');
    const r = runCore(coreArgs);
    if (printConversion(r) && installSide) {
      // 把转换产物的实际输出目录传给 install（让 install 装这个目录而不是 crossplug 自身）
      const installArgs = ['install', '--side', installSide, '--force'];
      if (r.data && r.data.out) installArgs.push('--src', r.data.out);
      const ir = runCore(installArgs);
      printInstall(ir);
    }
  } else if (cmd === 'list') {
    const side = rest[0] || 'both';
    if (side === 'both') {
      const rd = runCore(['list', '--side', 'dsh']);
      const rm = runCore(['list', '--side', 'mcode']);
      printList(rd);
      printList(rm);
    } else {
      const r = runCore(['list', '--side', side]);
      // run.js 的 list 直接返回 plugins 数组
      if (r.data.ok) {
        console.log(B.head(`【${side === 'dsh' ? 'DSH' : 'mcode'}】${r.data.plugins.length} 个插件`));
        for (const p of r.data.plugins) console.log(`  ${p.id}  ${B.dim('(' + p.scope + ')')}  ${p.dir}`);
      } else {
        console.log(B.fail('✖ ' + r.data.error));
        process.exitCode = 1;
      }
    }
  } else if (cmd === 'install') {
    const side = rest[0] || 'both';
    const force = rest.includes('--force');
    const profileIdx = rest.indexOf('--profile');
    const profile = profileIdx >= 0 ? rest[profileIdx + 1] : undefined;
    for (const s of side === 'both' ? ['dsh', 'mcode'] : [side]) {
      const args = ['install', '--side', s, ...(force ? ['--force'] : [])];
      if (profile) args.push('--profile', profile);
      const r = runCore(args);
      printInstall(r);
    }
  } else {
    console.log(usage());
    process.exit(1);
  }
} catch (e) {
  console.log(B.fail('✖ ' + e.message));
  process.exit(1);
}
