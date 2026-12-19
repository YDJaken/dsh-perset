# DSH Agent Presets · DREAM-RSI 与标准首轮精简

本仓库提供两个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的**代理预设 bundle**。每个目录是一个普通的 npm 包，由 DSH 的 plugin-manager 通过 `install_bundle` 链接进 profile 的 `node_modules`，**不再**走旧的 `~/.dsh/.agent-presets/` 目录扫描路径。

- `dream-rsi/` —— 递归自我改进循环。给一段评估器，让 Agent 在预算内自动迭代方案。初始化时先做任务确认：四点深化分析并重写任务，用户确认后可开启 grill-me 式深度追问（逐轮选择板，默认关闭），追问结束后才进入循环。
- `standard-deferred/` —— 在标准模式基础上，把首轮工具集裁剪到核心几件，让模型先思考再展开。实质性任务执行前先做任务确认；确认后可开启 grill-me 式深度追问（逐轮选择板）。

## 预设一览

### `dream-rsi` —— DREAM-RSI 模式

按 A → B → C → D 循环迭代：

- **A 在线探索**：当前策略 `pi_t` 选合法批次，真实执行 `eval_cmd`，把结果写进发现树。
- **B 回放模拟器**：把历史目录中的发现树当作回放池 `H_t`，用 `replay/replay.py` 复演，不调真实评估器、不泄漏未揭示分数。
- **C Dreaming 策略改进**：从 `pi_t` 生成 M 个候选策略，分别在全部历史树上回放打分，按 V 选择 `pi_{t+1}`。
- **D 再部署**：把 `pi_{t+1}` 写入 `policies/pi_<t+1>.py`，下一轮在线探索使用。

初始化触发词后 Agent 先执行任务确认（四点深化分析 + 重写任务 + `ask_user_question` 确认），确认后可开启 grill-me 式深度追问（逐轮选择板，默认关闭，问题域覆盖评估口径、成功判据、`forbidden_paths` 边界、预算分配、首批探索方向），边界为空后才执行初始化写入与循环。详细字段、触发词、硬约束见 [`dream-rsi/README.md`](./dream-rsi/README.md)。

### `standard-deferred` —— 标准模式 · 首轮精简

在 DSH 内置系统的 `standard` 预设之上叠加一个 `first-turn-minimal` 钩子：对全新、非委派、非计划模式的顶层会话，首步仅继承白名单中当前可用的工具（默认 `ask_user_question`、shell、`read`/`glob`/`grep`、`web_search`）。`cua_run_code` 等 Agent 本地工具不受限制，`web_search` 还受模型路由约束，所以实际清单以请求为准，不写死数量。系统提示尾部追加中文说明，列出实际可见工具，并要求本步只做只读盘点；从下一步起解除掩码，可用性仍由平台、路由、计划模式和团队状态决定。

与 0.3.0-rc.4 的内置 `standard` 对齐：补 `progress-updates` 与随包 `customSkillDirs`，开启 `web_fetch`，保持 spawn 子代理默认可续聊，`plugin_manager` 按 `profileContext` 启用。首步掩码、任务确认/grill-me/Ultra persona 和周期维护是本地定制。

适合希望降低首轮工具噪声、避免模型一上来就误调重型工具的场景。详见 [`standard-deferred/README.md`](./standard-deferred/README.md)。

## Bundle 格式说明

每个预设目录都是一个标准的 npm 包：

```
<preset-id>/
├── package.json          # 必备：`dsh.bundle.patch` 指向 ./cordis.patch.yml
├── cordis.patch.yml      # 必备：cordis include 补丁文件（一条 @deepseek-ai/dsh-agent-preset 行）
├── <preset>.mjs          # 可选：函数插件，由 cordis.patch.yml 用相对路径引用
└── README.md             # 可选
```

- `package.json` 的 `dsh.bundle.patch` 字段告诉 DSH 这个包是一个 bundle，以及它的补丁文件位置（参考 [packages/bundle/web-app/package.json:41-50](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/bundle/web-app/package.json)）。
- `cordis.patch.yml` 是 `@deepseek-ai/cordis-plugin-include` 的 PatchOptions 列表。最外层是一条 `id: preset-<preset-id>`、`name: '@deepseek-ai/dsh-agent-preset'` 的 `insert` 行；其 `config.id` 是预设的展示身份，`config.plugins` 是激活时挂到 preset scope 的 agent-plane 行列表。
- 没有 `preset.yml` 了 —— `name` / `description` / `order` 字段直接写在 `cordis.patch.yml` 的 preset 行 `config:` 里。

