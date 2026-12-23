# 补丁架构与实现详解

> 本文档面向开发者与逆向工程研究人员，说明 `antigravity-uipatch` 的扁平零依赖模块布局、尾部追加式 ASAR 读写、内嵌 ZIP 提取、`main.js` 五处前端补丁（采用真实 ES2022 函数序列化注入）、极简启动器 `Exec=` 只读解析、失败即关闭切换与配对备份策略。

## 目录结构（零构建、零 npm 依赖）

- `antigravity_uipatch.mjs`：CLI 入口、原子文件写入、备份配对、目录切换与 Pacman Hook 物理祖先链检查。
- `lib/archive.mjs`：IEEE 802.3 CRC32（优先内置 `zlib.crc32`，低版本查表回退）、内嵌 ZIP 扫描与解压、尾部追加式 ASAR 读写与内容配对校验。
- `lib/flags.mjs`：共享常量、按 `2.39` 裁剪并经 `2.42` / `2.43` 复核的静态基线（`26` 项布尔 + `7` 项字符串）、`FLAGS`（`enable-developer-mode`）、`flexRe` 折行正则工具及与 `tools/inspect_flags.mjs` 共用的 Mendel 锚点正则（含 `2.42+` React Context 次级读取器与 `2.43+` `getExperimentEnabled()` 同步方法锚点）。
- `lib/patches.mjs`：5 处 `>= 2.39` `main.js` 结构化锚点补丁（兼容 `2.42+` / `2.43+` 新签名）、括号匹配定位、批量补丁调度与 `vm.Script` 语法预检。
- `lib/runtime-mendel.mjs`：注入渲染进程的 Mendel 运行时与向上可滚动 Flag Picker 组件（独立 ES2022 函数，经 `.toString()` 序列化注入）。
- `lib/runtime-indicator.mjs`：注入渲染进程的上下文用量与推理遥测指示器（平铺导出指标计算纯函数以便直调测试，注入时拼接进 IIFE）。

---

## 1. 设计目标与工程约束

Antigravity 桌面端的界面控制逻辑位于 `language_server` 二进制内嵌的 `agy_hub_web_bundle` ZIP 归档（核心为约 11.9–12.8 MB 的压缩编译产物 `main.js`），而子进程启动参数则位于 `/opt/Antigravity/resources/app.asar` 的 `dist/languageServer.js` 中。为兼顾安全性、可维护性与多工具共存，`antigravity_uipatch.mjs` 遵循四项核心工程约束：

