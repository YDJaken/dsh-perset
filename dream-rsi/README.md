# dream-rsi 预设

DREAM-RSI 是递归自我改进（RSI）优化代理。它不一次性给出答案，而是反复执行 A → B → C → D，在用户预算内改进方案：

- **A 在线探索**：当前策略 `pi_t` 选合法批次，真实执行 `eval_cmd`，把原始 `score`、转换后的 `utility` 与诊断写进发现树。
- **B 回放模拟器**：把历史目录里的发现树作为回放池 `H_t`，用 `replay/replay.py` 只回放已记录路径，不调真实评估器、不泄漏未揭示分数。
- **C Dreaming**：从 `pi_t` 生成 M 个候选策略，在同一历史池上回放打分，按 `V` 选择 `pi_{t+1}`。
- **D 再部署**：把 `pi_{t+1}` 写入 `policies/pi_<t+1>.py`，下一周期使用。

所有 RSI 状态落盘，对话只给摘要。文件根目录是 `paths.workdir` 的绝对路径；维护钩子使用 Session 创建时的 cwd，因此开始前须核对两者是同一个目录，否则先和用户解决，不能让状态与记忆分居两处。文件位置默认按 `dream_rsi.yaml` 的 `files.*`：

| 文件 | 作用 |
|---|---|
| `state.json` | 当前 RSI 周期、预算消耗、最佳节点、当前策略版本、已确认任务基准 |
| `tree/nodes.jsonl` | 每行一个发现树节点 |
| `tree/snapshots/<node_id>/` | 该节点工作区快照（优先 git commit 或完整副本） |
| `policies/pi_<t>.py` | 第 t 周期的策略，普通 Python 文件；需用 `pwsh`/已装解释器运行 |
| `replay/replay.py` | 回放模拟器 |
| `reports/round_<t>.md` | 每周期报告 |

## 工具、提示词与 DSH 0.3.0-rc.4

预设显式挂载 shell（Windows `pwsh`／POSIX `bash`）、`read/write/edit/apply_patch`、`glob/grep`、jobs、compaction、可续聊的 `subagent`/`subagent_fork`、`send_message/list_agents/wait_agent/interrupt_agent`、`todo_write`、`present`、`ask_user_question`。`apply_patch` 默认开启；需要同会话即时重投影 AGENTS.md 时应使用 `write/edit`。

`complete: true` 只把系统中所有提示词 section 替换为这份完整 persona，仍保留工具 schema、DSH 运行时上下文（cwd、沙箱、审批）与 agent-instructions 的 user-message 通道。Host 全局启用的实验插件或 MCP（本机如 session_search、timeline）仍会继承进工具清单，即使 guidance 被 complete 压掉；模型应以当前请求的真实工具 schema 为准，不能把 persona 当成工具白名单或安全强制层。`workflow`/`ralph` 在 rc.4 已移除，不再写为“省略的可选工具”；`compaction` 是自动机制，模型工具名是 `todo_write` 而非 `todo`。

`ask_user_question` 用于任务确认、grill-me 的开启询问与选择板，以及需要用户决定的事项。操作协议（确认、路径、预算、回放防泄漏、发现树记录等）由模型遵守；DSH 沙箱/审批会独立拦截越界文件操作，插件并不自动读取 `allowed_paths` 或禁止写入。

## 任务确认与深度追问

初始化后、任何 RSI 状态写入或阶段 A 之前，先实际读取工作区并完成任务确认：

1. 顶尖从业者会做什么而用户未要求？
2. 他们会从哪些原始素材开始，而不是已消化材料？
3. 他们会用什么具体方法和工具？
4. 除了 Agent 与用户，什么能证明正确？

