# standard-deferred 预设

`standard-deferred` 在 DSH 内置 `standard` 预设之上叠加了一个 `first-turn-minimal` 钩子：人发起的全新会话，其第一步只保留一组只读工具（`ask_user_question`、shell、`read`/`glob`/`grep`、`web_search`），其余工具全部被掩码藏起；系统提示尾部追加一段说明，列出这一步实际可见的工具，并告诉模型完整工具集从下一步起自动恢复。

首轮清单共 7 个工具名（`ask_user_question`、`pwsh`、`bash`、`read`、`glob`、`grep`、`web_search`）；shell 按平台只注册一个，所以每个平台首轮实际保留 6 个。清单是只读的：没有 `write`、`edit`，模型在这一步只能盘点工作区，所有文件修改顺延到下一步。`web_search` 保留：四点深化分析常需要查第一手资料。

自第二步开始恢复完整工具（subagent、skill、goal、plan mode、present、write/edit，以及 MCP 工具）。

适合希望降低首轮工具噪声、避免模型一上来就误调重型工具的场景。

## 任务确认环节

persona 内置一个任务确认 gate：对每个实质性任务——需要多步骤执行、修改文件或长时间运行的任务（纯问答、澄清与闲聊除外）——在动手执行前，先按「更深入版本，而非更大版本」的基准完成四点分析：

1. 此领域顶尖专业人士会做而用户未要求的事情；
2. 他们会从哪些最原始素材开始，而不是已消化处理过的内容；
3. 他们将使用的具体方法和工具；
4. 除了 Agent 与用户之外，还有什么能证明结果是正确的。

然后根据这四点重写用户的任务描述，连同执行计划通过 `ask_user_question` 请用户确认；确认后以重写后的任务为执行基准。分析基于对工作区的实际查看，不是空泛套话。用户明确说跳过确认时直接执行；计划模式下并入提交给 `exit_plan_mode` 的计划，由计划审批充当确认。

调整或关闭该 gate：编辑 `cordis.patch.yml` 中 persona 行的 `prefix`。

## 深度追问环节（grill-me，默认关闭）

