# antigravity-uipatch

面向 Linux x86-64 版 **Antigravity 桌面端**的零依赖前端解锁与增强工具。

- 补齐企业网关模式下被隐藏的原生工作台界面，恢复 `Extensions`、Git Diff 审查、PDF / Notebook 预览、内置浏览器、快捷键自定义与生成式 UI 等受实验表门控的功能。
- 开放 `Settings -> Developer` 实验开关面板并修复候选框样式与滚动问题，开关微调实时生效并持久化保存于 `~/.config/Antigravity/app_storage.json`。
- 在输入框右下角新增上下文用量与输出速率指示器，可查看上下文构成与单轮 / 全会话推理遥测（面板结构与各指标说明见 [《原理与使用指南》](docs/overview-and-guide.md)）。
- 仅需 Node.js `>= 18.3` 标准库，**不修改 `language_server` 二进制**（可与 [`antigravity-context-unlock`](https://github.com/MatrixC7/antigravity-context-unlock) 共存），不传入环境变量即按原厂界面启动。

---

## 快速开始

### 1. 自检、安装与验证

```bash
git clone https://github.com/MatrixC7/antigravity-uipatch.git ~/antigravity-uipatch
cd ~/antigravity-uipatch

# 1. 只读自检（校验归档完整性、补丁锚点与语法解析，不修改任何文件）
node antigravity_uipatch.mjs self-test

# 2. 安装补丁（若 /opt/Antigravity 归属当前用户可去掉 sudo 与 --user "$USER"）
sudo node antigravity_uipatch.mjs install --user "$USER"

# 3. 验证安装状态（确认输出 PATCHED、pairs: yes、align: matches）
node antigravity_uipatch.mjs verify
```

### 2. 传入环境变量启动

`install` **不会自动修改你的 `.desktop` 启动器文件**，需通过环境变量 `AGY_UI_BUNDLE` 启用外置修补 UI（不传该变量则运行原厂内置 UI）：

- **终端启动**
  ```bash
  AGY_UI_BUNDLE="$HOME/.local/share/antigravity-externalui" antigravity
  ```
- **桌面图标（`.desktop` 文件）启动**
  - 编辑 `~/.local/share/applications/antigravity.desktop` 中的 `Exec=` 行（`.desktop` 不展开 `$HOME`，请填写绝对路径；文件不存在时的创建步骤见 [《CLI 命令参考、安全机制与支持契约》](docs/cli-and-support-scope.md)）：
  ```ini
  Exec=env AGY_UI_BUNDLE=/home/<你的用户名>/.local/share/antigravity-externalui /usr/bin/antigravity %U
  ```

---

## 日常升级、还原与命令速查

软件包升级 `antigravity` 后，执行一次同步即可更新外置 UI（保留 `app_storage.json` 中的全部开关与指示器偏好）：

```bash
# 升级后一键同步
sudo node ~/antigravity-uipatch/antigravity_uipatch.mjs sync --user "$USER"

# 卸载还原为原版 app.asar（若手动改过 .desktop 可自行删去环境变量）
sudo node ~/antigravity-uipatch/antigravity_uipatch.mjs restore --user "$USER"
```

<details>
<summary><b>可选：配置 Arch Linux / Pacman 升级自动同步 Hook</b></summary>

将脚本入口与 `lib/` 模块安装至 `root:root` 只读目录并生成 `PostTransaction` Hook，此后 `pacman -Syu` 升级 `antigravity` 时将自动完成同步：

```bash
sudo install -D -o root -g root -m 0755 \
  ~/antigravity-uipatch/antigravity_uipatch.mjs \
  /usr/local/share/antigravity-uipatch/antigravity_uipatch.mjs
sudo install -d -o root -g root -m 0755 /usr/local/share/antigravity-uipatch/lib
sudo install -o root -g root -m 0644 \
  ~/antigravity-uipatch/lib/*.mjs \
  /usr/local/share/antigravity-uipatch/lib/

sudo node /usr/local/share/antigravity-uipatch/antigravity_uipatch.mjs pacman-hook \
  --user "$USER" \
  --script-path /usr/local/share/antigravity-uipatch/antigravity_uipatch.mjs \
  --write /etc/pacman.d/hooks/99-antigravity-uipatch.hook
```

</details>

| 子命令 | 用途说明 |
|---|---|
| `self-test` | 只读校验归档完整性、补丁锚点与语法解析 |
| `install --user "$USER"` | 备份并向 `app.asar` 注入惰性钩子，提取并修补外置 UI |
| `sync --user "$USER"` | 软件包升级后刷新备份、重注钩子并同步外置 UI |
| `verify` | 只读检查构建对齐、配对备份与外置 UI 完整性 |
| `repair` | 不触碰 `app.asar`，仅重新提取并修补外置 UI |
| `restore --user "$USER"` | 经配对校验后原子还原原版 `app.asar` |
| `extract <dir>` | 将未修补的原厂前端资源导出至新建或空目录 |
| `pacman-hook --user "$USER" --script-path <路径> --write <Hook路径>` | 生成并写入 Pacman `PostTransaction` 自动同步 Hook |

所有子命令均支持 `--dry-run` 零写入预演；全部选项、验证工具（`verify_live.mjs`、`tools/inspect_flags.mjs`）与离线单测见 [《CLI 命令参考、安全机制与支持契约》](docs/cli-and-support-scope.md)。

---

## 兼容性

- **适用范围**：Linux x86-64 版 Antigravity 桌面端，仅需 Node.js `>= 18.3` 标准库。
- **版本支持与 Tag**：
  - `main`：持续维护分支，支持 `antigravity >= 2.39`（已验证 `2.39.0-1` / `CL 1038497264`、`2.42.0-1` / `CL 1047352452` 与 `2.43.0-1` / `CL 1051015951`，同时兼容 `2.39`–`2.42` 与 `2.43+` 的锚点结构）。
  - `v2.41`：历史归档里程碑，覆盖 `2.39`–`2.41.2`（`CL 1045694864`）。
  - `v2.38`：历史归档里程碑，覆盖 `2.31`–`2.38`（`CL 1035709027`）。
  - `v2.37`：历史归档里程碑，覆盖 `2.31`–`2.37`（`CL 1033035865`）。
  - `v2.35`：历史里程碑，适配 `2.35` 折行锚点。
  - `v2.31-ctxui`：引入上下文与推理遥测指示器的 `2.31` 版本线。
  - `v2.31` / `v2.29`：早期历史版本线。
- **兼容性自检**：运行 `node antigravity_uipatch.mjs self-test` 即可确认本机版本是否可修补；若结构不匹配，脚本将以退出码 `3` 安全中止且不写入任何文件。完整支持范围与状态契约见 [《CLI 命令参考、安全机制与支持契约》](docs/cli-and-support-scope.md#41-已验证环境)。

---

## 文档导航

详细使用指南、遥测指标解释、开关目录与底层逆向报告均收纳于 [`docs/`](docs/)：

| 文档 | 内容概要 |
|---|---|
| **[《原理与使用指南》](docs/overview-and-guide.md)** | 三层架构导读、上下文与输出速率指示器各指标定义、实机现象问答与模式对比 |
| **[《实验特性开关全景目录》](docs/custom-flags-catalog.md)** | `2.42.0-1` 快照收录的 `148` 项 `customFlag` 与直读实验键的基线状态与微调建议（`2.43.0-1` 扫描结果：`157` 项 `customFlag` 与 `41` 组直读读取点 / `37` 个唯一实验键） |
| **[《CLI 命令参考、安全机制与支持契约》](docs/cli-and-support-scope.md)** | 全部命令选项、`.desktop` 与 Pacman Hook 配置、验证工具、安全边界与退出码契约 |
| **[《补丁架构与脚本实现详解》](docs/patch-internals.md)** | 尾部追加式 ASAR 重打包、内嵌 ZIP 解析、`main.js` 五处前端补丁与遥测逆向细节 |
| **[《Mendel 门控取证报告》](docs/mechanism-mendel-gating.md)** | 前端三轨门控调用链、OAuth 线上快照对比、候选注入路径实测与 Electron Fuses 分析 |

---

## 配套项目与致谢

以下同系列项目职责正交，可独立或组合使用：

- **[`antigravity-context-unlock`](https://github.com/MatrixC7/antigravity-context-unlock)**：解除 Antigravity 桌面端引擎（`language_server`）的本地上下文自动压缩限制。
- **[`agy-context-unlock`](https://github.com/MatrixC7/agy-context-unlock)**：解除命令行工具 `antigravity-cli`（`/usr/bin/agy`）的 256K 本地上下文压缩限制，并支持 `/model` 持久化与 Kettu 等 ACP 无头模式。
- **[`agy-switch-cli`](https://github.com/MatrixC7/agy-switch-cli)**：面向 Linux 环境的 `agy` 多账号管理、配额巡检与凭据切换工具。

在机制逆向、全路径实测取证、零依赖脚本实现、多轮评审迭代、自动化测试与中文技术文档撰写中，主要工作由以下大语言模型协作完成：**Gemini 4 Carbon**、**Gemini 4 Neon**、**DeepSeek V4.1 Flash 1017** 与 **GPT 6 Astra**；仓库维护者提供了问题定义、实机网关测试环境与架构取舍决策。谨致谢意。

---

## 许可证

本项目基于 [MIT License](LICENSE) 发布（仅涵盖本仓库内的原创脚本、测试与文档代码；运行期在本机提取的 Antigravity Web UI 资源归属 Google 所有，永不随本仓库分发）。
