# dream-rsi 预设

DREAM-RSI 是一种递归自我改进（RSI）模式。Agent 不一次性给出答案，而是按 A → B → C → D 循环迭代：

- **A 在线探索**：当前策略 `pi_t` 选合法批次，真实执行 `eval_cmd`，把结果写进发现树。
- **B 回放模拟器**：把历史目录中的发现树当作回放池 `H_t`，用 `replay/replay.py` 复演，不调真实评估器、不泄漏未揭示分数。
- **C Dreaming 策略改进**：从 `pi_t` 生成 M 个候选策略，分别在全部历史树上回放打分，按 V 选择 `pi_{t+1}`。
- **D 再部署**：把 `pi_{t+1}` 写入 `policies/pi_<t+1>.py`，下一轮在线探索使用。

整个过程的状态都落在文件里，对话只做摘要：

| 文件 | 作用 |
|---|---|
| `state.json` | 当前轮次、预算消耗、最佳节点、当前策略版本 |
| `tree/nodes.jsonl` | 每行一个发现树节点 |
| `tree/snapshots/<node_id>/` | 该节点工作区快照（优先 git commit 或完整副本） |
| `policies/pi_<t>.py` | 第 t 轮探索策略 |
| `replay/replay.py` | 回放模拟器 |
| `reports/round_<t>.md` | 每轮报告 |

## 工具与暴露面

工具面：shell、文件系统、后台作业、子代理（spawn/fork）、压缩、待办、present、ask_user_question。刻意不引入 plan mode、web search、skill 加载、goals、workflow——调度器驱动的循环自己负责计划，persona 自含全部规则：

- **shell**（bash 或 pwsh，按平台自动启用）— 执行 `eval_cmd`、快照、文件操作。
- **文件系统**（fs + fs-search）— 读写 `state.json`、发现树、报告。
- **后台作业**（jobs）— 长时评估控制。
- **子代理**（subagent spawn + fork，continuable）— C 阶段并行生成 dreaming 候选、回放评估与分支隔离探索；codex / claude-code 行默认禁用，装对应 Bundle 后去掉 `disabled` 即可启用。
- **压缩**（compaction-basic + 工具结果修剪）— 数十至上百轮长会话的上下文压力。
- **待办**（todo）— 轮级记账。
- **present** — 把生成的文件交付给你。
- **ask_user_question** — 仅用于任务确认环节：初始化时把重写后的任务交给用户确认。

系统提示词以 `complete: true` 装载：persona 是唯一的提示词 section，身份、后缀、工具引导等 section 全部屏蔽。runtime 上下文（工作目录、沙箱与审批策略快照）**保持开启**——真实评估与文件写入依赖这些事实。任务工作区的 AGENTS.md 指令走 inbox 用户消息通道，不受 `complete` 影响，照常进入对话。

## 周期维护（workspace-maintenance）

本预设还挂了一个 `workspace-maintenance` 钩子，管两件事。

### 初始化：写下 agent MD

**每个会话开始时**（第一轮的第一步），钩子让模型先把这个任务工作区摸清楚，把"怎么在这个工作区干活"写成一份 `AGENTS.md`：

- 评估命令怎么调、工作区里各个目录和文件各自负责什么、发现树与策略文件的结构；
- 踩过的坑和原因，以及下一轮该怎么绕开；
- 这个工作区特有的禁区（哪些路径不能动、哪些是生成物、哪些改动必须成套做）。

这份文件是 **harness 原生文件**，不是钩子自己维护的：`agent-instructions` 会把工作目录链上的 `AGENTS.md` / `CLAUDE.md` 加载成工作区指令，模型写入时 harness 立刻重新投影它。所以模型写的规则**下一个会话自动生效**，写它的那一个会话里也立刻生效——后面的轮次不必重新摸索这个工作区。

写入指令明确要求：只写在这个工作区里**实际验证过**的事实，不写通用编程常识；文件已存在时先读、只补充或修正，不删除已有条目。

与 RSI 流程的关系：`AGENTS.md` 是工作区规则文件，**不是 RSI 状态文件**。任务确认环节照常先做、照常等用户确认——写这份文件不替代确认环节，也不写 `state.json`、发现树或任何 RSI 状态文件。

