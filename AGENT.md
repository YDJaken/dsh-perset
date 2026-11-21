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
- `minimalTools`（standard-deferred 首轮保留清单）与 `first-turn-minimal.mjs` 里的兜底清单必须同步改；当前为 `ask_user_question`、`pwsh`、`bash`、`read`、`write`、`edit`、`glob`、`grep`、`web_search`（Windows 首轮实际可见 8 个，`bash` 被平台禁用）。
- 行为变了就同轮更新三处文档：根 `README.md`、对应预设的 `README.md`、本 `AGENT.md`；`web_search` 首轮保留是用户 2026-11-21 的明确决定，别再砍。
- 本仓库是独立 git 仓（`git -C . status` 查看），与 deepseek-harness checkout 无关；credentials 一律不进仓。

## 已知坑

- Windows 的 `bash` 行靠 `disabled: !!js process.platform === 'win32'` 关闭，两个预设的 shell 行都按平台二选一启用，别只留一个平台。
- preset 在 GUI 下拉里消失 = mount 失败，看 `$DshHome/logs/startup-*.log` 里的 `agent-presets: preset "<id>" failed to mount`；最常见原因见根 `README.md` §「验证发现」。
- Web GUI 的 preset 列表在 settings store 初始化时拉一次；刚装/改完 preset 看不到时让用户按 Ctrl+Shift+R 强刷。
