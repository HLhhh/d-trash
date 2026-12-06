> 2026-12-02 会话内问答修订：提炼当前以 PLAN「收进前向源会话提问」为准，以下原压缩分支及36组计数是历史审计快照，已废弃的 compaction 契约不再代表当前实现。新增回归见 scripts/distill-regressions.mjs：mode=session 的本轮 seq/UUID/turn 归属、活跃/待处理输入、超时/卸载、空/推理/工具/无可复用、重复/并发、写失败、父目录替换、直接收进；mode=llm 用于 resolve 失败、admission busy/pending 与明确 turn 并发/interrupted；过滤提炼请求及污染轮次，空/推理/工具/模型错误等不兜底，Turn [phase]: 恰一次；并有 seeded inheritedEventCount 漏参红灯对照。安装版 evidence 改核实 send/事件协议；真实模型/live agent/GUI gap 仍未关闭。M23 转到 distill-turn 文本过滤，M40/M41/M42 分别验证继承计数/发送前序号/同轮过滤，M22/M24/M25/M31/M32/M39 保留对应行为。

# 计划 → 实现 → 测试可追溯审计

日期：2026-12-02；版本保持 0.3.2。唯一计划依据：[PLAN.md](./PLAN.md)，包含 0–4、日志/轮转/幽灵记录/排队/removed、5.1、5.2 与 EPERM 两级，以及末节第 5 期修订。相同承诺在各期重复出现时合并为一行；历史逻辑删除、staging→rm、永久删除及原 preset/task 提炼不作为当前功能，旧凭据恢复仍逐项审计。

最终矩阵：**covered 94 / gap 3 / divergent 0**，共 97 行。covered 表示列出的断言在注明的实现/平台/seam范围有效，不表示整条GUI/跨平台端到端已验证。gap 保留为明确未验边界，不能拿SKIP、命令退出0或替身成功充数。39 项受控变异在副本中实测断言变红，见下表；不是全程序形式化证明。

审计起始工作区干净；期间另一个工作流更新了提炼实现及 PLAN 末节（缺 compaction 的 LLM 分支）、AGENTS/README/DETAIL 与相关回归。本报告按最终 PLAN 纳入该增量，未撤销或把它记成本轮审计发现的修复。另一个工作流也在审计中途提交了共享工作区；本轮未执行 git commit/push。当前压缩分支失败仍必须报错，不能因 LLM 绿测而绕过。此次审计不运行真实 profile boot（discovery 清除 DSH_PROFILE_DIR），不安装 bundle、不改核心/profile、不碰真实会话/真实 ~/.Trash。

## 矩阵

实现位置按本轮最终源码定位；测试路径均在 scripts/ 下。Mxx 为下面变异编号。

