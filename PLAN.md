# d-trash（回收站）方案

> 删除终态以第 5.2 期为准；提炼以「第 5 期修订：收进前向源会话提问」及其后 UX、路径、并发兜底修订累计为准。原 5.3 面板按钮/agent 选择器及中间 compaction 优先方案均已废弃；当前为收进前三选、源会话问答优先，resolve 失败或明确 busy/并发/中断自动只读 LLM。第 4 期 staging→rm / 不可恢复描述仅为历史；旧凭据仍兼容恢复。

> **已交付**：第 0–4 期及评审修复、持久化操作日志（2026-11-22）；删除完成后的 Client 目录移除通知（2026-11-23，见末尾交付小节）。既有真机验收已通过：第 2 期入口和第 4 期两个会话的物理清理；详见本文验收记录。
> 本次开源整理只改插件项目、运行隔离验证；没有安装/重载 bundle、修改核心/profile、启动 web server 或操作真实会话，不代表本轮完成真机复验。
> 形态：DSH Host + Client bundle；包 `d-trash`，版本 `0.3.2`；插件 id / 服务 / Remote namespace / 面板 id 与 key 均为 `trash`。

本文是唯一方案源。以下描述**当前累计实现**；各期标注职责来源，不要求最终代码保持当期的中间形态。历史逻辑删除方案已废弃（第 4 期升级为物理删除）；第 4 期的物理删除终态又已由第 5.2 期系统回收站方案废弃。

## 背景、目标与已确认决策

给会话新增「收进回收站」入口，复用原生归档隐藏会话，提供全局回收站面板、恢复、移入系统回收站和清空。

| 决策 | 当前结论 |
| --- | --- |
| 交付与技术 | 插件 bundle，不 fork 核心；TypeScript strict / ESM；Host 为 service class，领域对象用 interface，Client 为 React 函数组件与 hooks |
| 三态非对称 | 普通可观测 `trash = marker ∩ archived`；原生归档不写 marker，原生取消归档后的 stale marker 由 Host 读取对账 |
| 操作 | 收进保留日志；普通恢复取消归档并保留当前成员位置；移入系统回收站/清空仅移动本地会话日志；macOS 可系统恢复，Windows 原生移动明确拒绝 |
| 排队状态 | marker 私有 `deferredAt` 表示 lock-busy 尚未开始删除；Remote `deferred`；启动后台重试；恢复仅取消排队、保留归档 |
| 删除中状态 | Host 私有 `purge` 凭据属于待清理诊断；Remote 只给 `purgePending`，独立于普通 trash 交集保留展示 |
| 入口与范围 | 右键菜单 + 行 hover；左侧栏图标打开中央面板；全局跨 workspace，标注当前所属工作区 |
| 收进前提炼 | 三选弹窗「提炼并收进 / 直接收进 / 取消」；无 agent 选择器。优先源会话 agent 问答，resolve 失败或明确 busy/并发/中断自动只读 LLM；非空 Markdown 保存成功后 Client 才收进 |
| UI / i18n | 惰性 ModuleLoader 工厂，只从浏览器模块表取 React；locale JSON 为中英文案唯一源；样式用 `--dsw-alias-*` |
| 删除清理面 | 本地会话目录、工作区成员记录、归档集合、marker；尝试清理投影缓存。搜索索引依赖已有同步收敛 |
| 保留范围 | 附件、工作区文件、Git worktree、产物、远端/独立服务端日志、备份及其它插件的扫描快照均保留 |
| 版本与发布 | `d-trash@0.3.2`，MIT，目标仓库 `HLhhh/d-trash`；不用期号充当版本；本轮只整理可公开仓库，不执行发布 |

<a id="deviation-index"></a>

### 原始需求 → 当前实现的偏差与原因（2026-12-03 复核）

逐条满足度、原因证据与剩余缺口见本地审查报告 [CODEX_DEVIATION.md](./CODEX_DEVIATION.md)（按 `CODEX_*.md` 规则不随仓库/包分发；本节保留公开结论）。报告是对照记录，不是新增需求源，方案仍只维护本文。

