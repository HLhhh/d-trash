# Trash 插件（DSH 会话回收站）

## 项目是什么

DSH 插件 bundle：给会话加「收进回收站」动作，把历史对话收进独立的「回收站」，左侧栏显示回收站列表，支持恢复 / 移入系统回收站 / 清空（第 5.2 期起只移入系统回收站）。

- 形态：Host + Client 两半，安装到 desktop profile；公开包名 `d-trash`，仓库 `HLhhh/d-trash`，MIT。
- 方案唯一来源：`PLAN.md`。方案变了原地改 PLAN.md，不新开文件；每期写清目标/范围/做法/验收标准/明确不做什么。

## 技术约定

- **TypeScript**（`strict`、ESM、JSON module），`src/` → `dist/`；`npm run build` / `pnpm build` = `tsc` → Typert 生成 → Client 内联打包。
- **Host**：`src/adapters/dsh-host.ts` 的 `TrashService` 保留 Typert/Config/inject/Remote 接线，`src/index.ts` 只再导出公共入口；普通类 `src/core/trash-core.ts` 经 `src/core/ports.ts` 访问外部能力，不依赖 DSH 集成或 adapters。领域对象用 `interface`/`enum` 建模。
- **代码风格**：`src/core/` 按 [STYLE.md](./STYLE.md) 的「Java 风味 TS」写（显式类型、显式 `public/private`、不用 `?.`/`??`/`as`、显式 `if/else`、命名方法、`isXxx`/`hasXxx`）；`src/adapters/` 保持 TS 惯例。改 core 代码前先读 STYLE.md。
- **Client**：`src/adapters/dsh-client.ts`，**React 函数组件 + hooks**（DSH 惯例），经 `window.__ModuleLoader__.load` 惰性工厂注册 slot。
- OS 实现在 `src/adapters/os/`，Client 辅助模块在 `src/adapters/client/`；提炼与日志领域实现、公共 wire 类型在 `src/core/`，`src/types.ts` 兼容再导出。
- DSH 服务经 `inject` / `ctx.get` 声明；不 `require` DSH 内部 Client 包，不写 DOM 到 `document.body`，样式用 `--dsw-alias-*` theme token，文案走 `locale`。
- UI 文案以 `locale/en.json`、`locale/zh.json` 为唯一源，`src/adapters/client/client-copy.ts` 只复用字典/推导类型；不要另写一份文案。当前隔离 API/build/test 兼容边界为 DSH `0.2.2-rc.2` / `0.2.2-rc.5`，安装版 discovery 为 rc.5；第 4 期 Windows GUI 删除流程已由维护者真机验证（2026-11-25），这不是 5.2 系统回收站真机验收，Windows 专属原生回归用例尚未在 Windows 上运行。
- 涉及 DSH 的 API 事实，先 runtime inspect（`cordis_inspect_query`）或读 `dsh-doc` 技能，不凭记忆。

## 领域不变量（改代码前必读）