| ID | PLAN 条目与承诺 | 实现位置 | 现有/补充测试及关键断言 | 结论 |
| --- | --- | --- | --- | --- |
| A01 | 0.1：strict ESM、Host service class、6 Remote 与 trash namespace | `src/index.ts:59` | smoke: remoteMethods/descriptor 数量、位置参数→named wire；discovery: Gateway 真路由 | covered |
| A02 | 0.1：domain trash/version 1，惰性共享打开、失败重试、卸载等待关闭 | `src/index.ts:454` | host: M2 三组打开/关闭；discovery: 真实 JSON backend 重开；M06 | covered |
| A03 | 0.1：Typert 临时解引用不污染依赖，Client 内联无 external | `scripts/generate-typert.mjs:10` | generator: 依赖字节/目录/link 哈希不变、产物相同；build-client: imports 为空 | covered |
| A04 | 0.1、开源整理：公开包/exports/资源齐全，MIT，0.3.2，内部 id 不变 | `package.json:3` | smoke 身份/version1；audit-pack 每个 export/必要文件与负向清单 | covered |
| S01 | 0.3、1：普通 trash=marker∩archived；原生 archive 不写 marker | `src/index.ts:430` | host: archive-only 不入列表/native unarchive 后 marker 清除；M03 | covered |
| S02 | 0.3、1：原生取消归档允许短暂 stale，读取循环持久对账 | `src/index.ts:441` | host: cleanup 期间第二次 unarchive、失败重试、首次离线 stale；M03 | covered |
| S03 | 0.3、1：收进 archive(stopActivity)→写前归档检查→put→写后检查 | `src/index.ts:159` | review2fix B1 + audit marker-races：写前 puts=0；写后拒绝前已删 marker；M01/M02 | covered |
| S04 | 0.3、1：archive pre/post commit 拒绝不新增 marker，保留已提交归档 | `src/index.ts:167` | host: archive before commit / stopActivity 两组；已归档状态明确断言 | covered |
| S05 | 0.3、1：put 失败仅撤销新归档；已有 marker/unknown-state 不危险撤销 | `src/index.ts:178` | host: 原生归档、替换 metadata、StorageError unknown-state；M04 | covered |
| S06 | 0.3、1：普通 restore 删 marker→unarchive；失败且仍归档才精确补回 | `src/index.ts:191` | host: delete失败/unarchive pre/post commit/补偿双错/cause；M05 | covered |
| S07 | 0.3、1：操作及补偿同 id 串行，list/remove/empty/dispose 全局栅栏 | `src/index.ts:466` | host B2 各 barrier；phase4 paused move；distill 同/跨 id；M06 | covered |
| S08 | 0.3、4：purge 诊断不受交集对账丢弃；restore/retrash 拒绝 | `src/index.ts:196` | phase4 三种记录失败后 list保留、restore/retrash拒绝；system-trash retry | covered |
| S09 | 0.3：Remote 只给记录副本和 purgePending/deferred，无路径/时间泄漏 | `src/index.ts:443` | smoke 改副本不改表；phase4 private purge 未跨Remote；deferred timestamp 隐藏 | covered |
| P01 | 4 门禁、5.2：stat header/id/kind/绝对 path、两层 sessions、canonical、dev/ino | `src/purge.ts:91` | phase4 15种门禁与替换、ghost 非JSONL/relative/no-location；真实目录未变 | covered |
| P02 | 4 定位：由 stat/source 反推 home；缺/错 DSH_HOME 不重定向 | `src/purge.ts:75` | phase4 错误 home/source/cache 内容不变；ghost 重启他会话 home | covered |
| P03 | 4 租约、5.2：POSIX 既有普通 O_NOFOLLOW 锁、官方 flock；不创建/截断/unlink | `src/write-lease.ts:23` | phase4 真子进程竞争/inode不变/缺锁拒绝；discovery 官方双向互斥 | covered |
| P04 | 平台兼容、5.2：Windows 原生命名信号量与只读bin ABI/安全拒绝，尚未本机运行 | `src/write-lease.ts:12` | platform 原生6项SKIP；preflight seam覆盖策略但不证明Windows native执行。人工步骤W | gap |
| P05 | 4、5.2：取锁后复核身份、租约与归档，intent 前不能移走 | `src/purge.ts:129` | phase4 stat第2次替换/intent unavailable、operation-log各阶段；M15 | covered |
| P06 | 5.2：新 intent 严格 source/dev/ino/moving，不存目标；写入时去 deferredAt | `src/purge.ts:136` | system-trash Object.keys 精确断言；deferred manual retry；M15 | covered |
| P07 | 4、5.2：intent后最终复核 source/log/dev/ino/lease/archive+marker | `src/purge.ts:144` | phase4 native unarchive/ancestor替换；ghost locked/intent后undefined仍拒绝 | covered |
| P08 | 5.2：整个目录同卷移动，多代/嵌套 payload 保留；无copy/rm兜底 | `src/system-trash.ts:72` | system-trash native两级 payloadTree/inode/旧代；review3源码无危险binding；M18 | covered |
| P09 | 5.2：移动后先确认源不存在，再释放租约，之后才清记录 | `src/purge.ts:152` | system-trash 假成功适配器必须拒绝；phase4 真实锁竞争/顺序；M12 | covered |
| P10 | 4、5.2：detach只实际成员，逐项尝试/失败汇总，重试跳过已完成 | `src/index.ts:234` | phase4 无归属/多归属失败重试；discovery 真实 WorkspaceEntity | covered |
| P11 | 4、5.2：detach→unarchive→marker→removed→projection；必要失败保留凭据 | `src/index.ts:375` | operation-log 完整JSONL数组；phase4各记录阶段失败重试；M07/M08 | covered |
| P12 | 5.2：移动前失败保留源/intent，重试先身份核对撤销再全门禁 | `src/index.ts:323` | system-trash interruption before/after ack、source replacement、全门禁重试 | covered |
| P13 | 5.2：source不在才续记录清理；不枚举/猜系统目标 | `src/purge.ts:182` | system-trash restart moved+stat throws；phase4 SIGKILL与发现目录规则 | covered |
| P14 | 4、5.2：remove/empty先恢复所有已有凭据；别项失败隔离 | `src/index.ts:220` | phase4 unknown目标仍恢复旧记录；system-trash legacy lost ack；日志recovery失败保留 | covered |
| P15 | 4、5.2：旧 staging只接受同home兄弟直属id前缀及身份 | `src/purge.ts:192` | phase4 outside/in-root/nested target拒绝且记录/payload不变 | covered |
| P16 | 5.2：旧 target剩余目录仍只移入系统回收站；deleting允许缺锁 | `src/purge.ts:213` | phase4 legacy partial rm lost lock；system-trash legacy staged/unmoved | covered |
| P17 | 5.2：旧source/target均无时必须有deleting/logsDeleted/moving证据 | `src/purge.ts:201` | audit legacy-evidence：无证据拒绝、有deleting后只清记录；M13 | covered |
| P18 | 4、5.2：无凭据陌生staging不扫不移动删除 | `src/purge.ts:179` | phase4 发现dot project正对照、陌生兄弟/旧根目录内容不变 | covered |
| P19 | 幽灵记录：只有首次 stat===undefined 才跳锁/intent移动、清记录 | `src/purge.ts:95` | ghost 清理顺序/禁调用移动、成功计数；M14 | covered |
| P20 | 幽灵记录：stat抛EIO/ENOENT、无效snapshot或后续undefined不得当不存在 | `src/purge.ts:94` | ghost 原错cause/记录与文件不变、后续复核失败、非法凭据不绕过 | covered |
| P21 | 5.2 macOS：优先O_DIRECTORY+O_NOFOLLOW、fstat类型/dev/ino检查，dirfd renameatx_np | `src/system-trash.ts:137` | system-trash native ABI/目标父替换；audit mac-handles fstat/type/device拒绝；M17 | covered |
| P22 | 5.2 macOS：所有已打开句柄成功/校验/最终门禁/rename失败均finally close | `src/system-trash.ts:145` | audit mac-handles 7种路径，close=1且真实fd EBADF；M16 | covered |
| P23 | 5.2 EPERM：仅5种open权限/能力错误走同步renamex回退，EIO等不回退 | `src/system-trash.ts:120` | system-trash 5错误成功、unexpected EIO拒绝；fstat错误绝不回退 | covered |
| P24 | 5.2 EPERM：异步recheck先完成，再同步复核home/.Trash/source且无await到rename | `src/system-trash.ts:128` | system-trash 等待中symlink/普通目录替换拒绝并比全payload；源码同步区间审查 | covered |
| P25 | 5.2 macOS：两级RENAME_EXCL拒绝空/非空冲突、跨设备拒绝 | `src/system-trash.ts:13` | system-trash 两级×空/非空collision、EXDEV且gate不调用；实际native ABI | covered |
| P26 | 5.2 Windows：只读路径/卷/bin预检，stdcall/32pack/64align/SUCCEEDED | `src/system-trash.ts:48` | review3fix HRESULT signed/uint与bin替换/UNC/长路径/别名；ABI源码断言，原生见人工步骤W | covered |
| P27 | 5.2 Windows：预检成功仍ENOTSUP、无COM删除、源/intent/归属保留、无removed | `src/system-trash.ts:98` | review3fix Host retry/empty多payload不变、无通知；预检替身不等于Windows原生 | covered |
| P28 | 5.2 边界：其它平台与跨卷拒绝、无copy或永久删除兜底 | `src/system-trash.ts:79` | system-trash linux gate不调用、EXDEV payload保留；M18 | covered |
| P29 | 平台兼容：sharing最多5次、仅Windows指定码，每次再门禁，EXDEV不重试 | `src/fs-retry.ts:16` | platform 次数精确断言与Windows archive gate（原生平台项本机SKIP） | covered |
| P30 | 4、5.2：投影失败warning；安全home/key门禁；附件等其它对象保留 | `src/purge.ts:231` | phase4 b会话/错home不变、projection失败不逆转；ghost无可靠home不猜路径 | covered |
| E01 | 0.3、4：remove成功true，非trash/stale拒绝；partial cleanup阶段化可重试 | `src/index.ts:218` | phase4 not-trash/unarchived/各阶段重试；reappear失败不发通知 | covered |
| E02 | 0.3、4、排队：empty全部尝试，成功数/真失败数/排队数分别汇总 | `src/index.ts:227` | deferred AggregateError.errors只含真失败；system-trash mixed、重试2、empty0 | covered |
| E03 | 排队方案A：仅初次lock-busy+无purge+仍归档可defer；稳定首次时间 | `src/index.ts:400` | deferred timestamp不刷新、inode不变、非lock EBUSY不排队；M10 | covered |
| E04 | 排队方案A：队列落盘失败是真失败，不发虚假确认 | `src/index.ts:404` | deferred queue persistence failed无D_TRASH_DEFERRED、无timestamp | covered |
| E05 | 排队方案A：恢复排队项仅去deferredAt，保留日志/归档/成员/普通marker | `src/index.ts:198` | deferred restore取消后重启保留、再次restore普通语义；M11 | covered |
| E06 | 排队方案A：启动0ms unref不阻塞；逐项全局栅栏重读，仍busy留到下次启动 | `src/index.ts:126` | deferred 真实Cordis init/启动成功/仍忙其它继续/挂起不阻塞init | covered |
| E07 | 排队方案A：服务/domain未就绪退避、凭据不自动扫描；卸载取消timer并等待 | `src/index.ts:112` | deferred stat/domain重试、purge优先、不再追锁、dispose后日志不增 | covered |
| N01 | removed交付：只在marker删除成功后通知，失败/排队/仅recovery无通知 | `src/index.ts:392` | reappear 14场景 exact ids/stages与延迟通知；M07/M08 | covered |
| N02 | removed交付：监听器同步抛错只warning、不改删除返回值/empty数 | `src/index.ts:418` | reappear ghost/physical listener throws、empty警告仍2；M09 | covered |
| N03 | removed交付：公开事件到真实Client catalog/未分组；不承诺可靠送达 | `scripts/reappear-evidence.cjs:9` | discovery真实Remotes/Gateway/event pump/catalog/tree，送达前有行、后无行；JSON carrier仅延迟 | covered |
| D01 | 5修订入口：菜单/hover三选确认；Cancel/Escape/外部点击选择前无Remote | `src/client.ts:433` | client-panel 中英×两入口×取消/direct/success/failure retry矩阵 | covered |
| D02 | 5修订：直接收进不解析/压缩/写文件；成功保存后才trash | `src/client.ts:459` | distill direct no resolver/compactor；Client held response无marker，成功后marker | covered |
| D03 | 5修订：失败不得静默收进；重试或用户明确改选直接收进 | `src/client.ts:470` | client-panel failure-direct/failure-retry；distill null/empty/nontext/throw无文件/marker | covered |
| D04 | 5修订：文件成功而trash失败，保留文件路径与move错误，行卸载不丢回执 | `src/client.ts:475` | 新增client-panel saved-but-not-trashed，源无marker且后台任务/panel路径均在；M33 | covered |
| D05 | 5修订：Host不要求在trash，不对账、不写marker/归档/成员；拒绝purge/deferred | `src/index.ts:252` | distill pending gate/状态map/源hash/read-only断言 | covered |
| D06 | 5修订：resolveAgent取得原对象、校验id/options/runMaintenance，compactNow自行维护 | `src/distill.ts:121` | distill bridge receiver/identity/no nested；discovery真实Basic忙碌和空范围 | covered |
| D07 | 5修订：resolve缺失/抛错/error/错id；compact拒绝/null/空/非文本均中止 | `src/distill.ts:129` | distill resolve3种/compaction4种无产物、可重试；M23 | covered |
| D08 | 5修订：metadata read-only handle/open/read/home/close/abort失败关闭 | `src/distill-host.ts:94` | 新增audit metadata-lifecycle各阶段原错identity和close次数；M22 | covered |
| D09 | 5修订：Config字符串/默认空；空cwd需配置，relative/protected/symlink拒绝 | `src/index.ts:53` | distill configured/unsafe/missing；audit config默认/有效值/4非法类型；M30 | covered |
| D10 | 5修订：解析前/返回后mkdir前复核最近父目录，mkdir后核最终目录 | `src/distill.ts:58` | distill parent replaced nested两种，home entries/source hash不变；非原子事务边界明确 | covered |
| D11 | 5修订：UTC短id文件、wx排他/UUID不覆盖、多字段与真实摘要 | `src/distill.ts:143` | distill same-id r1/r2不同且各正文不串；字段/日期匹配；M25 | covered |
| D12 | 5修订：写入/关闭失败拒绝并尽力清理本次残缺文件，不猜删目录 | `src/distill.ts:155` | distill partial write空目录保留；audit artifact-close无残缺产物/marker；M24/M31 | covered |
| D13 | 5修订：同id串行跨id并发；purge/empty全局边界保持 | `src/index.ts:160` | distill a1/b/a2 barrier并行且摘要不串；host全局；M06 | covered |
| D14 | 5修订：五分钟超时/卸载abort，迟到compactor或resolver不再写文件/收进 | `src/distill.ts:79` | distill timeout/active+queued unload；audit late-resolve先红再恢复；M32 | covered |
| D15 | 5修订：distill started→completed/failed，模式reason；不主动记录正文/凭据 | `src/index.ts:255` | distill JSONL字段/不含Core a、LLM mode/失败阶段；第三方原错返回Client；审计持久具体message/cause并规范化正文回显 | covered |
| D21 | 5修订审计：第三方压缩/模型异常不把正文/凭据写审计；Client保留完整cause | `src/index.ts:267` | audit distill-audit-privacy真实JSONL秘密哨兵先红后绿，stage/mode仍在；M39 | covered |
| D16 | 5修订12-02：有compactNow优先官方；官方分支失败不得再转LLM | `src/distill.ts:100` | distill36组包含原compaction拒绝且无LLM；成功mode=compaction | covered |
| D17 | 5修订12-03：resolve/busy/并发时只读detached转录，发送前seq截断及提问/污染轮次排除；默认模型LLM stream，无新Agent/任务 | `src/distill-host.ts:43` | distill fallback成功 no resolver/compaction；discovery真实JSONL/Session/LlmRuntime+adapter | covered |
| D18 | 5修订12-02：只留user/assistant text，单条4000总60000、原始surface编号、丢最早 | `src/distill-transcript.ts:20` | distill transcript过滤秘密哨兵/精确4000/4001/60000统计、输入不变 | covered |
| D19 | 5修订12-02：LLM tools=[]；工具/非stop/流错/无finish/空/NO_REUSABLE/超限拒绝 | `src/distill-host.ts:63` | distill36组逐个错误无文件/marker，可重试；实际模型见GAP-M | covered |
| D20 | 5修订12-02：mode/来源/provider/model/transcript统计真实显示，官方统计null | `src/client.ts:179` | client-panel中英两分支来源/20与12/截断、Markdown字段；不造0值 | covered |
| C01 | 2、3：4slots/order/惰性React/$mount后ctx.get；原生Archive/Pin不改 | `src/client.ts:584` | smoke真实Cordis inject检查、slots/顺序；discovery Gateway slots | covered |
| C02 | 2：Tooltip500ms，Escape同步取消timer与listener卸载 | `src/client.ts:530` | smoke pending/visible Escape、timer/listener size0 | covered |
| C03 | 3：全局多面板倒序/标题快照→catalog→id，当前workspace名/归属 | `src/client.ts:282` | client-panel 标题优先/倒序/重命名/真实model归属移动review2 | covered |
| C04 | 3：普通行每次render求归档交集，purgePending独立显示禁恢复 | `src/client.ts:328` | client-panel native unarchive即时隐藏、陈旧响应也隐藏、pending保留 | covered |
| C05 | 3：写发起票据与empty边界；旧响应不upsert/remove/clear，重拉 | `src/client-store.ts:28` | client-panel两入口×delete/empty逆序；review2 delayed empty新b仍在；M26 | covered |
| C06 | 3：读取token/owner current丢陈旧响应，期间已接受写入重放 | `src/client-store.ts:61` | 新增audit store-reads纯读逆序/卸载/写重放；M27 | covered |
| C07 | 3：Workspace只读follow首帧/replaceArchivePin，迟到帧重读，流/订阅清理 | `src/workspace-sync.ts:76` | review2真实model live/none/late与stale baseline，activeReads/listener归零，无二次业务写 | covered |
| C08 | 3：操作失败/部分提交重读两投影但保留原错；加载错误不装空态 | `src/client.ts:602` | client-panel RemoteResult/throw各方法、partial projection failure、loadFailed | covered |
| C09 | 3：删除/empty内联确认Cancel/Escape；防重复、busy与双语错误 | `src/client.ts:202` | client-panel 每种动作先无RPC、重复一次、失败可重试 | covered |
| C10 | 5.1：完整opaque sessionId尾12展示，title/aria全文；clipboard全文 | `src/client.ts:220` | client-panel短/长/im-link多冒号写入精确ids数组；M28 | covered |
| C11 | 5.1：clipboard缺失/同步异步失败可读原因，readonly全文focus/select | `src/client.ts:245` | client-panel6种缺失/失败×两语言、focus/select和重试关闭fallback | covered |
| C12 | 5.1：成功1.5秒反馈、重复timer替换、行/面板卸载及迟到完成清理 | `src/client.ts:231` | client-panel exact1500/timer数/迟到无updates；新增行移除，renderer真清理；M29 | covered |
| C13 | 0.5、2、3：locale双语键与placeholder一致，单源即时切换，theme token | `src/client-copy.ts:5` | smoke字典与JSON相同；audit config键/placeholder集合精确一致；M34 | covered |
| L01 | 4日志：stat/source反推home JSONL六字段/ISO/reason null；list无操作日志 | `src/operation-log.ts:10` | operation-log rowsAt精确keys/ISO、empty null、错误换行；ghost/source定位 | covered |
| L02 | 4日志：O_APPEND、0700新目录/0600文件收紧、不截断、拒symlink非普通 | `src/operation-log.ts:60` | operation-log mode/旧bytes保持/symlink目标不变、跨进程280行完整 | covered |
| L03 | 日志轮转：严格超4MiB下一追加才轮转，KEEP3逆序淘汰并记轮转 | `src/operation-log.ts:92` | operation-log exactly4MiB不转/下一次转/三档逐行核对；M19/M20 | covered |
| L04 | 日志轮转：guard忙有界等待降级、不抢残留；并发/旧fd迟写档案不丢行 | `src/operation-log.ts:98` | operation-log guard忙/两child四writer280行精确、旧句柄late落.1 | covered |
| L05 | 4日志：定位/追加/轮转/close/降级logger失败不改主成功或原异常 | `src/operation-log.ts:56` | operation-log阻塞目录+fallback同时throw、原错===、队列恢复/轮转后创建失败；M21 | covered |
| L06 | 4日志：阶段按实际动作，锁失败不报locked/unlocked；projection/removed仅warning | `src/index.ts:276` | operation-log成功stage精确数组、9失败点、deferred日志精确序列；M07-M10 | covered |
| F01 | 全期文档：当前PLAN/DETAIL版本与移动协议、6Remote、source-only凭据一致 | `PLAN.md:7` | 本轮修正文档偏差D-01/D-02；audit-pack version与资源断言；历史章节标废弃不改历史验收 | covered |
| F02 | 全期文档：双语CHANGELOG章节顺序对应，README互链、license与包一致 | `CHANGELOG_zh.md:10` | 双语headers结构检查；pack license=MIT；README双向链接；历史中文标题统一Fixed/Added/Changed | covered |
| GAP-M | 5修订：真实live controller+send/LLM模型端到端与摘要质量 | `scripts/distill-evidence.cjs:6` | 真实JSONL/Session事件与合成sender/LLM adapter可自动；未调用真实模型。人工步骤M | gap |
| GAP-G | 5.1、5.2、5修订：真实桌面窄面板/焦点/回执、真实系统回收站UI/手动还原 | `scripts/client-harness.cjs:3` | hooks替身和临时home原生ABI能断言行为，但非真实React/GUI/真实.Trash。人工步骤G | gap |