### 周期维护：每 12 轮整理一次

**每 12 轮**给模型发一段维护指令，做两件事：

1. **沉淀跨轮次经验** —— 让模型把跨轮次仍然成立的结论（哪些方向已经证伪及原因、哪些策略确实有效、评估器与环境的实际行为与坑）改写进 `reports/memory.md`。要求是「改写而不是无限追加」，并且不得写入未公开分数、真实最优答案或评估器内部细节。
2. **清理产物** —— 让模型把本次会话产生的中间文件、临时脚本、重复的实验副本和过期输出删掉或移到 `reports/archive/`。

`reports/memory.md` 同时是**跨会话的知识通道**：会话开始时钩子读一次并作为上下文注入，模型一上来就带着之前几轮攒下的经验。

维护时如果发现 `AGENTS.md` 里已经不成立或写错的规则，模型会顺手改掉相关的那几条。

### 与 DREAM-RSI 循环的关系

- **不占用轮次。** 维护是 A→B→C→D 之外的一件小事：钩子不写 `state.json`，轮次计数只由循环自己推进。维护指令里也明确要求模型不要改轮次计数、不要重置发现树。
- **不动循环状态。** 维护指令的「不要动」清单覆盖 `state.json`、`tree/`、`policies/`、`replay/`、`reports/round_*.md`、`dream_rsi.yaml`，另有自动保护的 `reports/memory.md`、`AGENTS.md` 与 `reports/archive/`。发现树、回放池、历史目录、当前策略和已有报告都不会被归档或删除。

### 行为与 gate

- **插件不改工作区。** 它只发指令，模型用自己的工具去改——每一次改动仍然走沙箱与审批。
- **只对本预设生效。** 钩子挂在 bundle 顶层（host scope），会听到所有会话的 pre-step 事件；它按 `agentPresets.composedPreset() === 'dream-rsi'` 过滤，所以别的预设不受影响。
- **子代理不参与。** spawn/fork 出来的子代理会话被跳过，避免子代理替父代理整理工作区。
- **按会话轮次计数。** 轮次号是会话的持久计数（不是模型步数），重启后继续。注意它与 `state.json` 里的 RSI 轮次是两个计数，可能略有偏差：钩子按会话轮次触发，报告里的轮次仍以 `state.json` 为准。

### 配置

编辑 `cordis.patch.yml` 里 `workspace-maintenance-dream-rsi` 行的 `config`：

- `everyNTurns` —— 维护间隔（会话轮次），默认 `12`。
- `memoryFile` —— 记忆文件相对工作区根的路径，默认 `reports/memory.md`。
- `agentMdFile` —— agent MD 相对工作区根的路径，默认 `AGENTS.md`（harness 默认发现的文件名）。
- `archiveDir` —— 归档目录，默认 `reports/archive`。
- `protectedPaths` —— 维护指令里「不要动」的路径列表。
- `init` —— 初始化提示词正文。
- `brief` —— 维护提示词正文。

`init` 与 `brief` 支持 `{{memory}}`、`{{agentmd}}`、`{{archive}}`、`{{protected}}`、`{{every}}`、`{{base}}` 占位符。

路径默认相对**会话创建时的工作目录**（不是 `dream_rsi.yaml` 里的 `paths.workdir`）。若两者不同——例如你在会话目录之外启动 DSH——把 `memoryFile` / `agentMdFile` / `archiveDir` / `protectedPaths` 写成绝对路径即可，插件对绝对路径原样使用。

要关掉这个钩子，把整个 `workspace-maintenance-dream-rsi` 顶层行删掉即可。

## 一次性配置

1. **复制本目录下的 `dream_rsi.yaml` 到任务工作目录**（或任何会话开始时可读的路径）。
2. **替换占位符**：`task.name`、`task.metric`、`task.eval_cmd`，以及 `paths.workdir` / `paths.history_dir` / `paths.current_best` / `paths.allowed_paths`。
3. **确认 `paths.forbidden_paths`** 完整覆盖评估器、数据集、提交接口等不可触碰范围。
4. **设置预算**：`budget.total_calls`、`budget.total_time`、`budget.total_rounds`，以及并行度 `parallelism.W`、dreaming 候选数 `budget.dreaming_candidates`。
5. 在 DSH Web GUI 中选择 **DREAM-RSI 模式**，新建会话。