1. **零外部依赖（纯 Node.js 标准库）**：完全基于 `node:fs`、`node:zlib`、`node:crypto`、`node:vm` 等内置模块实现 ASAR 归档打包、ZIP 中央目录解析、DEFLATE 解压、IEEE 802.3 CRC32 校验与 JavaScript 语法树预检，不依赖任何第三方 npm 包，也不依赖外部 `/usr/bin/unzip` 或 `@electron/asar` CLI。
2. **字节级无损往返（Byte-Identical Round-Trip）**：对 `app.asar` 采用**原数据区零移动、仅尾部追加修改项**的打包算法。当替换映射为空时，`repack()` 直接返回原缓冲区（任意合法输入逐字节 100% 一致）；修改单一条目（`dist/languageServer.js`）时，原厂其余 `1,111` 个文件条目及任何前序第三方归档补丁的偏移量与字节流均分毫不差地原样保留。
3. **结构化唯一签名匹配、故障闭合（Fail-Closed）与 V8 语法预检**：由于上游每次构建均由 Closure Compiler 重新分配短标识符名（如 `2.29` → `2.31` → `2.35` 中 `fka` → `Ola` → `zma`、`mtb` → `EGb` → `nUb`、`A` → `B` → `E`）并在约每 500 列处插入任意 Token 边界折行（`\n`），全部 5 处前端主锚点与子锚点（以及 `tools/inspect_flags.mjs` 的读取器识别正则）均经 `flexRe()` 构造为**容忍词法边界折行且基于不变方法名/字面量与语法骨架的结构化正则**（配合负向回顾断言 `(?<![A-Za-z0-9_$])` 完整兼容 `$` 前缀压缩符号）动态捕获符号名，并强制断言全文件唯一匹配（`matches.length === 1`）；合成后的完整 `main.js` 必须通过 `new vm.Script(output)` 的 V8 引擎语法解析校验，才会进入 `app.asar` 改写与正式目录原子切换阶段。
4. **绝不触碰 `language_server` 二进制**：仅以只读方式扫描内存缓冲区提取内嵌 Web UI，确保与修改 Go 二进制机器码的 [`antigravity-context-unlock`](https://github.com/MatrixC7/antigravity-context-unlock) 正交共存。

---

## 2. 尾部追加式 ASAR 解析与重打包器

### 2.1 ASAR 二进制布局与 Chromium Pickle 头部

Electron 的 `app.asar` 采用 Chromium Pickle 封装的定长前导头 + JSON 目录树 + 连续无填充文件数据区结构（以 Pacman `mtree` 校验通过的 `antigravity 2.31.0-1` 原厂归档为例：共 `5,274,972` 字节，注入本工具钩子后为 `5,294,695` 字节；包含 `1,112` 个文件条目，其中 `765` 个为归档内打包条目、`347` 个标记为 `unpacked: true`）：

```text
偏移区间               类型 / 内容说明
──────────────────────────────────────────────────────────────────────────
[0 .. 3]              uint32LE = 4（外层大小字段自身长度）
[4 .. 7]              uint32LE = dataOffset - 8
[8 .. 11]             uint32LE = dataOffset - 12
[12 .. 15]            uint32LE = jsonLen（UTF-8 JSON 字符串精确字节长度）
[16 .. dataOffset-1]  JSON 目录树，末尾以 0x00 补齐至 4 字节对齐边界 dataOffset
[dataOffset .. EOF]   按 offset 紧密排列的文件字节流
```

`readAsar(buf)` 在解析目录树前同时校验外层定长标记（`= 4`）、JSON 边界以及两个内层 Pickle 长度字段（`buf.readUInt32LE(4) + 8` 与 `buf.readUInt32LE(8) + 12` 必须同时等于 `dataOffset`），防止畸形头部越界读取。

### 2.2 为什么采用“尾部追加”而非“全量重排”

在 Electron `app.asar` 中：
1. `347` 个位于 `app.asar.unpacked/` 的条目在 JSON 节点中**不包含 `offset` 字段**（仅含 `size`、`unpacked: true` 与 `integrity`）；`link` 符号链接节点（`isLinkNode()`）则仅携带 `link` 字符串目标而无数据负载；
2. 原厂包内包含 `15` 组内容完全相同的重复文件，且其他第三方工具可能已在归档中写入或共享特定 `offset`。

若采用常规“解压全部文件再重新顺序打包”的做法，不仅会改变数百个无关条目的 `offset`，一旦误给 `unpacked` 条目写入 `offset: "0"` 还会使头部额外膨胀约 4.5 KB。

`repack(asar, replacements)` 采用最小扰动策略：

1. 若 `replacements.size === 0`，直接原样返回 `asar.buf`（确保包含 `link` 节点或尾部未引用填充字节的任意合法归档均逐字节直通）；
2. 遍历克隆后的 JSON 树，跳过 `unpacked: true` 与 `isLinkNode()` 节点，经 `assertSafeEntryRange()` 校验每个普通打包节点的 `offset` 与 `size` 均为非负安全整数，计算原始数据区的最大结束位置 $\text{dataEnd} = \max(\text{offset} + \text{size})$；
3. 未出现在 `replacements` 中的条目：**完全保留其原始 `offset`、`size` 与 `integrity` 不动**；
4. 出现在 `replacements` 中的条目（仅普通条目 `dist/languageServer.js`）：将其新字节流追加至 `dataEnd` 之后，更新该节点的 `offset`、`size`，并按 `4 MiB` 分块重新计算 `SHA256` `integrity`（`hash` 与 `blocks` 数组）；
5. 将原始数据区 `[dataOffset, dataOffset + dataEnd)` 原封不动拷贝至新头部之后，并在末尾拼接追加块。

> **Electron Fuses 实测确认**：扫描 `/opt/Antigravity/antigravity` 主程序（`2.31.0-1` 为 `228,826,440` 字节）中的 Fuse 哨兵 `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX`（位于偏移 `37,183,328`）可见：`EnableEmbeddedAsarIntegrityValidation = DISABLED (0)`、`OnlyLoadAppFromAsar = DISABLED (0)`。Linux 发行版未启用宿主内置 ASAR 签名锁死，但同步更新节点内的 `integrity` 哈希可确保元数据始终自洽。

### 2.3 `dist/languageServer.js` 惰性环境变量钩子

在 `dist/languageServer.js` 的 `startLanguageServer()` 函数内，定位全文件唯一锚点并注入 5 行惰性转发逻辑：

```javascript
             '--cloud_code_endpoint',
             'https://daily-cloudcode-pa.googleapis.com',
             '--enable_sidecars',
         ];
+        // [antigravity-uipatch] Only when AGY_UI_BUNDLE is set, so an
+        // unpatched launch behaves exactly like stock.
+        if (process.env.AGY_UI_BUNDLE) {
+            args.push(`--web_bundle_path=${process.env.AGY_UI_BUNDLE}`);
+        }
```

即 **2 行注释 + 3 行代码 = 5 行新增**（`if` 条件、`args.push` 与闭合花括号）。

### 2.4 桌面启动器 `Exec=` 的极简只读解析

脚本绝不自动创建或改写 `~/.local/share/applications/antigravity.desktop`，也不会用其中的历史路径覆盖默认输出目录（`~/.local/share/antigravity-externalui`）；仅在 `verify` 中匹配 `^Exec=` 行，识别以 `env` 或 `*/env` 开头的标准 `AGY_UI_BUNDLE=<dir>` 赋值（支持基本双引号、转义与 `%%` → `%`，同名多次赋值后胜出，遇到程序名即停止读取）。`env -S`、复杂 `env` 选项或自定义 shell 包装器直接按未配置提示，不报错阻断。

---

## 3. 双内嵌 ZIP 归档识别与纯内存 CRC32 解压器

`language_server`（`206,811,536` 字节）内部通过 Go `embed.FS` 嵌入了**两个**独立的 ZIP 归档（以 `CL 1017595969` 实测为例）：

| 归档序号 | 二进制起始偏移 | 条目数 | 压缩体积 | 内容示例 | 真实用途 |
|---:|---:|---:|---:|---|---|
| **ZIP #1** | `85,407,207` (`0x51735e7`) | `598` | `408,467 B` | `Africa/Abidjan`, `Asia/Shanghai` | Go 运行时内嵌时区库（`tzdata`） |
| **ZIP #2** | `175,360,377` (`0xa73c979`) | `548` | `5,863,968 B` | `index.html`, `main.js`, `compiled_tailwind.css` | **桌面端 Web UI（`agy_hub_web_bundle`）** |

`findWebBundleZip(binBuf)` 从二进制末尾向前扫描 EOCD 签名（`PK\x05\x06`，`0x06054b50`），由 `cdSize` 与 `cdOffset` 反推归档起点 $\text{start} = \text{eocd} - \text{cdSize} - \text{cdOffset}$，校验起点处的本地文件头签名（`PK\x03\x04`，`0x04034b50`），随后由 `parseCentralDirectory()` 解析中央目录并选取同时包含 `index.html` 与 `main.js` 的归档（跳过 Go 的 `tzdata`）。

由于提取目标为本机已安装的 `language_server`，解析器仅保留必要边界检查而不按公网恶意压缩包做额外加固：
1. **路径穿越拦截**：`assertSafeZipName()` 拒绝空名、`\0`、前导 `/`、反斜杠或包含 `..` 段的条目名；
2. **越界与压缩方式检查**：校验中央目录边界与本地载荷区不越界，支持 `STORE (0)` 与 `DEFLATE (8)`（解压异常统一转为退出码 `3` 的 `PatchError`）；
3. **长度与 CRC32 校验**：核对解压字节数等于 `uncompSize`，并优先调用 Node 原生 `zlib.crc32`（低版本自动回退内置 `0xEDB88320` 查表实现），不匹配立即中止。

写入磁盘时，`extractZipToDir()` 复用 `assertEmptyOrAbsentDir()` 拒绝已存在的非空目录或非目录路径，目录路径直接遵循操作系统原生语义（符号链接形式的 `$HOME`、`/tmp` 或 `--ui-dir` 可直接使用）。

---

## 4. `main.js` 五处结构化前端汇聚点补丁详解

在提取出的 Web UI 资源中，除 `main.js` 外其余文件保持原厂字节不变，仅对 `main.js` 施加以下 **5 处结构化唯一锚点补丁**（由 `lib/patches.mjs` 调度，动态捕获 Closure Compiler 重命名的标识符与 `$` 前缀符号并容忍词法边界换行；注入代码均以独立 ES2022 函数维护在 `lib/runtime-mendel.mjs` 与 `lib/runtime-indicator.mjs` 中，经序列化写入并由 `new vm.Script()` 校验语法）：

### 4.1 补丁 1：`mendel-native-baseline`（启动预热 + Google 原生基线回退）

定位 `MendelExperimentProvider` 的主拉取入口，注入运行时实例 `__agy` 并改造拉取流程：

1. **启动期异步预热**：在主实验表返回前读取 `window.nativeStorage.getItems()` 中的 `jetski.developer.customFlagOverrides`，带 `2000ms` 超时保护；抛错或超时后复位以便后续重试；若 `clientStorageFeature` 已先完成绑定，预热快照自动让位。不再维护 `8000ms` 宽限期或旧版 `window.localStorage` 回退迁移。
2. **基线归一化**：通过捕获到的 Protobuf 消息构造器构造合法 `ExperimentWithVariantSchema` 实例：
   - **当输入列表为空 `[]`**：回退构造按 `2.39` 实测裁剪并经 `2.42` / `2.43` 复核后的 **26 项前端布尔开关** + **7 项字符串载荷配置** + **`enable-developer-mode`**；
   - **当输入列表非空**：原样保留云端下发的完整实验列表，仅确保 `enable-developer-mode` 处于 `disabled: false`。
3. **双通道共享解析策略**：成功且非空时更新缓存并原样返回；成功但为空数组 `[]` 时清空缓存并回退静态基线；请求抛错或缺少 `experimentConfig` 时保留上一次成功的实时表。

由于该归一化位于 `Sla(Fi())` 上游，`baselineRuntimeEnvironment.customFlags`（`enabledByDefault`）天然与 Google 原生账号保持一致：在 `Settings -> Developer -> Custom Flags` 面板中，所有默认开启项初始均呈现为 `0 overrides`，且自动激活了原生的防锁死保护（`getBaseline("developerMode").enabled === true`）。

### 4.2 补丁 2：`mendel-service-wrapper`（`Qt().getMendelFlags` 次级通道统一接入）

前端除 `MendelExperimentProvider` 外，还存在一套供 `IT(flag)` 与 `JT(flag, defaultInt)` 钩子（如内联生成式 UI 开关 `jetski-generative-ui`、浏览器子代理 `enable-browser-subagent-v2`、附件上限 `max-media-attachments` 等）使用的次级 `getMendelFlags` 包装器。

`PATCH_MENDEL_SERVICE` 通过 `flexRe()` 容忍 Closure Compiler 在 `experimentConfig?\n{experiments:` 等任意词法边界插入的折行，为该包装器补齐了内部 `try/catch` 异常捕获，并使用 `__agyRaw` / `__agyOk` / `__agyErr` 无冲突局部变量（避免 `2.38.0-1` 等版本中 Closure 将原 `var` 混淆为 `x` 时与 `let x` 触发重复声明语法错误），将返回值统一改写为 `__agyNormalizeMendel(__agyResolveExperiments(__agyOk ? __agyRaw : void 0))`。因此，**主通道与次级通道完全共用同一份 `__agyLastGood` 缓存、同一套“成功空表清缓存 / 失败保留上次可用表”策略以及同一份静态基线**。

### 4.3 补丁 3：`mendel-local-overrides`（全通道双向覆盖响应 + `clientStorageFeature` 实时绑定）

`antigravity 2.31` 引入了内置的 `clientStorageFeature`（`2.39` 由 `hhd()` 初始化 `fgd(window.nativeStorage)`，`2.42` 由 `k3e(a,b)` 初始化，`2.43` 由 `H2e(a,b)` 初始化；将 `usePersistentState` 钩子 `jj(...)` 持久化至 `~/.config/Antigravity/app_storage.json`），从而原生解决了 `FeatureManagerV2` 常规 `customFlag` 跨随机端口保留的问题；但**全部直读与次级 Mendel 布尔通道**（`2.39`：`Hi`、`Ii`、`CKc`、`IT`；`2.42`：`Qj`、`getExperimentEnabledProvider`、`DO`；`2.43`：`getExperimentEnabled()`、`getExperimentEnabledProvider`、`oP`）依然直接读取实验对象的 `!d.disabled`，且原版更新路径依赖被后端 `dev_mode == false` 硬性拒绝的 `SetMendelFlagOverrides` RPC，导致在面板中拨动 `enable-ui-sidecars`、`enable-browser-subagent-v2` 等开关时直读通道完全无响应。

`PATCH_MENDEL_OVERRIDES` 精确匹配并改写 **6 个唯一结构化锚点**，在不与上游 `fgd` 竞争写入 `app_storage.json` 的前提下打通全通道实时覆盖：

| 结构锚点标识 | 原版代码特征（`2.31` 符号） | 补丁改写逻辑与作用 |
|---|---|---|
| `syncBool`（主锚点） | `2.39`–`2.42` 自由函数 `function Hi(a,b){return(a=a.experiments[b])?!a.disabled:!1}`（`2.42` 为 `Qj`）；`2.43+` 内联为 `MendelExperimentProvider.getExperimentEnabled(a){return(a=this.experiments[a])?!a.disabled:!1}` | 按当前代际锚点替换方法/函数体，外包 `__agyOvr(key, ...)`，使同步布尔读取优先采纳本地覆盖值 |
| `reactiveBool` | `2.38+` 类方法 `getExperimentEnabledProvider(a)` 内 `ci(this.stateProvider,c=>(c=c[a])?!c.disabled:!1)` | 通过结构正则动态捕获变量名并外包 `__agyOvr(...)`，使全部响应式布尔流实时响应覆盖（不篡改 `stateProvider` 基线字典） |
| `flagOverrideSync` | `Tla` 构造器内 `this.flagOverrideSync=new Mla(...)`；`2.42+` 为 `new npa(async c=>{...}, b?.onFlagOverridesApplied)`（变量名随 Closure 重混淆） | 记录 `globalThis.__agyLsClient = __agySelf.lsClient`（供遥测指示器增量拉取统计），注册刷新回调至 `this.__agyDisposeNotifier`，保留构造器附加参数（如 `onFlagOverridesApplied`），包装 `this.flagOverrideSync.set(m)` 使其在入队 RPC 前同步调用 `__agySetOvrMap(m)` 触发即时通知，并在 best-effort RPC 前后刷新 `stateProvider`（内层 `try/catch` 吞掉预期的 `permission_denied`） |
| `providerDispose` | `Tla.prototype.dispose()` | 在释放 `stateProvider` 前自动调用 `this.__agyDisposeNotifier()`，避免多实例重建时残留回调 |
| `secondaryBool` | `2.38+` 含作用域查询 `var mN=a=>{...};`、`2.39+` 逗号合并声明 `,lM=a=>{var b=qvb(),c=aQb(a);return(a=b?b[a]:c)?!a.disabled:!1};`（与整型 Hook 间可隔辅助解析函数），或 `2.42+` React Context 适配器 `var DO=a=>{var b=(0,H.useContext)(oI)?.scope?.experiments,...}`（`2.43` 为 `var oP=a=>{...}`，与整型 Hook `pP` 以逗号合并声明） | 断言唯一命中 `1` 次，捕获并原样保留 `var`/`let`/`const` 或 `,` 声明前缀与 React Hooks 调用，在最终布尔返回处外包 `__agyOvr(...)`（遵守 Hooks 调用顺序规则），使次级通道布尔读取同样响应本地覆盖 |
| `storageInit` | `async function hhd(a){...}`（`2.42+` 为 `async function k3e(a,b){...}`，`2.43` 为 `H2e(a,b)`） | 通过函数头跳板外包 `__agyBindStorage(await __agyRawStorageInit(...))` 并完整转发所有参数（保留 `isTrustedHubOrigin` 等第二参数语义）：在 `storageService` 初始化完成后立即同步当前 `customFlagOverrides`、首次未设置时默认写入 `contextUsageIndicatorEnabled = "true"`（用户手动关闭后永久保留），并订阅 `storageService.onDidChange` |

### 4.4 补丁 4：`flag-picker-scrollable`（`Developer` 面板向上可滚动开关选择器）

原版 `Settings -> Developer` 底部用于开启新开关的组件（`EGb({ suggestedFlags: a, onAdd: b })`）使用了浏览器原生 `<input list="custom-flag-suggestions">` + `<datalist>`。在 Linux Electron / Chromium 下，原生 `<datalist>` 弹窗存在两处严重缺陷：
1. 强制渲染为纯白背景黑字，完全脱离宿主深色主题；
2. **不支持滚轮滚动**，候选开关超出屏幕高度后被直接截断，用户无法浏览完整列表。

`PATCH_FLAG_PICKER` 的锚点正则直接匹配至函数体起始 `{`，随后通过跳过引号与转义的 `findMatchingBrace()` 定位闭合 `}`（并检查截取区不含额外的 `function <name>(` 声明，最终由 V8 `vm.Script` 语法解析兜底），再从原函数体中唯一提取 React 命名空间符号与按钮组件符号，将其整体替换为基于宿主已编译 Tailwind 工具类的受控 Combobox 组件：

- **向上锚定不裁切**：输入框位于设置页底部，下拉框采用 `absolute left-0 right-0 bottom-full mb-1 z-50`，底边紧贴输入框上沿向上展开；
- **固定上限平滑滚动**：采用 `max-h-64 overflow-y-auto`（最大高度 `16rem / 256px`），支持鼠标滚轮浏览全部候选开关；键盘高亮项通过 `scrollIntoView({ block: 'nearest' })` **自动滚动入视区**；
- **原生主题与键盘交互**：复用宿主 CSS 变量类 `bg-card border border-border text-foreground bg-secondary`，支持大小写不敏感子串实时过滤、`ArrowUp` / `ArrowDown` 高亮移动、`Enter` 选中提交（下拉收起时按输入框文本提交，不会误取布尔状态）、`Escape` / `Tab` / 焦点移出组件自动收起；
- **ARIA 无障碍语义**：输入框带 `role="combobox"`、`aria-expanded`、`aria-controls` 与 `aria-activedescendant`，下拉容器 `role="listbox"`，每项 `role="option"` 且带稳定 `id`。

### 4.5 补丁 5：`context-usage-indicator`（洁净室上下文容量与双层推理遥测指示器）

`lib/runtime-indicator.mjs` 以平铺纯函数实现指标计算与 React 渲染组件，支持 `>= 2.39` 的内联原生指示器覆写（`2.31`–`2.38` 历史版本保留在 `v2.38` 及更早 Tag 中）：

1. **内联覆写与双模式策略（`--indicator-mode`）**：
   - 唯一匹配渲染点 `contextUsageIndicator:<enabled>&&<cid>?<R>.createElement(<Native>,{conversationId:<cid>}):void 0`。
   - **`custom`**（默认）：在顶层 `function <Native>({conversationId:...}){` 声明前插入模块级单例 `var __agyCtxBinding = (function(){...})();`（保证跨渲染组件引用稳定），并将渲染点替换为 `__agyCtxBinding.Indicator`（状态记为 `enhanced-override`；会替换原生浮层中的配额区块）。若任一内部锚点不匹配，直接以退出码 `3` fail-closed 中止（不再提供静默回退）。
   - **`stock`**：直接返回 `stock-native`，原样保留上游原生组件。

2. **动态符号解析、样式隔离与增量元数据通道**：
   - 会话状态订阅 Hook（`$B`）、Protobuf 枚举命名空间（`I.TokenType` / `I.CortexStepStatus`）、React 命名空间（`B`）、`ReactDOM.createPortal`（`nw`）及 `getCascadeTrajectoryGeneratorMetadata` 请求构造器（`Wb` / `dia`）全部通过 `(?<![A-Za-z0-9_$])` 边界锚点动态捕获（避免 `\b` 在 `$` 前缀标识符处失效或无左边界引发二次回溯）；
   - 使用静态模块级选择器 `CTX_SEL = { selector: s => s ? s.agentState : void 0 }` 直接返回不可变引用，杜绝 `useSyncExternalStore` 快照分配死循环；
   - 由于 `2.31` 预编译样式表 `compiled_tailwind.css` 已将 `.bg-popover`、`--popover` 等未引用类 Purge 剔除，浮层经 `createPortal(..., document.body)` 以 `position: fixed, zIndex: 9999` 挂载以脱离输入框 `surface-composer-card` 的 `z-[1]` 层叠上下文，并严格限定使用样式表中实测存在的基础工具类（`bg-card`、`bg-secondary`、`border-border`、`tabular-nums` 等）与宿主 CSS 变量。

3. **`language_server` 逆向取证确认的四项底层数据修正**：
   - **实时流裁剪与增量 RPC 补齐（`TruncateGeneratorMetadataInPlace` vs. `StripMessagesFromGeneratorMetadata`）**：反汇编确认 `StreamAgentStateUpdates` 在 `PROD_UI` 级别下会经 `truncator.TruncateGeneratorMetadataInPlace`（`0x6ab0060`）将流内 `CortexStepGeneratorMetadata.chatModel` 整块置空；而专用接口 `Server.GetCascadeTrajectoryGeneratorMetadata`（`0x8345ae0`）调用的是 `utils.StripMessagesFromGeneratorMetadata`（`0x6ae59a0`），仅剥离大体积消息文本，100% 保留第 `0..N-1` 轮完整的 `timeToFirstToken`、`streamingDuration`、`usage`、`retries` 与 `error`。组件借由 `PATCH_MENDEL_OVERRIDES` 暴露的 `__agyLsClient` 按 `generatorMetadataOffset` 增量拉取并缓存该轻量统计（每条约百余字节），实现跨 `/compact` 与跨重启的全会话 `Σ Session · N turns` 汇总。
   - **缓存命中率分母还原（`genairesponse.MapUsageMetadata`）**：反汇编 `0x7af67a0`（偏移 `0x7af68a6` 处 `sub esi, r10d`）证实后端在写入 `ModelUsageStats` 时已提前执行 `inputTokens = promptTokenCount - cachedContentTokenCount`（未命中新增输入）。前端统一按 `totIn = inputTokens + cacheReadTokens + cacheWriteTokens` 还原真实总输入分母，并在 `cacheRead < totIn` 时封顶显示 `99.9%`。
   - **步骤回退时间戳顺序陷阱（`createdAt` vs. `startedAt`）**：对实机 SQLite 轨迹库（`conversations/<id>.db`）取证确认，`plannerResponse` 步骤上的 `metadata.startedAt`（字段 `#32`）是在流式生成结束、执行器切换步骤状态时才写入的（`startedAt === finishedGeneratingAt > viewableAt > createdAt`）。在增量 RPC 尚未返回的瞬时兜底分支中，`stepStartMs()` 仅在 `startedAt` 严格早于 `viewableAt` 时才采用，否则一律取真实请求起点 `createdAt`（字段 `#1`）。
   - **重试记录数组基数修正（`retries` vs. `retryInfos`）**：实测轨迹库证实 `ChatModelMetadata.retryInfos`（字段 `#17`）记录的是**总尝试次数**（即 `0` 次重试的正常单次调用也会包含 `1` 条成功记录，`retryInfos.length === retries + 1`），因此严格以 `cm.retries`（字段 `#14`）为准，仅在字段缺省且 `retryInfos.length > 1` 时回退为 `retryInfos.length - 1`。

4. **原生视觉对齐与三段式快照界面（无轮询定时器）**：
   - 底栏触发按钮严格对齐宿主 `.agy-composer-footer` 相邻按钮规格（`h-7` `28px` 胶囊高、`text-sm` 随缩放字号、`w-4 h-4` `16×16` 圆环盒、`text-secondary-foreground` 与 `hover:bg-secondary` 无边框胶囊交互）；
   - 彻底摒弃流式期间的 `setInterval` 字符估算，仅在每轮调用完成并取得精确统计后原子刷新 **`Last Turn`** 与 **`Σ Session · N turns`** 两组 `4×2` 正交矩阵（左列输入侧：`Input` / `Cache hit` / `In speed` / `TTFT`；右列输出侧：`Output` / `Response` / `Out speed` / `Duration`；右上角提供 `t/s [Off | Turn | Avg]` 三段式底栏速率切换开关并持久保存至 `app_storage.json`），并在两侧标题栏分别汇总当轮与全会话的失败报错（`! error`）与静默重试（`↻ retry`）角标。

---

## 5. 原子替换、配对备份、CLI 契约与 Pacman Hook 权限模型

- **原子文件写入与目录切换**：写入目标文件时在同目录创建临时文件并 `renameSync` 原子替换（继承权限位，root 运行时继承属主），失败即清理临时文件并抛错。外置 UI 先在 `mkdtempSync()` 暂存目录完成解压、补丁与 V8 语法验证，再改写 `app.asar`；切换时先将旧目录改名移出、再重命名暂存目录就位，仅在成功后删除旧副本，失败时保留旧目录并提示重跑 `repair`。
- **内容级备份配对校验**：备份文件仅保留 `~/.local/share/antigravity-asar-backup/app.asar.orig`。已挂钩状态下若备份缺失、损坏或与当前 `app.asar` 不配对，以退出码 `3` 中止并保留现场；未挂钩原版状态下直接复用或原子覆盖刷新。`restore` 同样经配对校验后写回（`--force` 可覆盖）。
- **Pacman Hook 权限边界**：`uid === 0` 且 `HOME=/root` 未指定 `--user` 时拒绝执行；拒绝解析到 `uid === 0` 的目标账号；同步结束后归还外置 UI 与备份目录属主；`pacman-hook --write` 沿脚本 `realpath` 物理祖先链逐级校验 `uid === 0` 且 `(mode & 0o022) === 0`（部署至系统目录时须同时拷贝 `lib/*.mjs` 置于同级只读 `lib/` 子目录）。
- **CLI 解析、`--dry-run` 与 `verify`**：三份入口脚本均使用 Node.js `>= 18.3` 内置 `node:util` `parseArgs`（通过空值合并补齐默认值）。各命令 `--dry-run` 仅执行只读预检且不写入磁盘；`verify` 核验钩子状态、备份配对、外置 `uipatch.json` 必填字段与 `CL` / SHA256 对齐（哈希一致时跳过重复的全量 `vm.Script` 语法解析）、`index.html` 存在性以及可选 `.desktop` `Exec=env AGY_UI_BUNDLE=...` 指向状态，任一核心项异常以退出码 `1` 结束。