## 已关闭的 gap 与假绿

下列 10 组自动化缺口已补；剩余 3 行 gap 是人工/平台边界，不能在当前授权环境中伪造验收。

| 编号 | 原有绿灯不足以证明什么 | 最小补充与红灯证据 |
| --- | --- | --- |
| G01 | macOS“failed final gate … closes”只断言后来可重试；泄漏fd仍能绿 | audit mac-handles：真实open，close恰1次、fd EBADF；成功/recheck/fstat错/ino/type/dev/collision；M16/M17 |
| G02 | legacy completed-rm有证据的成功不能证明无证据必拒绝 | audit legacy-evidence先拒绝并保留记录/无removed，再仅加deleting允许清理；M13 |
| G03 | reader仅read错误close，不覆盖open/home/abort/close本身 | audit metadata-lifecycle逐阶段原错/close次数；M22 |
| G04 | compactor迟到取消不能证明resolver迟到也不再启动压缩 | audit late-resolve：卸载后先拒绝，迟到agent不compaction/不mkdir；M32 |
| G05 | 部分write失败不能代替成功写入后的close失败 | audit artifact-close：真实写入、注入close错误，无残缺Markdown、仍失败；M31 |
| G06 | 旧读取判断删除后整套原smoke仍绿：写重放掩盖纯读取逆序 | audit store-reads：两次list无中间写入，新先旧后仍只新；current=false不安装；M27先存活，补后断言红 |
| G07 | renderer只在整个mount卸载时清hooks，无法观测被删除行的生命周期 | client-panel新增行消失timer=0断言先红（1≠0）；修renderer使移除子树cleanup，保留lateUpdates累计；M29删除产品cleanup仍红 |
| G08 | 保存成功+trash成功，不能证明后续trash拒绝仍留文件回执 | client-panel saved-but-not-trashed断言move错误/无marker/dialog和panel均留原路径；M33清result后红 |
| G09 | Config仅默认空；locale仅各自等于JSON，没检查跨语言keys/参数 | audit config对4种非字符串拒绝；keys/placeholder集合一致；M30/M34 |
| G10 | 只跑npm pack退出0，不断言分发文件可能是假绿 | audit-pack检查必要资源/每个export/MIT/0.3.2/排除本地报告；用实际inventory删index/client/locale或混入CODEX的负例必须拒绝；M35绕过validator后红 |