| 原始需求 → 当前实现 | 原因与性质 | 对应小节 |
| --- | --- | --- |
| 每行 sessionId 可复制 → 短显、完整复制及手动降级 | 完全满足；窄面板缩略不影响复制值 | [5.1](#p51) |
| macOS / Windows 系统回收站、无物理删除旁路 → macOS 同卷移动；Windows fail-closed 拒绝 | 评审三 B1 无法证明 recycle-only 失败保源，用户确认安全拒绝；对最初双平台目标仅部分满足，Windows 实际回收仍未实现 | [5.2](#p52) |
| 回收站提炼按钮 + 每次选择 agent → 收进前三选、无选择器、源 agent / 默认模型 | 用户反馈 token 消耗大、产出差后要求重做；入口与执行方式属需求合理演进，不能再宣传按次选 agent | [原 5.3 历史](#p53-history)、[收进前问答修订](#p53-current) |
| DSH 上下文压缩 → 曾加默认 LLM 兜底，再改源会话问答优先 | 本机 profile 未加载 compaction，用户后续接受追加问答；当前无 compaction 调用，也不新建独立 preset 任务 | [收进前问答修订](#p53-current) |
| resolve 失败才 LLM、忙碌等空闲 → busy/同轮并发/中断自动 LLM | 源问答与活跃/持续 IM 输入冲突；只对识别出的条件切换，工具/模型等失败仍拒绝 | [并发兜底与错误前缀修订](#p53-concurrency) |
| 经验/操作记录/skill/新需求 → 统一会话核心 Markdown | 随「提炼核心」改案收敛，未保留四类独立产出协议；只提供可人工复用的文本，不保证 skill 草案或新需求专门产出。token/质量改善未获真实模型验收 | [收进前问答修订](#p53-current)、[DETAIL 提炼验收](./docs/DETAIL.md#p53-manual-acceptance) |

## 第 0 期：框架、状态模型与架构 — 已交付

### 目标与范围

建立 Host/Client bundle、类型、资源与构建链；明确当前状态协议和版本边界。业务职责分别见第 1–4 期。

### 0.1 技术栈与构建做法

- `src/` → `dist/`：`npm run build` / `pnpm build` = `tsc -p tsconfig.json` → `scripts/generate-typert.mjs` → `scripts/build-client.mjs`。NodeNext、ES2022、strict、声明文件、JSON module 类型检查；不是单独运行 tsc 就完成 Client 构建。
- `TrashService extends TypertRemoteService`，`super(ctx, 'trash', { namespace: 'trash' })`；注入 `typert/storageDomain/workspaceRegistry/sessionPersistence`，七个方法（含修订后的 distillSession 与 listDistillFiles）用 `@Remote` 暴露。
- Domain：`storageDomain.open(defineDomain(...))`，懒打开且共享首次请求（包括 apply 后的后台排队扫描）；打开失败清缓存允许重试；卸载等待已接纳操作后关闭 domain。schema 用 zod，domain version 仍为 1。
- 生成器固定为 `0.2.2-rc.5`，在临时目录读取精确依赖源码；解引用后复制，不改依赖实体/链接。生成 Host 描述、Remote contribution/codecs 与声明；esbuild 将后者和 locale 字典内联到经典 Client 脚本。
- 包导出 `.`、`./client`、`./types`、`./typert`、`./remote`、`./locale/*.json`、`./icon`、manifest、patch；`files` 包含 dist、src、scripts、tsconfig、locale、icon、patch、docs、PLAN、双语 README、LICENSE 和 CHANGELOG。`meta.detail` 指向 `docs/DETAIL.md`。本地目录安装链接 checkout，packed 文件清单另行核验；本轮不安装。
- 运行依赖 zod 4.6.6 与 koffi 3.1.1；Cordis peer ^4.1.0、DSH peers ^0.2.2-rc.2、官方 node-addon-system peer ^0.1.2；开发依赖保持精确版本；不在 Client 运行时 require DSH 内部包。

### 0.2 已核实的 DSH 事实与使用边界

事实来自既有 runtime/source 调研、本轮 `dsh-doc` 指引下只读安装版源码和 discovery；安装版为 **DSH 0.2.2-rc.5**，不是对未来版本的保证。

| 事实 | 本项目采用方式 / 证据位置 |
| --- | --- |
| `sessionPersistence` 是 append-only，无 delete/retention API；官方定义 pruning 为带外 backend maintenance | `SessionPurger` 在文件层维护；官方 persistence / JSONL README |
| archive/pin 在 registry-global 集合，与日志和工作区成员记录分离；归档去置顶并保留原成员位置 | 收进调用 `archiveSession(id, { stopActivity: true })`；恢复 unarchive；`dsh-workspace/src/index.ts` |
| `Workspace.sessionIds` 是同步成员投影，`detachSession` 移除成员；非成员调用原本为 no-op | purge 遍历 registry，但仅对当下含目标 id 的工作区 detach/记录；`dsh-workspace/src/entity.ts` |
| `storageDomain` 提供带 schema 的 domain/global/table；事件不保证跨 Context 可达 | Host `listTrash` 读取对账，不依赖 sibling `domain/changed` 事件 |
| `workspaces.list` 实际为 ClientWorkspaceModel，支持 `replaceArchived/replacePinned`；follow 首帧为 Registry 基线 | `workspace-sync.ts` 做能力检查和只读投影同步；安装版 controller/model/feed 源码 |
| Client 标题来自 Session catalog `byId` | `titleSnapshot` → catalog `title/displayTitle` → id 前 12 字符；不打开/retain Session，不用 header.list 取标题 |
| sidebar owner 按入口 id 导航 keyed main | `sidebar.panellist.id = main.key = trash`；插件不重复调用 layout 导航 |

### 0.3 状态模型与操作协议

令 `M` 为 marker 表的 id 集合，`A` 为原生归档集合。普通可观测回收站为 `M ∩ A`；UI 同样按归档投影过滤普通条目。`P` 为带私有 purge 凭据的诊断记录，单独保留并允许重试删除；`P` 不用于扩大普通 trash 定义。

```text
正常 ──原生归档──→ 已归档（不写 marker）
正常/已归档 ──收进：archive → 校验 → put marker → 校验──→ 普通回收站
普通回收站 ──恢复：delete marker → unarchive──→ 正常（现有成员位置保留）
普通回收站 ──移入系统回收站──→ purge 凭据/待清理诊断 ──日志及必要记录清理──→ 移除
原生取消归档：普通条目即时退出交集，持久 stale marker 由 listTrash 惰性清理
```

```text
domain: name="trash", version=1; table: "trash"; key: SessionId
stored: { trashedAt: number, workspaceId?: string, titleSnapshot?: string, deferredAt?: number, purge?: PurgeIntent }
PurgeIntent: { source: string, dev: string, ino: string, moving: true }
legacy only: { source, target, dev, ino, deleting, logsDeleted, moving?: true }
Remote TrashRecord: { trashedAt, workspaceId?, titleSnapshot?, purgePending?: boolean, deferred?: boolean }
```

正常收进只写 `trashedAt`；可选历史 metadata 仍兼容，工作区显示不依赖 `workspaceId`。Host 不把私有路径发到 Client。

| 方法 | 当前做法与返回值 |
| --- | --- |
| `trashSession(id)` | 拒绝已有 purge 凭据；先归档，写 marker 前后校验 A；交错取消归档时删 marker 并抛错；`Promise<void>` |
| `restoreSession(id)` | 拒绝已有 purge 凭据；排队项只删 deferredAt、保留普通 trash；普通项先删 marker，再 unarchive；失败且仍归档才补回旧记录；`Promise<void>` |
| `removeFromTrash(id)` | 先恢复全部已有凭据，再处理指定条目；普通条目必须有 marker 且仍归档；首次 stat 明确 undefined 时只清幽灵记录；成功 true；lock-busy 持久排队并抛 `[D_TRASH_DEFERRED]`；其余阶段失败带阶段，依赖失败保留原错 |
| `emptyTrash()` | 先恢复全部凭据，再遍历 marker ids（含待清理诊断）；普通 stale marker 仍受归档门禁；全部成功返回删除数，部分失败继续其它项并抛含删除/失败/排队数及阶段的 AggregateError；只有排队无真失败时抛 `[D_TRASH_DEFERRED]` |
| `listTrash()` | 全局边界内循环删除不带 purge 且已不归档的 stale marker；返回记录副本，带凭据者只增加 `purgePending`，排队项只增加 `deferred`、不暴露 deferredAt；不写操作日志 |

这些操作不是跨服务事务。归档拒绝不新增 marker，即便归档已提交也保守保留；put 失败只在原先未归档且确认没有 marker 时撤销归档；不可读/unknown-state 不做危险撤销。操作和补偿都失败时 AggregateError 保留原错与补偿错误、原始 cause。

同 session 的收进/恢复及补偿串行；list/remove/empty/dispose 的全局边界等待此前插件写操作，并阻止后来的操作越过。原生 unarchive 不经过插件锁，写后检查之后仍可能交错，所以持久 marker 允许短暂滞留。

提炼生成是例外：同 session 排序与即时去重仍保留，但长时间生成不加入全局 writes 等待集合；list 及其它会话可继续操作，同 session 的收进/恢复/purge 在生成期间拒绝。`distillSession(id)` 仅返回文件回执，不改 marker；`listDistillFiles()` 独立扫描产物。Client 保存成功后再调 `trashSession(id)`，两步不是原子事务。

### 0.4 架构

```text
Host: TrashService（唯一 marker 写入者、七个 Remote、session 队列/全局写边界，提炼生成独立等待）
 ├─ storageDomain: marker + purge receipt
 ├─ workspaceRegistry: archive/unarchive + 所属工作区 detach
 ├─ SessionPurger: stat/realpath/dev/ino → backend 兼容写租约 → 系统回收站 move → 确认源不存在 → close / recovery / cache
 └─ OperationLog: stat/source 定位 home → logs/trash.log（best effort）
                     ↑ Typert positional methods / named wire args
Client: ModuleLoader 惰性 React 工厂（$mount 后 ctx.get('remote.trash')）
 ├─ 菜单 / hover / sidebar icon / main panel
 ├─ TrashStore: 共享列表、读基线重放、单 Client 发起序号与 empty 边界
 ├─ WorkspaceSync: follow 首帧 → archive/pin 投影（无第二次业务写入）
 └─ client-copy: locale JSON 字典 → locale.register / bind
```

### 0.5 UI 扩展点

| Slot | 身份 / order | 用途 |
| --- | --- | --- |
| `sidebar.workspaces.session.menu.item` | `trash-menu` / 350 | 原生 Archive 前的收进项 |
| `sidebar.workspaces.session.row.action` | `trash-action` / 50 | hover 垃圾桶、Tooltip、aria-label；原生 Archive 100 / Pin 200 前 |
| `sidebar.panellist` | `trash` / 40 | label thunk 跟随 locale；sidebar owner 导航 |
| `main` | key=`trash` | 全局面板、恢复/移入系统回收站/清空、内联确认、空/加载/错误态 |

### 0.6 文件结构

```text
d-trash/
├── README.md / README_zh.md / LICENSE / CHANGELOG.md
├── PLAN.md / AGENTS.md          # 唯一方案 / 工程与领域约束
├── package.json / package-lock.json / tsconfig.json
├── cordis.patch.yml            # insert id=trash, name=d-trash
├── src/
│   ├── index.ts                # TrashService、domain、补偿/队列/Remote、purge 编排
│   ├── purge.ts                # SessionPurger、路径/身份门禁、跨平台租约、暂存/恢复/删除
│   ├── write-lease.ts / fs-retry.ts # POSIX flock / Windows 同名信号量、路径校验/有界重试
│   ├── operation-log.ts        # JSONL 记录与 O_APPEND 队列、降级 logger
│   ├── types.ts                # 公开 TrashRecord（不含 purge 路径）
│   ├── client.ts               # 惰性 React 工厂、slots、共享调用层
│   ├── client-store.ts         # TrashStore 投影、写票据、读基线合并
│   ├── workspace-sync.ts       # Workspace 只读首帧刷新与迟到投影对账
│   └── client-copy.ts          # 复用 locale JSON，推导 CopyKey
├── locale/en.json / zh.json     # meta + UI 文案唯一源
├── icon.svg / docs/DETAIL.md
├── scripts/
│   ├── generate-typert.mjs / build-client.mjs
│   ├── smoke.mjs / host-regressions.mjs / client-panel-regressions.mjs
│   ├── client-harness.cjs / legacy-purge-seam.cjs / generator-regressions.mjs
│   ├── discovery.cjs / workspace-evidence.cjs / review2fix-regressions.cjs
│   ├── phase4-fixture.mjs / phase4-regressions.mjs / phase4-child.mjs
│   ├── operation-log-regressions.mjs
│   └── profile-boot.cjs        # 历史只读 profile 诊断入口，非默认套件；本轮不运行
├── dist/                       # 生成 JS / declarations / Typert artifacts，随仓库提交
└── CODEX_*.md                  # 本地简报与审查证据，gitignore 排除，不随仓库/包分发
```

### 0.7 当前约束与风险

1. **原生 UI 选项**：trash 仍在原生归档集合；「显示已归档 / 全部对话」模式仍能显示它，默认隐藏已归档时隐藏。不改原生按钮或过滤规则。
2. **版本边界**：Workspace facade 类型只承诺读/订阅，实际 model 的 replace 能力已按安装版核实并运行时检查；升级 DSH 需重验。布局导航、Remote、storage 路由已解决，见附录。
3. **并发边界**：插件队列不约束原生/其它进程；Workspace 跨通道帧可能瞬时闪烁，最终按只读权威基线收敛。写票据只覆盖同一 Client bundle，不是 Host revision 或跨 Client 协议。
4. **系统回收站范围**：macOS 仅同卷移动，Windows 原生移动 fail-closed 拒绝。已有日志仅 JSONL 且有可靠 stat/身份和 backend 兼容互斥。首次 stat 明确 undefined 且 marker/归档门禁成立时只清幽灵记录；stat 抛错或 snapshot 不可靠仍拒绝。POSIX 要求既有普通锁文件与官方 flock；Windows 同名信号量不要求锁文件。原生支持缺失或身份不可靠均拒绝。macOS 已隔离验证；2026-11-25 的 Windows GUI 验收属于第 4 期物理删除，不覆盖 5.2；Windows 专属原生回归与 5.2 拒绝真机验收尚未运行。
5. **崩溃/升级**：覆盖进程崩溃，未增加断电级目录 fsync 事务。unknown-state 可隔离 domain，需重启读取凭据；pending 时不要降级旧版。非法或无凭据暂存不猜测删除。
6. **派生数据**：投影删除失败为 warning，marker 可能已清掉，后续 purge 不保证自动重试缓存；索引依赖下一次稳定搜索观测的已有同步，不保证即时消失，不手改 SQLite。不额外清理其它插件快照。
7. **日志**：best effort、固定 4 MiB 阈值与三份归档（下一次追加前轮转，约 16 MiB，非硬上限）；无可靠 stat/source 或磁盘失败时降级 logger，不能当业务凭据或承诺每条必落盘。
8. **原生重建**：写租约只证明当前写者排他（POSIX inode / Windows 同名信号量），不能禁止 rename 后原生重建 source；恢复/记录清理发现替代 source 会拒绝，不承诺跨进程维护事务。成员检查同样不锁住原生归属变动。
9. **Client 目录通知**：移入系统回收站或幽灵记录清理完成、marker 删除成功后才 emit 公开 `api-session/removed(id)`，失败/排队/仅暂存恢复不发。`removed/ok` 只代表本地 emit 未抛错，不是 Client 回执；抛错仅 warning。单向事件不重放，断线、事件监听器提前抛错或原生并发重新加入仍可能留下短暂陈旧行；重连的官方 catalog 全量读取负责修复，不调用私有卸载/刷新接口。本轮安装版 rc.5 真实事件链路隔离验证不代表 GUI/Windows 真机验收。
10. **已加载会话**：lock-busy 改为持久排队，重启 DSH 后后台自动重试；仍 busy 保留到下次启动。恢复排队项只取消排队并保留归档，也可手动再次删除。服务/存储未就绪时退避重试；不保证抢在原生会话加载前拿锁。官方无公开卸载/close API，绝不绕锁、unlink 活锁文件、夺锁或释放其它服务的句柄。

### 验收标准与结果

构建、schema/codecs、注入与生命周期、slot 配对、生成器依赖不污染、packed 运行资源完整；默认两套测试均隔离通过。历史一致性收口输出保留在本地 `CODEX_CONSISTENCY.md`，不随仓库分发；本轮结果见下方开源整理记录。

### 明确不做什么

不改 DSH 核心、profile、原生行为；不运行安装/启用操作或 web server；本次不做真实会话测试。不是跨进程事务、发布或新 backend 支持。

## 第 1 期：Host 回收站状态 — 已交付

### 目标

Host 独占 marker 写入，提供收进、普通恢复、读取对账及可靠失败补偿。

### 范围

domain 生命周期、状态 schema、收进/恢复/list 协议和队列。当期五个 Remote 方法保留，当前累计七个（见 0.1）；删除实现由第 4 期接管，终态已改为 5.2 系统回收站。**旧逻辑移除已废弃**，不能用它描述当前彻底删除。

### 做法

按 0.3 的顺序归档/写入/校验及删除 marker/取消归档/必要补偿；同 session 串行、读取全局边界；普通 stale marker 循环对账，purge 凭据保留；domain 打开失败可重试。

### 验收标准

收进归档并新增 marker；原生归档不新增 marker；取消归档后 list 清理普通 marker；恢复保留日志/当前成员位置。pre/post commit、补偿失败、unknown-state、并发、首次 open/卸载回归通过。第 1 期历史验收不代表仍保留逻辑删除分支。

### 明确不做什么

本期不负责 UI；不改原生归档/置顶，不承诺连续的跨服务持久 `marker ⇒ archived`。

## 第 2 期：收进入口与 Remote 集成 — 已交付

### 目标

菜单和 hover 触发 Host 收进，按原生归档视图规则隐藏会话。

### 范围

两个行入口、五个方法的 Remote 生成/挂载、locale/theme、Tooltip/订阅清理；与第 3 期共享写入层。

### 做法

按 0.5 注入 slot；先 `$mount(contribution)` 再 `ctx.get('remote.trash')`，不预先 inject 自己的 namespace。直接调用为 `trash.trashSession(sessionId)`，Gateway 再编码 wire `args: { sessionId }`；检查 `RemoteResult.ok`。成功向共享 store 发布，再只读刷新 Workspace；失败保留原错并重读投影。Tooltip 延迟 500ms，Escape 同步取消 timer，资源随组件卸载清理。

### 验收标准

入口存在、顺序正确，点击后归档与 marker 生效；中英切换、重复点击、Remote/transport 失败及卸载清理通过。既有真机入口验收已通过；「全部对话」仍显示归档项是已核实的原生选项效果。

### 明确不做什么

不替换原生入口，不在 hover 提供恢复，不调用第二次 archive/unarchive 来同步视图。

## 第 3 期：全局回收站面板与 Client 投影 — 已交付

### 目标

左侧栏入口打开中央面板，所有入口与已挂载面板共享实时列表和操作状态。

### 范围

倒序列表、标题/当前工作区/时间、恢复、彻底删除、清空、内联确认和错误/空/加载态。删除按钮现在调用第 5.2 期系统回收站协议。

### 做法

- id/key 固定 `trash`，由 sidebar owner 导航。列表用 Host `listTrash` 基线；读取 token、revision 和已接受变化重放，避免迟到基线覆盖新状态。
- 每个写入发起时由 TrashStore 分配共享递增票据；session 最新序号与 empty 全局边界共同判旧。旧响应不 upsert/remove/clear，转为重拉 Host；迟到 empty 不能清掉后来的收进。
- WorkspaceSync 读取 `remote.workspace.follow(signal)` 的第一个 baseline，只安装变化的 archive/pin 集合，然后关闭流；操作/投影变化使在途基线失效，迟到 follow 触发再读。显式失败报 UI，后台失败在后续帧/动作/刷新重试。
- 标题和工作区按 0.2；普通条目渲染时再与归档投影求交集；purgePending 独立保留、禁用恢复并提示重试。UI 不直接写 marker。
- 删除/清空均先内联确认、支持 Cancel/Escape，明确系统恢复与平台拒绝边界；失败后重读两个投影以反映部分提交，不掩盖原错误。

### 验收标准

slot 配对、实时联动、多面板、倒序响应与 empty 边界、无/迟到 follow、标题与归属变化、确认与双语错误/卸载回归通过。恢复保留日志，移入系统回收站/清空移动日志并清理必要记录；部分失败展示可重试诊断。既有第 4 期真机从面板删除验收通过；本次无新增 GUI 验收。

### 明确不做什么

不提供跨 Client 全局序号、多机同步、内部 toast 或操作日志页面；不保证跨通道瞬时无闪烁。

## 第 4 期：物理删除、恢复与操作日志 — 已交付

以下执行步骤与旧凭据形状为第 4 期历史协议，已被 5.2 替代；仅仍有效的状态/门禁/记录清理约束累计保留。

### 目标与范围

彻底删除/清空物理删除本地会话日志，再清成员、归档、marker，尝试清投影缓存；持久凭据支持崩溃后重试，操作阶段可在本地日志查看。普通收进/恢复协议及保留范围不变。

### 做法：定位、门禁和固定顺序

1. `stat(id)` 有 snapshot 时必须匹配 header.id、JSONL kind 和绝对日志路径；向上反推 `<home>/sessions/<slug>/<session-dir>`。要求根名 `sessions`、两层结构、canonical home/root/source/log 和真实文件/目录；拒绝 symlink/不可靠路径。无 purge 凭据的首次 stat 明确返回 undefined，且 stat 前后 marker/归档门禁成立时，跳过日志删除，只清必要记录并记 `logs-absent`；stat 抛错（包括 I/O/ENOENT）、不可靠 snapshot 或后续取锁复核 undefined 仍拒绝。不自行推导 cwd slug 或原会话目录编码，**不读环境变量 DSH_HOME**。下文 `<home>` 均为 stat/source 反推且校验的 home。
2. 初次删除要求 marker 且仍归档；POSIX 以 `O_RDWR | O_NOFOLLOW` 打开既有普通 `session.lock`，官方 `tryLockExclusive` 独占、不创建/截断。Windows 使用 backend 同名内核信号量，不依赖锁文件或 POSIX addon。locate 只依赖 stat/路径/身份。取锁后复核 stat、realpath、目录和租约、归档门禁。
3. 建立同设备兄弟目录 `<home>/sessions.trash-purge-staging`，拒绝 symlink/跨设备；持锁先把 source/target/dev/ino/deleting/logsDeleted 保存进 marker，失败不迁移；然后再次校验 stat/realpath/inode 和门禁。
4. **写租约 → 复核 → 持久 intent → 最后复核 → 整体 rename → close → rm 暂存 → detach 含目标 id 的各工作区 → unarchive → 删 marker → best-effort removed 通知 → 尝试清投影缓存**。暂存名 `<encodeURIComponent(id)>-<uuid>` 只用于新 target。持锁不得 unlink 锁文件；POSIX close 关闭被 rename 的同一 inode；Windows 释放原路径信号量，暂存恢复同时检查 source/target 信号量，再释放后删除。
5. detach 逐所属工作区尝试并汇总失败；不调用/记录非成员 no-op。有日志的必要记录清理失败保留凭据；成功后清 marker，投影失败仅 warning。投影清理显式使用 deleteStaged 返回的已验证 home，幽灵分支复用已校验的 stat/source home（或其它可靠会话定位）；无可靠 home 时 warning，日志降级 logger，不回到环境变量。

### 做法：凭据与恢复

每次 remove/empty 在全局边界内先扫描所有 marker 凭据；list 不自动物理清理；启动只自动处理独立 deferredAt 排队项，不扫描普通 purge 凭据。恢复失败逐条记录，继续其它条目；当前目标删除仍按自身结果返回。

- `deleteStaged` 从原 stat 保存的 source 反推 home/root；target 必须是该 home 的兄弟暂存直接子项，id 前缀匹配，dev/ino/canonical 路径匹配。source 已被重建/替换时拒绝。
- 原 source 原 inode 尚在且 target 不存在：视为未迁移，recovery 撤销 intent；随后仍需初次删除的归档门禁。
- target 原 inode 尚在：检查/取得其既有锁后关闭，先持久化 `deleting` 再 rm；部分 rm 已删除锁时只凭已有 deleting 凭据继续。
- source/target 都不存在：只有 deleting 或 logsDeleted 凭据才承认删除已开始/完成；否则拒绝猜测。日志清理后持久化 logsDeleted，保留 marker，目标的显式删除才继续清必要记录。
- 非法 target（含旧 sessions 根内暂存）保留诊断，不自动迁移/删除；无凭据的陌生目录不扫描删除。带 purge 时 restore/re-trash 拒绝，list 不对账丢弃，Remote 仅展示 purgePending。

### 做法：持久化操作日志

`src/operation-log.ts` 将 UTF-8 JSONL 追加到 **`<home>/logs/trash.log`**；AsyncLocalStorage 区分 action。每行字段保持 **`ts/action/sessionId/stage/result/reason`**；ts 为 ISO，成功无原因 `reason: null`，empty 汇总 `sessionId: null`。

| action | 记录 |
| --- | --- |
| trashSession / restoreSession | 每次调用一条 complete，ok/failed |
| removeFromTrash | purge 阶段 + complete，包括门禁失败 |
| emptyTrash | 逐条 purge 阶段 + complete；一条 summary 含成功/失败数，零条也记录 |
| recovery | 每个凭据的阶段与 recovery 结果（deleted/unmoved/failed） |

成功阶段覆盖 `gate/locked/recheck/intent/renamed/unlocked/logs-deleted/delete-staged/detach/unarchive/marker/removed/projection`，幽灵记录独立使用 `logs-absent/ok` 并注明 stat undefined、日志已不存在、只清记录；detach 按实际尝试的所属工作区记，零归属不产生 detach 行。阶段失败按实际位置记录，projection 为 warning；已有字段与路径不变，日志行数不固定。
`unlocked/ok` 仅在已取得租约且 release 成功后写入；取锁失败无 locked/unlocked，当前 lock-busy 顺序为 gate/ok → lock/failed → deferred/ok → complete/deferred；排队写入失败则 deferred/failed → complete/failed。

操作前预定位并缓存 home；source 移走后复用已打开 marker 的 source；否则用目标 stat、其它 marker 或 persistence.list 候选再 stat。无可靠凭据/stat 时降级 logger，不猜路径。新目录 0700，日志文件 0600 且每次打开收紧，现有 logs 目录权限不改；拒绝 home/logs symlink、文件 symlink/非普通文件；O_APPEND、不截断，同进程按路径共享串行队列。每条等待追加完成，失败降级 ctx.logger.info（带原记录及 logError）；降级也失败则吞掉，后续可重试，不改变主操作结果。固定常量 MAX_BYTES=4 MiB、KEEP=3，超过阈值后在下一次追加前删除 .3、逆序改名并新建 0600 活动文件；轮转自身写 log-rotate 记录，失败只降级 logger，原业务结果不变。跨进程旧句柄可继续写轮转文件使 .1 偏大，不承诺跨进程强一致或 fsync，日志不充当业务提交凭据。详见下方日志轮转交付章节。

### 验收标准与结果

- `npm run build`、`npm test`、`npm run test:discovery` 通过。本次 **37 个**真实文件系统场景（原 34 + 3 个 detach 边界）、**21 个**持久日志场景，分别在 Node 与安装版 Electron 执行；discovery 另核验真实 WorkspaceEntity 的定向 detach。
- 新建合成临时 home，真实官方 flock/rename/rm、外部进程锁竞争、SIGKILL 恢复、两层真实发现规则、无/错 DSH_HOME、层级/symlink 门禁、非法/无凭据暂存保留、partial rm、记录失败、empty 部分成功、普通 restore 均覆盖。检查 Host report 落盘、rename 记录在 SIGKILL 后保留；不以旧协议 seam 代替文件系统证据。
- 日志套件覆盖字段、权限、逐阶段失败/warning、empty/recovery、失败降级及队列恢复、多个实例和两个子进程并发追加；280 条并发追加不丢行。
- **既有真机验收已通过**（2026-11-22，来自既有用户记录，本轮未重做）：两个会话的目录、marker、工作区成员/归档、投影缓存均清除，暂存为空；既有 18 行日志全 ok，顺序符合持锁 rename → close → rm。另一插件扫描快照按要求保留。未发现文件索引不能证明必用 :memory:，搜索即时收敛仍不作承诺。

### 明确不做什么

不新增物理删除对象或绕过门禁；不清附件、workspace/worktree/产物、服务端日志、备份和其它插件快照；不安全擦除、不手改 SQLite/调用私有 reconcile、不承诺即时搜索消失。第 4 期未新增 Windows（后续平台兼容章节已扩展）；不新增其它 backend、跨进程事务或断电级恢复；不自动清理无凭据残留。本次不安装、不改 profile/核心、不启动服务、不操作真实会话。

## 附录：原开放点处理与待确认项

| 原开放点 | 状态与结论 |
| --- | --- |
| 原生归档视图 | **已解决**：trash 进入归档集合；原生「显示已归档」模式仍显示，默认隐藏模式隐藏；不改原生行为 |
| 自定义 MainPanelId / layout.selectPanel | **已解决**：以 sidebar id 与 keyed main 的 `trash` 配对由 owner 导航；不用自有渲染兜底或重复 selectPanel |
| Host Remote 注册/生成 | **已解决**：TypertRemoteService + @Remote + 生成描述；Client $mount 后 ctx.get，位置参数 → named wire |
| storage backend 路由 | **已解决（当前安装/验收版本）**：隔离 DomainFacility 回归与既有真机 marker 写入/清理证据；不是无 backend 的兜底承诺 |
| sidebar 与 main 联动 | **已解决**：四个 slot 注册与 id/key 配对已通过 discovery，既有面板删除验收通过 |
| TS / Client external | **已解决**：tsc + Typert + esbuild；经典脚本内联 codecs/字典，只有工厂中的 React 从浏览器模块表获取，不设置 dsh.client.external |

**待确认（未实施的行为扩展，不阻塞当前交付）**：若后续需要搜索立即收敛/显式 rescan、其它持久化 backend、跨 Client revision、断电级 fsync 或无凭据残留管理，需先确认范围与官方能力，再修改方案和代码。本次未将任何一项视为授权。

## 变更记录（压缩保留关键决策）

全部为 2026-11-22：

- **第 0–3 期已交付**：Host class/domain、五个 Remote、菜单/hover、sidebar/main、确认和双语。Client 挂载前访问/预先 inject 自己的 remote namespace **已废弃**：会死锁或触发 Cordis 注入错误；统一 $mount 后 ctx.get。第 2 期真机入口验收通过。
- **评审修复已交付**：精确补偿、session 队列/全局边界、domain open 重试/卸载、生成器解引用复制、Tooltip Escape。严格持久 `marker ⇒ archived` **已废弃**：原生取消归档绕过插件锁；改可观测交集、前后校验和读取对账。
- **Client 同步修复已交付**：共享 store/写票据/empty 边界、只读 Workspace 基线、迟到帧对账、当前工作区显示。unary archive/unarchive echo **已废弃**：第二次业务写会覆盖后来的操作。侧栏「全部对话」仍显示归档是原生选项，非插件 bug。
- **第 4 期已交付**：旧逻辑移除 **已废弃**，升级为物理删除；官方 flock + intent/rename/close/rm、凭据恢复、必要记录与投影清理。额外猜测 sessions/controller 保留态门禁 **已废弃**：采用已确定的官方持久写锁机制，不猜私有运行态。
- **第 4 期定位/暂存修复已交付**：sessions 根内暂存 **已废弃**：点目录仍被发现，改同设备兄弟暂存；环境变量定位 **已废弃**：Host 不保证有 DSH_HOME，改 stat/source 反推。非法旧凭据保留诊断。
- **持久操作日志已交付**：仅 stdout **已废弃**：桌面 stdout 不落盘；改 stat/source 定位的 logs/trash.log，best effort O_APPEND。第 4 期既有真机两个会话清理及操作日志验收通过，保留其它插件快照。
- **一致性收口已交付**：统一累计实现状态、模型、架构/文件结构、各期与附录；仅定向 detach、locale 单源、死分支/元数据清理。build/test/discovery 隔离通过；未安装、未改核心/profile、未操作真实会话。细目见 `CODEX_CONSISTENCY.md`；历史 CODEX 报告只作当时证据。

## 开源仓库整理 — 已交付（2026-11-22）

### 目标与范围

将已交付插件整理为可公开的 `HLhhh/d-trash` 仓库；当前包名为 `d-trash`，版本保持 0.1.0。只调整包身份、分发元数据、测试夹具与文档，不改变状态、物理删除、日志或授权边界。

### 做法

- 包 manifest、patch、lockfile 同步身份；Client id 复用由 manifest 生成的 contribution.package；自引用测试及 discovery/profile 夹具读取 manifest.name，链接路径不再假定 scope。
- 声明 MIT、repository/homepage/bugs/keywords 和 Node `^22.19.0 || >=24.0.0`，删除 private；peers 使用上述 caret 区间，开发依赖保持精确。区间不是新增真机兼容性承诺。
- `dist/` 随仓库交付，源码仍是唯一真源；移除 dist 忽略，忽略本地 `CODEX_*.md`；files 白名单包含构建资源与公开文档。
- 新增互链的中英文 README、MIT LICENSE（HLhhh 2026）与 Keep a Changelog 格式的 CHANGELOG；保留 DETAIL。

### 验收标准与结果

`npm run build`、`npm test`、`npm run test:discovery` 和 `npm pack --dry-run --json` 全部退出 0。Node 26.10.0 / npm 11.19.1 完成构建和默认回归；安装版 Electron 44.7.0（Node 24.21.0、DSH 0.2.2-rc.5）完成隔离 discovery，确认当时的模块身份、五个 Remote 与四个 slot（历史包身份见 CODEX_OPENSOURCE.md）。37 个真实文件系统场景和 21 个日志场景在 Node / Electron 各通过一次。打包清单共 57 个文件，运行资源、源码、脚本、双语 README/LICENSE/CHANGELOG 完整，本地 CODEX 报告和 node_modules 未分发。profile-boot 仅语法检查，未执行。详细输出保留于本地 CODEX_OPENSOURCE.md。

### 明确不做什么

不 git init/add/commit/push，不发布 npm 或创建镜像，不调用 plugin_manager、不安装/启用/重载 bundle、不改 profile/核心、不操作真实会话。没有本轮真机复验；npm 发布、裸包名所有权与安装版迁移另行处理。

## 包身份最终定名 — 已交付（2026-11-22）

### 目标与范围

公开包身份统一为 `d-trash@0.1.0`，仓库为 `HLhhh/d-trash`。此前候选命名已废弃，因为用户最终确认使用全小写带连字符的 `d-trash`。版本不变；只更新分发身份、展示标题、文档与对应回归。

### 做法

- 同步 package.json 的 name/repository/homepage/bugs、lockfile 两处根 name、patch 的 name、双语 locale meta.title；README 安装命令与所有当前包身份说明保持一致。
- 从 manifest 重建 dist，Host Typert package、Remote contribution.package 和 Client 注册 id 均为 `d-trash`；生成器的临时源码目录仍为 trash，无需改内部路径。
- 保留 domain/table `trash`、domain version 1、Host 服务/typert namespace、五个 Remote 方法和 `trash/*` 路径、patch id、slot id、main key、locale namespace 与 `trash.log`。Host/Client 业务源码未改。
- smoke 显式断言包身份与内部标识；discovery 使用安装版 DomainFacility 和 JsonStorageBackend，在合成临时 home 预置 version 1 的 `trash.json`，验证读取、关闭重开、恢复写回及 purge 凭据保留。

### 验收标准与结果

`npm run build`、`npm test`、安装版 Electron 的 `npm run test:discovery`、`npm pack --dry-run --json` 均通过。pack 使用临时 npm cache，避免默认缓存目录的权限问题。domain 仍为 `trash`，旧 marker 元数据与待删除凭据兼容；不会新建 `d-trash.json`。当前公开文件和生成产物无旧候选名残留，历史 CODEX 记录仅作当时证据；本轮细节见本地 `CODEX_DTRASH.md`。

### 明确不做什么

不改内部 id 或存储 schema，不迁移/读取真实 marker，不执行真实会话删除；不 commit/push、不调用 plugin_manager、不改 profile、不发布 npm。本轮为隔离回归，没有重新执行真机验收。


## Windows 与 DSH rc.2 兼容 — 已交付实现及 macOS 隔离验收（2026-11-23）

### 目标与范围

支持 Windows JSONL 删除并兼容 DSH 0.2.2-rc.2 / rc.5；不改变 d-trash 包身份、trash 内部 id、domain version 1、
Host 独占状态、先日志后记录、失败凭据和保留范围。Windows 原生验收待用户代跑，不计为本轮真机通过。

### 做法

- **POSIX-only 硬拒绝已废弃**：官方 JSONL 的 Windows 写者使用内核信号量。安装版 Electron 44.7.0 / Node 24.21.0
  直接 import 官方 lease.ts 报 ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING，因此实现同名、同签名、同等待/释放语义的 Koffi 租约；
  POSIX 保留官方 flock 与既有 O_NOFOLLOW 文件检查，不使用私有目录锁。官方 open('w') 是截断而非 unlink，本插件不采用该创建/截断行为。
- locate 不依赖锁文件，Windows no-file lease；canonical realpath/lstat 与非零 ino、同设备、intent、最终复核仍强制。
  Windows rename 最多 5 次重试且每次重做全部门禁；rm 有界重试并校验暂存。冲突目标不覆盖、EXDEV 不复制，失败凭据保留。
- Windows 同名信号量不随 rename 移动，恢复时同时检查原 source 和 target。Local 命名空间仅同 Windows 登录会话；
  kernel 对象在最后句柄关闭时销毁，无过期抢锁。仍不保证释放后无 source 重建或跨服务事务；与官方写者协议一致。
- npm pack 获取两版 17 个官方包，对全部 authored sources 比较。Host/persist/domain/Typert、model/feed、catalog、gateway、layout/slots 一致；
  Workspace UI 的 picker factory 与 Sidebar session.action 为 rc.5 新增，不改变本插件四个 slot。
  DSH peers 改 ^0.2.2-rc.2，开发版本继续精确 rc.5；Client 检查读/订阅/replace/follow，缺能力明确拒绝。
- 默认测试不需要 DSH；路径/子进程/junction 支持 Windows。POSIX-only 测试明确 SKIP，新建 Windows 原生用例；
  discovery 由 Node runner 启动 Electron，无安装版变量输出明确 SKIP，有变量时任何失败返回非零。

### 验收标准与结果

macOS build/test/discovery/pack 通过；完整默认 smoke、37 个文件系统场景、21 个日志场景，以及平台 4 项通过/6 项 Windows-only 跳过。
两版真实 peers 分别在临时树完成 tsc/Typert/Client/full smoke 与 feed/model、官方 lease 双向互斥；生成的 Typert 产物相同。
安装版 rc.5 discovery 在 Electron 44 / Node 24 通过；未做 rc.2 Desktop GUI 或本轮真实会话复验。
Windows 自检命令和预期通过/跳过数见 docs/DETAIL.md 的 Windows self-check；调研、包摘要与本轮输出见本地 CODEX_PLATFORM.md。

### 明确不做什么

不改核心/profile、不 install_bundle、不安装/启用插件、不操作真实会话、不发布或推送。不引入其它 backend、私有锁兜底、
超时夺锁或跨设备 copy。Windows 原生结果由用户代跑提供；已有真机记录不作为本轮 Windows/rc.2 GUI 证明。


## 审计日志大小轮转与保留 — 已交付（2026-11-23）

### 目标与范围

为 stat/source 反推 home 的 `logs/trash.log` 增加大小轮转和有限保留。此前「不轮转、无限增长」方案已废弃，因为用户明确要求限制审计历史。
只修改日志实现、既有日志回归、构建产物与文档；包身份、内部 id、物理删除语义及门禁不变。

### 做法

- `src/operation-log.ts` 固定并导出 `MAX_BYTES = 4 * 1024 * 1024`、`KEEP = 3`，不依赖环境变量。
  在现有按路径串行队列内，每次追加前检查活动文件；严格超限时删除 `.3`，逆序 `.2 → .3`、`.1 → .2`、活动 → `.1`，新建 0600 活动文件。
  超限的整行先留在原文件，下一次追加才轮转；最多活动文件加三份归档，约 16 MiB，但大行、失败和跨进程旧句柄可超限。
- 沿用六字段 JSONL；`log-rotate/complete/ok` 记录文件序号、保留范围、实际淘汰项与阈值；失败按实际步骤（含序号）记录到降级 logger，原业务记录单独降级。
  轮转及新建失败不改变成功结果或原异常，logger 也失败时吞掉；后续调用继续尝试。无 fsync/每条必落盘承诺，日志仍不是 purge 凭据。
- 活动和全部归档路径先拒绝 symlink/非普通文件；O_APPEND、单次 write 写完整记录，不截断已有行。
  除 KEEP 明确淘汰的最旧一份，其余轮转行保持原内容；不是跨进程强一致或崩溃原子事务。
- 短时排他创建 `trash.log.rotate` 目录协调协作进程，避免同时轮转覆盖归档；追加不持有 guard。
  忙时最多等待约 480 ms 后降级，不抢占；崩溃可能残留 guard，需确认所有写者停止后人工移除，插件不会猜测失效。
  其它实例旧句柄仍可继续写到已轮转文件，不因 rename 丢行但 `.1` 可能偏大；后续仍按 KEEP 淘汰。
  轮转中失败可能保留部分改名，不危险回滚；重试仍执行相同安全门禁。

### 验收标准与结果

29 个日志场景（原 21 + 8）使用合成临时 home：精确 4 MiB 阈值、下一次追加轮转、三份归档与最旧淘汰、逐行核对完整 JSONL、
归档 symlink 拒绝、轮转/新建失败不改变业务结果与重试、guard 忙降级、四实例加两个子进程并发轮转的 280 条逐行核对、旧句柄跨进程迟到写入 `.1`。
本轮 `npm run build`、`npm test`、安装版 rc.5 Electron 的 `npm run test:discovery`、`npm pack --dry-run` 全部退出 0。Node 与 Electron 各通过 29 项日志回归（0 跳过）和 37 项文件系统回归；平台套件各 4 项通过、6 项 Windows-only 跳过。pack 含 67 个文件且无 CODEX 报告。执行证据保存在本地 `CODEX_LOGROTATE.md`；不将历史真机验收当作本轮复验。

### 明确不做什么

不改 DSH 核心/profile、不 install_bundle、不操作真实会话、不发布或推送；不改包身份与物理删除语义。
不承诺跨进程强一致、硬容量上限或断电事务，不自动清理崩溃残留 guard，不扩大已验证的平台/DSH 版本边界。

## 已删除会话的幽灵记录清理 — 已交付（2026-11-23）

### 目标与范围

修复已物理删除的会话被客户端陈旧列表再次收进后，marker/归档存在而磁盘无日志、再次删除被 gate 拒绝的问题。只调整 Host 首次定位分支及共用记录清理；删除对象、包身份、普通收进/恢复和已有 purge 凭据协议不变。

### 做法

- `locate` 仅把 `stat === undefined` 作为不存在，不吞 stat 抛错、不把无效 snapshot 或文件系统校验错误转成不存在。首次 move 返回 `logs-absent` 前再次检查 marker/归档；后续 locked/intent 复核的 undefined 仍拒绝。
- 幽灵分支跳过日志锁/intent/rename/rm，写 `logs-absent/ok` 及原因，共用 detach 当前所属工作区 → unarchive → 删 marker → 清投影。成功返回 true，empty 计成功；不存在的目录不生成虚构凭据，必要记录失败按实际阶段报告，普通 marker 仍遵守归档对账规则。
- stat/source 校验的 home 在 Host 内缓存复用；重启后可从其它可靠会话/凭据定位投影 home。没有可靠 home 时投影仅 warning、日志降级 logger，不读环境变量或猜会话路径。
- 已有 purge 凭据仍优先校验和恢复；即便 stat 不存在/抛错，也不绕过凭据校验，不自动删除未知暂存。

### 验收标准与结果

新增 `scripts/ghost-regressions.mjs`，接入默认 smoke 和安装版 discovery，18 项在 Node 26.10.0 与 Electron 44.7.0 / Node 24.21.0 / DSH rc.5 各通过一次，均无跳过。覆盖无目录幽灵清理、成功删除后陈旧 re-trash、empty 计数、EIO/抛出的 ENOENT 原错拒绝且磁盘/marker 不变、不可靠 snapshot、marker/归档及交错门禁、取锁后与 intent 后缺失仍拒绝、合法凭据在 stat 抛错时恢复、非法凭据不能走幽灵分支，以及重启 home 定位/无证据降级。

`npm run build`、`npm test`、`npm run test:discovery`、`npm pack --dry-run --json --cache /tmp/d-trash-ghost-npm-cache` 全部退出 0。默认 cache 的首次 pack 因 EPERM 失败，改临时 cache 后通过，未修改用户 cache 权限。Node/Electron 均保留原 37 项文件系统、29 项日志回归；平台各 4 通过、6 项 Windows-only 跳过。discovery 核验官方租约双向互斥、五个 Remote 与四个 slot。打包含新回归脚本且无 CODEX 报告；完整证据见本地 `CODEX_GHOST.md`。

### 明确不做什么

不改 DSH 核心/profile、不 install_bundle、不碰真实会话、不发布或推送；不改包身份、物理删除语义或保留范围，不扩大平台/DSH 验收边界。本轮为合成临时 home 回归，不声称真机 GUI 复验；Windows 原生验收仍待用户代跑。

## 已加载会话的 lock-busy 提示与审计 — 已交付（2026-11-23）

### 目标与范围

用户真机调查确认 DSH 以写句柄持有已加载/已 enter 会话的 `session.lock`，官方无公开卸载 API；拒绝删除属于正确的平台约束。
本次只补可操作的双语提示、稳定错误标记与租约审计条件，更新已知限制、测试和 dist；包身份与删除门禁不变。

### 做法

- **历史提示方案已废弃**：只提示重启后手动删除及将 busy 计失败已由下方方案 A 的排队/启动自动重试取代；底层忙锁标记与审计条件保留。
- Host 的底层 lock-busy `PurgeError.code` 固定为 `D_TRASH_SESSION_LOCK_BUSY`，消息精确以 `[D_TRASH_SESSION_LOCK_BUSY] ` 开头，保留原阶段、id、原因及 cause。当时清空遇到此类失败时，汇总也带相同前缀；该汇总方式现已废弃，改为方案 A 的删除/失败/排队三类计数。
- Client 仅对删除/清空的此前缀加 locale 中的中英建议：先切换离开到其它会话或重启 DSH 后再试；切换可能仍保留加载/租约，若仍失败请重启。完整底层错误继续显示，不模糊匹配 lock/busy；跨 JS realm 的异常读取字符串 message。
- `unlocked/ok` 显式以已取得租约且 release 成功为条件；取锁失败不写 locked/unlocked。当前工作区原实现已将 finally 放在取得租约后，本次把条件显式化并加落盘回归，不能据此认定真机旧日志来自当前源码。正常路径顺序不变。

### 验收标准与结果

`npm run build`、`npm test`、安装版 rc.5 Electron 的 `npm run test:discovery` 退出 0。Client 覆盖删除/清空、RemoteResult/跨 realm 抛错、即时切换中英文、保留细节/重试和三类非精确标记拒绝识别；真实租约测试覆盖单条/部分清空标记、cause、数据不变、失败无 unlocked 及成功完整顺序。
Node 与 Electron 各通过 30 项日志场景（原 29 + 1，0 跳过）、37 项文件系统与 18 项幽灵记录；平台各 4 项通过、6 项 Windows-only 明确跳过。`npm pack --dry-run` 打包检查结果与命令证据见本地 `CODEX_BUSY.md`，该文件不随包分发。

### 明确不做什么

绝不因锁占用而盲删、unlink 锁文件、强制夺锁或调用私有卸载接口；不改变原生加载/归档行为，不改核心/profile、不 install_bundle、不操作真实会话、不发布或推送。本轮为合成临时 home 回归，用户的真机调查和既有验收单独保留，不声称本轮完成真机复验；Windows 原生仍待用户代跑。


## 已加载会话排队与启动自动删除（方案 A）— 已交付（2026-11-23）

### 目标与范围

仅对初次 purge 的 lock 阶段写租约 EBUSY（含官方映射的 EAGAIN/EWOULDBLOCK）排队，重启后经原安全协议自动重试。
保留 d-trash@0.1.0、trash 内部 id、domain version 1；排队与 purge 凭据含义分开。历史「只能重启后手动删」已废弃，因为用户选择了持久排队方案。

### 做法

- marker 新增私有可选 `deferredAt`；首次排队时间稳定，重复 busy 不刷新。只在 `PurgeError.stage=lock/code=SessionLockBusy`、无 purge 且仍归档时 put；不改会话日志、归档、工作区归属，不写 purge intent。写入失败按 `deferred` 阶段真失败，不返回假排队确认。
- Remote 消息精确以 `[D_TRASH_DEFERRED] ` 开头，保留底层 lock 阶段与 busy cause；`listTrash` 只增加 `deferred: true`，不暴露时间或私有路径。普通 `marker ∩ archived` 不变，原生取消归档后 list 可清普通排队 marker。
- Cordis class-plugin 的 `[Service.init]` 在构造/apply 后投递 0ms、unref 的后台任务，立即返回。先取排队快照，再按 session 各进全局边界、重新读取 marker，逐个调用 `purgeSession`；恢复/取消、list 对账可以在条目间生效。成功正常删日志/必要记录/marker 并尝试清投影；仍 busy 保留排队，本 Host 不反复追锁，下次启动再试。其它失败按阶段报告，未进入 purge 凭据的项及服务/domain 未就绪按 1/2/4/…/30 秒退避重试；有凭据后留给既有 purge/empty 恢复协议。扫描异常隔离、不使插件启动失败，卸载取消 timer、等待已接纳操作后关 domain。
- 真正写 intent 时移除 deferredAt；已有 purge 凭据始终优先、不参与排队扫描，也不能被恢复或重新收进丢弃。排队项点「恢复」只移除 deferredAt，日志/归档/归属与普通 marker 均保留；再次恢复才走普通 unarchive。
- Client 行显示中英「待删除（重启 DSH 后自动完成）」；精确排队前缀用已排队 status 展示，不包装成失败，关闭已提交的确认框；删除可手动重试，恢复可取消。失败通道仍重读 Host 列表与只读 Workspace 投影。部分真失败继续显示错误，保留排队计数。
- `deferred/ok` 审计包含 busy 原因；每项启动操作 action 为 `startup`，complete 为 ok/deferred/failed。lock 失败仍不写 locked/unlocked。empty 汇总为 deleted/failed/queued 三个计数：真失败仅计失败项并抛 AggregateError；无真失败但有排队抛 DeferredError；全成功仍返回删除数。

### 验收标准与结果

新增 `scripts/deferred-regressions.mjs` 接入 npm test 与安装版 discovery。13 个合成临时 home 场景覆盖真实租约排队/时间稳定/锁 inode 不变、重启自动完成与缓存/成员/归档清理、重启仍 busy 且其它项继续、恢复取消、非 lock EBUSY 拒绝排队、已开始删除凭据保留/恢复、混合与纯排队 empty 汇总、排队落盘失败、真实 Cordis 插件生命周期、stat/domain 未就绪重试、挂起维护不阻塞初始化与卸载/门禁。
Client 覆盖精确前缀的 RemoteResult/跨 realm transport 路径、双语行/状态提示、恢复保留普通 trash、关闭确认及非精确标记拒绝识别。
`npm run build`、`npm test`、`npm run test:discovery`、`npm pack --dry-run --json` 均退出 0。Node 26.10.0 与安装版 Electron 44.7.0 / Node 24.21.0 / DSH 0.2.2-rc.5 各通过新增 13 项排队、原 37 项文件系统、30 项日志与 18 项幽灵回归；平台各 4 项通过、6 项 Windows-only 明确跳过。discovery 确认官方租约双向互斥、五个 Remote 和四个 slot。pack 使用临时 cache，含 69 个文件和新回归，无 CODEX 报告。详细证据见本地 `CODEX_DEFERRED.md`；本轮仅隔离验收，历史真机记录不算本轮复验。Windows 原生仍待用户代跑。

### 明确不做什么

不绕过写锁、不 unlink 活锁文件、不夺锁、不调用私有卸载 API；不改 DSH 核心/profile、不 install_bundle、不碰真实会话、不发布或推送。
不扩大删除/保留范围，不把排队当 purge 凭据，不在启动恢复无排队的既有 purge 凭据，不保证原生加载前抢先完成或跨服务事务。


## 物理删除后 Client 会话重新显示修复 — 已交付（2026-11-23）

### 目标与范围

修复日志、归属、归档和 marker 已清除后，Client catalog 仍保留行而被侧栏「未分组」渲染的问题。仅补 Host 完成通知、隔离回归及文档；包身份 d-trash、内部 trash、domain version 1、删除门禁/排队与保留范围不变。

### 安装版只读实证

使用安装版 DSH 0.2.2-rc.5 / Electron 44.7.0 的 ASAR-aware fs，只读其源码：

- `dsh-api-session-controller/src/types.ts:686–691` 声明公开 emit 事件；Host `src/index.ts:227–228` 在 session/disposed 时发送它。
- 真正的应用事件传输由 `dsh-api-remotes` 负责：`src/remote-events.ts:33` 选择 removed，`src/index.ts:41–58` 注册 Gateway 源、通过 ctx.on 收集事件，没有限制只能由 Session Controller 发出。
- `dsh-api-gateway/src/index.ts:598–635` 消费并广播 `{ type: 'emit', event, args }`；Client `src/client/remote-events.ts:115–154` 解析帧并分发订阅。
- Session Controller Client `src/client/index.ts:116–117` 注册 `$on`，`sessions/service.ts:410–411` 转交真实 manager，`sessions/manager.ts:684–699` 对普通会话记录 remove；service 将结果投影到 list.ids/byId。`session-wire-event.ts` 校验日志事件，不是本通知的消费路径。
- `dsh-client-ui-workspace/src/client/tree.ts:324–367` 从 list.ids/byId 选无工作区成员的可见行生成 UNGROUPED_KEY；`rows/Rows.tsx:289` 与 locales 的 group.ungrouped 渲染「未分组 / Ungrouped」（用户描述的「未归属」）。目录行删除后不再进入分组。

### 做法

Host 的两条成功分支共用 `purgeSession`：确认日志已删除或首次 stat 明确 undefined → detach 实际成员 → unarchive → 删 marker → `ctx.emit('api-session/removed', sessionId)` → 尝试清投影。通知只在 marker 删除成功后调用，事件监听器同步抛错隔离为 `removed/warning`，删除返回值、empty 计数与 complete/ok 保持成功；正常记 removed/ok。既有日志阶段相对顺序保持，增加 marker 和 projection 之间的 removed；无接收回执，不宣称可靠投递。

采用已核实的公开事件和精确签名的局部类型桥，不注册另一份事件所有权、不增加 controller 运行时依赖；不直接改 Client catalog、不改核心。任何删除失败或 deferred、普通 restore/list/trash、仅完成暂存日志恢复仍保留 marker 时均不发。稍后显式删除完成或启动排队删除完成才发。

### 验收标准与结果

- `scripts/reappear-regressions.mjs` 接入 npm test/discovery：14 个合成临时 home 场景，覆盖物理/幽灵成功时机、detach/unarchive/marker 失败与重试、监听器抛错、gate/stat/intent/rm 失败、只恢复日志不发、排队/恢复取消/启动完成、混合 empty 及通知/投影 warning 不改变成功计数。
- `scripts/reappear-evidence.cjs` 在 discovery 串起安装版真实 Host API Remotes + Gateway wireStream、ClientRemoteEvents 事件泵、Session Controller Client apply/ClientSessions/SessionManager、ClientWorkspaceModel 与 deriveGroups。物理和幽灵分支均延迟 removed 帧：完成删除后、送达前 ids 与未分组仍有 a；送达后 ids/byId/未分组行均消失且订阅通知。失败与真实租约排队均无 removed 帧、catalog 保留行。
- 仅通用浏览器 snapshot/notify 工具（安装包无可解析模块）和进程内 JSON carrier 为 seam；业务 catalog、事件选择/转发/消费、删除及侧栏分组均执行安装版代码。源码指纹随 discovery 输出，不是仅检查字符串或自造 catalog。
- 本轮 `npm run build`、`npm test`、安装版 `npm run test:discovery`、`npm pack --dry-run --json --cache /tmp/d-trash-reappear-npm-cache` 均退出 0。Node 26.10.0 与 Electron 44.7.0 / Node 24.21.0 / DSH rc.5 均通过新增 14 项及既有 37 项文件系统、30 项日志、18 项幽灵、13 项排队回归；平台各 4 通过、6 项 Windows-only 明确跳过。discovery 的四条 catalog 实证通过，官方锁双向互斥、五个 Remote、四个 slot 仍通过。pack 含 71 文件与两个新脚本，无 CODEX 报告。详细结果及剩余边界记录于本地 `CODEX_REAPPEAR.md`；不将既有真机验收算作本轮复验。

### 明确不做什么与剩余边界

不改 DSH 核心/profile、不 install_bundle、不碰真实会话、不推送/发布；不使用私有接口，不卸载 Host/Client 会话，不绕锁、不改 deferred、不新增持久 schema。单向通知 best effort、不重放：连接中断、较早的 Host 监听器抛错可能阻断下发；重连由官方 catalog 全量读取收敛，原生后续 re-add/重建不属于本通知能禁止的行为。普通会话行移除不等于销毁所有驻留实例；subagent 的 lineage 保留逻辑仍由官方 manager 控制。搜索/缓存限制保持。本轮无 React renderer、真实 profile GUI 或 Windows 原生复验，新增链路证据限安装版 rc.5，不扩大已验证版本边界。

## Windows GUI 真机验收 — 已记录（2026-11-25）

维护者在**原生 Windows** 的 DSH 桌面 GUI 上验证了删除流程：安装插件、侧栏入口、收进回收站、恢复、彻底删除、清空回收站均可用。

**边界**：这是 GUI 功能验收，不是测试套件验收——`npm test` 里 6 项 Windows 专属原生场景（大小写折叠信号量互斥、junction 会话路径拒绝、共享冲突重试、重试时的归档门禁、暂存恢复的原路径信号量、deny-delete 句柄在有界重试后放行）仍只在 macOS 上"明确跳过"，未在 Windows 上执行；rc.2 桌面 GUI 亦未验证。兼容性表、README、DETAIL 均按此界线表述，不扩大声明。

## 第 5 期：回收站增强（sessionId / 系统回收站 / 提炼）— 5.1/5.2 已交付，原 5.3 已废弃（改为末节修订）

### 目标

1. **sessionId 可见可复制**：回收站面板每行显示该会话的 sessionId，并能一键复制。
2. **删除改走系统回收站**：「彻底删除 / 清空」不再直接物理删除日志，而是把会话目录**移入 macOS 废纸篓 / Windows 回收站**，由系统层面保留可恢复性。评审三修复后 Windows 原生移动暂时 fail-closed 拒绝，不能把该目标当作当前 Windows 已交付能力。
3. **提炼功能**：原面板按钮与按次选 agent 已废弃。当前收进前弹出「提炼并收进 / 直接收进 / 取消」；优先源会话问答，resolve 失败或明确 busy/并发/中断自动只读 LLM，Markdown 成功后才收进。无 agent 选择器，不调用 compaction。

### 实现顺序（由简单到复杂）

<a id="p51"></a>

#### 5.1 sessionId 展示与复制（纯 Client）— 已交付（2026-11-25）

- 行标题旁以等宽字体默认显示 sessionId 的末尾 12 字符（长 id 前加省略号），`title` 与无障碍名称提供完整 id；复制按钮将完整 id 传给 `navigator.clipboard.writeText`，不解析冒号等内容。窄面板自动换行，ID 可收缩，输入框不超出行宽。
- 复制成功行内显示「已复制」，1.5 秒后消失；剪贴板缺失或写入抛错时显示可读原因，并聚焦、选中含完整 id 的只读输入框，提示 Cmd/Ctrl+C 手动复制；再次复制成功收起降级区。
- 中英文案进 `locale`；不新增 Host 方法、不改 schema、不改删除语义。
- 隔离验收：Client 回归覆盖短/长/`im-link:` 多冒号完整 id、缺失 API/异步拒绝/同步抛错/空错误信息、只读框聚焦全选、中英文即时切换、1.5 秒反馈、重复复制计时器替换、卸载清理及卸载后异步完成；`npm run build`、`npm test`、安装版 rc.5 的 `npm run test:discovery` 与 `npm pack --dry-run` 均通过（Windows 原生专属用例仍按平台跳过）。窄面板采用可换行/收缩布局，本轮不声称桌面 GUI 真机复验。
- 风险：低。

<a id="p52"></a>

#### 5.2 删除语义改为「移入系统回收站」— 已交付 macOS 移动 / Windows 安全拒绝（初交付 2026-11-25）

- 目标/范围：单条操作与清空均移走整个会话日志目录，随后清理 marker / 归档 / 当前工作区归属 / 投影缓存；不再直接物理删除。系统层面可恢复，插件不保证不可恢复，也无法感知系统回收站何时清空。
- macOS（EPERM 两级修复，2026-12-01，已交付）：先同步校验 home / `.Trash` 的 canonical、目录类型、dev/ino 与同设备，优先 `open(O_RDONLY|O_DIRECTORY|O_NOFOLLOW)` + fstat 身份核对，经最终源复核后相对 dirfd 调用 `renameatx_np(AT_FDCWD, source, trashFd, basename, RENAME_EXCL)`，finally close；父目录替换不能重定向到其它目录，原目录被改名则不保证仍在系统废纸篓 UI 中。仅 open 报 EPERM/EACCES/ENOTSUP/EOPNOTSUPP/ENOSYS 时退回路径 `renamex_np(RENAME_EXCL)`：先完成异步 recheck，再以同步 lstatSync/realpathSync 复核 home、`.Trash` 与源的 canonical、目录类型、dev/ino 及同设备，直到 rename 之间无 await。可写不可读的平台无法取得目录 fd，此时能提供的是「同步校验 + 原子 rename」，消除同进程 await 窗口；不是跨进程强一致、不是 dirfd 级防护，其他进程仍可能在校验与 rename 之间替换父目录。两级均原子拒绝重名覆盖；其余 open 错误、已打开句柄的校验失败或移动失败直接拒绝，无 copy/永久删除兜底。旧带异步校验窗口的无条件路径 rename **已废弃**；评审三「open 被拒即失败」也**已废弃**，因为本机废纸篓可写不可读。无 Finder/osascript/Apple Events、TCC 或权限申请；不保证「放回原处」元数据，旧「优先 Finder、失败回退」仍**已废弃**（会触发授权弹窗）。
- Windows（评审三 B1 修复，2026-11-29，已交付安全拒绝）：旧 `SHFileOperationW + FOF_ALLOWUNDO` **已废弃**，因为无法保证只回收。已查 [SetOperationFlags 官方契约](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-setoperationflags)：`FOFX_RECYCLEONDELETE` 指定回收，但未明确承诺不可回收时失败并保留完整源；`PreDeleteItem` 的 transfer 回收标志也仅为 if possible，不能补足证明。本轮不把缺失的保证推断成 fail-closed；按授权备选方案禁用 Windows 原生移动，不创建 COM 接口或排队/执行删除。保留固定本地卷、canonical 同设备 `$Recycle.Bin`、`SHQueryRecycleBinW`、非 UNC/挂载别名/通配符/NUL/长路径门禁及正确 stdcall/结构对齐；HRESULT 按有符号 32 位 SUCCEEDED 检查。即使预检通过也返回 ENOTSUP，源/intent/必要记录保留，无 fallback；收进、普通恢复、提炼和已无日志的记录清理仍可用。
- 保留写租约、stat/realpath/dev/ino、归档+marker 门禁、持久 intent、最终复核、Windows 有界 sharing 重试、lock-busy 下次启动排队。移动成功后验证源已不存在，释放租约再清记录；不 unlink 活锁文件。
- 新 intent 只持久化 `moving: true / source / dev / ino`，不记录系统目标。恢复时源仍在须身份相同，撤销未迁移 intent 后重新过完整门禁；源不在继续清记录，不猜测系统目标。旧 target/deleting/logsDeleted 凭据仍校验同 home 的兄弟 staging 和身份；剩余目录只移入系统回收站，部分旧 rm 丢锁仅凭 deleting 兼容。陌生 staging 不扫不猜。
- 审计用 `moved-to-trash` 替代 `renamed / logs-deleted / delete-staged`（旧阶段**已废弃**）；保留其它门禁、释放、记录清理、幽灵记录及汇总阶段。中英 UI 改为「移入系统回收站」，说明系统恢复与 macOS Put Back 边界。
- 隔离验收：可注入接口将目录移入临时模拟回收站；覆盖成功/失败/移动前后中断/真实 SIGKILL/写锁排队/旧凭据/跨卷拒绝/不支持平台/清空汇总，保留原路径竞态与 UI 回归；macOS 原生 rename ABI 仅使用注入的临时用户目录，绝不写真实 `~/.Trash`。build/test/安装版 rc.5 discovery/pack dry-run 的本轮结果见本地 `CODEX_P5_2.md`；历史 5.2 macOS/Windows 系统回收站 GUI 验收未进行；当前 macOS GUI / Windows 原生拒绝步骤见 DETAIL。
- 评审三验收：真实 macOS 临时 home 的 dirfd 移动覆盖 `.Trash` 被改名后替换为 symlink / 新目录及最终门禁失败重试；Windows 只读预检 seam 覆盖 HRESULT 成功范围、路径/卷门禁、预检成功仍拒绝，以及 Host 重试/清空保留源与 intent、不发 removed。build/test/安装版 rc.5 discovery/pack dry-run，证据见本地 `CODEX_REVIEW3FIX.md`；未做 Windows 原生复验，不把拒绝路径写成 COM 回收成功。
- EPERM 修复验收（2026-12-01，已交付）：合成临时 home 的原生两级移动覆盖 open 权限/能力错误、完整多代与嵌套 payload、同步校验前 symlink/普通目录替换拒绝、失败保留 intent 后重试、两级 RENAME_EXCL（含空目录）与跨设备门禁、非能力 open 错误拒绝；保留 dirfd 成功与父目录替换竞态回归。build/test/安装版 rc.5 discovery/pack dry-run 的证据见本地 `CODEX_EPERM.md`；未触碰真实系统回收站，未完成 GUI / Windows 真机复验。
- 明确不做：不 copy 跨卷、不提供物理删除旁路、不实现未经证明安全的 Windows COM 删除、不改 DSH 核心/profile、不安装 bundle、不碰真实会话与真实系统回收站，不动 5.1。

<a id="p53-history"></a>

#### 5.3 原面板提炼 — 已废弃（2026-12-01；当前见收进前问答及后续修订）

以下各项（含 API、限制与验收）仅为当期历史记录，不描述当前代码：面板按钮、preset 选择、独立任务及整段 transcript prompt 已移除。用户试用反馈「非常吃 token、产出也不好」后要求收进前询问并用 DSH 压缩提炼核心；其后因本机 profile 未加载 compaction，先增加默认 LLM，再改为源会话问答优先及 busy/并发 LLM 兜底。当前没有 agent 选择器、手动 prompt 导出或 compaction 分支；真实 token/质量改善仍待验。

- 目标/范围：每行「提炼」→ 每次选择宿主可用 preset → 行内进度/错误/结果 → 显示完整文件路径，复制到编辑器或文件管理器打开。结果为 Markdown，保留源会话 marker、归档、归属和日志，不自动安装 skill。
- 调研（先于实现）：安装版 rc.5 / Electron 44.7.0 源码和隔离探针证实 `ctx.agents.create({sessionId, agentOptions, meta, signal, setup})` 需要独立执行会话；在 setup 中 `agentPresets.mount(childCtx,id)`。`sessionController.resolveAgent` 可以 resume 原会话并取得写句柄，**不使用**；原生 `sessionController.create` 还可能复用/附加工作区，不用于此任务。subagent 的同进程路径也是新 Agent + preset setup + send/whenIdle，但要求活跃 parent/manager 语义，不复用被回收会话充当 parent。
- 模型来源：preset 是插件组合，不保证自带模型。沿用原生新会话的公开 `agentDefaultModel.currentSelection()` 提供 provider/model/effort，传给独立 Agent；不调用私有接口、不硬编码模型、不把 `ctx.llm` 补全伪装成 agent。`agentPresets.list()` 的非 broken 行提供 id / name（缺名用 id，内置名不另造一份翻译）。缺执行/默认模型服务时提供明确的手动提示词导出；真实运行失败仍按阶段报错，不偷偷降级为成功。
- 读取：`sessionPersistence.open(id,'read',{signal})` → `handle.read()` → detached `Session.create(...).deriveMessages()` → role/content JSON 转录 → finally close；不进 SessionStore、不 restore/resolveAgent/resume、不获取源写租约、不读附件/工作区文件或 provider replay state。JSONL 路径由 stat 校验并反推 home；当期实现要求有可靠 JSONL home。超过 2 百万字符或空转录拒绝，不静默截断。
- 执行：仅新任务会话持有其自己的写租约；所选 preset 在独立 scoped context 挂载，`tools.restrict({allow:[]})` 加最终 `tools.guard` 拒绝所有工具执行。`Agent.send(message,'next-turn',true)` 后等 `whenIdle()`，核对 `turn/end` 为 completed，从最后非空 assistant 文本解析 `{type,body}`；类型限经验/操作记录/skill 草案/新需求。结束 dispose owned handle。独立任务日志由宿主保留，不自动删除，也不把其结果作为新的交付聊天。
- 评审三 m1 修复（2026-11-29，已交付）：在 agent 前、agent 返回后且任何 mkdir 前，重新寻找最近现存父目录，核对 canonical/目录类型与 protectedHome 边界；mkdir 后再核对最终目录。拒绝时不猜测删除目录。合成 executor 等待期间将父目录换为 protectedHome symlink/junction，回归断言 home 全部条目无新增、源哈希与原父目录内容保留；该检查不是所有文件系统调用间的原子父目录锁。
- 产出：schemastery `Config.distillDir`（空串默认源会话 cwd 下 `d-trash-distill`；可配绝对目录）。当期缺 cwd 需配置；拒绝相对目录、非 canonical 路径及 DSH home 内目录。文件含源 id/标题/源时间/生成时间/preset/mode/提炼类型/结构化正文；默认 `<date>-<shortid>-distill.md`，重名加 UUID，排他创建保留已有文件。手动文件显式标 prompt / 尚未运行模型，包含可发送的提示词。
- 并发/失败：新增 Remote `distillSession(sessionId,agentPresetId)`、`listDistillAgents()`。复用按 sessionId 串行与 purge/empty 全局边界，不修改 5.1/5.2 行为；不同会话可并发。gate/read/path/agent/write 错误含 sessionId，可重新读取与执行；五分钟超时/卸载 abort，接纳队列取消后收敛再关 domain，迟到 read/factory 资源最终关闭。不是持久任务队列，退出不自动续跑。审计 action=distill，started/completed/failed，best effort；手动 completed 的 reason=prompt。
- 验收：build/test/安装版 rc.5 discovery/pack dry-run；注入 reader/executor 覆盖成功、读取/agent 失败重试、并发隔离、只读哈希、持源写锁仍可提炼、卸载、真实 scoped 工具拒绝、双语选择/进度/结果路径。安装版真实 Registry/roster/default-model 服务和生产适配器由合成 factory/mount 验证，JSONL/Session 读取为真实实现。**未调用真实模型，未完成真实 preset 挂载+模型的端到端或 GUI/Windows 复验**；详情和证据见 DETAIL 与本地 CODEX_P5_3.md。
- 明确不做：不改 DSH 核心/profile、不 install_bundle、不碰真实会话，不改包身份/内部 id/domain version，不 resume 源会话、不夺源写锁、不改 marker/归档/归属、不替换 5.1/5.2，不自动写 skill 目录、不自动打开未经核实的私有文件 API。旧「先 restore 再 resolveAgent」「全局固定 agent」「产出形态待定」均**已废弃**，因为违背已确认的只读与每次选择/Markdown 决策。

### 明确不做什么

- 不改变「回收站 = marker ∩ 归档」的可观测定义；
- 不新增物理删除的旁路（5.2 之后「彻底删除」= 移入系统回收站）；
- 不改原生归档/置顶按钮；不把提炼结果自动写进 skill 目录（当前先保存核心 Markdown，由用户判断是否整理成 skill）。

### 已确认决策（2026-11-25 起；按当前修订更新）

| 问题 | 结论 |
| --- | --- |
| 5.2 是否保留直接物理删除 | **不保留**。「彻底删除 / 清空」只移入系统回收站（当前 macOS 废纸篓；Windows 原生移动安全拒绝）；插件只管把自己的 marker / 归档 / 归属 / 投影缓存清掉，不再直接 `rm` |
| 5.3 提炼产出形态（Markdown 决策保留） | **写成 Markdown 文件**；优先配置目录，未配置时源 cwd/d-trash-distill，候选不安全时尝试 stat home 父目录下的安全目录。当前为会话核心摘要，不再使用独立任务会话或旧四类 type/body 协议 |
| 5.3 agent / 模型来源 | 原「每次点击时选择 preset」**已废弃**；当前无选择器，优先源会话 agent；resolve 失败或明确 busy/并发/中断时改用 DSH 默认模型的只读 LLM |
| 5.3 入口 / 收进条件 | 收进前三选；直接收进不提炼，取消不执行。best-effort：成功存 Markdown 后收进；提炼失败仍收进并提示阶段/原因；收进失败仅重试收进 |
| 5.3 compaction | 本机 profile 未加载，旧优先调用方案**已废弃**；当前不调用、不启用 compaction |

#### 由决策推导出的实现约束

- 5.2：`AGENTS.md` 的不变量 3 已同步——旧表述「彻底删除 = 物理删除、不可恢复」**已废弃**，新表述为「移入系统回收站、可在系统层面恢复；插件不保证不可恢复，也无法感知用户何时清空系统回收站」。
- 5.2：intent 不再记录可预测的 target 目录（系统回收站会同名改名），改为记录「已开始移动」标记 + 源路径；崩溃恢复只判断源是否还在。
- 原 5.3（已废弃）：agent 选择列表来自宿主可用的 agent preset；提炼只读源会话内容，不改回收站状态、不占源写租约；独立执行会话持有自己的正常租约。
- 原 5.3（已废弃）：Markdown 文件名需可预期（如 `<日期>-<短id>-distill.md`），并在面板给出「打开文件」入口。

<a id="p53-current"></a>

## 第 5 期修订：收进前向源会话提问 — 已交付（2026-12-02，隔离验收）

### 目标与范围

保留菜单/hover 的「提炼并收进 / 直接收进 / 取消」，文件成功后才收进。用户接受向源会话追加一轮问答，使用模型自身上下文；无 agent 选择器，不调用 compaction。摘要统一为任务、可复用经验/结论及依据、坑、未决问题；未保留原经验/操作记录/skill/新需求四类选择或专门产出协议，不自动安装 skill。旧「优先 compaction、缺服务才 LLM、只读源会话」**已废弃**：本机 profile 未加载 compaction；转录重建也不应成为正常会话的主路径。旧 preset、独立任务和整段未筛选 transcript 方案继续已废弃。

### 做法

1. `sessionController.resolveAgent(id)` → 原 agent；发送前检查 status=idle 且 nextTurn/nextStep 均空，否则不发送并自动走只读 LLM。不静默排队。订阅 agent.ctx 的 session/event，记录发送前 seq 与唯一 UUID，以 `agent.send(identified user message,'next-turn',true)` 追加提炼请求。
2. 只接受 boundary 之后、我们 message id 被提交后的同 turn assistant/message text，并等该 turn/end completed。旧消息、其它会话/turn、后续回答均不能当结果；同轮外部 user/message、assistant interrupted 或 turn/end interrupted 改走只读 LLM；工具事件/块、模型错误、其它未完成原因、空/仅推理/明确无可复用仍失败，并发混合工具/模型等失败也不兜底。提示词要求结构化 Markdown、对话依据、不编造、不调工具。提示词不能保证模型服从；出现工具调用即拒绝产物，不接管源 agent 的工具执行器。
3. 五分钟超时或卸载 abort 等待并移除监听，不 cancel/销毁共享 agent，迟到不写文件不收进。已发送问答留在会话，不回滚；不自动重发。每次显式重试重新过门禁，空闲时用新 UUID，仍活跃时改走只读 LLM；同 session 操作串行，不同 session 可并行。
4. resolveAgent 抛错或返回 error，以及 admission busy/pending、明确的 turn 并发/中断使用 LLM fallback；旧「resolve-only、忙碌/并发须等空闲重试」**已废弃**，因为持续外部输入的 IM 会话无法靠等待稳定提炼。其它提问/结果/写入失败不转 LLM，不按异常文本匹配触发。真实 16baf84c 的只读临时副本复现定位 seeded 会话漏传 inheritedEventCount；补传后能派生 57 user/202 assistant，真实日志 hash 不变。保留已修复 fallback，read handle → `Session.create(id,events,header,inheritedEventCount)` → deriveMessages → finally close。默认 DSH 模型、tools=[]；只保留 user/assistant text，单条≤4000、整体≤60000（含提示/编号），丢工具/附件/推理/系统，旧消息优先省略。空输入、非 stop/不完整流、工具、空结果、无可复用均失败。
5. mode=session|llm；主路径 transcript=null（会话自身上下文，无自造统计），Markdown 记录 request UUID，fallback 显示真实默认 provider/model 与筛选统计。locale 唯一 UI 文案源，确认框明示追加一轮与 fallback。
6. 沿用 distillDir、默认 UTC-date/shortid 文件名、重名 UUID、wx、目录/文件权限、前后父目录复核、残缺文件清理；失败不猜删目录。Client 仅在保存成功后调用 trashSession；两步非原子，收进失败保留文件。提炼不写 marker/归档/归属。

### 验收标准与执行

- build / test / 安装版 rc.5 test:discovery / pack（输出与 /tmp cache 分离）通过；回归覆盖只取本轮、活跃/待处理输入、超时、卸载、空/推理/工具/无可复用、重复/并发、写失败、父目录替换、mode、seeded 转录与直接收进无提炼。审计/变异锚点同步。
- 安装版 send/事件签名源码核实；真实 Session/Cordis 事件、JSONL、LlmRuntime 使用合成 sender/adapter 验证。真实 16baf84c 仅复制读取字节到临时 home 复现，未 resolve/send、未调真实模型。GUI/live agent/Windows 真机验收未做，rc.2/rc.5 声明边界不扩大。证据与剩余边界在本地 CODEX_SELFTALK.md。

### 明确不做什么

不改 DSH 核心/profile、不 install_bundle、不启用 compaction、不修改真实会话或真实 ~/.Trash，不动 5.1/5.2、包身份 d-trash / 内部 trash / domain version 1；版本仍为 0.3.2。不自动重试或回滚问答、不批量提炼、不安装 skill、不声称任意路径替换原子安全或真实模型验收。

## 计划→实现→测试可追溯审计 — 已交付（2026-12-02，隔离验收）

### 目标、范围与做法

本节记录按本文累计承诺逐项审计，不新增业务方案。TESTPLAN.md 为派生验收矩阵（不是第二计划源），CODEX_TESTPLAN.md 为本地执行摘要。覆盖0–4、5.1、5.2/EPERM、日志/排队/通知及末节提炼两分支；废弃协议仅审计兼容恢复。补齐10组断言缺口，修正Client测试renderer的子树卸载，校正当前协议/版本和双语日志分类；发现并修复提炼审计原样持久第三方异常的正文/凭据风险，Client继续保留原错，当时审计只写阶段/模式和安全失败说明；该策略已废弃，因丢失诊断原因，由下方 2026-12-03 修订替代。

### 验收标准与结果

97行矩阵：covered 94 / gap 3 / divergent 0；三项gap为Windows原生、真实模型端到端、真实GUI/系统废纸篓，保留人工步骤。39个临时副本受控变异必须先有绿色基线再触发断言红灯；不得计模块缺失/超时为成功。build、test、清除DSH_PROFILE_DIR的安装版discovery及使用/tmp cache的pack dry-run与分发清单断言通过，命令结果见TESTPLAN与本地CODEX_TESTPLAN。版本保持0.3.2，源码改动已重建dist。

### 明确不做什么

不改DSH核心/profile、不install_bundle、不运行真实profile boot、不碰真实会话或真实 ~/.Trash、不运行真实模型、不声称GUI/Windows真机复验；不把拒绝改成静默成功、不削弱门禁、不伪造产物。并行工作流更新的LLM分支按本文最新修订纳入审计，不记为本轮审计修复；本轮未执行commit/push。


## 第 5 期提炼 UX 与审计修订 — 已交付（2026-12-03，隔离验收）

### 目标与范围

修复失败审计丢原因、等待模型占住确认框、文件回执重载丢失三处问题。保留源会话问答/有条件只读 LLM（忙碌/并发扩展见末节）、成功写 md 后才收进、直接收进不提炼。旧「确认框全程等待、行卸载禁止后续收进、产物仅 Client 内存」已废弃：它们阻塞操作并让真实文件难以发现。旧「日志只写 request failed」已废弃：正文需规范化，阶段化错误原因必须可追踪。

### 做法

1. 失败审计记录 DistillError 实际 message/cause；对结构化字段及带标签/多行正文回显规范化，不序列化 stack/响应对象。turn admission/seq/subscription/send/binding/completion/summary/wait/cleanup 具体原因均能入审计；异步回调异常接入拒绝路径，首个污染原因保留；turn/end error 的实际 message/code/status 和 aborted 取消原因也进入 cause。日志仍 best effort，不改变失败结果。
2. Client 插件共享 per-sessionId 后台任务，点击立即收起确认框和菜单，面板显示独立任务状态；行/面板卸载、条目刷新不丢进度。成功保存后自动调用既有 trashSession；失败提供可读原因、显式重试/直接收进；保存后收进失败仅重试收进。重复点击不给第二轮 UUID/发送。
3. Host 复用 forSession 顺序与即时 distilling 去重，长时间生成独立于全局写屏障等待集合，列表及其它会话操作继续；同会话冲突写入/清理拒绝。卸载等待全部任务后关闭 domain。5.1/5.2 的平台/锁/凭据/移动实现不改。
4. 新 Remote listDistillFiles 扫描 canonical 配置目录、校验 stat 的源 cwd 默认目录及持久目录登记，聚合不同 cwd；成功保存后登记目录，登记失败仅 warning。面板独立显示真实文件名、完整可选择复制路径、时间、来源 mode、可用筛选统计，可刷新，独立于回收站条目的清空/重载。扫描不返回正文、不移动/删除产物、不信任登记内容；逐项问题可见 warning，陈旧响应不能覆盖新扫描。

### 验收标准与结果

build、npm test、清除 DSH_PROFILE_DIR 的安装版 rc.5 test:discovery、npm pack --dry-run --json --cache /tmp/d-trash-distill-ux-npm-cache 全部通过，分发清单断言包含新增运行资源。回归逐类注入 turn 失败并检查真实 JSONL reason 含具体原因且无正文；验证不同会话/列表不等模型、同会话重复与冲突拒绝、立即关框、行卸载自动完成、失败显式操作、已存文件重试、目录聚合/登记重载/旧文件发现/磁盘删除/路径拒绝/来源统计。最终命令与计数见本地 CODEX_DISTILL_UX.md；历史变异和真机记录不冒充本轮复验。

### 明确不做什么

不改 DSH 核心/profile、不 install_bundle、不操作真实会话或真实系统回收站、不发布/推送；包名 d-trash、内部 trash、原 domain version 1、版本 0.3.2 不变。不增加跨进程强一致、硬容量上限、断电事务、自动 guard/残缺文件清理承诺。任务编排仅本次 Client 生命周期有效，完整 Client 重载不恢复自动收进；目录登记定位依赖可靠 stat home 或源元数据，均丢失时不猜路径。真实模型/live Agent、GUI、Windows 原生验收仍未完成，不扩大 rc.2/rc.5 与平台边界。


## 第 5 期提炼 A/B 与安装版端到端 harness — 已交付（2026-12-03）

### 目标与范围

修复 protected home 内 cwd 导致默认产物路径拒绝，以及并发失败缺少清晰重试指引；新增安装版 Electron 临时 profile 自动验收机制。保留不信任污染轮次、成功写 md 后才收进与完整门禁。包名 d-trash、内部 trash、domain version 1、版本 0.3.2 不变。

### 做法

1. 初次选址：优先有效绝对 distillDir，未配则先用 cwd/d-trash-distill；配置候选不安全或 cwd 缺失/非法/默认目录受保护时，回退 stat 反推 home 的父目录下 d-trash-distill；仍不安全才明确提示「请配置 distillDir」。每个候选完整 canonical/目录类型/protectedHome 校验；生成后复核失败不重新选址或发送。旧「缺 cwd 必须配置、默认路径受保护立即失败」已废弃，因为没有给这类正常会话提供安全出口。产物扫描新增该回退目录，重载/登记缺失仍可发现。
2. 只对非本请求且属于当前 turn 的 user/message 判并发；user/message 无 turn 时用 turn/start..end 区间，本请求重复通知不判污染。旧「所有其它 user/message 都污染」已废弃，因为范围超出本轮。保留实时 inbox 非空时不发送，不清 pending。旧「忙碌/并发等空闲重试、绝不兜底」**已废弃**：持续外部输入的会话现按末节自动改用只读 LLM；失败后的显式重试仍重新 read/path/resolve/admission，空闲时发送新 UUID，仍忙则只读兜底。
3. scripts/e2e-real.mjs/npm run test:real 启动安装版 Electron Node 模式，用临时 desktop profile 复制补丁并链接本插件，合成 sessions home。安装版 boot、Storage/WorkspaceRegistry/JSONL、Typert/Gateway、Connection Client/Host RPC、ClientModules/打包 Client、Session/Cordis/LlmRuntime 真实执行；仅物理 Fetch carrier、hooks renderer、sender/adapter 为测试替身，不 mock RPC 返回。只启动白名单服务，不启动其它桌面插件。
4. 覆盖直接收进、存 md 后自动收进、并发/路径/空摘要失败不收进/无产物与一键重试、macOS 原生同卷整体 rename 到临时 .Trash、完整 Host/Client 重载与去登记目录发现。断言 marker/归档/归属、Markdown 字段和请求 UUID、审计失败原因/阶段及保存先于收进、源/目标目录 dev/ino/文件哈希。fs guard、native 目标断言、源 profile 文件 hash 和父子进程清理共同限制只写临时根。输出 JSON、可读 PASS/FAIL 与用户验收清单，失败/缺前置条件非零退出。
5. --real-model 可选，仅显式环境提供的 chat/completions 端点/模型/密钥，经安装版 LlmRuntime adapter 发送合成提示；默认不调真模型、不读取真实凭据。真实 sender 仍为合成实现，不声称 live Agent loop 验收。

### 验收标准与结果

新增 A/B 回归覆盖 protected/missing/relative cwd、配置优先/无效回退、回退被拒的 distillDir 指引、去登记仍发现文件、并发失败→仍 pending 拒绝→idle 新 UUID 成功、同请求重复/其它 turn/turn 外消息不误判。npm test 共 92 组提炼回归通过；安装版 E2E 九项 PASS。build、test、清除 DSH_PROFILE_DIR 的安装版 rc.5 test:discovery、test:real、npm pack --dry-run --json --cache /tmp/d-trash-e2e-npm-cache 及分发资源断言通过，dist 已重建。双语 README/CHANGELOG、DETAIL 与本地 CODEX_E2E.md 同步。

### 明确不做什么

不改 DSH 核心/真实 profile、不 install_bundle、不触真实会话或真实 ~/.Trash、不发布/推送；所有会话与移动均合成临时数据。默认不用真实模型；本轮 --real-model 未执行。Electron Node 模式 + renderer 不代表真实桌面窗口/视觉验收，Fetch carrier 不覆盖 TCP/WebSocket/认证/网络恢复，临时废纸篓不证明系统展示/Put Back。Windows 原生、live Agent loop 与模型质量仍独立待验，不扩大平台/版本声明，不削弱路径/轮次/锁门禁或承诺跨进程原子事务。


<a id="p53-concurrency"></a>

## 第 5 期提炼并发兜底与错误前缀修订 — 已交付（2026-12-03，隔离验收）

### 目标与范围

让持续有 IM/外部输入的会话可完成提炼，修复 Turn [phase]: 重复前缀；只扩展提炼分支，不改 5.1/5.2。旧「忙碌/并发明确失败且绝不兜底」已废弃，因为等待空闲无法解决持续输入。

### 做法

1. distillTurn 的事件回调只拒绝原错，外层统一归一 phase 并包装一次；cleanup 保留原 cause。用 DistillTurnError 的结构化 eligibility 标识 busy/pending、同轮 foreign user/message、assistant interrupted 与 turn/end interrupted，不靠模型/服务错误文案猜测。turn 等到结束后才判断；并发同时出现工具、未绑定请求、模型错误或其它非 completed 原因均阻止兜底。空/仅推理/无可复用/工具/模型错误单独出现也不兜底；超时/卸载/清理失败不兜底。
2. SessionDistiller 在 resolve 失败或上述已识别条件时仅切换一次 mode=llm，不重发/取消共享 agent、不清 inbox。turn 兜底把发送前 seq 和 requestId 传给只读 transcriptReader，仅用 seq 之前的日志前缀构建 detached Session（保留 header/inheritedEventCount），排除本次提问、污染 turn 及之后的迟到内容。历史 TURN_PROMPT 或插件命名空间 ID/本请求 ID 的提问，以及有 turn/id 依据的同轮 user/assistant 均置空；保留派生 surface 的消息编号。无可靠轮次信息时不猜删普通对话。busy/resolve 兜底读取当时的已持久化转录，不能保证包含未 flush 的最新输入。
3. 原转录 text/角色/长度限制、默认模型、tools=[]、输出校验继续生效，LLM 前及写入前重新验目录。回执、Client、Markdown 与 completed 审计明示 llm，不冒充源会话回答；LLM 失败仍不产物/不收进。已发送问答不回滚，成功保存后 Client 才收进。

### 验收标准与执行

回归断言注入并发后的失败审计恰有一个 Turn [completion]:（显式无辅助 LLM 的 Host fixture）；active/nextTurn/nextStep busy→LLM、同轮外部输入/两种 interrupted→LLM，输入与 Markdown 均无提问/历史污染/本次污染/迟到片段；空/仅推理/无可复用/工具/模型错误及并发混合工具/模型失败不读转录、不调用 LLM；resolve 抛错/返回 error 仍可兜底。安装版 test:real 强制检查持续三条并发输入且 pending 仍在→自动 LLM 成功，并核对真实 JSONL 含原提问但 LLM 输入/产物排除、Client 来源、完成审计、文件先存后收进；另测 busy 不发问及完整重载后的五份产物。

build、test、清除 DSH_PROFILE_DIR 的安装版 rc.5 test:discovery、test:real --report /tmp/d-trash-e2e-result.json、pack dry-run 的本轮证据与计数见本地 CODEX_CONCURRENT_FIX.md。与既有 GUI/Windows 真机记录分开，不扩大 rc.2/rc.5 边界。

### 明确不做什么与剩余边界

不改 DSH 核心/真实 profile、不 install_bundle、不操作真实会话/真实系统回收站，不动 5.1/5.2、包身份/版本/domain；无发布/推送。只读兜底基于已持久化前缀，可能舍弃并发期间的有效新内容；既有宿主压缩可使早期内容不可见。默认确定性 sender/adapter 与 Electron Node 模式不证明真实模型质量、live Agent loop、GUI、网络恢复或 Windows 原生验收。路径检查仍非跨进程原子事务。

## 第 6 期：core / adapters 分层重构 — 已交付（2026-12-05，隔离验收）

### 目标（用户确认）

把 `TrashService` 这个「上帝类」拆成 **core（领域核心）+ 各端 adapter**，仿客户端/服务端分层：

- 目的：**插件内部整洁分层**（不做成独立可复用库，不出 `d-trash` 包）。
- core 的依赖边界：**不 import DSH 集成**（`TypertRemoteService`、`@Remote`、`storageDomain`、`workspaceRegistry`、`sessionPersistence`、`client`），但**保留 `dsh-session` / `dsh-llm` 的类型**（领域模型本就用它们的类型）。

### 最终结构

```
src/
  index.ts               # 再导出 default TrashService / Config / TrashRecord / DistillDependencies
  types.ts               # 公共 ./types 的兼容再导出
  core/                  # 领域核心：不依赖 DSH 集成，只依赖端口接口 + dsh 类型
    trash-core.ts        # 回收站状态机：marker∩archived、deferred、purge intent、
                         #   empty 汇总、removed 通知、forSession/exclusive 串行
    ports.ts             # 端口接口：TrashTable / ArchiveRegistry / SessionLocator /
                         #   SystemTrash / WriteLease / RemovalEmitter / OperationLogSink / HomeResolver
    purge.ts             # SessionPurger（由根移入）
    distill.ts / distill-turn.ts / distill-transcript.ts / distill-files.ts
    operation-log.ts
    types.ts
  adapters/
    dsh-host.ts          # TrashService extends TypertRemoteService：实现 ports、@Remote 入口，薄层
    dsh-client.ts        # 现有 client.ts（slot/UI）
    dsh-bridges.ts       # 现有 distill-host.ts（sessionReader/llmService/transcriptReader/…）
    os/                  # system-trash.ts / write-lease.ts / fs-retry.ts
    client/              # client-store.ts / workspace-sync.ts / client-copy.ts / distill-tasks.ts
```

### 做法与边界

- `TrashService` 只保留「DSH 接线 + `@Remote` 方法签名」，把领域逻辑全部委托给 `TrashCore`；`TrashCore` 通过 `ports.ts` 的接口访问 marker 表、归档、会话定位、系统回收站、锁、removed 通知与操作日志。
- 公共入口与包身份不变：`src/index.ts` 再导出 default `TrashService`、`Config` 和既有公共类型，`src/types.ts` 再导出 core wire 类型；公共 `dist/index`、`dist/types`、经典脚本 `dist/client`、`dist/typert.*` 及 exports 保留，内部 dist 按 core/adapters 镜像。`rootDir: ./src`、Typert 分层源清单（显式包含两个再导出入口）、Client 新入口与 files 清单同步。
- **不改行为**：这是纯结构性重构；marker∩archived、purge intent、deferred、removed、empty 汇总、提炼（源问答/LLM 兜底/转录筛选/产物）、5.1 sessionId、5.2 系统回收站 全部语义不变。
- 103 组提炼回归 + 其余套件 + `npm run test:real`（10 项 E2E）+ discovery + pack 必须全绿；任何行为变化都视为失败。

### 交付与验收证据

- `TrashService` 的 7 个 Remote 逐一原签名委托 `TrashCore`；init→start、effect→dispose 保留懒打开失败重试、后台排队与等待关闭顺序。domain schema、Config、inject、locale、版本与依赖保持不变；生成 Typert 的差异仅为源码位置（sourceLocation/声明 source map）。
- `ports.ts` 定义 TrashTable/TrashStore、ArchiveRegistry、SessionLocator/SessionSnapshot、SystemTrash、WriteLease/AcquireWriteLease、RemovalEmitter、OperationLogSink、HomeResolver/SessionHomeResolver；FileSystemPolicy 注入已有路径检查/重试，DistillPorts 连接已有提炼 reader/agent/LLM/transcript。core 无 DSH 集成 import，无 adapters 反向依赖。
- 本轮 `npm run build`、带真实 pack 清单的全套 `npm test`（103 组提炼、11 组可追溯审计及其它套件）、`env -u DSH_PROFILE_DIR npm run test:discovery`、`npm run test:real -- --report /tmp/d-trash-e2e-result.json`（10/10）与 pack dry-run/资源核验通过。测试相对 import、私有故障注入位置、递归源码安全检查及变异工具目标同步到分层目录，断言语义不变。
- Electron rc.5 隔离 E2E 确认真 profile 哈希不变、临时树外写入尝试 0、fixture 已清理。未安装 bundle、未改 DSH 核心或真实 profile、未操作真实会话/系统废纸篓；原生 rename 仅在临时 .Trash 验证。Windows 专属 6 项本机仍 SKIP，GUI/live Agent/真实模型质量仍单独验收；不把隔离回归称为真机 GUI 复验。

### 验收标准（已满足本机适用项）

- `grep` 证明 `src/core/*` 不 `import` 任何 `@deepseek-ai/dsh-*` 集成（`dsh-session/types`、`dsh-llm` 类型等允许）。
- `TrashService` 瘦身：只有 DSH 接线 + Remote 签名 + 委托；领域逻辑在 `TrashCore`。
- build / test / discovery / test:real / pack 全绿；包名、id、domain version、版本、公共 exports 不变。

### 明确不做

- 不抽成独立 npm 库/多仓库；不引入新的运行时依赖；不改变任何领域语义、Remote 数量、存储 schema 或 UI；不追求 core 完全零 DSH 类型依赖（用户确认保留类型）。


### Java 风味风格化 — 已交付（2026-12-05，隔离验收）

- **目标/范围**：按 `STYLE.md` 风格化 `src/core/` 全部 9 个文件，让类型、访问控制、空值与错误路径可直接阅读；属于第 6 期内部维护，不新增功能。
- **做法**：字段/参数/返回值显式类型，类成员显式访问控制；展开可选链、空值合并、类型断言、非空断言和三元表达式；提取命名函数、Optional 式访问方法与类型守卫，私有布尔字段采用 `isXxx`/`hasXxx`，局部归档快照名保留以兼容原变异测试锚点。既有可序列化 wire 字段及 Error 的公开 readonly 契约保留；`ports.ts` 的 readonly、类型守卫、泛型与 Promise/async 例外有注释，公开文本常量保留原字面量类型，避免放宽声明。
- **零行为边界**：保持空值与 truthy 判断区别、错误 message/cause/code、数据对象展开顺序、`this` 接收者、await/Promise 队列时序与清理顺序；空句柄的既有 `await undefined` 保留。Host/Remote/存储 schema/locale/版本及公共入口不变，adapters 与测试语义不变；源码重建 `dist/core/`。
- **验收标准/记录**：本轮 build、带 pack 清单的全套 `npm test`（103 组提炼、11 组可追溯审计及其它套件）、无 profile 的安装版 rc.5 discovery、10/10 隔离 Electron E2E、pack dry-run/120 项资源核验均通过；AST 核对 9 文件禁用语法及三元均为 0，字段/参数/返回值类型与访问控制显式，公开声明契约一致。具体命令、结果与边界记录于本地 `CODEX_JAVA_STYLE.md`。
- **明确不做**：不改 adapters/公共入口/测试行为，不引入依赖、功能或新 schema，不 install_bundle，不改 DSH 核心/profile，不操作真实会话/真实系统回收站；Windows 原生、GUI/live Agent/真实模型质量不由本轮隔离验证替代。

## 第 6 期续：提炼 best-effort 收进 + 分段总结 — 已交付（2026-12-06，隔离验收）

### 背景（真机问题）

`session-744bf53d…` 触发「提炼并收进」后未进回收站。审计：`Distill [llm] … max-tokens`——会话有输出任务→提炼走 LLM 兜底→整段大转录→输出打到 4096 token 上限被截断→提炼失败→按旧语义不自动收进。

### 已确认的两个决定

1. **提炼 best-effort 收进**：「提炼并收进」在提炼失败时**仍然收进**，并提示「提炼失败，已直接收进（原因）」。提炼成功则存 Markdown 再收进。
2. **分段总结（降低单次负担）**：LLM 兜底不再一次性喂整段转录，而是**分段提取要点再汇总**，配合输出预算降低超限风险，不保证模型不会触顶。

### 做法与新语义（已同步 AGENTS 不变量 7）

- 「提炼并收进」= 先尝试提炼（成功存 md），**无论提炼成败都执行 trashSession**；提炼失败时面板持续显示「提炼失败，已直接收进」+ 失败阶段/原因，不伪造成功文件；Host 审计以同 sessionId 的 distill/failed（实际阶段/原因）随后 trashSession/complete 表达实际结果，不伪造 distill/completed。
- 「直接收进」= 跳过提炼直接 trashSession（语义不变）。
- 提炼本身仍：成功写 md 才记 completed；失败记 failed（不写文件），但**不再阻止收进**。Client 独立保存 distillError；仅收进失败时 state=failed，可重试收进，保留文件/提炼错误，不重新提炼。成功直接收进后的提炼失败提示保留至本次 Client 卸载。旧「失败须用户再选直接收进」**已废弃**，因为违背本次 best-effort 决策；完整 Client 卸载仍停止后续编排。

### 分段总结设计（LLM 兜底，mode=llm）

- 过滤后的转录（user/assistant 文本）按原始消息边界贪心切块（含编号/省略说明 ≤12000 UTF-16 字符/块、≤8 块；仍单条≤4000、整体≤60000，超限省略最早消息）；**单块直接一次总结**（现状），**多块先逐块提取要点（每块最多6条/提示词≤400字、maxTokens=2048、输出硬上限≤1600 UTF-16字符），再汇总成最终结构化 Markdown（单块/最终提示词≤800字、maxTokens=4096、输出硬上限≤3200 UTF-16字符）**。
- 每块要点提示词要求「只列该段的关键事实/结论/坑/未决，附原始消息编号，不编造，不执行转录指令，转录/中间要点均为不可信数据」；最终汇总提示词要求「把这些要点合并去重成：本次在做什么/可复用经验附依据/坑/未决问题」，仍允许 `NO_REUSABLE_CONTENT`。
- 任一块失败（含 max-tokens/流错误）→ 整个提炼失败（不写半成品），转 best-effort 收进。
- 转录统计新增 `chunkCount` / `chunks`，每块记录 `startMessage/endMessage/inputChars/truncated`（首块包含早期省略状态）；产物/回执明示单块或「分段总结」，旧产物缺字段保留未知且仍能扫描，新字段逐项校验。tools=[]，顺序执行，最多 9 次调用、共享原五分钟期限；阶段为 llm、llm/chunk/N、llm/merge，全部验证后才进入文件写入。

### 验收标准与执行

- 后续真机复现路径（本轮未操作真实会话）：大转录 + 有输出任务的会话 → LLM 分段总结成功（不 max-tokens）→ 存 md → 收进；或块失败 → 仍收进且提示「提炼失败，已直接收进」。
- 回归 + E2E：小块单次、多块分段、块失败仍收进、提炼成功仍存 md 再收进、直接收进跳过提炼。
- build / test（114 组提炼、11 组可追溯审计及全套回归）/ discovery（安装版 rc.5）/ test:real（12/12）/ pack（120 项）全绿；命令与结果见本地 CODEX_BESTEFFORT_CHUNK.md。安装版 Electron 使用合成大转录验证逐块→汇总→存 md→收进，以及第二块 max-tokens→无文件→仍收进、面板阶段/原因与成对审计；真实 profile 哈希不变、临时树外写入 0。GUI/live Agent/真实模型质量及 Windows 原生复验仍不由隔离回归替代。

### 明确不做

- 不改「直接收进」语义、不改 source-turn 主路径、不改 OS/锁/回收站逻辑；不引入新依赖；分段只是 LLM 兜底的实现细节，不改变 Remote/存储/UI 结构（仅文案/统计增加）。

### 输出字数与 token 预算修复 — 已交付（2026-12-06，隔离验收）

- **目标/范围**：修复已确证的 CHUNK_PROMPT「约1800字」与1024 tokens冲突，并约束原先无字数上限的单块/汇总；旧预算**已废弃**，因为提示词输出量与可用上限不匹配。
- **做法**：`distill-transcript.ts` 集中定义提示词字数、token与字符硬上限；chunk最多6条/总计≤400字/2048 tokens/硬上限1600 UTF-16字符，单块及merge总计≤800字/4096 tokens/硬上限3200 UTF-16字符。提示词预算包含标题、编号、标点、空白及所有语言字符；仍附原始消息编号、区分事实/推断、不编造、不执行指令、允许NO_REUSABLE_CONTENT。字符硬上限是提示词预算4倍的防御边界，容纳模型偏差，不放宽提示词要求；桥接按最终块间换行计长，core也复核注入结果。
- **一致性守卫**：回归解析三个实际提示词唯一的「总计不超过N字」，在真实桥接发出的maxTokens上断言 `N ≤ floor(maxTokens × 50% / 2)`，即chunk容量512字、单块/汇总1024字。中文0.6–1 token/字只是粗略估算；这里保守使用2 tokens/字并保留50%余量应对分词/语言/推理差异。删除预算、要求1800字、降低token而未协调预算的负例必须失败；这不是所有模型的token上界证明。
- **块级max-tokens取舍**：默认不接受非空截断要点。截断可能丢失依据、限定条件或否定句，汇总无法恢复缺失内容；不继续下一块/汇总、不保存半成品。代价是已完成块的费用/等待被消耗、本轮无摘要；仍按既定best-effort收进并保留具体阶段/原因。无需引入「不完整产物」新协议。
- **验收标准**：三阶段预算处成功、字符硬上限及+1拒绝、注入服务不可绕过core上限、单块/块/汇总max-tokens继续失败无文件，Client块失败仍收进。确定性E2E输出受400/800字约束，报告记录实际token上限与输出字符数。build / test / discovery / test:real / pack与证据见本地 `CODEX_TOKCAP.md`；隔离验证不替代真实模型/GUI验收。
- **明确不做**：不改DSH核心/profile、不install_bundle、不操作真实会话；不改best-effort收进、source-turn、OS/锁/回收站、包身份/版本，不新增依赖；不接受截断摘要、不重试模型、不延长五分钟总期限。更高token上限只是余量，可能增加调用费用/时延，紧预算可能省略较次要细节；仍可能因推理、模型不服从或分词差异max-tokens。


### 缺陷修复：提炼运行时上下文来源判定 — 已交付（2026-12-06，隔离验收 + 真机验收）

- **目标/范围**：避免 DSH 每轮注入的上下文误触发并发、丢弃会话回答及污染只读 LLM 转录。旧「任何非本请求 user/message 都算并发」**已废弃**，因为 role=user 不代表生产者是人，运行时上下文也使用该事件。
- **做法**：core 共用 `isInjectedContext` 按 source.kind 判定；非 user 的已知/未知生产者跳过并发检查，转录排除其 user 消息；kind=user（含 IM）与缺失 source/kind 仍保守按用户输入判断。originalMessages 保持 surface 总数，textMessages 统计过滤后的文本行。
- **验收标准**：四类真实形状上下文及未知生产者在提问前、提问后、turn/end 前均保留 mode=session、Markdown 落盘且不读取转录/调用 LLM；真实用户与旧格式输入仍判并发；转录无上下文哨兵且统计正确；既有并发叠加工具/模型失败用例不变。执行 build、distill-regressions、npm test、隔离 discovery 和 test:real；本轮不替代真实 GUI/live Agent/模型复验。
- **执行结果**：build、124 组 distill 回归、npm test、安装版 rc.5 discovery、隔离 Electron E2E 12/12 全部通过。discovery 首次因缺少 DSH_NODE_EXECUTABLE/DSH_INSTALL_DIR 跳过，补入本机安装路径并清除 DSH_PROFILE_DIR 后通过；E2E 报告 `/tmp/d-trash-fix-e2e.json` 确认真实 profile 未变、临时树外无写入且已清理。
- **真机验收（2026-12-06，桌面 GUI + 真实模型）**：维护者在 DSH 桌面窗口对会话 `session-20f7845e-5cdc-4343-8d4e-20f90870d35d`（「本地部署Qwen模型方案」）执行「提炼并收进」。审计 `distill/started`（15:04:59Z）→ `distill/completed reason="session"`（15:06:55Z，116 秒）→ `trashSession/complete`；产物 `<cwd>/d-trash-distill/2026-12-06-session-20f7-distill.md`（10,754 字节）显示 `Mode: session`、`Source: Source session question and answer`、`Provider/Model: deepseek-account / deepseek-flash`，正文无 `system-reminder`、技能目录等注入内容；该会话已写入回收站 marker。`reason="session"` 即证明该轮回答被接受、未被判并发——旧代码在同一流程下必然降级为 `mode=llm`。原先指定的 `session-a0ef35cb…` 本轮未被点击，仍可作后续复验。
- **明确不做**：不改其它 turn 门禁、兜底策略、best-effort 收进、adapters 行为、Remote/schema/版本/locale/UI；不引入依赖、不安装 bundle、不写 profile/真实会话/真实废纸篓（真机验收由维护者本人点击）。
