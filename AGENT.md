# AGENT.md — 在本仓库干活的规则

面向在本仓库（DSH 自定义 agent preset 源码仓）里工作的编码代理。逐条执行，先读再改。

## 部署

- 改完任何 preset 文件后必须运行 `.\sync.ps1 -Profile web`；只改本仓库对运行中的 DSH 无效——DSH 读的是 `$DshHome/bundles/<preset>/` 里的安装副本。
- 不要手动 `cp` 到 bundles 目录，也不要手改 `# bundle-sync:` 标记行；`sync.ps1` 负责复制并重写标记来触发 HMR。
- `sync.ps1` 会校验两份 `workspace-maintenance.mjs` 哈希一致才部署；改引擎时两份必须逐字节一致（复制同一份过去）。
- 改动只对**新建会话**生效；已存在的会话保留创建时的预设版本。

## Bundle 结构（不要破坏的形状）

- 每个预设目录是普通 npm 包：`package.json` 的 `dsh.bundle.patch` 指向 `./cordis.patch.yml`。
- `first-turn-minimal` 与 `workspace-maintenance-*` 钩子必须放在 `cordis.patch.yml` **顶层** `insert:` 列表里，不能挪进 preset 行的 `config.plugins[]`：顶层行的相对 `./xxx.mjs` 会被锚定到补丁文件目录，嵌套行会按 profile 目录解析导致 preset 标为 broken。
- persona 文本（任务确认 gate、grill-me 深度追问 gate、Ultra 模式）在 preset 行 `config.plugins[]` 的 `persona` 行 `config.prefix` 里；`complete: true`（dream-rsi）表示整段替换系统提示。
- grill-me 门控默认关闭：确认通过后问一次「是否开启」，开启才逐轮选择板追问；两个预设的行为必须保持一致。

## 修改与验证

- 改 `cordis.patch.yml` 后先本地解析校验：用 DSH checkout 的 `node_modules/.pnpm/yaml@*/node_modules/yaml` 包 `parse` 一次；`!!js` 标签的 TAG_RESOLVE_FAILED 警告是预期（DSH loader 自己解析），出现其他错误才是真问题。
- `minimalTools`（standard-deferred 首步保留清单）与 `first-turn-minimal.mjs` 的默认清单必须同步改；当前为 `ask_user_question`、`pwsh`、`bash`、`read`、`glob`、`grep`、`web_search`。不要写死首步数量：`bash` 在 Windows 被禁、`web_search` 受路由 readiness 约束、`cua_run_code` 等 Agent 本地工具始终可见，真实清单以请求 `tools` 和 notice 为准；`web_search` 首轮保留是用户 2026-11-21 的明确决定，别再砍。
- `first-turn-minimal` 的 notice 是被系统提示 admission 管理的同名 section：首步激活，掩码解除后必须返回**同名空文本 + replacement**来撤回；不要改回“解除了就省略该 section”，那会让“仅本步”在后续请求里永久活动。首步安装必须跳过 plan mode（active/pending），`tools/change` 重新计算 allow 前先短暂撤掉旧 restriction，否则晚注册的继承工具会被看成不存在。
- `standard-deferred` 的共享行按 DSH 0.3.0-rc.4 的 shipped `standard` 对齐：有 `progress-updates` 与 `skill-filesystem.customSkillDirs`、`tool-web.fetch: true`、spawn 子代理默认 `oneShot=false`、`plugin_manager` 按 `profileContext`。`workspace-maintenance` 在 standard-deferred 设 `deferInitFirstStep: true`，不要在首步要求写文件。
- 模型可见的自写提示词保留中文，工具名/协议词用原文；不要在提示词里写即将消失的 `workflow`/`ralph` 工具、无限 token 预算，或把 `allowed_paths`/`protectedPaths` 说成平台自动强制。任务确认/grill-me/Ultra 与维护节奏是用户定制，不能删；事实以当前源码与真实请求为准。
- 行为变了就同轮更新三处文档：根 `README.md`、对应预设的 `README.md`、本 `AGENT.md`；改了共享 `workspace-maintenance.mjs` 要同步两份并跑 `node --test tests/first-turn-minimal.test.mjs`。测试也放在 bundle 目录外，sync 才不会把测试拷进安装副本。
- 本仓库是独立 git 仓（`git -C . status` 查看），与 deepseek-harness checkout 无关；credentials 一律不进仓。

## 已知坑

- Windows 的 `bash` 行靠 `disabled: !!js process.platform === 'win32'` 关闭，两个预设的 shell 行都按平台二选一启用，别只留一个平台。
- preset 在 GUI 下拉里消失 = mount 失败，看 `$DshHome/logs/startup-*.log` 里的 `agent-presets: preset "<id>" failed to mount`；最常见原因见根 `README.md` §「验证发现」。
- Web GUI 的 preset 列表在 settings store 初始化时拉一次；刚装/改完 preset 看不到时让用户按 Ctrl+Shift+R 强刷。