另外，legacy-purge-seam 完全替代 SessionPurger，适合协议、队列与UI测试，不能证明真实安全移动。该边界由 phase4/system-trash 的真实文件系统、真实租约、临时home原生两级ABI补足；Windows preflight seam只证明策略分支。review3的源码正则只证明未绑定指定危险API，不证明Windows ABI正确或系统回收成功。client-harness仍不是真实React renderer，不证明桌面像素布局。

## divergent 与最小修复

| 编号 | 问题、复现与修复 | 最终 |
| --- | --- | --- |
| D-01 | PLAN累计当前摘要仍写0.2.0/0.1.0、五Remote、永久删除与旧intent；DETAIL当前版本0.2.0。只修当前摘要/架构/第3期累计协议与版本；第4期显式历史标签，保留历史验收 | covered（M36/M37还原旧版本时红） |
| D-02 | 双语CHANGELOG历史分类标题结构不一致（中文修复/新增/变更，英文Fixed/Added/Changed） | covered（统一分类词、保留历史内容，M38改回单边标题时红） |
| D-03 | 提炼第三方异常被原样序列化到日志，可带正文/模型凭据；合成秘密哨兵在真实JSONL中出现，先红 | covered（Host审计具体阶段和message/cause，规范化正文回显；Client拒绝与原cause保持，M39恢复原样日志时红） |