> **为什么 `first-turn-minimal` 在顶层 insert 而不是 preset 内**：见 [standard-deferred/README.md §「钩子的两个 gate」](./standard-deferred/README.md)。简言之：dsh-app-boot 的 `anchorInsertedPluginNames` 只访问顶层 `patch.insert[]` 来锚定 `./xxx.mjs` 相对路径；放在 `config.plugins[]` 里时，路径会被 preset 激活时的 `ctx.baseUrl`（profile 目录）解析，导致「file not found」并把 preset 标为 broken。

## 安装与启用

### 前置条件

- 已安装 DeepSeek Harness（`dsh` 命令可用）。
- Node.js 与 DSH 所需的服务包。`@deepseek-ai/dsh-*` 系列插件通过已安装的 DSH 实例解析；本仓库两个 bundle 仅依赖用户本地文件系统中的 `package.json` + 补丁文件，不需要额外 npm 包。
- `DEEPSEEK_API_KEY`（或你部署使用的其他模型凭据）。

### 安装步骤

把整个仓库克隆或下载到你机器上的任意目录，然后在 DSH Web GUI 的任意会话里调用 `plugin_manager` 工具：

```text
plugin_manager
  action: install_bundle
  target: <绝对路径>/dream-rsi
```

```text
plugin_manager
  action: install_bundle
  target: <绝对路径>/standard-deferred
```