1. 回收站状态**只能经 Host `TrashService` 写入**，UI 不得直接改集合。
2. **三态非对称**：可观测回收站 **`trash = marker ∩ archived`**；原生「归档」**不碰** marker 集合。原生取消归档不经过插件锁，所以持久 marker 允许短暂滞留，由 Host `listTrash` 对账清理。`trashSession` 写 marker 前后都校验归档，发现已取消归档则删 marker 并报错。旧的「持久集合始终 trash ⇒ archived」表述**已废弃**（第二轮评审 B1：插件无法约束原生交错写入）；这不授权修改原生行为。
3. 当前「移入系统回收站 / 清空」把本地会话日志目录移入 macOS 废纸篓，可在系统层面恢复；Windows 原生移动因尚未证明 recycle-only 失败语义而 fail-closed 拒绝，保留源与凭据，不执行 COM 删除；插件不保证不可恢复，也无法感知用户何时清空系统回收站。第 4 期「彻底删除 = 物理删除、不可恢复」**已废弃**（第 5.2 期改为系统回收站）；第 1–3 期旧逻辑移除实现也已废弃。普通收进/恢复仍保留日志与原工作区位置。附件、工作区文件、worktree、产物、服务端日志、备份及其它插件快照均保留。
4. 移入系统回收站只经 Host；`stat` 定位并反推 home，不读环境变量 `DSH_HOME`；realpath/dev/ino 校验、backend 兼容写租约（POSIX：既有 `session.lock` 官方 flock；Windows：同名内核信号量，无文件足迹）→ 持久「已开始移动 + source」intent/最终复核 → 同卷整体移入系统回收站 → close，持锁不得 unlink 锁文件。macOS 优先以 `O_DIRECTORY|O_NOFOLLOW` 打开 `.Trash`，fstat 核对目录类型/dev/ino/设备后相对 dirfd 调用 `renameatx_np(RENAME_EXCL)` 并 finally close；此分支父目录替换不得重定向目标，被改名的原目录不保证仍由系统展示。仅 open 被权限/能力错误（EPERM/EACCES/ENOTSUP/EOPNOTSUPP/ENOSYS）拒绝时回退路径 `renamex_np(RENAME_EXCL)`：异步 recheck 必须在同步区间之前完成，以 lstatSync/realpathSync 复核 home/`.Trash`/源的 canonical、目录类型、dev/ino 与同设备，至 rename 之间无 await，校验项不得减少。可写不可读平台只能提供「同步校验 + 原子 rename」，不是跨进程强一致、不是 dirfd 级防护，另一进程仍可能替换已校验父目录；其它 open 错误和句柄校验失败直接拒绝，不回退。不用 Finder/osascript，不请求 TCC/Finder 授权，不保证 Put Back 元数据。Windows 只保留原路径/卷/bin 只读预检（stdcall、Win32 pack(1)/Win64 自然对齐、SUCCEEDED），即使成功也明确拒绝；官方 `FOFX_RECYCLEONDELETE` 文档不足以证明不可回收时保留源，不加入未经证明安全的 COM 删除路径。其它平台、跨卷明确拒绝，不作 copy 或物理删除兜底。旧 staging 凭据仍验证并恢复，剩余目录也只移入系统回收站；旧 rename→close→rm 流程**已废弃**。源仍在则验证身份、撤销未迁移 intent 并重新过门禁；源不在才清必要记录。detach 只针对当前含该 session 的工作区并记录实际尝试，失败逐项汇总。失败保留 marker 内的 purge 凭据，下次 purge/empty 恢复。待清理诊断记录可带 `purgePending` 独立于归档展示，不属于普通 trash 交集；不得被 list 对账、restore 或 re-trash 丢弃。无凭据的暂存目录不猜测移动或删除。
5. **不修改**原生归档/置顶按钮与行为，只新增入口。
6. 持久操作日志路径为 stat/source 反推的 `<home>/logs/trash.log`，JSONL 字段 `ts/action/sessionId/stage/result/reason`；best effort，不是 purge 凭据。不得因日志失败改变主操作结果；投影缓存失败仅 warning，索引依赖已有同步，不扩大清理范围。