修复计数：**4组**（1个生产行为缺陷D-03、1个测试renderer缺陷G07、2组文档偏差D-01/D-02）。其余缺口仅加断言；未放宽路径/租约/归档门禁，未把拒绝变成功。并行工作流的LLM fallback不是本轮审计修复计数。

## 变异执行

`scripts/audit-mutations.mjs` 先在临时副本跑未变异smoke基线，再逐次只改副本dist（Client同时处理内联bundle），测试结束整棵副本清理。通过必须是实际断言失败；未捕获的业务拒绝由wrapper转换成“套件本应履约”的断言。SyntaxError、模块缺失、缺锚点、超时不算杀死；曾遇到副本未复制package-lock的基线错误，修正夹具后重跑，不计红灯证据。生产checkout始终不变异。

| 变异 | 故意破坏 | 触发断言 |
| --- | --- | --- |
| M01/M02 | 分别去收进写前/写后归档检查 | marker-races：禁止put/拒绝前清marker |
| M03–M06 | 去list对账、去补偿、错误恢复active marker、去同id队列 | host：状态/metadata/调用顺序 |
| M07–M09 | 不删marker、不removed、监听器错误改主结果 | reappear：精确ids/阶段/成功返回 |
| M10/M11 | 丢排队wire前缀、取消队列时误unarchive | deferred：确认前缀/归档与日志保留 |
| M12–M15 | 去源不存在确认、legacy无证据放行、任何stat当缺失、跳intent | system-trash/ghost/legacy-evidence：源/凭据/拒绝 |
| M16/M17 | 不关闭目录fd、跳fstat身份检查 | mac-handles：close次数/EBADF/必须拒绝 |
| M18 | 去unsupported gate | system-trash：禁止进入mutation gate |
| M19–M21 | 改4MiB/KEEP3、日志失败向主结果抛出 | operation-log：固定策略/原结果 |
| M22–M25 | metadata不close、非text也摘要、残缺不清理、wx变w | reader/文件/并发内容断言 |
| M26/M27 | 接受旧写票据/旧读响应 | Client旧响应重拉；纯读新基线保留 |
| M28/M29 | 复制尾12/不清timer | 完整opaque id/行删除timer=0 |
| M30–M35 | Config放任类型、跳产物close、卸载不abort、丢回执、locale键漂移、pack校验旁路 | audit及Client对应负向断言 |
| M36–M39 | 恢复旧文档版本/单边分类标题、原样审计第三方异常 | documentation与audit-privacy |

