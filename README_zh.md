# d-trash

[English](./README.md) · [技术细节](./docs/DETAIL.md) · [变更记录](./CHANGELOG_zh.md) · [版本发布](https://github.com/HLhhh/d-trash/releases)

GitHub 主仓 · [Gitee 镜像](https://gitee.com/huang-lin-java/d-trash)

为 DeepSeek Harness（DSH）提供独立的会话回收站，支持恢复与将本地会话日志移入系统回收站。

Windows 可普通收进、恢复与提炼；原生「移入系统回收站 / 清空」当前安全拒绝。见 [平台细节](./docs/DETAIL.md#p52-manual-acceptance)。

## 解决什么问题

历史会话越来越多，侧栏难以整理。原生归档可以隐藏会话，但没有独立的回收站。`d-trash` 提供集中查看、恢复或将本地日志移入系统回收站的入口。

## 功能

- **收进回收站**：从会话右键菜单或悬停按钮收进，保留日志和工作区成员位置。
- **恢复**：取消归档，保留当前工作区位置。
- **移入系统回收站**：确认后将整个本地会话日志目录移入 macOS 废纸篓，再清理必要记录；Windows 原生移动当前安全拒绝，保留源与可重试凭据。
- **占用时排队**：重启 DSH 后自动重试移入系统回收站；恢复可取消排队。
- **清空回收站**：跨工作区逐条移入系统回收站，汇总区分已移入、已排队与失败数。
- **收进前提炼**：三选弹窗提供 **提炼并收进 / 直接收进 / 取消**。优先源会话内问答；agent 解析失败或明确忙碌/并发/中断时，自动改用 DSH 默认模型对已筛选转录做只读 LLM 摘要。提炼成功先保存 Markdown 再收进，提炼失败也直接收进并显示阶段/原因；无 agent 选择器。
- **审计日志**：以本地 JSONL 记录操作、阶段和失败原因。

全局面板按收进时间倒序显示标题与当前所属工作区，界面支持中英文。每行显示缩略 sessionId，悬停可看全文，复制按钮复制完整 ID；剪贴板失败时提供已选中的只读输入框供手动复制。

## 安装

支持 DSH **0.2.2-rc.2 与 rc.5**、Node **`^22.19.0 || >=24.0.0`**。仓库包含已构建的 `dist/`。

使用本地 checkout：

```sh
git clone https://github.com/HLhhh/d-trash.git
cd d-trash
npm install
```

可直接使用随仓库提交的 `dist/`。修改源码或需要重新生成产物时，安装前执行一次 `npm install && npm run build`。

打开 DSH **Plugins → Add plugin**，填写 checkout 的绝对目录路径（在 checkout 中运行 `pwd` 获取）。GitHub 仓库公开后，也可填写 git 规格 **`github:HLhhh/d-trash`**。

Agent 可使用 **`plugin_manager` → `install_bundle`**，将 `target` 设为同一绝对目录或 git 规格。选择目标 profile，并按管理器返回的结果启用或重启。安装会影响该 profile 的所有会话。

这些说明不假定已发布 npm 包；确认本项目拥有 npm 裸名并完成发布前，请勿直接从 registry 安装 `d-trash`。

## 使用

| 入口 | 操作 |
| --- | --- |
| 会话右键菜单 → 收进回收站 | 选择「提炼并收进 / 直接收进 / 取消」 |
| 会话行悬停 → 垃圾桶按钮 | 收进前弹出相同三选确认 |
| 左侧栏 → 回收站 | 打开全局回收站面板 |
| 面板每行 → 复制 ID | 复制完整 sessionId；剪贴板不可用时手动复制 |
| 面板 → 恢复 | 返回普通会话列表 |
| 面板 → 移入系统回收站 | 确认后将该会话的本地日志移入系统回收站 |
| 面板 → 清空回收站 | 确认后将全部回收站会话移入系统回收站 |
| 收进前 → 提炼并收进 | 源会话问答或只读 LLM 兜底生成 Markdown，保存到已校验目录（见下方配置）后归档并写 marker |
| 面板 → 刷新 | 重读列表和工作区投影 |
| 面板 → 刷新产物 | 独立扫描保存的 Markdown |

删除使用内联确认，可按取消或 Escape 退出。排队条目显示「待移入系统回收站（重启 DSH 后自动重试）」；点恢复只取消排队，仍保留在回收站，日志、归档和工作区归属不变，再次恢复则按普通流程取消归档。已开始移入系统回收站、带 purge 凭据的条目禁用恢复；macOS 可重试移动完成清理。Windows 原生移动仍禁用，源与凭据保留，重试不能绕过拒绝。

## 提炼

从会话菜单或悬停按钮点「收进回收站」，选择 **提炼并收进 / 直接收进 / 取消**。确认框说明提炼**可能向源会话追加一轮问答**；agent 不可用、忙碌或混入并发输入时自动改用已筛选转录的只读 LLM 摘要。执行前 Escape 或点外部取消；直接收进仅执行既有归档/marker 操作，不提炼。点提炼后确认框立即关闭；进度与失败显示在回收站面板，独立于会话列表，其它会话和操作仍可使用。同一会话重复点击提示已在提炼中。面板提供收进失败后的重试，不提供新建提炼任务的按钮或 agent 选择器。

插件解析源会话 agent，利用它自己的会话上下文发送结构化提炼请求。当前不调用 DSH compaction，也不新建独立 preset 任务。产出为会话核心 Markdown（任务、附依据的可复用结论、坑与未决问题），未提供操作记录、skill 草案或新需求的专门产出协议，不自动安装 skill。发送前记录唯一消息 ID 和事件位置，等该轮结束，只保存该轮 assistant 文本。会话活跃或有待处理输入时不发送提问，自动改用只读 LLM 路径；提炼轮次混入外部输入或响应中断也自动兜底，因此持续有外部输入的会话仍可提炼。空/仅推理/工具调用/模型错误/明确无可复用内容均提炼失败，不切换提炼模式。「提炼并收进」始终尝试收进：成功保存本轮 Markdown 再收进；提炼失败仍直接收进并持续显示「提炼失败，已直接收进」及阶段/原因，不伪造文件。

**agent 解析失败、admission 忙碌或已识别的轮次并发/中断时**使用 **mode=llm**：只读已筛选的 user/assistant 转录，经默认 DSH 模型总结，禁用工具；单条最多4000字符，总量最多60000字符，从最早消息省略并提示。seeded/fork 会话保留继承事件计数。排除本插件的提炼提问及有轮次依据的历史提炼轮次；turn 并发后只重建发送前的日志前缀，排除本次提问、污染输入/回答及迟到消息。并发同时伴随工具/模型失败仍不兜底，其它失败不换模式。主路径为 **mode=session**，不伪造转录统计。文件与回执均显示实际来源；LLM 回执附筛选与分块统计。过滤后按原始消息边界切块，每块含编号/说明≤12000字符、最多8块；单块直接结构化总结，多块先提取各段关键事实/结论/坑/未决及原始编号，再汇总成结构化 Markdown。转录和中间要点均视为不可信数据，禁工具、不执行其中指令。任一块或最终汇总失败都整次失败，不保存中间要点；仍尝试收进。文件/回执明示分段总结及各块原始消息范围、字符数和截断/省略状态；旧产物不虚构块数。

LLM 输出预算现已明确：块提取最多6条、总计≤400字，maxTokens=2048；单块/汇总总计≤800字，maxTokens=4096。字数包含标题、依据编号、标点和空白，任何语言字符均计入。输出防御硬上限分别为1600/3200 UTF-16字符，容纳模型偏差，但不放宽提示词要求。回归按2 tokens/字并保留50%余量，核对实际提示词和实际请求上限；这是估算，不保证所有模型都不会触顶。

块级 `max-tokens` 即使已有非空输出仍拒绝：依据或限定条件可能缺失，继续汇总可能误导。丢弃已完成要点、不保存半成品；仍收进并显示失败阶段/原因。代价是已消耗时间/tokens却无摘要；提高token上限可能增加费用/时延，较短摘要也可能省略次要细节。真实模型质量/成本仍需单独验收。

默认位置为 **`<源会话 cwd>/d-trash-distill/<date>-<shortid>-distill.md`**（UTC 日期），重复提炼使用不同文件名和请求 ID。Markdown 含源元数据、mode、provider/model、请求 ID 或转录统计及回答。面板的 **提炼产物** 区块扫描真实文件，显示文件名、可选择复制的完整路径、生成时间、来源模式与可用筛选统计；点 **刷新产物** 重新扫描，与回收站条目的刷新/清空独立。聚合配置目录、已校验源 cwd 目录和持久目录登记，重载后也能发现不同 cwd 的产物。保存后的收进若失败，保留文件；任务重试复用文件，仅重试收进。生成失败也尝试直接收进并保留失败提示。收进本身失败明确报收进失败；**重试** 仅重做收进，保留已存文件与提炼错误。

| Host 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `distillDir` | `""` | 优先采用有效的绝对配置目录；未配置时先用 `<cwd>/d-trash-distill`。该选择不安全或 cwd 缺失/非法时，回退 `<stat 反推 home 的父目录>/d-trash-distill`。各候选均须 canonical 且在持久化 home 外；都不可用才提示「请配置 distillDir」。产物列表重载后也能发现回退目录。 |

生成前、创建目录前及创建后复核父目录/最终目录，排他创建保护已有文件，失败尽力清理本次残缺文件；不猜删目录。这不是防任意并发路径改名的原子事务。五分钟超时或 Host 卸载停止等待、丢弃迟到结果；不取消或销毁共享 agent。**已发送的提炼问答在失败后仍可能保留或继续。** 收进失败重试不重复生成或发送问答；新的提炼请求重新校验全部门禁，空闲时新请求 ID，仍忙碌时走只读 LLM。任务进度在本次 Client 生命周期中跨行/面板卸载保留；完整 Client 重载不恢复任务编排，文件仍可发现，但被中断的 Client 不会稍后自动收进。目录登记 best effort；Host 重启后若无可靠 stat 反推 home，目录登记/配置目录发现会提示警告，不猜测 home。清空回收站不删除提炼产物。失败审计记录具体阶段与 message/cause，规范化带标签或结构化字段夹带的正文，不序列化任意响应字段或堆栈。生成内容需人工检查再复用。token 消耗与内容质量是否改善，尚无真实模型验收结论。

安装版 rc.5 discovery 核实公开 send 契约，使用真实 Session/Cordis 事件与 JSONL/LLM 协议、合成 sender/adapter；隔离回归覆盖轮次归属、取消、失败、mode、seeded 转录及直接收进。真实 16baf84c 日志仅复制读取到临时 home 定位继承计数故障，源哈希未变。真实模型质量、live agent 端到端、完整 GUI 和 Windows 真机验收尚未执行，rc.2/rc.5 兼容边界不扩大。见 [技术细节与真机步骤](./docs/DETAIL.md#p53-manual-acceptance)。

## 工作原理

回收站状态只由 Host 服务写入。普通可观测回收站为 **`marker ∩ archived`**：原生归档不会创建 marker；原生取消归档后会话立即退出交集，Host 下次读取时清理滞留 marker。原生归档、置顶行为不变。

移入系统回收站先校验 JSONL 路径和文件系统身份。Host 使用与 backend 兼容的写租约：POSIX 对既有 `session.lock` 使用官方 `flock`，Windows 经 Koffi 获取同名内核信号量；持久化只含源路径的移动 intent，复核身份与归档+marker 门禁，将整个目录移入同卷系统回收站，确认源不在后释放租约。之后清理工作区成员、归档和 marker，并尝试清理投影缓存。macOS 优先以 `O_DIRECTORY|O_NOFOLLOW` 打开并校验 `.Trash`，再相对于目录句柄调用排他 `renameatx_np`；此分支父路径替换不能重定向目标，原目录被并发改名时可能不在系统当前废纸篓 UI 内。可写不可读废纸篓的 open 被拒或不受支持时，先完成源 recheck，再同步复核 canonical、目录类型、dev/ino 与同设备，校验到排他 `renamex_np` 之间无 await。此回退提供「同步校验 + 原子 rename」，无法固定父目录来防止其它进程替换它。两级都不用 Finder/osascript 或权限申请接口。Windows 原生移动已禁用：官方 `FOFX_RECYCLEONDELETE` 文档不足以证明不可回收时保留源。只读路径/卷/bin 门禁仍在，但即使预检通过也拒绝；不创建或执行 COM 删除任务。其它平台、跨卷、系统回收站不可用时明确拒绝，不 copy、不物理删除兜底。

失败保留持久凭据。恢复检查源：仍在且身份匹配则撤销未迁移 intent，重新走完整门禁；源不在则继续清记录，不猜系统目标路径。旧 staging 凭据仍可恢复，macOS 校验后将剩余目录移入系统回收站；Windows 拒绝并保留内容与凭据，不递归删除。待清理诊断独立于普通回收站交集展示。

客户端陈旧列表可能把已删除的会话再次收进回收站。首次 `stat` 明确返回 `undefined` 时，只有 marker 存在且仍归档才允许清理幽灵记录：跳过日志删除，依次 detach 当前所属工作区、取消归档、删 marker、尝试清投影；删除成功返回 `true`，清空计为成功，并记录 `logs-absent` 阶段及原因。`stat` 抛错（含 I/O 故障）、header.id 不符、非 JSONL、相对路径或缺失 location 仍拒绝清理。已有 purge 凭据始终按原协议校验、恢复。投影清理复用已校验的 stat/source home 或其它可靠会话的 home；无可靠 home 时只记 warning，审计日志降级 Host logger，不猜路径。

移入系统回收站或幽灵清理成功、删 marker 后，Host 会 best-effort 发送公开 `api-session/removed(sessionId)`。已实证安装版 rc.5 的 Host transport 会下发到真实 Client catalog，移除否则会在「未分组」重新显示的陈旧行。失败/排队不发通知；通知异常仅记 `removed/warning`，不改变删除成功结果。

完整协议和恢复边界见 [DETAIL.md](./docs/DETAIL.md) 与 [PLAN.md](./PLAN.md)。

## 兼容性

| 组件 | 要求 / 已验证边界 |
| --- | --- |
| DSH | 已完成 **0.2.2-rc.2 / rc.5** 隔离 API、构建、回归矩阵；peer `^0.2.2-rc.2`；安装版 discovery 为 rc.5 |
| Cordis | peer `^4.1.0` |
| 原生文件系统支持 | POSIX：`@deepseek-ai/node-addon-system` peer `^0.1.2`；Windows：运行依赖 `koffi` 3.1.1 |
| Node.js | `^22.19.0 || >=24.0.0` |
| Host 平台 | 5.2 评审修复：macOS 临时用户目录的真实 dirfd/路径回退移动、注入 open 拒绝及父目录替换回归；Windows 原生移动安全拒绝（无 COM 删除）。macOS 真实废纸篓 GUI 与 Windows 原生拒绝验收待进行。历史第 4 期 Windows 流程：维护者已于 2026-11-25 在 DSH 桌面 GUI 真机验证（安装、侧栏入口、收进回收站、恢复、彻底删除、清空）。Windows 专属的原生回归用例尚未运行。 |
| 会话 backend | 移入系统回收站仅支持 JSONL；POSIX 要求既有锁文件，Windows 无锁文件要求；路径、身份不可靠或原生互斥不可用时明确拒绝 |

历史第 4 期 Windows GUI 删除流程已由维护者于 2026-11-25 真机验证，不代表 5.2 系统回收站已验收；Windows 专属的原生回归用例与 rc.2 桌面 GUI 未运行。[Windows 自检命令](./docs/DETAIL.md#windows-self-check) 与 [5.2 真机步骤](./docs/DETAIL.md#p52-manual-acceptance) 只使用合成临时 home。

peer 区间允许兼容更新，不代表后续 DSH 版本已验收。升级后应复核 Client 工作区投影和原生锁。

## 已知限制

- Client 移除通知为 best effort，断线后不重放；`removed/ok` 仅代表本地 emit 返回，不是客户端回执，较早的 Host 监听器抛错也可能阻断下发。重连由官方 catalog 全量读取修复；原生后续 re-add、subagent lineage 保留和搜索同步仍由 DSH 负责。新增 transport/catalog 隔离探针使用安装版 rc.5 合成数据，探针本身不等于 GUI 或 Windows 真机验收。
- 已加载/已 enter 的会话可能长期由 DSH 持有写租约。删除/清空遇到 lock-busy 会先排队，保留日志、归档和工作区归属；重启 DSH 后 Host 自动重试，若仍 busy 则保留到下次启动，也可手动再次移入系统回收站。启动扫描在后台执行，服务未就绪时退避重试，其它错误按阶段报告。官方无公开卸载/close API；插件不释放其它所有者的句柄，不绕过租约、不 unlink 活锁文件、不夺锁。
- 保留附件、工作区文件、Git worktree、产物、服务端日志、备份及其它插件快照。
- macOS 废纸篓可写不可读时，回退为「同步校验 + 原子排他 rename」，路径与身份校验项全部保留；这不是跨进程强一致、不是 dirfd 级防护，另一进程仍可能在校验与 rename 之间替换父目录。能取得目录句柄时仍优先使用更强的 dirfd 分支；失败不 copy、不永久删除兜底。
- 日志在用户或系统清空系统回收站前保留系统层面恢复可能。插件无法感知何时清空，不承诺不可恢复；macOS 不保证「放回原处 / Put Back」元数据，可能需要手动移回原路径。系统恢复不会自动补回已清理的插件/原生 registry 记录。Windows 即使固定本地盘和同卷 bin 预检成功也拒绝原生移动，本版本重试无法启用回收；普通收进、恢复、提炼与已无日志的记录清理仍可用。搜索仍依赖 DSH 同步；投影缓存清理失败只记 warning。
- 回收站会话仍属于归档集合，原生「显示已归档 / 全部对话」视图仍可显示。
- 操作不是跨服务或跨进程事务。凭据支持进程崩溃后恢复，不保证断电级目录 `fsync`；无凭据的陌生暂存目录保留。
- 审计日志为 best effort：超过 4 MiB 后在下一次追加前轮转，保留三份归档（`trash.log.1`–`.3`），约 16 MiB 历史但可能超限；缺少日志不能证明操作没有发生。

## 审计日志

路径为 **`<home>/logs/trash.log`**，通常是 **`~/.dsh/logs/trash.log`**。Host 从 persistence stat/source 路径反推并校验 home，不读取 `DSH_HOME` 环境变量；自定义 home 时，下列命令应使用对应路径。

每行 JSONL 固定包含 **`ts`**、**`action`**、**`sessionId`**、**`stage`**、**`result`**、**`reason`**。`ts` 为 ISO 时间；无原因时 `reason: null`，清空汇总使用 `sessionId: null`。action 包括 `trashSession`、`restoreSession`、`removeFromTrash`、`emptyTrash`、`recovery`、`startup`、`log-rotate` 和 `distill`。排队记 `deferred/ok`，清空汇总区分已删除、失败和排队数；稳定 wire 前缀 `[D_TRASH_DEFERRED] ` 在界面展示为「已排队」状态。

```sh
tail -F ~/.dsh/logs/trash.log
grep -h '"result":"failed"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
grep -h '"action":"recovery"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
```

固定常量为 `MAX_BYTES = 4 * 1024 * 1024`、`KEEP = 3`，不读取环境配置。轮转在同进程共享的按路径队列内完成，删除 `.3` 后逆序移动归档，新建 0600 活动文件（POSIX），并以 `log-rotate` 记录序号及结果。仅按策略淘汰最旧一份，其余行只改名保留，不截断。

这不是跨进程强一致：其它实例已持有的旧句柄可继续将完整行写入轮转文件，使 `.1` 偏大。短时 `trash.log.rotate` 目录协调协作进程的轮转；guard 忙或崩溃残留时有界等待后降级 logger，不自动抢占。恢复与并发边界见 [DETAIL.md](./docs/DETAIL.md)。归档尚未生成时，glob 命令可能提示文件不存在。

日志失败降级到 Host logger，不改变主操作结果。该文件用于诊断，不是移动操作的业务凭据存储。

## 安装版自动端到端测试

macOS 已安装 DSH 时运行：

```sh
npm run build
npm test
npm run test:real -- --report /tmp/d-trash-e2e-result.json
```

`test:real` 用安装版 Electron 的 Node 模式启动临时 desktop profile，复制 desktop 补丁、链接当前 checkout，仅启动必需服务，持久化全部指向合成 JSONL 会话与临时 storage。Connection 的 Client/Host RPC、Gateway、Typert、ClientModules 均用安装版实现；本地 Fetch carrier 与 hooks renderer 驱动打包 Client。确定性 sender/LLM adapter 覆盖直接收进、保存后自动收进、持续并发输入及 admission 忙碌自动 LLM 兜底（含来源显示与提问排除）、路径/空摘要失败的一键重试、macOS 真实 rename 到**临时** `.Trash`、完整 Host/Client 重载。JSON 与 PASS/FAIL 汇总包含状态、元数据、审计断言；失败或缺少前置条件均非零退出，子进程失败也会清理临时数据。不 install_bundle、不写真实 profile/会话、不访问真实 `~/.Trash`。

默认定位 `/Applications/DeepSeek Harness.app` 与 `~/.dsh/profiles/desktop`。其它安装位置可设置 `DSH_NODE_EXECUTABLE`、`DSH_INSTALL_DIR`（安装版 `app.asar/dsh` 目录）、`DSH_PROFILE_DIR`；源 profile 只读。报告仅允许写入临时目录，不传 `--report` 时写 OS 临时目录下 `d-trash-e2e-result.json`。

可选真模型：在环境中提供 `DSH_E2E_MODEL_URL`（chat/completions 端点）、`DSH_E2E_MODEL`、`DSH_E2E_MODEL_API_KEY`，运行 `npm run test:real -- --real-model`。仅合成提示通过安装版 LlmRuntime 和发起真实请求的 adapter，不读取真实 profile 凭据，可能产生模型费用，默认测试不启用。两种模式仍使用合成 sender，不代表 live Agent 驱动或桌面 GUI 视觉验收。见[技术覆盖与验收清单](./docs/DETAIL.md#e2e-real)。

## License

[MIT](./LICENSE) · Copyright (c) 2026 HLhhh。