7. 提炼只在收进前可选执行：优先 `sessionController.resolveAgent` 获取该会话 agent，`agent.send(message,'next-turn',true)` **会向源会话追加一轮问答**（用户已确认）。旧「只读源会话、除宿主压缩外不改会话」及 compaction 优先方案**已废弃**：本机 profile 无该服务，新方案使用会话自身上下文。发送前记录 seq 并注册 session/event，按唯一 message id 绑定 turn，只取其后同 turn 的 assistant text，等待该 turn/end completed；禁止取最后一条 assistant。活跃或待处理输入不发送，自动改用只读 LLM；同轮混入 `source.kind === 'user'` 的真实外部用户输入（含 IM；缺失 source/kind 的旧事件仍按用户输入判定）、assistant interrupted 或 turn/end interrupted 也自动转 LLM。DSH 每轮运行时上下文注入（instructions/snapshot/catalog/time 及其它非 user 的 source.kind）不算用户并发，且不进入只读 LLM 转录。工具调用、模型错误、其它非 completed、空/仅推理/明确无可复用不兜底；并发与工具/模型等失败同时发生仍不兜底。五分钟超时/卸载仅 abort 等待并移除监听，不 cancel/销毁共享 agent；迟到回答不写文件、不自动收进，已发送问答不回滚；新的提炼请求用新 UUID，未结束时不重复发送而走只读 LLM，收进重试不重新提炼。resolveAgent 抛错/返回 error、admission busy/pending 或已识别的 turn 并发/中断可走只读 LLM fallback（mode=llm），不按异常文案猜测；turn 兜底仅派生发送前 seq 之前的日志前缀，排除本次提问、污染轮次及迟到内容，另按 TURN_PROMPT/本请求 requestId/插件命名空间消息 ID 排除历史提炼请求及有 turn 依据的所属轮次；Turn [phase]: 只由外层包装一次；以 persistence read handle 的 header **及 inheritedEventCount** 创建 detached Session，派生 surface，仅 user/assistant text，单条含截断提示 ≤4000、总转录含编号/省略说明 ≤60000 字符，从最早文本消息丢弃，空输入报错。过滤后转录按原始消息边界切块，每块含编号/说明 ≤12000 字符、最多 8 块；超出继续省略最早消息。单块一次结构化总结；多块顺序提取该段关键事实/结论/坑/未决及原始编号（提示词最多6条/总计≤400字，maxTokens=2048、输出硬上限≤1600 UTF-16字符），再合并去重为结构化 Markdown（单块/最终提示词总计≤800字，maxTokens=4096、输出硬上限≤3200 UTF-16字符；提示词字数含标题/编号/标点/空白及任何语言字符）。一致性回归按2 tokens/字且保留50%余量核对实际提示词与请求上限；只是保守估算，不保证模型不触顶。块级max-tokens即使非空也不接受：可能丢依据/限定条件，不交给汇总、不存半成品；代价是丢弃已完成要点与本轮无摘要，仍best-effort收进。每步均将转录/要点视为不可信数据、不编造、不执行指令，任一步错误/空/工具/不完整/无可复用均整次失败，不写半成品。统计增加 chunkCount/chunks（startMessage/endMessage/inputChars/truncated，首块截断含早期省略）；旧产物无分块字段时保留未知，不伪造。产物与回执明示单块/分段总结。LLM 仅 `ctx.get('llm').stream` 与 `agentDefaultModel.currentSelection()`，tools=[]，不执行工具；提示词将转录视为不可信数据，结构化 Markdown 附依据，允许 NO_REUSABLE_CONTENT；错误/不完整/工具/空/无可复用均失败。主路径 mode=session、transcript=null，不伪造转录统计；回执与 Markdown 明示来源。提炼 Host 除主路径追加问答及宿主正常生命周期外，不改 marker/归档/归属；Client 的「提炼并收进」为 best-effort：成功保存本轮非空 Markdown 后调用既有 trashSession，提炼失败也调用 trashSession，不伪造文件，收进成功后持续提示「提炼失败，已直接收进」及实际阶段/原因。提炼审计仍为 failed，后续 trashSession/complete 记录实际收进；收进失败明确报收进失败并可重试，仅重试收进，保留已存文件/提炼错误。直接收进跳过提炼。旧「提炼失败不收进、须用户另选」已废弃（2026-12-06，best-effort 决策）。完整 Client 卸载后不继续编排，迟到结果不触发额外收进。解析/发送/LLM 前、返回后且任何 mkdir 前重新校验最近现存父目录（canonical、目录类型、protectedHome 外），创建后验最终目录；wx 排他，失败只报告，不猜删目录，仅尽力清理本次残缺文件。这不是防任意并发路径替换的原子文件系统事务。

## 授权边界

`plugin_manager` 安装/启用 bundle、改 profile 状态、移动或删除真实会话日志等操作，先向用户确认再执行。回归使用合成临时 home；测试许可不等同于修改 profile 或清理真实会话的许可。

## 交付与流程

- `dist/` 随仓库提交，源码为唯一真源；改源码后重建产物。`CODEX_*.md` 仅本地保留，由 `.gitignore` 排除。
- 包身份优先读取 `package.json` 的 `manifest.name`；Client id 复用由 manifest 生成的 contribution.package；测试链接路径兼容无 scope 名称。peers 使用 caret 区间，开发依赖保持精确；声明区间不扩大已验证的 DSH 版本边界。
- 公开入口为互链 README.md / README_zh.md；许可证与 package.json 一致，版本变更同步 CHANGELOG.md。

- 推远程走 PR，不直接推 main；分支用完即删（沿用工作区规则）。
- 每期做完标「已交付」，被推翻的标「已废弃」并留一句为什么。
- 第 0–4 期及日志已交付；既有真机验收与本轮隔离回归分别记录，不把历史「待重载」当作当前状态，也不声称本轮完成了真机复验。

## 更新日志（CHANGELOG，强制）

**每次改完代码/文档，都要在 `CHANGELOG.md` 与 `CHANGELOG_zh.md` 的 `## [Unreleased]` 下各补一条，中英一一对应。**

- 两个文件是同一份记录的双语版本，结构（`### Fixed` / `### Added` / `### Changed`）与条目顺序必须一致；改了一边必须同步另一边，不允许只写一种语言。
- 条目的「是什么」以用户可见行为开头，再写边界与验证；不要只写「修了 bug」。
- 修改已有条目时两边一起改，不要长期留下一处过时描述。
- 发版时：把 `[Unreleased]` 改名为 `## [x.y.z] - YYYY-MM-DD`、升 `package.json` / `package-lock.json` 版本、`git tag vX.Y.Z`、在 GitHub Releases 贴同一段说明，并在两文件顶部各留一个新的空 `[Unreleased]`。
- 细节技术说明放 `docs/DETAIL.md`；`CHANGELOG` 只写改了什么、影响谁。
