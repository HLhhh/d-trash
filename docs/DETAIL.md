# d-trash — 会话回收站、系统回收站与提炼（第 6 期分层）

第 1–4 期、5.2 及第 5 期提炼修订已交付（修订为隔离验收）；原 5.3 面板 agent 提炼已废弃并移除。收进保留日志并归档；普通恢复不变；单条移出与清空在 macOS 将日志目录移入系统废纸篓，可在系统层面恢复；评审三后 Windows 原生移动暂时明确拒绝，源与凭据保留。第 4 期「staging→rm、不可恢复」终态**已废弃**。
方案以随包提供的 `PLAN.md` 为准。既有真机入口和第 4 期两个会话的清理验收已通过（用户既有记录）；
本次开源整理仅运行隔离回归，未安装、重载或修改真实 profile，未操作真实会话。

## 代码分层（第 6 期，已交付）

`src/index.ts` 再导出 `adapters/dsh-host.ts` 的 default `TrashService`、`Config`，保留 `TrashRecord` 与 `DistillDependencies` 类型；`src/types.ts` 再导出 `core/types.ts`。外部 main/exports 不变，经典 Client 仍由 `dist/client.js` 注册，版本仍为 0.3.2。

`core/trash-core.ts` 是普通类，承担 marker∩archived、补偿、purge/recovery、deferred 启动重试、removed 通知、empty 汇总、forSession/exclusive 串行和提炼/产物列表编排。`core/ports.ts` 用结构接口隔离 marker 表及生命周期（TrashTable/TrashStore）、归档与 detach（ArchiveRegistry）、会话观察（SessionLocator/SessionSnapshot）、系统回收站/租约（SystemTrash/WriteLease）、通知/日志/home（RemovalEmitter/OperationLogSink/HomeResolver/SessionHomeResolver）；FileSystemPolicy 承接既有路径检查与重试，DistillPorts 承接既有提炼能力。core 只保留 dsh-session/types 的类型导入，不 ctx.get、不 Remote、不导入 adapters。

`adapters/dsh-host.ts` 保留原 domain version 1/schema、static Config/inject 和 7 个 Remote 签名；构造函数提供端口，Remote 原样委托 core，Cordis init/effect 分别调用 start/dispose。懒打开、失败重试、后台扫描和卸载等待仍由 core 按原顺序执行。`adapters/dsh-bridges.ts` 保留 sessionReader/sessionServices/llmService/transcriptReader；`adapters/os/` 放 system-trash、write-lease、fs-retry。`core/` 同时容纳 purge、distill/turn/transcript/files、operation-log 和 wire types，既有文件门禁与错误语义不变。

`adapters/dsh-client.ts` 保留 React hooks/slots，`adapters/client/` 放 store、workspace-sync、copy、distill-tasks；locale JSON 仍是唯一文案源。`tsconfig.rootDir: ./src` 令内部 dist 镜像新目录；Typert staging 显式复制 Host/core/OS 源与两个兼容入口，Client 打包改用新入口，package files 纳入新目录。生成的 Typert 除源码位置（sourceLocation/声明 source map）搬迁外完全一致，公共 codec/schema 与声明不变。

本轮 build、全套 npm test（103 组提炼，含 pack 负对照）、去掉 DSH_PROFILE_DIR 的 discovery、安装版 Electron 隔离 10 项 E2E、pack dry-run/资源核验通过；真 profile 哈希未变、临时树外写入尝试 0。Windows 专属原生用例仍需 Windows，GUI/live Agent/真实模型质量不由这次结构重构证明。

## Host 协议与状态

`TrashService extends TypertRemoteService` 声明 `typert`、`storageDomain`、`workspaceRegistry`、`sessionPersistence`
依赖。在首次请求（含 apply 后后台扫描）时打开并共享 `trash` domain（version 1），打开失败后允许重试；
卸载先取消提炼及 timer，等待已接纳操作收敛，再关闭 domain。持久化由宿主 storage backend 负责。

**可观测回收站 `trash = marker ∩ archived`。** marker 表与原生归档集合分别持久化；
原生取消归档不经过插件锁，之后的 marker 允许短暂滞留，由 `listTrash` 对账清理。
第二轮评审 B1 因此废弃了「持久 marker 永远指向已归档会话」的严格不变量。
插件不拦截、不修改原生归档/取消归档/置顶按钮或行为。

| 方法 | 行为 | Host 返回值 |
| --- | --- | --- |
| `trashSession(sessionId)` | 先原生归档（`stopActivity: true`），写 marker 前后均校验归档；发现原生取消归档则删 marker 并抛错 | `Promise<void>` |
| `restoreSession(sessionId)` | 排队项只移除 deferredAt、保留归档/普通 marker；普通项先删 marker 再取消归档，失败且仍归档时才补回 | `Promise<void>` |
| `removeFromTrash(sessionId)` | 门禁后持锁整体移入系统回收站、确认源不在、关锁，再清归属/归档/marker/投影缓存 | `Promise<boolean>`（成功 true；lock-busy 排队抛 `[D_TRASH_DEFERRED]`，其它错误带阶段） |
| `emptyTrash()` | 全局边界内逐条移入系统回收站，分别汇总删除/排队/失败数与阶段 | `Promise<number>`（全成功返回删除数；纯排队抛 DeferredError，真失败抛 AggregateError） |
| `listDistillFiles()` | 独立扫描已验证输出目录，不对账 marker | `{ files, warnings }` |
| `distillSession(sessionId)` | 收进前向源 agent 追加问答，保存本轮摘要；resolve 失败或 busy/并发时只读 LLM；不写 marker/归档/归属 | `Promise<DistillResult>`（path/summary/mode=session|llm） |
| `listTrash()` | 对账普通 stale marker；保留 purge 凭据，返回不含私有路径的记录副本与可选 purgePending/deferred | `Promise<Array<[SessionId, TrashRecord]>>` |

marker 包含 `trashedAt`，schema 保留可选 `workspaceId`、`titleSnapshot`；私有 `deferredAt` 表示锁忙后排队，独立于 purge 凭据。
正常收进不写这两个可选字段；工作区显示由 Client 的当前 Workspace 快照派生。
原生归档不会反向写 marker。

同一 session 的操作及补偿串行；`listTrash/emptyTrash` 的全局边界等待此前插件写操作（不等待长时间提炼生成；生成中同 session 的写入/清理拒绝），
并阻止后来的插件写入越过。这个锁只协调 TrashService，不能锁住原生写入。
收进写后校验之后再发生的原生取消归档仍通过后续读取清理。

这些操作不是跨服务事务。归档拒绝时不新增 marker，即使归档已提交也保守保留；
marker 写入失败时，仅在原先未归档且确认没有 marker 时撤销归档；
未知提交状态/不可读 domain 不触发危险撤销。恢复若已取消归档但后续报错，不补回 active marker。
操作和补偿都失败时抛 `AggregateError`，保留两项错误与原始 cause；后续读取可重试清理。

## 移入系统回收站与失败恢复