以“更深入，而非更大”重写任务和首轮计划，映射到 `task.*`、`budget.*`、`parallelism.W`、`paths.*` 及实践采用的 `dreaming.*`/`replay.*`/`files.*`/`reporting.*`，用一次 `ask_user_question` 给“确认执行 / 需要修改 / 放弃”。只有明确选择确认才通过；跳过/空答复不是许可。用户确认并明确授权后才写回 YAML；维护钩子永不改 YAML。关键任务、评估器或受限路径缺失时停下问用户，不臆造默认；算法默认（`beta1=0.01`、`beta2=0.1`、`include_current_policy=true`、`seed=42` 等）可按配置标注。

grill-me 默认关闭：确认通过后、RSI 初始化写入前，用一次 `ask_user_question` 询问是否开启。开启后按设计树逐轮只问边界问题（前置条件已定、不依赖本轮未答），一张选择板每问 2–4 项、首项推荐标 `(Recommended)`、每项一句取舍、适合才 `multi_select`，直到边界为空；全部答案共识写入任务基准。事实自己查，决策问用户；不开启/跳过则直接继续。

`allowed_paths` 与 RSI 元文件存在张力时，确认环节要明确让用户把 `state/tree/snapshots/policies/replay/reports/AGENTS.md/memory/archive` 纳入允许范围或给出豁免；未授权不继续。`AGENTS.md` 的自动初始化是规则整理，不等同任务确认，也不允许写 RSI 状态或改 YAML。

## 工作区初始化与周期维护

`workspace-maintenance.mjs` 与 `standard-deferred` 的副本逐字节一致；预设差异在 YAML 配置。初始化与每 `everyNTurns` 个 Session turn 的例行维护都只生成 user-role notice，不给模型预写文件；所有写入仍由模型调用工具并经沙箱/审批。`dream-rsi` 的第一轮首步可用 `write/edit`，所以初始化不会像 `standard-deferred` 那样延迟。

- **初始化**：用 `read/glob/grep` 了解工作区，用 `write/edit` 在 Session 创建的 cwd 下写/补 `AGENTS.md`；只记录已验证的评估命令、目录/文件职责、发现树与策略结构、坑和禁区，不写未公开分数、真实答案、评估器内部或凭据。已有规则保留仍成立部分，仅补充/修正，不整篇删除。它不替代任务确认。需同会话重投影时不要用 `apply_patch`/shell 写 AGENTS。
- **例行维护**：每 12 个 Session turn（钩子的持久计数，不是 RSI 周期计数），先读后重写 `reports/memory.md`，只留跨周期仍成立的经验；清理本会话一次性中间文件，移入 `reports/archive/` 或删除；只在确证失效时定点改 `AGENTS.md`。不推进/改写 `state.json` 的 RSI 周期，不重置发现树；不新增 RSI 周期，但仍占用模型步骤/token。
- **保护名单**：`state.json`、`tree/`、`policies/`、`replay/`、`reports/round_*.md`、`dream_rsi.yaml`，以及自动加入的 `reports/memory.md`、`AGENTS.md`、`reports/archive/`。它们只约束**清理**（不得删除/移动/归档），不禁止 memory 的明确重写和 AGENTS 的定点纠错；列表也是提示文字，不是插件自动强制，真正写入仍受 DSH 沙箱限制。发现树、回放池、历史目录、当前策略和已有报告不得清理。

状态 `memoryRead/initSent/pending` 只在当前宿主进程内存中，进程重启/HMR 后可能向已有会话重复 init 或读 memory；512 项 LRU 已淘汰最久未用的匹配预设顶层会话，并且不记录其他 preset/子代理。持久 turn 计数器保持维护节奏；重启丢失的内存 pending 最多等到下一 due turn。钩子不匹配 preset、不出现在委派子会话、不在 plan mode，空批次不插入，正常只挂每 turn 的 `step=1` 用户消息之后。

