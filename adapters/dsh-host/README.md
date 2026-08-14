# adapters/dsh-host — DSH 宿主组合插件（dsh-crossplug）

把插件转换桥作为 **DSH 宿主组合插件**安装：`convert_plugin` / `convert_list`
工具常驻 DSH 进程，**所有会话**可用，不依赖任何 agent preset。

## 安装（一条命令）

```bash
node core/run.js install --side dsh-host [--profile web] [--force]
```

安装器执行：

1. 复制 `lib/`、`package.json`、`README.md` 到
   `~/.dsh/profiles/<profile>/plugins/dsh-crossplug/`
2. 复制项目 `core/` 到插件目录（自包含转换引擎）
3. 写入 `core/package.json`（`type: commonjs`，与插件 ESM 隔离）
4. 在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 追加挂载行（幂等，已存在则跳过）

改完**重启 DSH 进程**生效。

## 卸载

```bash
# 手动两步：
# 1. 删除 ~/.dsh/profiles/<profile>/plugins/dsh-crossplug/
# 2. 从 ~/.dsh/profiles/<profile>/cordis.patch.yml 删除 dsh-crossplug 的 insert 块
```

## 维护

- 插件源码即本目录 `lib/index.js`；改完重新执行安装命令并重启。
- 转换引擎始终取自项目 `core/`（安装时复制），单点维护。