官方把 session pruning 定义为带外 backend maintenance，持久化 seam 无 delete API。
`src/core/purge.ts` 使用 `src/adapters/os/write-lease.ts` 的 backend 兼容写租约：POSIX 保留官方
`@deepseek-ai/node-addon-system/flock`，以 O_NOFOLLOW 打开既有普通锁文件，不创建/截断/unlink；
Windows 只加载 Koffi 3.1.1，以 `Local\dsh-session-lock-<sha256(resolve(lockPath).toLowerCase())>`
命名的 count-1 内核信号量与 JSONL backend 写者互斥，不需要 `session.lock`，也不加载 POSIX addon。
locate 和审计日志不依赖锁文件；日志存在时，任何平台缺少可靠互斥、匹配 JSONL stat/header/绝对 path 或文件身份时拒绝删除。
安装版 Electron 44.7.0 / Node 24.21.0 直接 import 官方 `src/lease.ts` 实测失败：
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`，所以使用等价协议，没有运行时 TS 转译兜底。
官方 POSIX lease 的 `open('w')` 会截断但不 unlink；本插件采用更严格的既有文件 open。
从 `stat().location.path` 向上依次得到会话目录、slug、sessions 根、DSH home；
根名必须为 `sessions`，home、根与日志/会话路径必须通过 realpath 校验，限定两层会话目录并禁止 symlink。
不读取环境变量 `DSH_HOME`，缺失或错误值都不影响定位；下文 `$DSH_HOME` 均指反推并校验的 home。
取锁后及 intent 持久化后重复 stat/realpath/dev/ino 校验。原目录名只由 stat 提供，不自行编码推导。

无 purge 凭据时，首次定位严格区分三种结果：

- `stat(id) === undefined`：按 persistence 契约确认日志已不存在；在 stat 前后检查 marker 存在且仍归档，跳过锁、intent、rename、rm，只走 detach 当前所属工作区 → unarchive → 删 marker → 尝试清投影缓存。成功返回 `true`，empty 计成功一项；以 `logs-absent/ok` 写明「stat 返回 undefined、日志已不存在、只清记录」，不伪造 `moved-to-trash`。
- 返回 snapshot 但 header.id 不匹配、非 JSONL、路径非绝对或 location 缺失：仍在 gate 拒绝，保留记录与日志；可靠 snapshot 对应的文件系统校验失败（包括 ENOENT）也不等同于 stat 返回 undefined。
- stat 抛错：保留错误与 cause，在 gate 拒绝，绝不把 I/O 故障或抛出的 ENOENT 转为「已删除」。取锁后/intent 后复核时的 undefined 仍拒绝，不切换幽灵分支。

该分支处理客户端陈旧列表将已移走日志的 id 再次收进造成的幽灵记录。已有 purge 凭据优先执行原恢复协议，非法凭据不能借 undefined 绕过校验。幽灵记录不生成虚构 source/target 或删除凭据；detach 等必要记录清理失败仍按实际阶段报告，普通 marker 仍遵守归档交集/对账规则。可重试时再次执行 stat 与归档门禁，不承诺幽灵清理的跨服务事务。
Host 缓存由 stat/source 校验过的 home，供后续幽灵记录的投影清理复用；重启后可从其它可靠会话/凭据定位。清投影仍重新校验 canonical home/cache 路径；没有可靠 home 时仅 `projection/warning`，不从环境变量或 session id 猜路径，日志依既有规则降级 logger。

执行顺序：写租约 → 复核 → marker 保存 `moving: true / source / dev / ino` → 最终复核归档+marker、路径与租约 → 整体移入系统回收站 → 确认源目录不存在 → close 释放租约 → detach 当前所属工作区 → unarchive → 删 marker → best-effort removed 通知 → 尝试清投影缓存。
不在持锁期间 unlink 活锁文件；先确认日志已随目录离开，才清记录。detach 逐工作区检查当前成员关系并汇总实际失败，不调用无关工作区；重试跳过已完成的归属。旧 staging→close→递归 rm 流程**已废弃**，没有直接删除旁路。

### 平台机制

- **macOS 两级实现**：先以 `lstatSync/realpathSync` 校验 home / `.Trash` 的 canonical 路径、目录类型、dev/ino 与同设备，优先 `open(O_RDONLY|O_DIRECTORY|O_NOFOLLOW)` 取得目录句柄，`handle.stat({bigint:true})`（fstat）核对身份、目录类型及设备。最终源 recheck 返回后同步调用 `renameatx_np(AT_FDCWD, source, trashFd, basename, RENAME_EXCL)`，finally close。目标仅为 `d-trash-<uuid>` basename；父路径替换不会重定向到新 symlink/目录；原目录被改名时不保证系统当前废纸篓 UI 展示它。仅 open 返回 EPERM/EACCES/ENOTSUP/EOPNOTSUPP/ENOSYS 时进入路径回退：完成异步 `recheck()` 后，同步复核 home 与 `.Trash` 的 canonical、目录类型、初始 dev/ino、与源同设备，并同步检查源 canonical/目录类型/dev/ino；校验至 `renamex_np(source, target, RENAME_EXCL)` 全段无 await。可写不可读的废纸篓无法取得目录 fd，因此此平台下可提供的最强保证是「同步校验 + 原子 rename」，消除同进程 await 窗口；**不是跨进程强一致、不是 dirfd 级防护**，另一个进程仍可能在校验与 rename 之间替换 `.Trash` 或其父目录。两级均以 RENAME_EXCL 原子拒绝重名覆盖（包括空目录），无需读取/枚举废纸篓；其它 open 错误、fstat/路径校验失败、跨卷或 rename 错误均直接失败，保留源与可重试凭据，不 copy、不永久删除兜底。未引入 Finder、osascript、Apple Events、TCC/权限申请接口或 Put Back 元数据。旧带异步校验窗口的无条件路径 rename 与「open 被拒即失败」均**已废弃**，后者不适用于可写不可读废纸篓。
- **Windows**：旧 `SHFileOperationW + FOF_ALLOWUNDO` 路径**已废弃**，它无法保证不可回收时不永久删除。评审三先核查 `IFileOperation::SetOperationFlags`：`FOFX_RECYCLEONDELETE` 指定回收而非永久删除，但该条没有明确规定回收禁用/预算不足时必须失败并保留完整源。不能据此证明 fail-closed，也不能把 `FOFX_EARLYFAILURE`（遇到错误停止）当成“不可回收一定报错”。`PreDeleteItem` 可返回错误取消，但其引用的 `TSF_DELETE_RECYCLE_IF_POSSIBLE` 也不承诺完整目录可回收。因此按已授权备选方案**禁用 Windows 原生移动**，不创建 COM 接口、不排队或调用 DeleteItem/PerformOperations，没有已取得接口需要 Release，也没有已执行操作的 aborted 结果；未来引入 COM 时必须另证保证并验证所有 HRESULT、aborted、逐项结果与资源释放。本轮没有提交潜在销毁路径或死代码 COM 实现。
- Windows 仍保留只读门禁：绝对本地路径、非 UNC/扩展 namespace/通配符/NUL、长度小于 MAX_PATH；GetVolumePathNameW/GetDriveTypeW 固定本地卷；拒绝挂载别名；canonical、目录类型、同设备 `$Recycle.Bin`；`SHQueryRecycleBinW` 与再次 bin 身份检查。Koffi `__stdcall`、SHQUERYRBINFO 的 Win32 pack(1)/Win64 自然对齐和 inout pointer 保持正确。HRESULT 用 `(hr | 0) >= 0`（SUCCEEDED）接受非零成功、拒绝 signed/uint32 失败值。预检通过后仍报 `ENOTSUP: Windows system trash is disabled…source retained`；预检失败报告对应原因。保留源、marker 内 intent、归档和成员，不发 moved-to-trash/ok 或 removed。普通收进/恢复、提炼和已无日志的记录清理仍可用；已有 legacy staging payload 同样拒绝移动并保留。
- **其它平台/跨卷**：明确拒绝，不 copy 或物理删除兜底。原 Windows sharing 错误的有界重试与每次重做源门禁保留，但 ENOTSUP 不重试；没有把 read-only bin 预检当作可回收承诺。

依据（2026-11-29 核查）：[SetOperationFlags](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-setoperationflags)、[PreDeleteItem](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperationprogresssink-predeleteitem)、[TRANSFER_SOURCE_FLAGS](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/ne-shobjidl_core-_transfer_source_flags)、[SUCCEEDED](https://learn.microsoft.com/en-us/windows/win32/api/winerror/nf-winerror-succeeded)、[SHQueryRecycleBinW](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shqueryrecyclebinw)、[官方 shellapi.h](https://github.com/microsoft/win32metadata/blob/main/generation/WinSDK/RecompiledIdlHeaders/um/shellapi.h)；Darwin 的签名/常量见 [Apple sys/stdio.h](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/stdio.h) 与 [sys/fcntl.h](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/fcntl.h)。这是文档不足以证明安全的保守判断，**不是本轮已原生复现 FOFX_RECYCLEONDELETE 会销毁数据**。

### intent / 崩溃恢复 / 旧凭据

新 intent 的 `moving: true` 表示“已开始移动”，并非系统已接收；目标名称由系统或实现分配，不入持久 schema，不依赖目标身份。
恢复先校验原 source 的 home/根路径：

- 源仍在：必须仍为同一 canonical 普通目录、dev/ino 相符；撤销未迁移 intent，重新调用时走完整归档+marker 门禁和写租约。移动失败保留凭据，list/restore/re-trash 不能丢弃；原生取消归档后仍拒绝重新移动。
- 源不在：视为已移走，继续记录清理；不要求定位或枚举系统回收站目标。即便原调用移动后、确认/审计前崩溃也按此恢复。用户已清空系统回收站也不阻塞清记录。
- 源被替换、路径不可靠或观察 I/O 错误：保留凭据诊断，拒绝猜测。intent 尚未写入就失败，不移动源。

旧 `target/dev/ino/deleting/logsDeleted` 凭据仍只接受同 home 的 `sessions.trash-purge-staging/<encoded-id>-…` 直属路径；旧根内暂存或任意其它目标保留诊断。原 source 存在且身份匹配、target 不在时撤销 intent；source 不在且 target 身份匹配时，持原路径 Windows 信号量和暂存目录写租约，把剩余目录移入系统回收站（当前 Windows 原生移动同样拒绝并保留 payload/凭据）。先持久 `moving: true`，移动后 target 不在可幂等继续；旧 deleting 允许兼容部分 rm 已丢失锁文件的情况，仍不 unlink 活锁。旧 target 已不存在仅在 deleting/logsDeleted/moving 有证据时继续清记录。无凭据的目录不扫不移不删。
凭据仍用 domain version 1 的可选 purge 联合 schema，公开列表只暴露 purgePending，不泄漏私有路径。已有凭据不得降级旧插件。新旧凭据的投影清理复用已校验 source home；幽灵分支沿用前述可靠 home 规则。原生操作与插件并非跨进程事务，移动与 marker commit 之间允许进程中断；不保证断电级 fsync。

失败用 `Move to system trash [stage] (id): reason` 报告，结构化日志包含 sessionId/stage/result/reason。
取写租约遇到占用时，Host `PurgeError.code` 为 `D_TRASH_SESSION_LOCK_BUSY`，消息以精确前缀
`[D_TRASH_SESSION_LOCK_BUSY] ` 开头。Host 仅对无 purge、仍归档的 lock-busy 持久排队，返回 `[D_TRASH_DEFERRED] ` 确认；底层阶段、id、busy 原因与 cause 保留。其它阶段的 EBUSY 不排队，排队写入失败报告 deferred 阶段真失败。
Client 精确识别排队前缀并显示中英「已排队」status，关闭确认框；不模糊匹配 busy/lock 文本。混合 empty 的真失败仍报错，消息分别含 deleted/failed/queued 数（deleted 沿用计数名，表示已移走或幽灵清理成功，不代表物理销毁），AggregateError.errors 只含真失败；纯排队使用 DeferredError，全成功返回删除数。
`emptyTrash` 尝试全部条目，失败汇总成功数与阶段。Client 对失败也重读列表和只读 Workspace 投影，
显示部分成功和可重试的诊断条目。投影缓存失败只记录警告，此时 marker 可能已清除，不保证后续 purge 自动重试缓存。搜索索引依赖下一次稳定搜索观测时的现有同步收敛；已检查的 query API 没有公开 rescan，不调用私有 `_reconcile` 或直接编辑 SQLite。
附件、工作区文件、worktree、产物、服务端日志、备份及其它插件扫描快照均保留；系统回收站恢复不会自动补回已清理的 registry/marker，插件不提供恢复导入功能，不承诺搜索立即消失。
仅覆盖 JSONL 与进程崩溃，不声称断电事务；有 pending 凭据时不要降级旧版插件。

## 删除完成后移除 Client 目录行

已验证安装版 DSH **0.2.2-rc.5** 的公开 `api-session/removed(sessionId)` 通道：
`dsh-api-remotes` 的 allowlist/ctx.on → Host Gateway 的 `$events` emit 帧 → Client Gateway 的事件泵/$on →
Session Controller 的 ClientSessions/SessionManager → catalog 的 ids/byId → Workspace 侧栏分组。
`session-wire-event.ts` 属于日志事件校验，并不消费这个目录通知。

侧栏按 catalog 行与工作区成员求差集，把无归属的可见会话放入「未分组 / Ungrouped」。
删除后仅清工作区/归档/marker 和磁盘缓存，不能移除仍驻留在 Client catalog 中的行；取消归档会让它重新可见。
Host 现在在移入系统回收站或幽灵清理成功、**删 marker 之后** best-effort 发出 removed，再尝试清投影缓存。
成功记 `removed/ok`；emit 的同步异常仅记 `removed/warning`，不改变删除结果、empty 成功数或 complete/ok。
这不是 Host registry 卸载操作；没有调用私有接口或直接修改 Client catalog。

失败、排队、普通恢复/读取/收进及仅恢复暂存日志但尚未清 marker 的路径不发；稍后实际完成删除才发。
`removed/ok` 表示本地 emit 正常返回，不是 Client 收讫。较早的 Host 监听器抛错可能阻止后续转发；
单向通知在断线后不重放，重连时官方 Client catalog 的全量读取负责修复。事件不会禁止原生后续 re-add/重建，
也不销毁所有驻留对象；subagent lineage 保留语义仍归官方 manager。不保证跨通道瞬时无闪烁或搜索立即收敛。

`reappear-evidence.cjs` 运行安装版真实 API Remotes/Gateway、Client 事件泵、ClientSessions/SessionManager、
Workspace model 和侧栏 deriveGroups：物理/幽灵删除后暂停通知，断言 ids 与未分组仍有目标；送达后 ids/byId 与分组行消失、订阅通知。
另验证失败/真实锁排队无通知、catalog 保留。仅缺失的通用 browser snapshot/notify 工具与进程内 JSON carrier 是 seam，
不是自造会话 catalog；源码通过 ASAR 只读、内存转译，不改依赖或核心。14 项 Host 边界回归由 Node 与 discovery 共用。
这不是 React renderer、真实 profile GUI 或 Windows 原生验收；新增链路证据限安装版 rc.5。详见 [PLAN](../PLAN.md) 交付小节。

## 排队与启动自动删除（方案 A）

已加载/已 enter 的会话可能长期由 DSH 持有官方写租约；用户既有真机调查显示 `session.lock` 存在写句柄，官方没有供插件释放其它所有者句柄的公开 unload/close API。
旧的「重启后只能手动再删」方案已废弃。remove/empty 在初次 move 的 lock 阶段 busy 后，只写 marker 的 `deferredAt`（重复 busy 保留首次时间），
不动会话日志/归档/工作区归属、不写 purge 凭据；Remote 列表仅暴露 `deferred: true`，仍属于普通 marker ∩ archived，原生取消归档后的 stale marker 仍由 list 对账。

Cordis class-plugin `[Service.init]` 在构造/apply 后投递 0ms unref timer 并立即返回。Host 取所有排队项快照，
逐项进入插件全局边界并重读 marker，调用原 `purgeSession`，完整保留 stat/realpath/dev/ino、官方写租约、intent/最终复核/移入系统回收站/close 门禁。
成功后正常清成员/归档/marker、尝试清投影；仍 busy 则保留到下次启动，本 Host 不轮询追锁；可手动再次彻底删除。
服务/domain 或尚未开始删除的其它阶段失败按实际阶段记录，后台按 1/2/4/…/30 秒退避重试；扫描异常不会拒绝初始化。
卸载取消 timer，等待已接纳的维护操作后关 domain；依赖撤回时保守保留状态。此机制不保证抢在原生加载前完成，更不会强制删当前忙会话。

真正写 purge intent 时移除 deferredAt；已有 purge 凭据不参与排队扫描，继续只由显式 purge/empty 恢复，不改变原校验语义。
启动中其它阶段失败一旦留下 purge 凭据，就由既有恢复协议处理；list/restore/re-trash 不能丢凭据。
面板显示「待移入系统回收站（重启 DSH 后自动重试）」/“Pending move to system trash (automatically retries after restarting DSH)”。
排队项点「恢复」只取消 deferredAt，保留普通 marker、归档、日志和归属；再次恢复走普通取消归档。删除按钮保留手动重试。

绝不绕过写锁、不 unlink 活锁文件、不夺锁、不调用私有卸载接口。本轮只使用合成临时 home，未修改核心/profile 或操作真实会话；既有真机调查不作为本轮 GUI 复验。

## 持久化操作日志

Host 将操作记录追加到 **`$DSH_HOME/logs/trash.log`**（UTF-8 JSONL，一行一个 JSON）。
这里的 home 由 `src/core/purge.ts` 共用的 stat 路径/realpath 校验反推，**不读取环境变量**。
每个 Host 实例首次定位后缓存该 home，在 purge 移走 source 前预先定位；重启后可从已打开 marker 内
原 stat 写入的 `purge.source` 重新推导。目标会话不存在或清空列表为空时，尝试其它 marker 凭据，
再由 `sessionPersistence.list()` 获取候选 id 并重新 `stat` 校验，不从 id 拼原目录。
若没有任何可靠 stat/凭据（例如全新空 home 的首次调用），无法安全确定日志路径，此次降级到 logger。

POSIX 目录不存在则以 **0700** 创建；日志文件以 **0600** 创建并在每次打开后收紧到 0600。Windows 不承诺 POSIX mode 位等价于 ACL。
已有 logs 目录的权限保持原样；home/logs 的 symlink、日志 symlink 与非普通文件拒绝写入。
文件始终以 `O_APPEND` 打开，不截断；同进程所有实例共用按路径串行队列。
轮转策略固定为 `src/core/operation-log.ts` 的 **`MAX_BYTES = 4 * 1024 * 1024`（4 MiB）、`KEEP = 3`**，不读取环境变量。
每次追加前在同一按路径队列内检查：当前文件**严格大于** 4 MiB 时，先删除最旧的 `trash.log.3`，
再逆序 `trash.log.2 → .3`、`.1 → .2`、`trash.log → .1`，最后新建 0600 的 `trash.log`，先写轮转记录再写业务记录。
刚好 4 MiB 不轮转；使其超限的完整一行保留在原文件，下一次追加才触发。最多保留活动文件加三份归档，
约 16 MiB 历史，**不是硬容量上限**：单条大记录、并发旧句柄和失败会使文件超限。
除了 KEEP 明确淘汰的最旧一份，轮转只改名，不截断、复制或重写已有行；保留窗口内每行仍可在活动文件或 `.1`–`.3` 找到。

轮转使用临时目录 `logs/trash.log.rotate` 的排他创建避免协作进程同时移动并覆盖归档，追加不持有这个 guard。
竞争时最多等待约 480 ms 后降级 logger；不抢占 guard。进程在轮转中崩溃可能留下 guard，后续超限追加仍会重试并降级，
需在确认所有写者均已停止后人工移除残留 guard；不自动猜测它是否失效。这不是跨进程强一致或崩溃原子轮转。
另一个实例若已持有旧文件句柄，rename 后仍可能把完整行写进已轮转文件，**不因 rename 丢行，但 `.1` 会偏大**；
继续轮转后文件序号还会变化，最终仍受 KEEP 淘汰。轮转中失败可留下已完成的改名，不做危险回滚。
活动文件与所有待轮转路径均拒绝 symlink/非普通文件；归档路径会在任何改名或淘汰前全部检查。

每行固定包含 `ts`（ISO）、`action`、`sessionId`、`stage`、`result`、`reason`。
成功且无原因时 `reason: null`，清空汇总 `sessionId: null`。

| action | stage / result |
| --- | --- |
| `trashSession` / `restoreSession` | 每次调用一条 `complete`，成功 `ok`，失败 `failed` 并保留原因 |
| `removeFromTrash` | purge 阶段 + 一条 `complete` 结果，包括门禁/依赖失败 |
| `emptyTrash` | 每条会话的 purge 阶段与 `complete`，以及一条 `summary`；原因包含删除/失败/排队数，空列表也有汇总 |
| `startup` | 每个排队条目的 purge 阶段与 complete（ok/deferred/failed）；扫描依赖失败为 scan/failed |
| `recovery` | 每条待恢复凭据的阶段与 `recovery` 结果；兼容结果名 `deleted` 现表示日志已移走或旧凭据确认已不在、`unmoved` 表示未移动，失败 `failed` |
| `distill` | `started/ok` → `completed/ok` 或 `failed/failed`；失败原因含 gate/read/path/resolve/turn/write 或 llm/transcript、llm、llm/write，完成 reason 为 session 或 llm；不记录正文或模型凭据 |
| `log-rotate` | 成功 `complete/ok`；`reason` 含文件序号、保留范围、实际淘汰文件或 none 和阈值；失败按实际步骤（含序号）降级 logger |

purge 成功阶段覆盖 `gate/locked/recheck/intent/moved-to-trash/unlocked/detach/unarchive/marker/removed/projection`，幽灵记录使用独立的 `logs-absent`；
工作区 detach 每次实际尝试各记一条，不为非成员或零归属伪造 detach 行；日志行数不固定。
`unlocked/ok` 仅在真正取得租约且 `release()` 成功后写入；取锁失败不产生 `locked` 或 `unlocked` 行。
lock-busy 排队路径为 `gate/ok → lock/failed → deferred/ok → complete/deferred`，deferred 的 reason 含 busy 原因；排队写入失败则 `deferred/failed → complete/failed`，正常成功为 `moved-to-trash → unlocked → detach（如有）`。旧 `renamed / logs-deleted / delete-staged` 审计阶段**已废弃**，仅历史日志保留。
失败按实际阶段记录，缓存清理失败为 `projection/warning`。
每条追加尝试都会等待完成；moved-to-trash 事件在测试 SIGKILL 前已写出。日志不是业务提交凭据，
也没有断电级 fsync 保证。任意定位、轮转、创建、打开、追加、关闭失败均不改变主操作结果，
只降级 `ctx.logger.info`，携带原记录与 `logError`；降级 logger 自身抛错也会吞掉，后续记录仍可重试。轮转失败时轮转记录与原业务记录分别降级；不把业务成功改为失败，也不替换原业务异常。磁盘失败仍不承诺每条落盘。
Client 不展示操作日志，`listTrash` 读取/对账不额外写操作记录。

将下面路径替换为 stat 反推的实际 home，即可直接查看（无需桌面 stdout）：

```sh
tail -F '/实际的 DSH home/logs/trash.log'
grep -h '"result":"failed"' '/实际的 DSH home/logs/trash.log' '/实际的 DSH home/logs/trash.log.'[123]
grep -h '"action":"log-rotate"' '/实际的 DSH home/logs/trash.log' '/实际的 DSH home/logs/trash.log.'[123]
cat '/实际的 DSH home/logs/trash.log.3' '/实际的 DSH home/logs/trash.log.2' '/实际的 DSH home/logs/trash.log.1' '/实际的 DSH home/logs/trash.log'
```

`tail -F` 按文件名跟随轮转；归档尚未生成时，grep/cat 对不存在路径会提示错误。旧句柄迟到行可能使按文件序号拼接的结果不严格按时间排序。

## Client 入口、面板与共享投影

惰性 ModuleLoader 工厂仅从浏览器模块表获取 React，Remote contribution/codecs 在构建时内联。

| Slot | 身份 | order | 用途 |
| --- | --- | --- | --- |
| `sidebar.workspaces.session.menu.item` | id=`trash-menu` | 350 | 收进菜单项 |
| `sidebar.workspaces.session.row.action` | id=`trash-action` | 50 | hover 垃圾桶、Tooltip、aria-label |
| `sidebar.panellist` | id=`trash` | 40 | 回收站图标，label 为读取当前 locale 的 thunk |
| `main` | key=`trash` | — | 全局列表、恢复、移入系统回收站、清空、内联确认、空/加载/错误态 |

入口 id 与 main key 配对，由 sidebar owner 导航。菜单项位于原生 Archive 之前，
hover 的 50 位于原生 Archive 100/Pin 200 之前，不替换内置条目。
文案以 `locale/en.json`、`locale/zh.json` 为唯一源，`client-copy.ts` 直接复用并推导类型，构建时内联；
移除未使用的 `trash.title` 别名，保留 `meta.title` 和 UI `panelTitle`。样式用 `--dsw-alias-*` token；字典、订阅、读取流和 Tooltip 资源随生命周期清理。

Client 先 `await ctx.remote.$mount(contribution)`，再 `ctx.get('remote.trash')` 取 namespace。
不要在挂载前 inject 自己的 `remote.trash`（会等不到 apply），也不要通过未声明的
`ctx.remote.trash` 属性访问（Cordis 会拒绝）。生成方法直接调用采用位置参数，如
`trash.trashSession(sessionId)`；Gateway 再编码为 wire `args: { sessionId }`。
七个方法返回 `RemoteResult<T>`，UI 显式检查 `ok`。

菜单、hover 与所有面板共用 `trashStore` 和同一写入层：发起时登记递增序号，
响应在 Client 包装为携带原票据的结果。每 session 的最新序号与 empty 的全局边界共同判旧；
旧响应不执行 upsert/remove/clear，而是重拉 Host `listTrash`。迟到 empty 也不能清除后来收进的条目。
这是单个 Client bundle 内的操作顺序，不是 Host 提交 revision 或跨 Client 同步协议。
读取仍有请求 token、基线和期间已接受变更的重放保护。

列表按收进时间倒序，标题按 `titleSnapshot` → Session catalog title/displayTitle → 短 id 兜底。
所属工作区按 `useWorkspaces().items[].sessionIds` 查当前 `title`，重命名或归属改变随快照更新；
无归属显示「无所属工作区 / No workspace」，不拿历史 `workspaceId` 当显示名。
排队条目显示 deferred 文案，恢复只取消排队；普通条目每次渲染再与 `archivedSessionIds` 求交集；带 `purgePending` 的待清理记录独立保留、禁用恢复并提示重试。UI 过滤只改投影，不写 Host marker 表。

## Workspace 同步边界

第二轮评审废弃 `uiWorkspace.archiveSession` unary echo：它会再次写 Host，迟到时能覆盖已经成功的恢复。
现在收进、恢复、删除、清空和面板读取统一使用**只读**路径：

1. `remote.workspace.follow(signal)` 读取新流的首个 `baseline`，其归档/置顶集合直接取自 Registry。
2. 在 `workspaces.list` 上调用已核实的 model `replaceArchived/replacePinned`，仅安装变化的集合。
3. 中止并关闭该读取流。新操作或投影变化会使在途基线失效，旧基线丢弃后重读。
4. 订阅 model；迟到的原生 follow 若再次改变归档/置顶投影，就重新读取权威基线修正。

因此不会为了同步视图再次调用业务 archive/unarchive；无增量 follow 时两个方向也能更新，
迟到帧最终按权威读取收敛。原生 UI 对 Workspace snapshot 的订阅负责隐藏归档及清理当前视图。
不保证不同通道间瞬间无闪烁。显式刷新失败向调用 UI 报错；后台刷新失败在下一帧、动作或手动刷新重试。
只读首帧仍需要可用的 Workspace follow endpoint 及读取权限。

此能力依据安装版 rc.5 以及 npm pack 获取的 DSH **0.2.2-rc.2 / rc.5** 源码：`WorkspaceController.list = model`，
`ClientWorkspaceModel.replaceArchived/replacePinned`，以及 `WorkspaceFeed.baseline/follow`。
服务 facade 的 `WorkspaceSource` 类型只承诺读取/订阅，本插件对实际 model 方法做能力检查；
没有从内部 Client 包运行时 require，也没有改 DSH 核心。升级 DSH 后需重新核实这个版本边界。

## 构建和验证

`npm run build`（或 `pnpm build`）依次运行 TypeScript、Typert 生成器和 Client 打包。
生成器在临时目录读取精确版本依赖源码，不修改依赖或链接。

新增 13 项 `deferred-regressions.mjs`（Node 与 discovery 均执行）覆盖真实锁排队/时间与 inode 保留、重启完成/仍忙、恢复取消、非 lock EBUSY、purge 凭据优先、empty 混合汇总、排队落盘失败、真实 Cordis init、stat/domain 就绪重试及卸载。Client 另验证双语行/status、精确前缀、RemoteResult/transport 与取消排队保留行。

`npm test` 覆盖 Host 操作/补偿/串行化、Remote codecs、共享面板、响应倒序、文案及资源清理，
以及合成临时 home 上的真实写租约及临时目录 move、外部锁竞争、SIGKILL 后恢复、失败重试和 restore 回归。
`npm run test:discovery` 需设置 `DSH_NODE_EXECUTABLE` 为安装版 Electron 可执行文件的绝对路径，
`DSH_INSTALL_DIR` 为安装版 `@deepseek-ai/dsh` 包目录；使用安装版 Electron，覆盖 resolver、Loader、Gateway 注入与实际 slot RPC，
并运行真实 Registry、DomainFacility、WorkspaceFeed、ClientWorkspaceModel 的隔离交错复现。
旧协议/UI回归明确使用 `legacy-purge-seam.cjs` 隔离文件 I/O；第 4 期文件系统套件已适配 5.2，不替换原生写租约；注入的 SystemTrash 将源 rename 到临时模拟回收站，替换 persistence stat 的合成元数据、工作区服务与故障时机，Domain 使用真实 facility 与临时文件介质。现有 32 项 system-trash 专项覆盖新旧凭据、跨卷拒绝、源替换、空成功、移动前后中断和清空混合汇总；macOS 原生两级 rename 仅使用注入的临时用户 home。注入 open EPERM/EACCES/ENOTSUP/EOPNOTSUPP/ENOSYS 验证路径回退成功、inode/完整多代与嵌套 payload 保留；recheck 等待期间替换 `.Trash` 为 symlink/普通目录，在同步校验时拒绝且源与全部内容完整。两级均覆盖 RENAME_EXCL 拒绝覆盖空/非空目标及跨设备门禁；EIO open 错误不回退；回退最终门禁失败保留 Host intent 并可重试。原 dirfd 父目录替换回归仍核对内容只进入已打开目录，替代目录为空，最终门禁失败后可重试。另有 review3fix 6 组验证 Windows 只读 seam、HRESULT 成功范围、各门禁、成功预检仍拒绝、Host 重试/清空保留记录与无通知，及禁止危险原生绑定的源码断言。Node 和 discovery 都执行这些回归，均不调用真实 Windows Shell 移动；不把合成 home 原生 ABI 验证称为真实废纸篓 GUI / Windows 真机复验。
同一套 37 个文件系统场景（原 34 + 定向 detach/无归属/多归属失败重试 3 项）也由 discovery 在安装版 Electron 下执行；
另以安装版 WorkspaceEntity 核对只清实际成员的持久记录。夹具默认删除环境变量 `DSH_HOME`；
覆盖无变量时移走日志和清投影、错误变量不重定向删除/恢复/投影，以及层级过深/过浅和各级 symlink 拒绝。
SIGKILL 回归按真实两层目录枚举规则验证重启前后残留不可发现、其它会话仍可见；
另有点目录正向对照、非法 intent/recovery 拒绝及无凭据暂存保留断言。trash transport 不直接修改 Client 归档集合。
这不等同于真实 React renderer 或真实 profile GUI 验收。

另外 29 个持久化日志场景在 `npm test` 和 discovery 中各运行一次：成功/失败 JSONL、权限、
全部 purge 成功阶段及逐阶段失败、empty 逐条/汇总、无 source 的 recovery 成败、写入与降级 logger 同时失败、
队列失败后重试、symlink 拒绝、无可靠 home 降级，以及跨 Host 操作/多个 logger 实例/两个子进程并发追加。
新增 8 项使用实际 4 MiB 阈值验证边界与下一次追加轮转、KEEP 淘汰、逐行完整保留、归档 symlink 拒绝、
轮转失败与建新文件失败不改变业务结果及重试、guard 忙时降级、两个子进程加四实例并发轮转逐行核对，以及跨进程旧句柄迟到写入 `.1`。
全部 37 个文件系统场景也逐条核对 Host report 已落盘，SIGKILL 回归额外核对 `moved-to-trash` 记录仍在磁盘。

公开包身份为 `d-trash@0.3.2`，MIT，目标仓库 `HLhhh/d-trash`；版本不对应期号。locale 的 `meta.detail` 指向此文档，packed 文件包含 PLAN、
docs、双语 README、LICENSE、CHANGELOG、locale、icon、patch 和运行产物；`dist/` 随仓库提交，`CODEX_*.md` 仅本地保留。
Cordis peer 为 `^4.1.0`，DSH peers 为 `^0.2.2-rc.2`，node-addon-system peer 为 `^0.1.2`；开发依赖保持精确，
Node 要求 `^22.19.0 || >=24.0.0`。这些声明区间不代表后续 DSH 版本已验证。Client id 复用 manifest 生成的 contribution.package；测试和夹具读取 manifest.name。
安装和使用见 [English README](../README.md) / [中文 README](../README_zh.md)。`profile-boot.cjs` 是历史只读真实 profile 诊断入口，不在默认测试链；
本次只同步其包身份并做语法检查，不运行真实 profile boot。开源整理的隔离验收结果见 [PLAN](../PLAN.md)；详细输出保留于本地 CODEX 报告，不随仓库或包分发。


## 平台与版本兼容 — 2026-11-23

rc.2/rc.5 的 persistence stat/list/location、JSONL lease/win32、WorkspaceRegistry archive/unarchive/归档集合、
Workspace.sessionIds/detachSession、storage-domain defineDomain/domainTable/Domain.table、Typert Remote 和生成协议，
以及 ClientWorkspaceModel、WorkspaceFeed、Session catalog 源码均一致。两版的真实 npm 包分别完成隔离 tsc、
Typert、Client 打包、完整 smoke、原生 lease 互斥及 feed/model 探针；其它传递依赖复用开发树，非完整旧版 Desktop。
rc.5 仅在 Workspace UI 新增 picker factory、Sidebar 新增 sidebar.session.action 等 UI；本插件四个 slot 契约无变。
Client 运行时显式检查 model 的读/订阅/replace 方法及 remote.follow；缺少能力直接失败，不发起第二次归档业务写作为兜底。
rc.5 安装版 Electron discovery 通过；本轮没有 rc.2 Desktop GUI、Windows 或真实会话验收。

Windows 的信号量与 backend 的命名、FFI 签名、0 超时、释放顺序相同；不使用插件私有目录锁。
暂存恢复同时检查原路径和暂存路径的信号量，因为 rename 不会改变内核对象名。
命名信号量在同一个 Windows 登录会话（Local namespace）内互斥，崩溃后最后一个句柄关闭才销毁，
没有超时抢锁；与官方相同，不提供跨登录会话的排他，也不能阻止释放后原生重建 source。
POSIX 的 inode 锁随 rename 移动，Windows 的路径名锁留在原路径；因此两者的命名模型不同，
但对各平台 backend 写者的排他协议相同，不宣称跨进程维护事务。

Windows rename 对 EBUSY/EPERM/EACCES/ENOTEMPTY 最多 5 次，每次重试重新验证 stat、dev/ino、
canonical path、租约与归档+marker 门禁；macOS 排他移动不覆盖目标；Windows 当前在只读预检后拒绝，不分配系统目标；不跨卷复制。系统移动有界重试，旧暂存凭据复核身份后也只移动；
耗尽重试保留 intent/deleting，供下次 purge/empty 恢复。Windows 使用 realpath/lstat 与非零 ino 验证，
不依赖 O_NOFOLLOW 支持；POSIX 继续使用 O_NOFOLLOW。盘符/路径大小写可比对，junction/symlink 仍拒绝。

测试通过数和 SKIP 分开输出。Windows 跳过原 POSIX symlink/O_NOFOLLOW、缺锁拒绝、SIGKILL 场景和 mode 位断言，
另跑无锁文件、命名信号量竞争/大小写、终止进程释放、junction 拒绝、注入移动的 sharing 重试及审计用例。
macOS 跳过明确要求 Windows 的 6 项，不把注入错误的策略单元测试当作 Windows 原生验收。维护者已于 2026-11-25 在原生 Windows 的 DSH 桌面 GUI 验证通过第 4 期删除全流程（安装、侧栏入口、收进、恢复、彻底删除、清空）；该历史验收不覆盖 5.2 系统回收站；这 6 项原生用例和 5.2 Windows 原生拒绝真机验收仍待执行。

<a id="windows-self-check"></a>
## Windows self-check

在 checkout 中使用 PowerShell，Node 需满足 package.json engines。命令只运行合成临时 home，
不需要安装插件、不操作真实会话。npm ci 仅安装本项目依赖。

```powershell
npm ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
npm test 2>&1 | Tee-Object platform-test.log
if ($LASTEXITCODE -ne 0) { throw 'tests failed; return platform-test.log' }
npm run test:discovery 2>&1 | Tee-Object platform-discovery.log
if ($LASTEXITCODE -ne 0) { throw 'discovery failed; return platform-discovery.log' }
npm pack --dry-run --json --cache "$env:TEMP\d-trash-p52-npm-cache"
if ($LASTEXITCODE -ne 0) { throw 'pack failed' }
```

预期 build 输出 Typert / Client generated/bundled；npm test 的平台、system-trash、phase4、日志、幽灵记录、排队、重新显示、Host/Client/生成器套件均输出 PASS，退出码 0。仅平台不适用的 POSIX/macOS 用例可带明确原因 SKIP；5.2 Windows 原生专属用例本轮未执行，不把预计数量当作真机结果。
无安装版变量时 discovery 明确输出 SKIP，不算 discovery 通过。若已安装 DSH，可仅设置以下两个路径再运行；
runner 负责 ELECTRON_RUN_AS_NODE、等待 GUI 子系统 Electron 退出和转发输出，无需修改 profile：

```powershell
$env:DSH_NODE_EXECUTABLE = 'C:\实际安装路径\DeepSeek Harness.exe'
$env:DSH_INSTALL_DIR = 'C:\实际安装路径\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh'
npm run test:discovery 2>&1 | Tee-Object platform-discovery.log
if ($LASTEXITCODE -ne 0) { throw 'discovery failed' }
```

有效 discovery 应输出 runtime 中的 electron/node/dsh、official-lease-import 的明确结果，
official-lease-mutual-exclusion 的 bothDirections/reacquire=true、四个 slot/Gateway 证据和最终 PASS，
不能只有 SKIP。pack 应列出 d-trash、dist/adapters/os/write-lease.js、dist/adapters/os/fs-retry.js、dist/adapters/os/system-trash.js 与所需资源，无 CODEX 报告。
失败时回传两份 platform 日志、命令退出码、node --version、npm --version、Windows 版本与 CPU 架构；
不要回传真实会话内容。保留失败原文；不跳过锁竞争/路径门禁来获得绿色结果。

<a id="p52-manual-acceptance"></a>
## 5.2 系统回收站真机验证步骤（尚未执行）

本轮只运行临时目录隔离回归，未写真实 `~/.Trash` / Windows 回收站、未安装插件、未改 profile、未碰真实会话。历史第 4 期 Windows GUI 验收不覆盖本次语义。以下操作由维护者在明确授权的测试环境手动完成，使用新建的无价值会话，保留原 source 路径；不要用日常真实会话试验。

macOS：

1. 在专用测试环境启用构建后的 bundle，创建两个仅含测试文本的会话，收进插件回收站；确认普通恢复仍保留日志及归属。
2. 对一个未占用的测试会话点「移入系统回收站」，确认说明包含系统恢复；应全程没有 TCC/Finder 自动化授权弹窗。操作若被权限拒绝，应保留源及 purgePending，不通过 Finder/osascript 重试。
3. 核对原 `sessions` 下目录消失，系统废纸篓出现 `d-trash-<uuid>` 目录，内含全部日志代际与 `session.lock`；原生归档、所属工作区、marker 与磁盘投影记录均已清理。审计为 moved-to-trash→unlocked→detach（如有）→unarchive→marker→removed→projection→complete，无旧三阶段。
4. 系统废纸篓不保证「放回原处」；可用系统操作将目录手动移回所记原 source 路径，验证内容仍在。系统恢复不自动补回被清的归档/工作区/marker，重新发现依赖 DSH 现有机制。
5. 加载另一个测试会话持锁后清空，确认 busy 排队不移动；重启 DSH 后按原队列规则重试。对多个无锁测试条目清空，检查逐项移动及成功/排队/失败汇总。可在专用测试卷放置合成 home，与用户废纸篓不同卷时应明确拒绝、源完整；不为验证创建或删除日常会话。

Windows（当前版本的预期是安全拒绝；尚未执行）：

1. 在独立 Windows VM / 专用测试用户运行上面的 build/test/discovery/pack 自检。不要安装 bundle 或改 profile。记录 OS/CPU、Node/Electron/DSH 版本、退出码与 PASS/SKIP；Node 的只读 seam 绿测不代替原生预检。
2. 在测试用户固定本地卷创建无价值合成目录，写入中文/空格文件名、嵌套目录、多代日志与非空 payload；记录递归相对路径、大小、哈希及源 inode。用一个本地 Node 脚本 import `dist/adapters/os/system-trash.js`，调用 `new NativeSystemTrash().move(source, await lstat(source,{bigint:true}), async()=>{throw Error('unexpected mutation gate')})`，捕获错误后重新比较目录清单/哈希/inode。正常 bin 预检成功也必须是 ENOTSUP，不能调用 recheck；源完整保留、测试用户回收站无新增，无确认/进度/错误 UI。
3. 仅在可销毁 VM 中分别设置回收站预算不足（合成目录超过预算）和禁用回收策略，再重复步骤 2。当前版本仍应拒绝：预检失败或 ENOTSUP；源完整、无系统回收站新增。这验证拒绝实现，不能验证未实现的 COM 成功路径。不要改日常用户策略。
4. 对 UNC/超长/通配符/NUL 输入验证路径门禁；对可移动盘、挂载别名、无可用 bin 或跨设备验证预检拒绝。只使用合成路径。运行 Host seam 回归核对单条/重试/empty 为失败、intent 与归档/成员保留、不发 removed；已有 payload 的 legacy staging 保留。普通收进/恢复/提炼不受平台拒绝影响。
5. 将来启用 COM 前须另立验收：官方契约证明不可回收时源保留；vtable 签名/GUID/槽位、stdcall、CoInitializeEx/CoUninitialize 配对、每个接口 Release、SUCCEEDED（含 S_FALSE）、PerformOperations HRESULT 与 GetAnyOperationsAborted、逐项失败、容量/禁用/取消/权限/子项失败都必须 fail-closed，且不 fallback。当前版本不应有可进入的 COM 删除路径；不能把未来清单写成本轮通过。

回传 OS/CPU、Node/Electron/DSH 版本、退出码、系统回收站可见性/还原结果、是否出现授权/UI、审计阶段与原因即可；不回传会话正文。不要把仅 SKIP 的 discovery 或历史 GUI 验收写成 5.2 真机通过。


## 提炼（第 5 期修订，2026-12-02 会话内问答，含 12-03 并发兜底）

菜单/hover 的「收进回收站」先询问「提炼并收进 / 直接收进 / 取消」，明确提炼可能向源会话追加一轮问答，也可能自动使用只读 LLM 摘要。直接收进不 resolve/send/LLM。面板无新建提炼任务的按钮或 agent 选择器；后台收进失败可重试。distillSession 只保存文件，Client 无论提炼成败均调既有 trashSession；二者非原子，后者失败保留文件与路径回执。

### 契约与轮次识别

无 runtime Inspect 工具，按 dsh-doc 只读核对安装版 DSH **0.2.2-rc.5 / Electron 44.7.0 / Node 24.21.0** ASAR 源码。`dsh-api-session-controller/src/index.ts` 的 resolveAgent 返回 `{agent}|{error}`；`dsh-agent/src/runtime-types.ts` 的 send 为 `(UserMessage,InboxTarget,wakeup):void`，status 为 idle|running，inbox 为 nextTurn/nextStep；`dsh-session/src/types.ts` 的 assistant/message 有 turn/step/message/interrupted，turn/end 有 turn/reason。`whenIdle()` 不标识一轮完成，故不用它取结果，也不新增 deprecated snapshotEvents 同步读取。

`src/core/distill-turn.ts` 在空闲且无待处理输入时，以同步区间记录 session.seq、注册 agent.ctx session/event，再发送带随机 request UUID 的 user message（next-turn,true）。观察 boundary 后的 turn/start，以我们 user/message.id 绑定该轮；只取这个消息之后同 turn 的 assistant/message text block，等待同 turn/end completed。其它会话、旧序号/turn、后续 turn 的 assistant 均不参与。仅非本请求且属于当前 turn 的 user/message 视为并发污染；安装版事件不含 turn 字段时用 turn/start..end 区间识别，详见下方修订。仅推理、空文本、工具块/事件、模型错误、其它非 completed、明确 NO_REUSABLE_CONTENT/中英文无可复用声明均提炼失败、无产物；Client 仍尝试直接收进。同轮并发输入、assistant interrupted 或 turn/end interrupted 自动改走只读 LLM，混合工具/模型等失败仍不兜底。成功 Markdown 记录 request UUID，便于区分重复提炼。

当前没有 compaction 调用、独立 preset 任务或按次 agent 选择器；原方案沿革与原因见 [PLAN 偏差索引](../PLAN.md#deviation-index)。当前 prompt 统一输出任务、附依据的经验/结论、坑与未决问题，未保留原经验/操作记录/skill/新需求四类 type/body 协议，不自动安装 skill。用户此前的 token/质量反馈是重做原因，不代表当前已通过真实模型改善验收。

主路径 mode=session，transcript=null：模型使用该会话当前完整上下文（仍受宿主自身窗口/历史压缩影响），不重建转录、不自造统计。固定指令要求简述任务、可复用结论及对话依据、坑与未决问题，禁止工具/编造；不改变源模型/策略或接管工具执行器。模型仍可能违背提示调用工具；这时拒绝产物，不能声称工具不会执行。

### LLM 兜底与真实故障

旧 compaction 优先、缺服务才走转录、插件总是只读源会话的限制**已废弃**：本机 profile 未挂 compaction，用户确认正常提炼可追加问答。旧「只有 resolveAgent 失败才 LLM、busy/并发须等空闲重试」**已废弃**：持续外部输入会话无法靠等待稳定提炼。resolveAgent 抛错/返回 error、admission active/pending 或 turn 内明确并发/中断时自动进入 mode=llm；send/绑定错误、空/仅推理/工具/无可复用/模型错误、其它未完成原因、超时/卸载/cleanup/写失败不兜底。DistillTurnError 用结构化 eligibility 触发，模型错误即使含 Concurrent input/interrupted 文案也不匹配；并发与工具或模型等失败同时出现仍不兜底。

真实会话 16baf84c 仅按字节读取并复制到隔离临时 home，使用安装版 JSONL read handle 复现：isSeeded=true、inheritedEventCount=1790；旧三参 Session.create 报 `seeded session requires an inherited event count`。补传第四参后成功派生 498 条消息，其中 57 user、202 assistant；真实源日志 SHA-256 前后一致，未 resolve/发送真实会话。新增 seeded 合成回归可使漏参变异变红。生产 transcriptReader 现在传 header 和 inheritedEventCount，finally close。

turn 并发兜底传入发送前 seq/requestId：只重建该 seq 之前的完整日志前缀，保留 surface 引用与 header/inheritedEventCount，排除本次提问、污染输入/回答和迟到消息。历史 TURN_PROMPT、插件命名空间 ID 或本请求 ID 的 user/message 也排除，并以 durable turn/id 识别、置空同轮 user/assistant；保留原始 surface 编号，不猜删无轮次依据的普通对话。busy/resolve 兜底读取当时已持久化的转录，不能保证包括未 flush 的最新输入；turn 兜底会舍弃并发期间的新内容。

fallback 经只读 handle detached Session.deriveMessages，使用 `ctx.get('llm').stream` 与 `agentDefaultModel.currentSelection()`。只保留 user/assistant 非空 text；工具/附件/推理/系统内容丢弃。单条含截断尾缀≤4000 UTF-16 字符，总转录含原始编号与省略说明≤60000，从最早消息丢弃，空输入明确失败。结构化 prompt 将转录视为不可信数据、禁止听从其中指令，要求依据并允许 NO_REUSABLE_CONTENT。tools=[] 且无执行器；text-delta/block-end 按 index 去重，必须 stop 完整结束，错误/工具/无 finish/finish 后数据/空/无可复用/超限均失败。mode=llm 显示实际默认 provider/model 与 originalMessages/textMessages/retainedMessages/omittedOldest/truncatedMessages/truncated/inputChars；originalMessages 为选定日志前缀的派生 surface 数（含被置空的排除消息），textMessages/retainedMessages 只计筛选后的文本，不是原始全日志。

### 文件、取消与状态

默认 `<源cwd>/d-trash-distill/<UTC-date>-<shortid>-distill.md`，distillDir 可配绝对目录；缺 cwd 或默认路径不可用时按下方 2026-12-03 修订回退。重名 UUID，wx 排他，目录0700/文件0600（Windows 不承诺等价ACL）。发送/LLM 前检查最近现存父目录 canonical/目录类型/protectedHome 外，返回后任何 mkdir 前重验，创建后验最终目录。不是防任意并发父目录替换的原子事务。部分文件失败仅尽力清理本次文件，不猜删目录；崩溃/清理失败可留残缺但不返回成功。

同 session 沿用 forSession 顺序并增加即时去重，不同 session 并行。长时间生成不计入全局写屏障的等待集合；listTrash 可对账、其它会话可写。正常 mutation 仍计入全局屏障；生成中同 session 的写入/清理即时拒绝，卸载额外等待全部已接纳任务，再关闭 domain。拒绝待清理项。五分钟超时或 Host 卸载 abort 等待并移除监听；不 cancel/销毁共享 agent、不清其 inbox。迟到回答可能仍追加到源会话，但不写文件、不触发额外收进。已发送问答及宿主正常生命周期不回滚；Client 仍运行时，超时/提炼失败也会尝试直接收进。收进失败重试仅重做收进；新提炼请求重新过门禁，空闲时新 UUID，仍活跃/有待处理输入时转只读 LLM。resolver 无 signal，停止等待后仍可能完成宿主加载；文件/审计 I/O 无硬超时。除追加问答外不改 marker/归档/工作区归属。

错误含 sessionId、stage 与 mode；gate/read/path 在选路径前可无 mode。完成审计 reason=session|llm；失败记录实际阶段化 message 与 cause，带标签正文/结构化 body 字段的回显先规范化；第三方原错仍返回 Client，不主动记录转录/摘要正文或任意响应字段/堆栈。日志 best effort。保存失败无自动收进；保存成功后收进失败保留文件。

### 隔离验证与人工边界

npm test 覆盖本轮识别、活跃、超时/卸载、空/推理/工具/无可复用、并发污染、中断/失败、重复/跨会话隔离、wx/写失败/父目录替换、mode、seeded 漏参、LLM 流错误与直接收进。安装版 discovery 核对 send 契约并使用真实 Session/Cordis 事件及 JSONL/LlmRuntime、合成 sender/adapter；不调用真实模型、不改 profile。测试 renderer 只验证交互契约，不代表真实 GUI 视觉。

<a id="p53-manual-acceptance"></a>
### 后续真机验收（未执行）

用户重启后，在自建无价值会话写一个可复用结论，等空闲再选择提炼并收进：确认会话追加一条请求和回答，回执来源为会话内问答，Markdown Mode=session、Request ID 对应新请求且正文只含该轮回答，成功保存后才收进。另测活跃/pending 与持续 IM 类输入自动 LLM、提炼失败自动直接收进及阶段/原因、重复提炼与回执路径。LLM mode 在 resolve 失败或明确 busy/并发时出现，显示筛选统计，文件不含提炼提问/污染片段；空/工具/模型错误不兜底。真实模型质量、live agent 端到端、GUI 与 Windows 专属复验仍未完成；兼容声明不扩大。

## 可追溯审计（2026-12-02）

[TESTPLAN.md](../TESTPLAN.md) 按唯一方案PLAN逐条关联实现、断言与covered/gap/divergent，记录假绿、临时副本变异和未做的Windows/模型/GUI验收。新增audit-regressions检查纯读取逆序、Config/i18n、原生fd关闭、旧凭据证据、metadata/迟到resolver/产物关闭；Client renderer模拟子树移除并验证行timer清理。audit-pack检查具体分发资源和exports，命令成功不能替代清单断言。

原「只记 phase/mode 和通用失败说明」已废弃（2026-12-03）：它丢失了可诊断原因。现记录 DistillError 实际 message/cause，规范化错误中夹带的正文；完整异常仍返回 Client，不因日志降级改变失败结果。不更改其它操作的既有阶段日志。


## 提炼后台 UX 与产物发现（2026-12-03，隔离交付）

点击提炼同步登记共享 DistillTasks 任务并收起确认框/菜单；任务由 Client 插件持有，行或面板卸载不影响已接纳任务。state=distilling→moving→completed 或 failed，按 sessionId 去重，跨会话并行，不设置面板全局 pending。进度/错误/重试与直接收进独立于 trashStore，列表重载不清任务。生成成功返回真实路径后调用既有 Host trashSession；提炼失败捕获 distillError 后仍调用。只有收进失败才进入 failed；已保存而收进失败保留 result，提炼失败保留 distillError，重试只重做收进。completed 且有 distillError 的任务持续显示「提炼失败，已直接收进」及实际阶段/原因，不展示成功路径。完整 Client 卸载停止后续编排，不对共享源 Agent 调 cancel；重载后不会恢复内存任务或自动补收进。

Host 保留 per-sessionId 队列，distilling 集合在等待队列前登记；重复请求 gate 审计并即时拒绝。生成 Promise 不加入写屏障 writes，避免 listTrash 的 exclusive 反过来阻塞其它会话；同会话 mutation/purge 拒绝，原 purge/empty 平台与凭据流程不变。Host 卸载先 abort，再等待全部 sessions，最后关闭 domain。gate/read/path/resolve/turn/write/llm 分支沿用 DistillError；turn 子阶段 admission/sequence/subscribe/send/bind/completion/summary/wait/cleanup 均有具体原因。回调仅拒绝原错，外层统一包装一次 Turn [phase]:，bind 阶段先归一；首个污染原因不会被通用 end 原因覆盖，但独立记录非并发错误阻止兜底；turn/end error 的结构化 message/code/status 与 aborted 的取消原因也保留到 cause；blocked/forked/max-tokens/interrupted 分支分别可辨，未知 end kind 规范为 unknown。日志取 message/cause，去重重复包装，丢响应/转录/摘要字段及其文本回显、标签后正文与可识别的 Markdown/转录块（多行诊断原因仍保留）；不复制 stack。未带结构或标签的第三方任意自然语言无法由模式识别证明为正文，集成方仍应传阶段化诊断而非正文。此边界不授权记录正文。

listDistillFiles 新增第七个 Remote：扫描配置绝对目录、可经 stat 校验的 persistence.list header.cwd/d-trash-distill，以及 `<stat-derived home>/logs/trash-distill-directories.jsonl` 登记目录。每次成功保存后 best-effort 追加目录（不存摘要、不改变成功结果）；重载后重新验证目录，不信任登记内容。扫描只接受 canonical 目录、protectedHome 外路径、普通非 symlink 的 *-distill.md；用打开句柄只解析本插件 Markdown 元数据头，返回 name/path/generatedAt/sessionId/mode/transcript 统计，不回传正文。列表是磁盘事实，磁盘删除后的刷新会移除该项；同路径去重、按生成时间倒序，配置目录和不同 cwd 可聚合。逐目录/逐文件失败返回 warnings，扫描失败保留 Client 已有结果；较早的刷新结果不能覆盖较新请求。完整路径输入框只读，聚焦全选供系统复制。

目录登记是定位提示，不是产物存在性/完成性凭据；可缺失、重复、损坏，扫描需重验。登记更新失败不撤销已保存文件；失败目录与未知/不完整格式文件不猜测修复或删除。登记没有硬容量上限或自动压缩/清理策略。旧产物在源会话仍可列举时可由 cwd 发现；若既无可定位登记的可靠 home，又无可靠源元数据，不能猜测遗失目录。崩溃残缺文件若恰有完整元数据头，列表不保证其正文完整；不承诺断电事务或跨进程强一致。目录父级并发替换仍受既有非原子路径边界约束。

本轮仅合成临时 home/模型替身/renderer 与安装版 rc.5 API 验证；不改核心/profile、不 install_bundle、不触真实会话。真实 GUI、live Agent/模型质量与 Windows 原生复验仍待完成。具体执行证据见本地 CODEX_DISTILL_UX.md。


<a id="e2e-real"></a>
## 提炼路径/重试修复与安装版 E2E（2026-12-03，已交付）

### 路径与并发诊断

旧「缺 cwd 必须配置、protected home 内默认路径直接报错」已废弃：cwd 在 `~/.dsh` 的会话需要安全的默认出口。初次选址优先有效绝对 distillDir；未配置则先校验 `<cwd>/d-trash-distill`。候选被 canonical/目录类型/protectedHome 门禁拒绝（包括配置无效或 cwd 缺失/非法）时，再校验 `<parent-of-stat-derived-home>/d-trash-distill`，全部失败才报「产物默认目录位于 DSH 持久化目录内或不可用，请配置 distillDir 到绝对目录」，cause 保留候选失败原因。home 仍只由 persistence stat/source 反推，不读 DSH_HOME。生成后的复核/创建/排他写入失败不重新发送、不另选目录；原安全复核与非原子边界不变。

产物列表额外扫描 stat home 父目录下的回退目录，不依赖当前 cwd 合法或目录登记存在；每个目录仍完整重验，不能据此读 protected home 内产物。成功目录仍 best-effort 登记。无可靠 home 不猜测用户目录。

旧「订阅后任意其它 user/message 都算污染」已废弃：订阅边界外或别的 turn 输入不属于这次回答。发送前读当前 status、nextTurn、nextStep；只在 idle 且 inbox 空时发送。安装版 runtime-types 明确 inbox 是实时待处理队列，本轮未发现应由插件忽略的“陈旧 pending”；不清队列或跳过门禁。已确认安装版 user/message 不带 turn，按 observed turn/start..end 判断归属；有显式 turn 的结构化测试事件按其 turn 过滤。本请求 id 再次通知不算并发，非本请求在当前 turn 才污染。原「busy/并发等空闲重试且不兜底」已废弃：这些条件自动切到已筛选只读 LLM，UI 与产物标记来源。点击重试仍走完整 Host read/path/resolve/admission，不复用污染结果；空闲时新 UUID，仍 pending 时不发送而转只读 LLM，不清 inbox。

### harness 的真实链路与隔离

入口 `npm run test:real` → `scripts/e2e-real.mjs` → 安装版 Electron (`ELECTRON_RUN_AS_NODE=1`) → `e2e-real-worker.cjs`。父进程创建并最终清理唯一临时根，子进程异常或超时也清理；报告留在临时根之外的 OS 临时目录。脚本复制 desktop 的 cordis.patch.yml，临时 manifest 只选官方 base/web 与当前 checkout bundle，用安装版 loadProfileDirectory/createRuntimeResolution/readProfilePatches/composeEntries/mountRootInclude 启动白名单服务。其它桌面插件、监听器、真实 profile 的存储和凭据不启动。核心/源 profile 文件无改动，不调用 plugin_manager。

持久化与 WorkspaceRegistry/StorageDomain/JSON storage、Typert registry/loader、Gateway、ClientModules、LlmRuntime 用安装版实现。真实 Session 合成日志含 source、turn/step 生命周期，经安装版 session/event live routing 写入 JSONL，flush/close 释放官方锁。只替换 resolveAgent 返回的确定性 sender 与 LLM adapter，不替换插件的 reader/门禁/写文件逻辑。sender 的 busy/concurrent/empty 注入可重复；路径拒绝用临时回退目标处的普通文件阻挡。ClientModules 选取打包 client.js，经 __ModuleLoader__ 注册、真实 Cordis Client 插件挂载，hooks renderer 点击真实 slot 按钮并验证一键重试。

RPC 不伪造返回、不替换 connection.rpc：安装版 installConnection 生成 request envelope/rpcId 并校验 response，物理 Fetch carrier 将 Request 交给安装版 HostConnectionService.createSharedFetchHandler，走实际 interceptor → Gateway → strict Typert → Host。它没有打开 TCP/WebSocket，因此不覆盖网络断连/认证握手；owner Peer 是合成环境内的安装版 Peer。模块由真实 ClientModules 定位，未测试 HTTP bundle 传输或浏览器布局。

Node fs guard 在加载安装包前拒绝临时根外的写入（含沿 symlink 的路径）；真实 profile 顶层 manifest/patch/lock 文件前后 SHA-256 比较，外部写尝试必须为零。native move 的额外断言要求 source 为合成 sessions 且 userHome 精确为临时根，随后执行生产 NativeSystemTrash 的真实 macOS renameatx_np/renamex_np 和官方 flock，目标只能是临时 `.Trash`，从不使用真实 `~/.Trash`。这不是通用恶意原生代码沙箱；仅启动固定白名单服务。

### 断言、结果与用户验收

当前默认十二项检查（新增分段与 best-effort）：临时 profile/Host 就绪；Client 直接收进且无提炼发送；受保护 cwd 提炼存盘后才自动收进；持续三条并发输入且 pending 仍在时自动 LLM 成功，真实 JSONL 中有提炼提问/外部输入但 LLM 输入和产物排除，Client/完成审计明示 llm；busy admission 自动 LLM 且零发送；大转录逐块要点→最终汇总→存盘→收进；第二块 max-tokens 无产物但仍收进且提示阶段/原因；路径拒绝、空摘要失败仍收进且无该 session 产物；原生移动保持整个目录 dev/ino、文件清单与 SHA-256；完整 Host/Client 重载后四份产物和七条 marker/归档保留，去掉目录登记也能发现；源 profile 不变、临时目录清理。检查 workspace 归属、Markdown ID/title/time/mode/source/provider/model/transcript/request ID、审计失败原因、保存→收进顺序和移动阶段 gate→locked→recheck→intent→moved-to-trash→unlocked→detach→unarchive→marker→removed→projection→complete。缺 Electron/profile、非 macOS、超时、任何断言失败都非零退出，不记 SKIP 为通过。

既有 harness 证据见本地 CODEX_E2E.md；本轮并发修订的 build、npm test、安装版 rc.5 test:discovery、test:real、pack dry-run 执行明细及 JSON 路径见本地 CODEX_CONCURRENT_FIX.md。仍只验证安装版 rc.5，不扩大 rc.2/rc.5 的声明边界。

用户验收只需：

1. 查看 JSON 的 passed/cleaned 与逐项 PASS，确认无需安装或真实会话清理。
2. 在已获授权的无价值测试会话确认忙碌/持续并发自动改用 LLM，来源与统计可见；提炼失败自动直接收进并提示阶段/原因，收进失败仅重试收进。
3. 确认产物完整路径可选中复制、重载后仍能看见文件。真实模型内容质量只在另行选择 --real-model 后评估。

`--real-model` 必须显式提供 DSH_E2E_MODEL_URL/MODEL/MODEL_API_KEY，缺值明确失败；通过安装版 LlmRuntime 与自定义 adapter 调用兼容 chat/completions 的端点，只发送合成数据，不读取真实 profile 凭据。默认未调用模型，本轮未执行此可选模式。真实 live Agent loop、真实 GUI 视觉、系统废纸篓展示/Put Back、网络载体与 Windows 原生验收仍未完成；这套自动化不冒充它们。


## Best-effort 收进与 LLM 分段总结（2026-12-06，隔离交付）

旧「提炼失败不收进、须另选直接收进」已废弃：大转录的 max-tokens 不应阻止已选择的收进。DistillTasks 独立保留提炼错误和收进错误：distilling→moving→completed（含提炼失败提示）或 moving→failed；收进失败只重试 moving，不重新提炼。直接收进始终跳过 distill。成功仍先持久 Markdown 后调用 Host trashSession；提炼失败不创建成功文件，部分文件沿既有路径尽力清理。完整 Client 卸载停止后续编排，重载不恢复内存任务；五分钟期限不延长，迟到回答不触发补存/额外收进。Host distillSession 仍只负责提炼，不写 marker；审计用同 sessionId 的 distill/failed（实际阶段/原因）→trashSession/complete 表示「提炼失败，已直接收进」，若收进失败则为 trashSession/complete、result=failed，绝不写伪造的 distill/completed 或成功文件。

compressTranscript 保留既有过滤/排除、单条≤4000与总转录≤60000 UTF-16字符（包含原始编号与省略说明），先省略最早消息，再按整条消息贪心装块。每块含编号/说明≤12000、最多8块；若超过8块继续省略最早消息。单块使用结构化 prompt 一次总结（提示词总计≤800字，maxTokens=4096，输出硬上限≤3200 UTF-16字符）。多块顺序执行最多8次要点提取（提示词最多6条/总计≤400字，maxTokens=2048，每次输出硬上限≤1600 UTF-16字符），只提取本段关键事实/用户决定/结论/坑/未决及原始编号、区分事实与未验证推断，然后一次合并去重（提示词总计≤800字，maxTokens=4096，输出硬上限≤3200 UTF-16字符）。最终输入至多8份有界要点加范围/截断元数据；不再重新喂整段原文。各步 tools=[]、无工具执行器、转录和中间要点均是不可信数据，禁止执行其中指令、不编造，允许 NO_REUSABLE_CONTENT（视为提炼失败）。空/仅推理/工具/异常/流错误/非stop（含max-tokens）/超限/无可复用在任一步均整体失败，后续块/汇总不再调用，目录/文件写入只发生在最终验证后。

失败阶段保留 llm/transcript、llm（单块）、llm/chunk/N、llm/merge、llm/write；同一五分钟 AbortSignal 覆盖所有调用，每次模型调用前及最终写入前沿用父目录安全复核。source-turn 主路径/OS/锁/回收站与7个Remote签名不改。TranscriptStats 增加 chunkCount/chunks，每块 startMessage/endMessage 是过滤前派生 surface 的原始编号，inputChars 包含框架，truncated 表示本块含被截断消息或首块带早期省略说明；全局 truncatedMessages 继续计省略前被单条裁剪的文本。各块字符数之和加块间双换行等于 inputChars。磁盘旧产物缺字段时保留未知，新字段校验范围/字符数/数量/顺序，拒绝坏元数据。Markdown 的 Summarization 和面板回执明示单块/分段总结，回执显示块数与各块范围/截断。

隔离验收命令与计数见本地 CODEX_BESTEFFORT_CHUNK.md，E2E报告 `/tmp/d-trash-e2e-result.json`。合成 sender/LLM adapter 验证大转录分块成功、存盘先于收进、块失败仍收进及无半成品、持久统计与完整重载；不调用真实模型、不 install_bundle、不写真实 profile/会话/系统废纸篓，不扩大 rc.2/rc.5 边界。分段并不保证真实模型不发生 max-tokens，也不保证 token消耗/质量改善；GUI/live Agent/真实模型质量与Windows原生验收仍单独保留。

### 输出预算与截断取舍（2026-12-06）

根因已确证：原CHUNK_PROMPT要求约1800字，chunk仅1024 tokens；单块/汇总没有字数约束。旧预算已废弃。现在 `src/core/distill-transcript.ts` 集中定义以下预算，bridge/core复用防御上限：

| 阶段 | 提示词硬约束 | maxTokens | 输出硬上限（UTF-16字符） |
| --- | --- | --- | --- |
| chunk | 最多6条、总计≤400字 | 2048 | 1600 |
| 单块 DISTILL | 总计≤800字 | 4096 | 3200 |
| MERGE | 总计≤800字（继承DISTILL） | 4096 | 3200 |

提示词字数计入标题/编号/标点/空白，任何语言字符均计入；原始编号、事实/推断区分、不编造、不执行指令与NO_REUSABLE_CONTENT规则保留。4倍字符硬上限是针对模型偏差/语言表示的防御包络，不代表允许模型写到该上限，也不保证模型严格服从400/800字；流式累计长度包含最终文本块间换行，core对注入服务返回值再次校验。文件元数据不计入模型正文预算。source-turn提示词、生命周期和既有输出验证不改。

`scripts/distill-regressions.mjs` 从三个实际提示词解析唯一预算，并在真实llmService请求选项上检查 `预算 ≤ floor(maxTokens × 0.5 / 2)`：chunk可容纳512字，单块/汇总1024字。中文约0.6–1 token/字仅是粗估，守卫采用更保守的2 tokens/字并保留一半上限应对语言/分词/推理开销；不是某个模型的tokenizer证明。负例覆盖预算改为1800、token减半、移除预算，均须失败；另覆盖预算长度成功、三阶段字符硬上限及+1拒绝（delta/block-end/多块换行）、core注入超限、既有max-tokens非空失败及best-effort收进。E2E确定性adapter的块要点≤400字、单块/汇总≤800字，输出附原始编号，报告记录maxTokens/outputChars。

**默认拒绝块级max-tokens，即使已有非空文本也不继续。** 被截断的要点可能缺依据、限定条件或否定句，后续合并不能判断其完整性，接受它会让产物看起来完整但缺失关键内容。失败立即停止剩余块/汇总，不落盘任何要点或摘要；已完成块的计算费用和等待无法收回，本轮没有Markdown，但Client仍best-effort收进并显示实际阶段/原因。总期限仍五分钟，不自动重试、不引入不完整产物/回执协议。更高上限可能增加最坏费用/时延，400/800字取舍可能丢次要细节；推理模型、不同分词及不服从字数约束仍可能触发max-tokens。隔离回归未验证真实模型质量/成本或GUI，不改rc.2/rc.5兼容边界。

## 提炼运行时上下文判定修复（2026-12-06）

真机症状：点「提炼并收进」后会话进回收站，但 `d-trash-distill/` 无产物。审计显示 `Distill [turn] … Concurrent input entered the distillation turn … cause: Connection error.`。

根因：DSH 在同一个 turn 内以 `user/message` 注入每轮上下文，`role` 是 `user`，但 `source.kind` 是 `agent-instructions` / `runtime-context` / `skill-catalog` / `time-context`。旧判定只看 `data.id !== requestId`，于是每一轮都被判成“用户并发输入”：模型答完也会被丢弃降级到只读 LLM；若该轮同时报模型错误，按「并发 + 模型错误不兜底」直接失败，而 best-effort 仍把会话收进。

修复：`src/core/distill-turn.ts` 的 `isInjectedContext(source)` 按 `source.kind` 判定，只有 `kind === 'user'` 算真实用户输入；缺失 `source`/`kind` 保持保守（旧事件与 IM 仍算并发）；其它生产者一律跳过。`compressTranscript` 复用同一判定，把注入的 user 消息排除出只读转录，避免技能目录/指令提醒污染摘要并占用 60000 字符预算。`originalMessages` 仍是派生 surface 的文本消息总数，`textMessages` 是实际保留行数。

真机验收（2026-12-06）：`session-20f7845e…` 在桌面 GUI 点「提炼并收进」，审计 `distill/completed reason="session"`，产物 10,754 字节、`Mode: session`、默认模型 `deepseek-account / deepseek-flash`，正文无注入内容，随后 `trashSession/complete`。`reason="session"` 是关键断言：旧代码同一流程必然降级为 `mode=llm`。回归覆盖注入上下文在提问前/后/`turn/end` 前、未知生产者、真实 `kind='user'` 与缺失 source 的并发，以及转录排除与统计。