配置在 `workspace-maintenance-dream-rsi.config`：`everyNTurns`、`memoryFile`、`agentMdFile`、`archiveDir`（默认 `reports/archive`）、`protectedPaths`、`maxMemoryChars`、`init`、`brief`。路径相对 Session 创建 cwd；若要放在其他目录，让 `paths.workdir` 与该 cwd 一致，或把相关配置写绝对路径（钩子对绝对路径原样使用）。删掉该顶层 row 可关闭维护。

## 一次性配置与触发词

复制 `dream_rsi.yaml` 到任务工作区，设置 `task.name/metric/direction/eval_cmd`、`budget.*`（`online_rounds_per_cycle` 就是 K1、`replay_rounds_max` 是 K2、`dreaming_candidates` 是 M）、`parallelism.W`、`paths.workdir/history_dir/current_best/allowed_paths/forbidden_paths`、`dreaming.*`、`replay.*`、`files.*`、`reporting.*`。禁止遗漏评分器/评估器/数据集/最终提交接口。选定 **DREAM-RSI 模式** 新建会话。

调度器只做占位符替换，然后发送：

### 初始化

```text
初始化 DREAM-RSI。先按 persona 完成任务确认（含可选的 grill-me），经用户明确确认后再读取 dream_rsi.yaml。
检查 paths.workdir 与当前会话 cwd 是否为同一目录，核对历史目录、当前最佳方案、allowed_paths 对 RSI 元文件的授权和评估命令。
初始化发现树：根节点 = 当前最佳方案 / 初始工作区。
写入 state.json、tree/nodes.jsonl、reports/round_0.md。
只输出初始化摘要与阻塞项，不开始在线探索。
```

> 确认前不得写上述 RSI 状态文件或进入 A；AGENTS.md 初始化例外见上。确认包括四点分析、重写任务与计划；随后再询问并执行可选 grill-me。

### 第 t 个 RSI 周期

```text
执行 DREAM-RSI 周期 {t}。严格按系统提示词执行 A→B→C→D：
1. 读取 state.json、tree/nodes.jsonl、pi_t、dream_rsi.yaml 并检查预算；
2. A：pi_t 在合法前沿选批次≤W，真实调用 eval_cmd，保存原始 score 与 utility 及诊断到发现树；
3. B：更新/运行 replay/replay.py，在固定历史树上只走已揭示路径，记录 N、max_u、k、V；
4. C：生成 M 个候选策略（含当前 pi_t），按同一回放 V 选 pi_{t+1}；
5. D：写 policies/pi_{t+1}.py 与 state.json；
6. 写 reports/round_{t}.md。
对话只汇报新增节点数、最佳效用、回放统计、选中策略及理由、下一周期计划与阻塞项。
不要编造 score，不要跳过文件写入。
```

### 收尾 / 仅回放

```text
停止 DREAM-RSI。汇总当前最佳方案、评估证据、文件位置、是否满足提交要求、预算消耗、发现树统计。
写入 reports/final.md，对话只输出最终摘要。
```

```text
不执行在线探索。读取历史发现树，运行 replay/replay.py。
生成 M 个候选探索策略并回放评估；选择最优 pi，写入 policies/pi_dream_<timestamp>.py 与 state.json。
写 reports/dream_<timestamp>.md；对话只汇报 V 排名与选择结果。
```

## 必须保留的协议

- 确认前不写 RSI 状态/发现树/policies/replay/周期报告，不进 A；只有明确确认算通过。AGENTS.md 初始化不替代确认。
- 只改 `allowed_paths` 或明确豁免的 RSI 元文件；不改评分器、评估器、数据集、最终提交接口。`score` 是原值，`utility` 是 maximize 时的 `score` / minimize 时的 `-score`，最佳指最高 utility。
- A 在线评估真实执行；B 回放不调评估器、不泄漏未揭示分；每周期记录发现树；证据不足标“bootstrap/证据不足”；评估器不可用就停报阻塞。
- 优先用回放评估大量候选，不在线盲试；报告质量、成本、并行效率与预算。Ultra 只增加模型侧排查深度，不越过安全、预算、上下文上限。
