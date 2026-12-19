# standard-deferred 预设

`standard-deferred` 在 DSH 内置 `standard` 预设之上叠加一个 `first-turn-minimal` 钩子：对全新、非委派、非计划模式的顶层会话，在第一步只让预设白名单中当前可用的工具进入工具表；第二步起解除这个掩码。

首步不是“只读强制隔离”：默认保留清单为 `ask_user_question`、`pwsh`、`bash`、`read`、`glob`、`grep`、`web_search`；`bash` 在 Windows 不注册，`web_search` 还受所选模型路由的搜索能力约束。`cua_run_code` 这类只在 Agent 自身作用域注册的工具不受掩码约束，因此首步请求可能可见；实际清单以请求的 `tools` 和系统提示里的“本步可见工具”为准，不能写死数量。模型被明确要求本步只用这些工具做只读盘点和确认，不写文件；专用 `write`/`edit` 等从解除掩码后的步骤才按平台、路由、模式和团队状态提供。

适合希望降低首轮工具噪声、避免模型一上来就误调重型工具的场景。

## 与 0.3.0-rc.4 的关系

`standard-deferred` 的共享工具面跟踪内置 `standard`，当前已对齐：

- `progress-updates`：在 persona 后追加 1–2 句进度更新要求；
- `skill-filesystem.customSkillDirs`：加载 `@deepseek-ai/dsh-agent-preset` 随包的 `dsh-doc`、`dsh-upgrade-plugin`；
- `tool-web.fetch: true`：允许 `web_fetch`（首步掩码仍只保留 `web_search`，它从解除掩码后的步骤可见）；
- spawn 子代理不设 `oneShot`：保持上游默认 `false`，允许用 `send_message` 续聊；
- `plugin_manager` 只在有 `profileContext` 的 profile 中启用；`plugin_market` 保持禁用。

仍是本预设刻意保留的差异：首步 `first-turn-minimal` 掩码、中文 persona 的任务确认/grill-me/Ultra 规则，以及 `workspace-maintenance` 钩子与提示词。`cua_run_code`、Host 全局实验插件或 MCP 工具的可见性属于运行时组合，不由本预设声明“全部可用”。

## 任务确认（实质性任务）

对需要多步执行、修改文件或长时间运行的任务（纯问答、澄清、闲聊除外），先实际查看工作区，完成四点分析：

1. 这个领域的顶尖从业者会做什么，而用户没有要求？
2. 他们会从哪些原始素材开始，而不是只使用已整理材料？
3. 他们会采用哪些具体方法、工具和验证手段？
4. 除了 Agent 与用户，还有什么独立证据能证明正确？

把四点分析、重写后的更深入任务和执行计划用一次 `ask_user_question` 交付确认；确认后以重写版为基准，修改后再确认，用户明确跳过才按原任务执行。计划模式下不另问，把确认内容并入提交给 `exit_plan_mode` 的计划，由审批充当确认。Automatic `first-turn-minimal` 在计划模式激活或待激活时会跳过/解除掩码，避免隐藏审批工具。

## 深度追问（grill-me，默认关闭）

确认通过后、实质执行前，用一次 `ask_user_question` 问是否开启。开启后：

- 把任务整理为设计树（每个决策分支出挂在它下面的子决策）；
- 每轮只问当前边界问题：前置条件已确定、现在就能回答、不依赖本轮其他未答；
- 用一次工具调用承载整轮选择板，每问 2–4 个选项，首项推荐标注 `(Recommended)`，每项一句取舍说明，适合多选才开 `multi_select`；
- 用户作答后重算边界，直到所有分支都有明确答案；
- 把全部答案汇总为共识清单作为执行基准；事实自己查，用户拥有的决策才问用户。

不开或跳过时直接按已确认任务执行。对 `ask_user_question` 的空选择不视为同意或开启。

## 周期维护（workspace-maintenance）

两个提示阶段都只生成 user-role notice，由模型用工具自己写入；插件不直接改工作区。完整引擎 `workspace-maintenance.mjs` 与 `dream-rsi` 的副本逐字节一致；预设差异只在 YAML 的配置和文案。

### 初始化

钩子让模型在**第一步可安全写入之后**整理当前工作区的 `AGENTS.md`。`standard-deferred` 在 `turn=1, step=1` 故意延迟这条 notice，因为首步没有专用 `write/edit`；它会在同一轮的下一步或下一轮的首步注入。

初始化和例行维护都不另走用户任务确认，也不替代 persona 对用户任务的确认。`AGENTS.md` 用 `write`/`edit` 写入或修改，以便 `agent-instructions` 在下一步请求前触发重投影；不要用 `apply_patch`/shell 写入却承诺同会话即时刷新。规则只写实际验证过的事实、坑和禁止项，保留仍成立的旧条目。

### 每 12 个 Session turn 的例行维护

