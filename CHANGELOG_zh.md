# 变更记录

本项目所有值得记录的改动都写在这里。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

[English](./CHANGELOG.md)

## [Unreleased]

### Fixed

- 提炼遇到忙碌会话或提炼轮次并发/中断时，自动使用只读 LLM 摘要；排除插件提问与污染轮次内容，产物/回执/审计明示 LLM 来源，每个 Turn [phase] 前缀只出现一次。空/仅推理/工具/无可复用/模型错误仍失败且不兜底。合成回归及安装版 Electron 检查覆盖忙碌/持续输入成功与提问排除；不写真实 profile 或会话，GUI/live 模型验收仍单独保留。

- 提炼在配置/默认产物目录不可用时，回退到 stat 反推 DSH home 旁的安全目录，产物列表重载后也能发现。忙碌/并发按上条改用只读 LLM 兜底，仅当前 turn 的其它输入污染会话回答。新增 A/B 回归及 macOS `npm run test:real`，通过隔离的安装版 Electron profile、真实 Connection/Gateway/Typert/ClientModules 验证失败重试、Markdown 持久发现和原生 rename 到临时废纸篓。不写真实 profile/会话/废纸篓；真模型模式需显式开启，GUI/live Agent/Windows 验收仍单独保留。

### Changed

- 回收、恢复、移入系统回收站与提炼保持既有行为，全部 core 代码改为显式类型、访问控制、判空与命名辅助方法的 Java 风味 TypeScript。公共契约、错误文案与异步顺序不变；通过 build、103 组提炼及全套回归、隔离 discovery/Electron E2E 与 pack 检查验证，不写真实 profile/会话。

- 回收、恢复、移入系统回收站与提炼在内部 core/adapters 分层后保持既有行为和公共入口。Host 改经类型端口委托核心，构建/打包路径与回归 fixture 同步新目录。103 组提炼、全套回归、安装版 rc.5 discovery 和 10 项隔离 Electron E2E 通过；不写真实 profile/会话，版本/schema/locale 不变。Windows 原生、GUI 与真实模型验收仍单独保留。

- 用户现在可在 PLAN 查看已复核的需求→实现偏差与原因，双语用法同步收进前三选、源会话问答或自动只读 LLM 兜底、无 agent 选择器或 compaction 调用、ID 复制及 Windows 系统回收站拒绝。专门的 skill/需求产出与真实模型成本/质量验收仍不在当前交付内；本次仅改文档，以 build/test 确认无影响。

- 提炼现在立即关闭确认框并在后台继续，面板按会话显示进度、可读失败、重试/直接收进入口，重复点击不会再发送一轮。审计保留具体阶段与 cause 原因并规范化夹带正文；回收站扫描已校验目录中的真实 Markdown，重载后仍显示可复制路径、时间、来源模式与统计。合成回归覆盖各类 turn 失败且不泄漏正文、并行 UI 操作和持久目录发现；真实模型/GUI 与 Windows 原生验收仍待完成。

- 收进前提炼现在向源会话追加一轮问答，等结束后仅保存标识匹配的本轮回答；迟到/无效回答及文件失败均不触发收进。agent 解析失败或上述忙碌/并发条件使用 LLM 兜底，已在 16baf84c 的只读副本定位并修复 seeded 转录漏传继承计数的故障。同步来源模式、失败提示、文档与隔离回归；无 profile 或真实会话写入，真实模型/GUI 验收待做，版本仍为 0.3.2。

## [0.3.2] - 2026-12-02

提炼在未加载 compaction 服务时增加有界的 LLM 兜底；另新增「计划→代码→断言」可追溯审计，补齐十组断言、修掉一个真实的审计日志隐私泄漏，并加入变异校验。剩余三项边界是 Windows 原生、真实模型端到端与 GUI 验收。

### Fixed

- 收进前提炼现在可在未加载 compaction 服务时，使用 DSH 默认 LLM 模型总结已筛选且有长度上限的 user/assistant 转录。仍优先官方压缩；Markdown 与文件回执显示来源和压缩统计。空输入、失败/不完整输出及无可复用内容均中止，不收进、不伪造文件。合成失败/转录回归及安装版 rc.5 的 desktop profile 只读探针使用 LLM 替身；真实模型与 GUI 验收仍待进行。

- 回收站生命周期与重试保证现有 TESTPLAN.md 的计划→代码→断言审计，并补隔离变异验证，以及陈旧读取、行卸载、原生句柄关闭、旧凭据和提炼失败回归。提炼失败的提供方异常细节仅返回 Client，审计不再写入可能包含的正文或凭据。修正当前协议与版本说明；真实模型、GUI 与 Windows 原生验收仍单独保留。