任务确认通过后，persona 会用一次 `ask_user_question` 问用户「是否开启深度追问」。开启后进入 grill-me 式逐轮追问（改编自 [mattpocock/skills](https://github.com/mattpocock/skills) 的 `grilling` skill）：

- 把任务整理成一棵**设计树**：每个决策分支出挂在它下面的子决策；
- 每轮只问当前**边界**上的问题——前置条件已定、现在就能问、不依赖本轮其他未答题；
- 整轮边界整理成**一张选择板**：一次 `ask_user_question` 承载多个问题，每个问题 2~4 个选项，推荐项排第一并标注 `(Recommended)`，每个选项一句取舍说明，适合多选的开 `multi_select`；
- 事实自己查（读文件、跑命令），决策问用户；用户作答后重算边界进入下一轮；
- 边界为空（设计树每个分支都有着落）时结束，把全部答案汇总成共识清单作为执行基准。

用户不开或跳过时直接按已确认的任务执行；计划模式下并入计划审批，不单独追问。

## 工具面与暴露

在 DSH 内置 `standard` 的全部工具基础上，`standard-deferred` 多挂了一个函数插件 `first-turn-minimal`，负责在装配时按 preset id 过滤是否裁剪。工具面与 `standard` 对齐，一处有意不同：`tool-web` 只开 `web_search`（`fetch: false`）：

- **shell**（bash 或 pwsh，按平台自动启用）
- **filesystem**（fs + fs-search）
- **背景作业**（jobs）
- **scheduled reminders**（tool-schedule：schedule_create / delete / list / update；子代理继承父方组合，不再有单独的拒绝名单）
- **skills**（skill-filesystem + tool-skill）
- **goals**（command-goal + tool-goal）
- **plan mode**（在孤立 realm 中挂 planMode 服务）
- **compaction**（compaction-basic + command-compact + tool-result-pruner，在孤立 realm 中挂 `compaction` 与 `toolResultPruner` 服务）
- **delegation**（subagent-control、subagent-list-agents、subagent spawn/fork，spawn 允许子代理自选模型；codex/claude-code 行默认禁用）
- **剩余模型可见**：tool-ask-user / tool-todo / tool-web（`fetch: false`）/ present / time-context
- **休眠行**（tool-plugin-manager / tool-plugin-market，默认 `disabled: true`，装对应 Bundle 后去掉 `disabled` 生效）

## 一次性配置

1. 按本目录根 [README.md §「安装与启用」](../README.md#安装与启用) 把仓库装进 DSH profile。
2. （可选）调整首步保留的工具：编辑 `cordis.patch.yml` 中 `first-turn-minimal` 行的 `minimalTools` 列表，按需增删。名字必须是 DSH 已注册的继承工具（出现在请求 `request/header` 事件的 `tools` 数组里的 `name`），例如 `ask_user_question` / `pwsh` / `read` / `edit` / `glob` / `grep`。本机没有注册的名字（如 Windows 上的 `bash`）会被自动跳过并在 DSH 日志里记一条警告。
3. （可选）完全关闭首轮精简：把 `cordis.patch.yml` 中整个 `first-turn-minimal` 顶层行删掉，该预设就退化为内置 `standard` 预设。
4. （可选）启用 Codex / Claude Code 子代理：去掉 `cordis.patch.yml` 中 `tool-subagent-codex` / `tool-subagent-claude-code` 两行的 `disabled: true`，并在 DSH Profile 中安装对应 Bundle。

## 周期维护（workspace-maintenance）

除了首轮精简，本预设还挂了一个 `workspace-maintenance` 钩子，管两件事。

### 初始化：写下 agent MD

**每个会话开始时**（第一轮的第一步），钩子让模型先把这个工作区摸清楚，把"在这里干活要遵守什么"写成一份 `AGENTS.md`：

- 怎么构建、怎么测试、怎么跑起来、目录和文件各自负责什么；
- 踩过的坑和原因，以及下次该怎么绕开；
- 这个工作区特有的约定与禁区（哪些路径不要动、哪些文件是生成物、哪些改动必须成套做）。

这份文件是 **harness 原生文件**，不是钩子自己维护的：`agent-instructions` 会把工作目录链上的 `AGENTS.md` / `CLAUDE.md` 加载成工作区指令，模型写入时 harness 立刻重新投影它。所以模型写的规则**下一个会话自动生效**，写它的那一个会话里也立刻生效。

写入指令明确要求：只写在这个工作区里**实际验证过**的事实，不写通用编程常识；文件已存在时先读、只补充或修正，不删除已有条目。

对 `standard-deferred` 而言，这一步**不走任务确认环节**——它是会话初始化的固定动作，不是用户交来的新任务。

首步是只读的，所以规则文件最早在**第二步**才会落盘：首步先读取并盘点工作区，下一步再写。

### 周期维护：每 12 轮整理一次

**每 12 轮**给模型发一段维护指令，做两件事：

1. **沉淀经验** —— 让模型把这一段工作里可复用的经验（验证过的做法、踩过的坑及其原因、关键的环境或接口事实）改写进工作区根目录的 `memory.md`。要求是「改写而不是无限追加」：保留仍然成立的结论，删掉已被推翻的说法。
2. **清理产物** —— 让模型把自己这次会话产生的中间文件、临时脚本、重复的实验副本和过期输出删掉或移到 `.dsh-archive/`。

`memory.md` 同时是**跨会话的知识通道**：会话开始时钩子读一次并作为上下文注入，模型一上来就带着上次留下的经验，不必重新踩一遍坑。

维护时如果发现 `AGENTS.md` 里已经不成立或写错的规则，模型会顺手改掉相关的那几条。

### 行为与 gate

- **插件不改工作区。** 它只发指令，模型用自己的工具去改——每一次改动仍然走沙箱与审批。
- **按会话轮次计数。** 轮次号是会话的持久计数（不是模型步数），重启后继续，不会重置或连发。
- **只对本预设生效。** 钩子挂在 bundle 顶层（host scope），会听到所有会话的 pre-step 事件；它按 `agentPresets.composedPreset() === 'standard-deferred'` 过滤，所以别的预设不受影响。
- **子代理不参与。** spawn/fork 出来的子代理会话被跳过，避免子代理替父代理整理工作区。
- **计划模式不参与。** 计划模式禁止改工作区，所以那一轮不发指令；计划模式解除后补发。
- **空批次不参与。** 首轮批次为空时那一轮本来就不会调用模型，钩子不插入内容。
- **只走第一轮。** 指令挂在每一轮的第 1 步，排在用户消息之后、驱动追加的 runtime context 之前。
- **保护清单**：`.git`、`node_modules`，加上自动保护的 `memory.md`、`AGENTS.md` 与 `.dsh-archive/`。这些路径在维护指令里被明确列为「不要动」。

### 配置

编辑 `cordis.patch.yml` 里 `workspace-maintenance-standard-deferred` 行的 `config`：

- `everyNTurns` —— 维护间隔（轮次），默认 `12`。
- `memoryFile` —— 记忆文件相对工作区根的路径，默认 `memory.md`。
- `agentMdFile` —— agent MD 相对工作区根的路径，默认 `AGENTS.md`（harness 默认发现的文件名）。
- `archiveDir` —— 归档目录，默认 `.dsh-archive`。
- `protectedPaths` —— 维护指令里「不要动」的路径列表。
- `init` —— 初始化提示词正文。
- `brief` —— 维护提示词正文。

`init` 与 `brief` 支持 `{{memory}}`、`{{agentmd}}`、`{{archive}}`、`{{protected}}`、`{{every}}`、`{{base}}` 占位符。

要关掉这个钩子，把整个 `workspace-maintenance-standard-deferred` 顶层行删掉即可。

## 首步掩码如何生效

`first-turn-minimal.mjs` 用 `agent.ctx.tools.restrict({ allow })` 给 agent 装一个工具掩码。掩码在三个条件同时满足时才安装：

1. **preset 匹配**：`agentPresets.composedPreset(agent.ctx)` 等于 `standard-deferred`，否则不装。钩子挂在 host scope，这个条件让它只作用于本预设的会话。
2. **不是委派子会话**：session header 的 `origin === 'subagent'` 或 `delegationDepth > 0` 时不装，spawn/fork 出来的子代理第一步就有完整工具。
3. **首步尚未开始**：session log 里还没有 `step/start`。被恢复的会话都落在这一支，不会被掩码。

安装与撤销的时机：

- **安装**在 `agent/created`。agent 工厂会 `await` 这个事件，而每一步的工具集在 `preStep` 一开始解析并快照当时的限制，所以掩码一定赶在首步解析之前就位。
- **撤销**在第一个 `step/start` 写入 session log 时。首步全程被藏的工具都不可调用（调用其名字返回 `UNKNOWN_TOOL`）；首步出错后重试会开启新的一步，同样拿到完整目录。
- **补装**：`minimalTools` 里某个名字在安装时还没注册，`tools/change` 让它可见后会被补进掩码。

掩码的边界与失败行为：

- **只能约束继承来的工具。** 只在 agent 自身作用域注册的工具掩码管不到，会照常可见，并在 DSH 日志里被报为 `agent-local`。提示段如实列出这一步实际可见的全部工具，包括这些残留。
- **失败即放行。** session log 读不了、或注册表拒绝掩码时，钩子记一条警告并保持完整目录，提示段也不会出现。

不要改回在 `system-prompt/assemble` 里过滤工具：那个瀑布不携带工具，返回的 `tools` 字段会被丢弃，只会剩下一段与事实不符的提示。它在这里只负责追加说明段落。

## 回归检查

`..\tests\first-turn-minimal.test.mjs` 用假的 ctx 和注册表覆盖安装、撤销、补装、委派子会话跳过、未注册名字、agent 本地工具和失败放行。改钩子后运行：

```powershell
node --test "$env:USERPROFILE\.dsh\.agent-presets\tests\first-turn-minimal.test.mjs"
```

测试放在预设目录之外，`sync.ps1` 才不会把它拷进已安装的 bundle。

验证真实效果看会话日志：新建一个任务，读该会话第一步的 `request/header` 事件，其 `tools` 应只有保留清单里的名字；第二步的 `request/header` 应恢复完整目录。

## 排错

- **首步看不到预期工具**：检查 `minimalTools` 列表是否误删，或 `first-turn-minimal` 的 `inject` 行是否完整；再看 DSH 日志里有没有 `first-turn-minimal:` 开头的警告（名字未注册、agent 本地工具、掩码安装失败）。
- **首步工具没变少**：确认会话用的是 `standard-deferred` 预设，且是全新的人发起会话；委派子会话和已恢复的会话本来就不掩码。用会话第一步的 `request/header` 事件核对，不要凭提示段判断。
- **其他 preset 的会话也被掩码**：说明 `composedPreset` 过滤没生效，确认 `cordis-plugin-include` / `dsh-app-boot` 是当前构建。
- **preset 在 Roster 里显示「加载失败」**：DSH 日志里会有 `agent-presets: preset "<id>" failed to mount: <reason>`。最常见原因：`first-turn-minimal.mjs` 的相对路径没被锚定（参见本目录根 [README.md §「为什么 first-turn-minimal 在顶层 insert」](../README.md#为什么-first-turn-minimal-在顶层-insert-而不是-preset-内)）。