- **沉淀经验**：先读再重写工作区根的 `memory.md`，只留下跨会话仍有效的经验；会话开始（进程内首次）会把该文件的截断内容作为 context 注入。
- **清理产物**：仅处理本会话产生的中间文件、临时脚本、重复实验副本和过期输出；移往 `.dsh-archive/` 或删除。
- **修正规则**：只在确证某条 `AGENTS.md` 规则已失效时定点修改。`protectedPaths` 以及自动加入的 memory、AGENTS.md、archive 是“清理时不得删除、移动或归档”的名单，不禁止 memory 重写与 AGENTS 纠错；这是提示约束，不是文件系统强制，DSH 沙箱/审批仍独立生效。

状态记账 `memoryRead/initSent/pending` 是**每个宿主进程内的 Map**，不是持久状态；普通轮次和同进程 resume 不会重复，但插件热重载/进程重启后可能再次向已有会话发初始化或读记忆。持久 turn 计数器保证维护频率继续正确，内存中的错过补发则可能丢失。钩子只在匹配本预设的顶层会话记账并刷新 LRU，避免其他 preset/子代理填满 512 项表。

配置（`workspace-maintenance-standard-deferred` 行）：

- `everyNTurns: 12`、`memoryFile: memory.md`、`agentMdFile: AGENTS.md`、`archiveDir: .dsh-archive`；
- `protectedPaths: [.git, node_modules]`（memory、AGENTS.md、archive 由代码追加）；
- `deferInitFirstStep: true`：首步无专用写工具时不注入初始化；`dream-rsi` 没有此项；
- `maxMemoryChars`（默认 20000）、`init`、`brief` 可调；模板支持 `{{base}}/{{memory}}/{{agentmd}}/{{archive}}/{{protected}}/{{every}}`。

### 门控

只对本 preset 顶层会话；委派子会话跳过；plan mode 激活/待激活时跳过并在下一可服务 turn 补发；空批次 no-step 不插入；仅在每一轮 `step=1` 的已收消息之后、runtime context 之前 splice。被 reject 的 due turn 会记 `pending`，下一次可服务 turn 补发。

## 首步掩码的实现与边界

`first-turn-minimal.mjs` 用 `agent.ctx.tools.restrict({ allow })` 安装工具限制：

- **何时装**：`agent/created` 同步 await；条件是 preset 为 `standard-deferred`、非委派子会话、session log 无 `step/start`、plan mode 未 active/pending；读日志报错按“已开始”放行。
- **何时撤**：首个 `step/start` 的 `session/event`、`agent/disposed`、插件 `ctx.effect` 卸载清理、进入 plan mode 的 `tools/change`。同一 turn 后续步骤和后续轮次不重复掩码；重试产生新步骤时也不重新锁。
- **动态补接纳**：`tools/change` 时先短暂撤掉旧限制再重新读取注册表，因此晚注册的继承工具也能加入；旧实现带着 restriction 查询会把未允许的继承工具看成不存在。
- **声明式撤回提示**：首步 notice 作为 `order: 9999` 的 section 参与 system prompt admission。掩码解除且首步确实装配过 notice 后，钩子用同名 section 的空文本 + `replacement` 撤回它；rc.4 会把“首步精简限制已解除”作为后续 system-reminder 写入会话，避免“仅本步”的旧文字永久留在活动 section 里。
- **只能限制继承工具**：Agent 本地注册如 `cua_run_code` 始终可见；提示词用 `ctx.tools.getAll(agent)` 动态列出实际可见工具并明确以该清单为权威，不宣称能隐藏本地工具。
- **失败放行**：注册表拒绝、session log 不可读、钩子内部异常均记 warning 并保持/恢复完整目录。

不要在 `system-prompt/assemble` 中过滤工具；该瀑布不携带可最终生效的工具表，只适合管理 notice 文本。

## 回归与真实验证

```powershell
node --test "$env:USERPROFILE\.dsh\.agent-presets\tests\first-turn-minimal.test.mjs"
```

单测覆盖掩码安装、首步/第二步撤回、晚注册补接纳、委派/开始过会话跳过、plan mode 跳过与中途解除、agent-local 工具、失败放行。真实效果应在**隔离 DSH_HOME** 的新会话里看模型请求：首步 `tools` 是实际可用白名单 + 本地工具，第二步 `tools` 恢复且会话后续出现撤回 notice；不要用截图或静态配置代替请求证据。

## 排错

- 首步看不到某工具：先看请求 `tools` 是否该工具实际注册；`minimalTools` 只控制继承工具的 allow，平台禁用（Windows 上 `bash`）、路由未就绪（`web_search`）或本地工具都不由它单独决定。
- 首步工具没变少：确认新会话、preset 正确且不在 plan mode；读 `first-turn-minimal:` 开头的日志 warning。
- 第二步仍被要求“只此步可用”：检查安装副本是否已由 `sync.ps1` 更新并重启 profile；旧钩子没有撤回语义，rc.4 下会残留。
- preset 不可见：看 startup log 的 `agent-presets: preset "<id>" failed to mount`；最常见是顶层 `./xxx.mjs` 的锚定或包解析失败。