## [0.3.1] - 2026-12-01

在 ~/.Trash 可写但不可读的 macOS 上也能把会话移入废纸篓；提炼重做——改为收进回收站前的可选项，并改用 DSH 上下文压缩，不再单独跑一个 agent。

### Fixed

- macOS「移入系统回收站 / 清空」现在支持可写但拒绝打开目录的 `.Trash`。仍优先 dirfd 移动；open 权限/能力错误时，以同步路径/身份校验紧接原子排他 rename，无 await 窗口、无 copy/删除兜底。此回退不能阻止其它进程替换父目录，不提供 dirfd 级防护。合成 home 回归覆盖注入 EPERM、完整内容、替换拒绝、两级排他移动及失败重试；真实废纸篓 GUI 验收仍待进行。

### Changed

- 收进回收站现在先询问是否用 DSH 上下文压缩提炼会话核心，保存 Markdown 成功后再收进。直接收进跳过压缩；失败明确提供重试或另选直接收进，不静默收进、不伪造产物。已保存文件的路径在面板保留至重载。移除旧面板按钮、agent 选择器与 transcript prompt 路径。中英合成回归覆盖取消、失败、文件写入、并发和会话状态保留；安装版 rc.5 discovery 核对接口，真实模型与 GUI 验收仍待进行。

## [0.3.0] - 2026-12-01

Windows 原生移动在拿到可证明的「只回收」契约前保持禁用；macOS 则把会话移入废纸篓。回收站每行显示可复制的 sessionId，并可选择 agent preset 把会话提炼成 Markdown。

### Fixed

- Windows「移入系统回收站 / 清空」现在安全拒绝原生移动，即使只读 bin 预检成功也不改变会话内容。移除旧 Shell 删除路径：官方 `FOFX_RECYCLEONDELETE` 文档不足以证明不可回收时保留源。路径/卷/bin 门禁、正确 ABI 与可重试凭据保留；seam 回归覆盖 HRESULT 成功范围、拒绝、重试、批量失败及不发移除通知。Windows 原生拒绝验收仍待执行；未实现 COM 删除。
- macOS 移动现在绑定已打开并核对身份的废纸篓目录，相对其句柄调用排他 `renameatx_np`。合成 home 原生回归将父目录换成 symlink 或新目录，确认内容只进入已持有的目录；原目录被并发改名时可能不在系统当前废纸篓 UI 内。
- 提炼在 agent 返回后、创建目录前重新校验最近现存输出父目录，创建后校验最终目录。等待期间父目录被换成指向受保护 home 的 symlink 时，在新增条目前拒绝；回归比较 home 全部条目及源哈希。拒绝目录不猜删；检查不是原子文件系统事务。

### Added

- 回收站每行现在显示紧凑的等宽会话 ID，悬停可查看全文并支持一键复制。剪贴板失败时显示可读原因，并在只读输入框中选中完整 ID 供手动复制。Client 回归覆盖中英反馈、完整 ID（含 `im-link:` ID）、降级、定时确认与卸载清理；Host API 与删除行为保持不变。

- 回收站每行可按次选择 agent，将只读会话提炼为 Markdown，行内显示进度、重试和可选中的文件路径。输出目录可配置（默认源 cwd/d-trash-distill）；缺少执行服务时提供明确标识的手动提示词导出。rc.5 隔离探针及双语回归覆盖源状态保留、与源写锁共存、并发和取消；真实模型/preset 及 GUI 验收仍待进行。

### Changed

- 会话现在可移入 macOS 废纸篓，清空也逐条移入，可在系统层面恢复；Windows 原生移动在 recycle-only 契约得到证明前禁用。同卷原生移动保留安全门禁、可重试的源路径 intent 与旧 staging 凭据恢复；其它平台和跨卷明确拒绝，不 copy 或删除兜底。macOS 不调用 Finder 自动化，不保证「放回原处」元数据。中英 UI 与文档同步；隔离回归覆盖失败、崩溃、占用排队、旧凭据和批量汇总。真实 macOS 废纸篓 GUI 与 Windows 原生拒绝验收仍待进行。

- 文档：历史第 4 期 Windows GUI 删除流程记为维护者真机验证（2026-11-25，安装、侧栏入口、收进回收站、恢复、彻底删除、清空均在原生 Windows 上可用）。6 项 Windows 专属原生回归用例与 rc.2 桌面 GUI 仍未运行，兼容性表、方案与项目说明已写明这条界线。

- 变更记录改为双语：`CHANGELOG.md`（English）与 `CHANGELOG_zh.md`（简体中文）作为同一份记录维护，结构与条目顺序一一对应。任何改动都必须在两个文件的 `[Unreleased]` 下各补一条；发版清单（升版本、打 tag、建 GitHub Release）已写进 `AGENTS.md`。