复现命令（输出均放临时目录）：

```sh
npm pack --dry-run --json --cache /tmp/d-trash-audit-npm-cache > /tmp/d-trash-audit-pack.json
TRASH_PACK_INVENTORY=/tmp/d-trash-audit-pack.json node scripts/audit-regressions.mjs
TRASH_PACK_INVENTORY=/tmp/d-trash-audit-pack.json TRASH_MUTATION_REPORT=/tmp/d-trash-audit-mutations.json node scripts/audit-mutations.mjs
node scripts/audit-pack.mjs
```

## 仍无法在本轮自动化的边界

- **W（矩阵P04）**：独立Windows VM运行DETAIL的Windows self-check；原生6项不能SKIP。只创建合成目录，核对官方信号量双向互斥/进程终止释放、stdcall与结构对齐实际执行、正常/不可用bin预检均明确拒绝且源完整、无removed。不用COM或真实会话。当前macOS的preflight替身不是该验收。
- **M（GAP-M）**：另行授权的专用环境使用无价值会话，分别加载官方压缩能力与缺压缩的LLM路径；检查摘要来自本次真实模型、字段/依据正确、busy/null/模型错/写失败均不收进，再显式直接收进。现有成功摘要/LLM adapter是替身，不冒充真实模型结果。按DETAIL提炼手动步骤记录服务版本和结果，不传正文/凭据。
- **G（GAP-G）**：另行授权的专用GUI验证两入口焦点/Tab/Escape/窄面板ID复制、保存回执与中英切换；专用用户的无价值会话验证系统废纸篓可见、无授权弹窗、手动移回目录内容保留且registry不自动恢复。现有临时home原生rename无法证明系统UI或Put Back元数据。当前任务明确禁止触碰真实 ~/.Trash，故本轮不执行。