## 触发词（由调度器发送给 Agent）

调度器只做替换 `{t}` / `{timestamp}`，把以下整段发给 Agent。对话里不要把这些再粘一遍——直接发触发词即可。

### 3.1 初始化触发词

```text
初始化 DREAM-RSI。读取 dream_rsi.yaml。
检查工作目录、历史目录、当前最佳方案和评估命令是否可用。
构建初始发现树：根节点 = 当前最佳方案 / 初始工作区。
写入 state.json、tree/nodes.jsonl、reports/round_0.md。
只输出初始化摘要与阻塞项。不要开始在线探索。
```

> 初始化触发词发出后，Agent 先执行任务确认环节：四点深化分析 + 重写任务，通过 `ask_user_question` 请求确认；确认通过后，再用一次 `ask_user_question` 问「是否开启深度追问（grill-me，默认关闭）」；开启则按设计树逐轮选择板追问（评估口径、成功判据、`forbidden_paths` 边界、预算分配、首批探索方向等），边界为空后把全部答案汇总写入 state.json 的任务基准；不开或跳过则直接执行上面的写入步骤。

### 3.2 第 t 轮标准触发词

```text
执行 DREAM-RSI 第 {t} 轮。严格按系统提示词执行 A→B→C→D：

1. 读取 state.json、tree/nodes.jsonl、policies 最新策略、dream_rsi.yaml；
2. 阶段 A 在线探索：pi_t 选择合法批次，真实调用 eval_cmd，新增节点写入发现树；
3. 阶段 B 更新/运行 replay/replay.py，回放历史树，记录 N、max_u、k、V；
4. 阶段 C 生成 M 个候选策略，按 V 选择 pi_{t+1}；
5. 阶段 D 写入 policies/pi_{t+1}.py 和 state.json；
6. 写 reports/round_{t}.md。

对话只汇报：
- 新增节点数与最佳效用；
- 回放模拟器统计；
- 选中策略及理由；
- 下一轮计划；
- 阻塞项。
不要编造 score，不要跳过文件写入。
```

### 3.3 收尾触发词

```text
停止 DREAM-RSI。汇总当前最佳方案、评估证据、文件位置、是否满足提交要求、预算消耗、发现树统计。
写入 reports/final.md。
对话只输出最终摘要。
```

### 3.4 仅 dreaming / 回放触发词（可选）

```text
不执行在线探索。读取历史发现树，运行 replay/replay.py。
生成 M 个候选探索策略并回放评估。
选择当前最优 pi，写入 policies/pi_dream_<timestamp>.py 和 state.json。
写 reports/dream_<timestamp>.md。对话只汇报 V 排名与选择结果。
```

## 推荐使用流程

1. 准备任务工作目录，写好 `dream_rsi.yaml`，把数据、当前最佳方案就位。
2. 在 DSH Web GUI 选 DREAM-RSI 模式，开会话。
3. 发“初始化触发词”。
4. 任务确认：Agent 先输出四点深化分析与重写后的任务，在 `ask_user_question` 中选择「确认执行」；随后可开启 grill-me 式深度追问（逐轮选择板，详见 3.1 节说明）；有意见就提修改，修订后再次确认。
5. 调度器按 `budget.total_rounds` 每轮发“第 t 轮标准触发词”，把 `{t}` 替换成轮号。
6. 预算耗尽或目标达成后，发“收尾触发词”收尾。
7. 若想跳过在线探索、只做策略 dreaming，用 3.4 触发词。

## 硬约束（系统提示词已强制）

- 任务确认环节未获用户确认前，不得初始化状态文件或进入阶段 A。
- 只修改 `paths.allowed_paths` 列出的范围。
- 不修改评估器、评分器、数据集、最终提交接口。
- 在线评估必须真实执行；回放不得调用真实评估器。
- 回放策略不得泄漏未揭示分数。
- 每轮必须把发现树写到 `tree/nodes.jsonl`，不能只保留自然语言总结。
- 必须优先用回放模拟器评估大量候选探索策略，而不是直接在线试错。
- 必须显式报告质量、成本、并行效率三者权衡。
- 如果评估器不可用，停止并报告阻塞，禁止编造结果。