`install_bundle` 自己会做 pnpm `add file:<bundle-dir>`，把包加进当前 profile 的 `dependencies` 与 `dsh.profile.bundles`，并在 profile 的 `node_modules/@local/<name>` 路径下建立 junction 链接。不需要再手动 `cp -r` 或重启守护进程 —— HMR 监测到 `dsh.profile.bundles` 变化就会刷新 include 层（[packages/boot/hmr/src/index.ts:218-236](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/boot/hmr/src/index.ts#L218-L236)）。

如果你在启用的子进程里没看到新的 preset 出现在 Web GUI 的模式选择器中，浏览器按 **Ctrl + Shift + R** 强刷一次即可（preset roster 通过 `agentPresets.list()` 在 settings store 初始化时拉一次）。

### 仓库结构

```
.
├── README.md                      # 本文件
├── sync.ps1                       # 把源码同步到 $DSH_HOME/bundles 并触发 profile 重载
├── dream-rsi/
│   ├── package.json                # bundle 清单
│   ├── cordis.patch.yml            # @deepseek-ai/dsh-agent-preset 行 + preset 组成 + 维护插件行
│   ├── dream_rsi.yaml              # 任务级配置（由用户复制到任务工作目录后被 Agent 读取）
│   ├── workspace-maintenance.mjs   # 周期维护函数插件
│   └── README.md                   # A→B→C→D 流程、触发词、字段、硬约束
└── standard-deferred/
    ├── package.json                # bundle 清单
    ├── cordis.patch.yml            # @deepseek-ai/dsh-agent-preset 行 + preset 组成 + 维护插件行
    ├── first-turn-minimal.mjs      # 首轮精简函数插件
    ├── workspace-maintenance.mjs   # 周期维护函数插件
    └── README.md                   # 钩子行为、配置、故障排查
```

> `workspace-maintenance.mjs` 是**同一份源码的两份副本**（两个 bundle 各自带一份，便于单独安装其中一个 bundle）。两份必须逐字节一致；`sync.ps1` 会在部署前校验哈希，不一致就拒绝部署并报错。

### 验证发现

打开 DSH Web GUI，新建会话时在模式选择器里应当能看到：

- **DREAM-RSI 模式**
- **标准模式 · 首轮精简**

如果下拉列表里没出现，按下列顺序排查：

1. bundle 目录里 `package.json` 的 `dsh.bundle.patch` 是否正确指向 `cordis.patch.yml`（保持现有写法即可）。
2. `cordis.patch.yml` 是否存在且可读；DSH 会读它并校验每条 `name` 字段。
3. `cordis.patch.yml` 里命名的 `@deepseek-ai/dsh-*` 包是否在当前 DSH 进程的 `node_modules` 中可解析；解析不到的包会让 preset 标为 `broken` 并在下拉列表里隐藏（不显示错误）。
4. 看 DSH 日志（`$DSH_HOME/logs/startup-*.log`）里有没有 `agent-presets: preset "<id>" failed to mount: <reason>` 的报错。最常见的原因：
   - `cordis.patch.yml` 里的某个 `@deepseek-ai/...` 包未安装；
   - `disabled: !!js ...` 之类的 JS 表达式抛错；
   - 工具组（`cordis:group`）的 `isolate` 漏声明，导致 service 被发布到 root realm 触发 `leakedServices` 检查；
   - 相对路径 `./xxx.mjs` 没被锚定到 patch 文件目录（参见 [上一节](#为什么-first-turn-minimal-在顶层-insert-而不是-preset-内)）。

## 源码与已安装副本

本仓库是**源码**；DSH 实际加载的是**已安装副本** `$DSH_HOME/bundles/<preset>/`（profile 的 `node_modules/@local/*` 链接指向那里）。两者必须保持一致：

- 只改本仓库，运行中的 DSH 不会有任何变化——安装副本没变。
- 改完本仓库后运行 `sync.ps1`，它把 `package.json` / `cordis.patch.yml` / `*.mjs` 复制到安装副本，并改写 profile patch 里的 `# bundle-sync:` 标记行。
- 改写标记行是必要的：DSH 的 HMR 只监听 profile 的 `cordis.patch.yml` 和 `package.json`，bundle 目录里的 patch 文件本身不在监听范围；由 profile patch 触发的那次刷新才会重新读取包括 bundle 在内的所有 patch 层。
- 刷新后**新建**的会话用新组合；已存在的会话保留其原预设版本，不会被改写。

```powershell
.\sync.ps1                      # 默认 $env:USERPROFILE\.dsh 的 web profile
.\sync.ps1 -Profile web -DshHome 'C:\Users\you\.dsh'
```

## 配置 `dream-rsi`

完整字段表与触发词模板见 [`dream-rsi/README.md`](./dream-rsi/README.md)。下面给出落地的最小步骤：

1. **复制任务配置模板**：把仓库里的 `dream-rsi/dream_rsi.yaml` 拷贝到任务工作目录（例如 `~/work/my-task/dream_rsi.yaml`）。这个文件不是预设本身的组成文件，而是 Agent 在每一轮开始时会主动读取的任务级配置。
2. **替换占位符**：填入 `task.name`、`task.metric`、`task.eval_cmd`、`paths.workdir` / `paths.history_dir` / `paths.current_best`，以及 `paths.allowed_paths` 中允许 Agent 修改的全部路径。
3. **确认 `paths.forbidden_paths`** 完整覆盖评估器、数据集、提交接口等不可触碰范围（这是 DREAM-RSI 硬约束的强制来源之一）。
4. **设置预算**：`budget.total_calls`、`budget.total_time`、`budget.total_rounds`，以及 `budget.dreaming_candidates`（每轮候选策略数 M）。并行度调 `parallelism.W`。
5. 在 DSH Web GUI 中选择 **DREAM-RSI 模式**，新建会话，先发初始化触发词，再按 `budget.total_rounds` 每轮替换 `{t}` 发标准触发词。初始化触发词后 Agent 先执行任务确认（四点深化分析 + 重写任务），通过 `ask_user_question` 确认后可开启 grill-me 式深度追问（逐轮选择板，默认关闭），追问结束（或跳过）后才执行初始化写入与循环。
6. 预算耗尽 / 目标达成后，发收尾触发词；只想做离线策略 dreaming 时，使用「仅 dreaming / 回放」触发词。

如果安装对应的 Bundle（如 Codex / Claude Code 行），去掉 `cordis.patch.yml` 里相应 `disabled: true` 行即可启用对应的子代理提供者。

## 配置 `standard-deferred`

该预设在 DSH 行为层面没有需要填空的任务级文件，但支持按下列行为定制（详见 [`standard-deferred/README.md`](./standard-deferred/README.md)）：

- **调整首轮保留的工具**：编辑 `standard-deferred/cordis.patch.yml` 中 `first-turn-minimal` 行的 `minimalTools` 列表，按需增删。
- **完全关闭首轮精简**：把 `cordis.patch.yml` 中整个 `first-turn-minimal` 顶层行删掉，该预设就退化为内置 `standard` 预设。
- **启用 Codex / Claude Code 子代理**：去掉 `cordis.patch.yml` 中 `tool-subagent-codex` / `tool-subagent-claude-code` 两行的 `disabled: true`，并在 DSH Profile 中安装对应 Bundle。
- **任务确认环节**：persona 内置实质性任务的任务确认 gate（四点深化分析 + 重写任务 + `ask_user_question` 确认；确认后可开启 grill-me 式深度追问，逐轮选择板，默认关闭；计划模式下并入计划审批），详见 [`standard-deferred/README.md`](./standard-deferred/README.md)。

修改完成后保存即可，DSH 的 include 层是 live 读取的，下次新会话发起时生效。

## 周期维护（两个预设都有）

两个预设都挂了一个 `workspace-maintenance` 钩子。它只发模型可见的 user-role notice，由模型自己用工具写文件，不改工作区：

- **初始化（每个宿主进程内的首次可服务 turn）**：让模型先摸清工作区，用 `write`/`edit` 把实际验证过的规则写入 `AGENTS.md`；它不替代用户任务确认，也不授权写 RSI 状态。`standard-deferred` 因首步无专用写工具，把初始化延迟到掩码解除后的步骤。
- **周期维护（每 12 个 Session turn）**：让模型改写 `memory.md` 沉淀跨轮经验，清理本次会话的一次性产物，并只在确证失效时定点改 `AGENTS.md`。`protectedPaths` 是清理时不得删除/移动/归档的提示名单，不禁止 memory 重写或 AGENTS 纠错，也不是文件系统强制。

记账状态是宿主进程内的 Map：普通轮次/同进程 resume 不重复，但 HMR 或进程重启后可能重发初始化/读记忆；持久 turn 计数器仍保持维护间隔。

设计上的三个要点：

- **模型主导。** 钩子自己不碰工作区的任何文件——它只发指令，模型用自己的工具去改。于是每一次改动仍然走沙箱与审批，跟你手动让模型改文件完全一样。钩子是 host scope 的，但只对本预设的会话生效（它按 `agentPresets.composedPreset()` 过滤）。
- **agent MD 是 harness 原生文件，不是钩子自带的。** `agent-instructions` 会按目录从项目根一路找到工作目录，每个目录里的 `AGENTS.md` / `CLAUDE.md` 都会被加载成工作区指令；模型一旦写入，harness 立刻重新投影它。所以模型写的规则**下一个会话自动生效**，写它的那一个会话里也立刻生效——钩子不需要额外的读取器。
- **记忆文件是跨会话的知识通道。** 会话开始时，钩子读一次记忆文件并把它作为上下文注入，模型一上来就带着上一轮的经验。记忆文件本身也在维护指令的「不要动」清单里，所以整理不会把刚记下的经验一起清掉。
- **按会话轮次计数。** 轮次号是会话的持久计数，重启后继续，不会因为重开进程而重置或连发。

两个预设的路径不同，因为工作区的性质不同：

| 预设 | 记忆文件 | agent MD | 归档目录 | 额外保护 |
|---|---|---|---|---|
| `standard-deferred` | `memory.md`（工作区根） | `AGENTS.md` | `.dsh-archive/` | `.git`、`node_modules` |
| `dream-rsi` | `reports/memory.md` | `AGENTS.md` | `reports/archive/` | `state.json`、`tree/`、`policies/`、`replay/`、`reports/round_*.md`、`dream_rsi.yaml` |

调整节奏或路径：编辑对应 `cordis.patch.yml` 里 `workspace-maintenance-*` 行的 `config`（`everyNTurns` / `memoryFile` / `agentMdFile` / `archiveDir` / `protectedPaths` / `init` / `brief`）。`init` 与 `brief` 是发给模型的正文，支持 `{{memory}}`、`{{agentmd}}`、`{{archive}}`、`{{protected}}`、`{{every}}`、`{{base}}` 占位符。

细节（各自的 gate、受保护路径、故障排查）见两个预设自己的 README。

## 协议与贡献

本仓库以 MIT 协议发布，包含的全部 YAML、ESM 与文档可自由使用、修改、再发布。在你自己的项目中使用这两个预设时，请保留 `cordis.patch.yml` 头部注释里关于原作者与 DREAM-RSI 论文来源的标注。

欢迎以 PR 形式提交：

- 新预设（在 `<your-preset>/` 下提交 `package.json` + `cordis.patch.yml` + README，按 `dream-rsi/` 或 `standard-deferred/` 的写法套）。
- 对现有预设的 bug fix、文档改进、默认参数调整。
- 真实任务上的 DREAM-RSI 评测案例与配置示例（作为 issue 附件提交即可）。