这些边界不是用补一个替身就能诚实关闭的gap。历史第4期真机Windows/删除验收保留其日期与语义，不是本轮5.2/提炼验收。跨进程路径替换、跨服务事务、断电fsync、跨Client revision、索引即时收敛、不重放removed可靠性均为PLAN明确不承诺项，未擅自扩展。

## 最终执行结果

全部使用合成临时home；build/test用Node 26.10.0；安装版discovery实际运行Electron 44.7.0 / Node 24.21.0 / DSH 0.2.2-rc.5，没有以SKIP代替discovery成功。主动清除DSH_PROFILE_DIR，只运行隔离discovery，不启动真实profile。

| 验收 | 结果 | 证据 |
| --- | --- | --- |
| npm run build | exit 0，tsc→Typert→Client bundle | /tmp/d-trash-audit-build.log |
| TRASH_PACK_INVENTORY=/tmp/d-trash-audit-pack.json npm test | exit 0；11组audit、36组distill及既有套件通过 | /tmp/d-trash-audit-test.log |
| env -u DSH_PROFILE_DIR TRASH_PACK_INVENTORY=/tmp/d-trash-audit-pack.json npm run test:discovery | exit 0，真实安装版resolver/Gateway/catalog/JSONL/租约；11组audit通过 | /tmp/d-trash-audit-discovery.log |
| npm pack --dry-run --json --cache /tmp/d-trash-audit-npm-cache | exit 0，92个文件，含TESTPLAN、全部运行资源，排除CODEX/node_modules | /tmp/d-trash-audit-pack.json；audit-pack断言 |
| 临时副本未变异smoke→39个变异 | 基线exit 0；39/39由断言杀死，0存活/基础设施错误 | /tmp/d-trash-audit-mutations.log、/tmp/d-trash-audit-mutations.json |
| git diff --check | exit 0 | 本轮工作区检查 |