## [0.2.0] - 2026-11-25

Windows 支持、DSH 长期加载会话的排队删除、审计日志轮转、Client 清理通知（解决删除后又出现在「未分组」），
以及 DSH 0.2.2-rc.2 兼容。

### Fixed

- 物理删除与幽灵记录清理成功后，在删 marker 之后 best-effort 发出公开的 `api-session/removed(sessionId)` 事件，清掉仍驻留在 Client catalog 中的陈旧行——否则它会在「未分组」重新出现。删除失败、排队、仅恢复暂存日志都不发；监听器抛错只记 `removed/warning`，不改变删除结果与清空成功数。新增 14 项合成临时 home 边界回归，以及安装版 rc.5 的 Host Gateway → Client 事件泵/catalog → Workspace 侧栏树复现（送达前该行仍在，送达后消失）。通知仍是不重放的 best effort。
- 锁忙错误带固定前缀 `[D_TRASH_SESSION_LOCK_BUSY] `；下面的排队删除取代了早先「手动重启重试、把 busy 计为失败」的做法。审计中的 `unlocked` 只在真正取到租约且成功释放后才记录，并补了真实租约/审计回归与精确前缀的 Client 回归。
- 删除/清空现在能清理「marker 还在、日志已不存在」的幽灵记录：首次 `stat` 明确返回 `undefined` 且 marker/归档门禁成立时，跳过日志删除、记 `logs-absent`、detach 当前归属、取消归档、删 marker、用已校验的 home 尝试清投影缓存。`stat` 抛错（含 I/O 故障）、快照不可靠、后续持锁复核才发现缺失，仍然拒绝清理。既有 purge 凭据的校验与恢复保持不变。新增幽灵记录、拒绝、交错与恢复回归（Node 与安装版 Electron）。

### Added

- 锁忙会话的排队删除：marker 上私有 `deferredAt`、固定前缀 `[D_TRASH_DEFERRED] ` 的排队确认、中英双语「待删除」状态，以及「恢复」只取消排队并保留普通回收站状态。Host 启动时的后台维护会带着既有门禁与写租约重试；仍忙则保留到下次启动，服务未就绪按退避重试，purge 凭据与排队彼此独立。审计新增 `deferred` 与 `startup`；清空区分为已删除、失败、排队三个数。
- 审计日志按大小轮转：固定 4 MiB / 保留三份、写轮转记录、文件安全校验、失败仅降级 logger。
- Windows 写互斥：经 Koffi 3.1.1 使用与 JSONL backend 同名的内核信号量，不要求 `session.lock` 文件。
- Windows 共享冲突有界重试：每次重试都复核身份与归档门禁并保留可重试凭据；另加平台测试的明确跳过项与跨平台 discovery 启动器。
- rc.2 / rc.5 的打包 API 与隔离构建/测试兼容矩阵、官方租约互通探针，以及 Windows 自检说明。

### Changed

- DSH peer 下限改为 `^0.2.2-rc.2`；开发依赖仍锁 rc.5。不声称 rc.2 桌面 GUI 或 Windows 原生验收。
- 定位与审计日志不再依赖锁文件；POSIX 删除仍要求既有的官方 flock inode，Windows 从不加载该 addon。

## [0.1.0] - 2026-11-22

### Added

- Host 侧回收站 marker、原生归档集成、恢复、读取对账与操作串行化（第 1 期）。
- 会话右键菜单与 hover 动作、生成的 Typert Remote 集成、中英双语 UI（第 2 期）。
- 全局侧栏/面板入口、所属工作区显示、共享 Client 状态、刷新与内联删除确认（第 3 期）。
- 本地 JSONL 会话日志物理删除与清空回收站：官方 flock、同设备 rename 暂存、持久化凭据、崩溃恢复与可重试的部分失败（第 4 期）。
- best-effort 的持久 JSONL 审计日志，含操作阶段与失败原因。
- Host/Client、文件系统、恢复、审计日志与安装版运行时 discovery 的隔离回归。
- MIT 许可、双语安装与使用文档、公开仓库元数据，以及随仓库分发的 `dist/` 构建产物。

### Changed

- 用 `d-trash` 取代本地占位包名；Client 注册与测试夹具改为从 manifest 或生成的 contribution 推导包身份。
- 改用 caret peer 区间，同时保持开发依赖精确锁定；DSH 0.2.2-rc.5 仍是已验证边界。

0.1.0 记录已交付的功能与仓库准备；npm 发布与公开 Release 是另外的步骤。0.2.0 是第一个带 tag 的公开发布。