Node与Electron各执行：platform 4通过/6项Windows专属SKIP；system-trash 32；phase4 37；ghost 18；operation-log 29；deferred 13；reappear 14；distill 36；audit 11；review3fix 6组。计数是各套件声明的场景/组，不混算为独立assert数。Windows SKIP只影响矩阵P04人工边界，未计为通过。


## 2026-12-03 提炼 UX 补充验证

以上 2026-12-02 矩阵/39 项变异的计数与执行记录是历史证据，本轮不声称重跑全部变异。当前 PLAN 末节替代旧对话框等待/phase-only 审计/内存回执约束。scripts/distill-regressions.mjs 新增逐类 turn 失败审计、目录聚合/持久目录重建与 Host 非阻塞屏障；scripts/distill-tasks-regressions.mjs 验证共享任务、保存后重试及 Client 卸载；client-panel-regressions 验证立即关框、面板进度/失败/显式操作/跨行去重/刷新及路径选择。discovery 使用安装版 rc.5 真实 Session/Cordis/JSONL 与合成 sender/adapter，并核对第七个 listDistillFiles Remote 和目录登记重载。命令及 PASS/SKIP 证据见本地 CODEX_DISTILL_UX.md，三项人工 gap 保留。


## 2026-12-06 当前语义补充（best-effort 与 LLM 分段）

上方 2026-12-02 矩阵与历史执行记录保留作为历史证据；D03 的「失败须另选直接收进」已废弃，以 PLAN 末节为准。Client 提炼成功先保存 md 再收进；提炼失败仍调用 trashSession，完成后提示阶段/原因、不伪造产物，收进失败仅重试收进。Host 单独 distillSession 失败仍无 marker，不能把它与 Client best-effort 编排混为一谈；Client 完整卸载仍停止后续收进。

- `distill-tasks-regressions` / `client-panel-regressions`：单次提炼失败自动收进、无文件、双语完成提示；收进失败与提炼失败同时存在时优先报收进失败且保留提炼原因；重试不重复提炼；直接收进零提炼；成功先存盘再收进；卸载忽略迟到。
- `distill-regressions`：单块一次、分块≤12000/≤8且原始编号完整、顺序提取与最终汇总 prompt/工具/token限制、chunkCount/chunks统计、块失败和最终汇总失败无半成品；块失败经生产 Client任务仍收进；磁盘新统计校验与旧产物未知块数兼容。
- `e2e-real`：增加大转录分块→最终汇总→存md→收进，以及第二块 max-tokens→仍收进且可见阶段/原因。路径/空摘要也改为失败仍收进；完整 Host/Client 重载后四份产物、七条marker。同session审计为distill/failed→trashSession/complete，不伪造提炼成功。

本轮 build/test/安装版rc.5 discovery/Electron隔离E2E/pack证据见本地 CODEX_BESTEFFORT_CHUNK.md。原矩阵人工gap与历史变异计数不改变，本轮未复跑历史变异；不改真实profile、会话或真实系统废纸篓，不调用真实模型。
