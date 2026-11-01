# 原运行的一次性只读后台角色执行

依据 [Issue #7](https://github.com/AuRousKiNN/sofa/issues/7) 及[父规格 #6](https://github.com/AuRousKiNN/sofa/issues/6)，后台角色执行以 `(runId, role)` 归档，不创建新运行或阶段，不参与原运行的工作区占用。将认领、独立进程启动、配置快照、命令作用域和结果发布集中在 background Module，retro Module 只处理 build 资格、会话输入和报告校验，使后续一次性只读角色可复用同一生命周期 Interface。

选择运行目录中的原子文件工件，沿用 SQLite schema，是因为后台执行应独立于原运行已经关闭的数据库写入与命令作用域。History 先确认运行存在，再在该运行目录内读取；查询连接仅提供读取，写工件有独立入口。`state.json` 保存认领和已知错误，`report.json` 保存完整结果。同目录临时文件以排他硬链接发布认领和报告，以 rename 发布当前认领的错误；正式报告优先于残留状态，临时文件对查询不可见。工件身份、目录范围、普通文件类型和内容均校验。

Settings 在工作流开始前校验 retro，保存合并 defaults 的角色设置及自定义提示词正文。手动请求只使用原运行首次执行的配置快照；旧运行缺少该快照时明确拒绝执行，继续允许查询。后台由专用入口独立启动，使用独立命令作用域、只读 Codex 权限，不取得工作区锁，不进入可能恢复业务文件的保护逻辑；产物只写原运行的角色子目录。

## 成功收尾的依据

SQLite 中的运行终态在关闭写连接和释放工作区锁之前保存，无法证明后两步成功。为避免最终收尾失败的 build 被允许执行 retro，execution 在停止并等待命令、保存终态、关闭历史库、释放锁均成功后，才通过 History 将 `host-completed.<execution-id>.json` 原子发布到原 build 运行目录。该工件记录 `runId`、`executionId` 和完成时间，沿用现有 SQLite schema；临时文件不作为成功事实。发布失败使本次 CLI 返回技术中断。

各次执行使用独立文件，是因为解锁与发布之间原执行可能暂停，恢复执行此时可先完成收尾。共享一个可覆盖文件会使原执行晚到的发布抹掉恢复成功的事实。按执行 ID 分别发布后，两次执行的事实互不覆盖，恢复准入和 retro 始终查询所需执行的记录，无须重新占用工作区锁。只有专属文件缺失时才读取旧版共享的 `host-completed.json`，仍校验运行与执行身份；专属记录的读取或校验错误直接报告，不借旧版文件绕过。新执行只写专属文件，保留旧版文件以兼容历史，不修改 SQLite schema 或其他 Module 的 Interface。

retro 首次认领及执行者准备输入时，都要求收尾工件与该运行最后一次执行匹配。已有后台认领或正式报告继续复用。缺少该工件的旧运行仍能查询，但即使数据库显示 completed，也无法确认最终收尾成功，因此拒绝新启动 retro 并明确说明原因。此决定仅影响 build 的最终收尾及 retro 准入，其他工作流的收尾合同保持不变。

首次认领通过 History 的写入口，在与恢复写入共用的 `BEGIN IMMEDIATE` 事务内重新读取最新运行、校验资格及配置快照，并同步发布认领文件。这样，即使请求已读取旧执行，恢复先追加的新执行也会在认领前被看到；资格不符直接拒绝，不留下失败认领。若认领先完成，匹配的收尾事实会使随后恢复的事务拒绝追加执行。事务仅包含同步读取、校验和认领发布，独立进程启动与角色调用仍在事务外；查询及已有报告读取仍使用只读连接，不取得工作区锁。这避免旧执行晚到的成功记录错误消耗首次认领，不引入失败后的通用重新认领。

为使技术中断后的原运行仍能完成复盘，History 统一判定恢复方式，并在恢复写入事务中重新核对：build 已有完成的验收阶段、但没有与最后一次执行匹配的成功收尾记录时，允许恢复收尾，包括数据库已显示 completed 或验收为 failed 的情况。execution 追加执行尝试，沿用阶段复用与结果校验；交付循环的轮次上限固定为已有轮次，避免修改当前配置后给已耗尽额度的业务增加修复。成功后为新执行发布收尾记录，再允许 retro。已有匹配记录的终局仍拒绝恢复，其他工作流的恢复规则保持不变；旧版运行合同及缺少原始 retro 配置快照的兼容性限制不变。

## 原运行证据与覆盖

依据 [Issue #8](https://github.com/AuRousKiNN/sofa/issues/8)，retro 从原运行全部阶段尝试归并线程，而不是只使用阶段最终结果。每个线程保存全部阶段、业务修复轮次和尝试 ID 关联；正文条目保持线程级归属，因为同一线程可被多个尝试复用，协议条目本身不能证明所属尝试。原运行保存的线程作为调查起点，不读取同工作区其他运行的正文，也不纳入后台 retro 自身；Issue #9 进一步允许沿可证明的关系纳入后代。

agents 负责逐线程请求 `thread/turns/list` 的 full 分页、保留原始条目并在调查前记录字段缺失、接口能力限制和读取中断。分页报错、超时或游标异常保留已读页并继续其他线程；无法确认下一游标时不能宣称读完。发现的条目引用必须存在于实际可读条目清单，沿用既有输出纠正流程处理无依据引用。retro 负责合并阶段归属、SOFA 材料及覆盖状态：没有可调查条目为 `unreadable`，有条目但存在缺口为 `partial`，无已知缺口为 `complete`；报告完成仍不依赖建议条数。

可调查条目包括可读正文和协议定义的合法事件，不能统一以额外字段存在与否判断。[Codex 0.163.0 条目定义](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server-protocol/src/protocol/v2/item.rs#L282) 允许 `reasoning.summary / content` 缺省为空数组；无非空文字时不计为可读、不生成引用，并记录正文不可读，合法空值与字段类型错误分别处理。`contextCompaction` 则是仅含 ID 的合法事件，可引用事件本身，不要求正文。这一区别修复了空推理被误报完整覆盖、合法压缩标记被误报缺字段的问题；ID 和类型的身份校验仍适用于这两类条目。影响限于 agents 的条目判定、retro 的输入说明与 CLI 验收，不变更持久化结构。

条目解释进一步统一为按已知类型校验必需字段及正文结构，移除其余类型“任意附加字段非空即可读”的兜底，以免工具名掩盖缺失的 `functionCallOutput.output`，或非空输入数组掩盖空的用户文本。`userMessage.content` 和结构化工具输出逐项检查类型及正文位置；仅有空文本不能形成引用。工具操作在必需字段完整时可作为事件依据，不用操作元数据推断不存在的输出。未知类型保留原文并报告能力限制；加密正文不充当可读文本。协议的默认值及可空字段继续按其约定处理。校验在 agents 内部的条目解释实现中完成，仅使用副本，`contents` 始终保留原始材料；字段错误或正文不可读的条目不增加可读计数、不进入引用清单，因而不能使覆盖状态变成完整。CLI 验收同时覆盖缺失、空值、未知类型和合法结构化材料，History Interface、后台生命周期和 SQLite schema 保持不变。

SOFA 材料清单使用 History 中真实保存的尝试结果和命令日志引用；日志经过原运行目录范围及可读性核实，不凭命名规则猜测材料存在。报告追加 `coverage`、`materials`，旧工件未保存这些字段时继续可查询，不补造完整覆盖结论。此决定只扩展 agents 的读取与引用校验及 retro 的证据语义，复用现有 History Interface 和 SQLite schema，后台生命周期与 Module 依赖保持不变。

## 可证明归属的后代会话

依据 [Issue #9](https://github.com/AuRousKiNN/sofa/issues/9)，agents 使用已启用的实验协议能力，对每个确认所属的线程调用 `thread/list(parentThreadId)`，显式包含子 agent 来源及全部 model provider，分别遍历活动和归档记录的分页。只接受返回元数据中 `parentThreadId` 与当前父线程一致的记录，不用 cwd、昵称、fork 或通信对象推断归属。另接受已知父线程中必需字段完整、`tool: spawnAgent`、`status: completed` 且 `senderThreadId` 匹配的创建记录。二者是独立的归属依据，枚举不可用时仍可沿成功创建记录继续调查。协议依据见 [Codex 0.163.0 ThreadListParams](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1403) 与 [Thread.parentThreadId](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server-protocol/schema/typescript/v2/Thread.ts)。

线程在首次确认时按 ID 入队，因此多处引用和循环关系都不会重复读取；后续依据仍追加到 `origins`。元数据依据保存原始线程记录，创建依据保存父线程、轮次和条目 ID，读者可以核查完整归属链。后代没有直接阶段记录时保留空 `attempts`，不把父线程的某次尝试猜测分配给它。已确认后代即使正文读取失败仍出现在清单中，`contents` 保留空轮次及实际读到的页面，缺口限制覆盖结论；可读后代的发现沿用原有条目引用校验。

retro 通过 History 现有查询在输入准备时取得同工作区其他运行保存的线程 ID，background 将排除清单传给 agents；agents 再排除本次 retro 的线程 ID。只遍历已确认父线程的关系，排除项不调查、不沿其继续发现后代。元数据按条校验，损坏项不阻断同页有效关系；枚举失败、接口缺失和游标异常都记录缺口，已读正文及已确认后代继续保留。此决定扩展 agents 的证据解释、retro 的报告字段和 background 的输入传递，不新增 Module 依赖、不改变后台生命周期或 SQLite schema；旧报告的 `origins` 可缺省。

## 影响范围

| Module     | 职责和直接依赖变化                                                                 |
| ---------- | ---------------------------------------------------------------------------------- |
| console    | 增加 retro 请求和 show 复盘视图，新增依赖 retro                                    |
| retro      | 新增；依赖 background、history、settings、agents，负责运行资格、输入与报告语义     |
| background | 新增；依赖 history、settings、commands、agents，负责一次性后台执行                 |
| history    | 新增角色工件读写；保持无其他 Module 依赖及原 schema                                |
| execution  | build 全部资源收尾成功后通过 history 发布收尾事实，按 history 判定恢复未确认的收尾 |
| settings   | 新增 retro 配置，保存启动时快照                                                    |
| agents     | 新增 retro 提示词与结果合同；支持历史线程全文读取、只读后台调用及跳过保护恢复      |

依赖约束同步于 `scripts/architecture.ts`；`src/background-main.ts` 仅组装一次性进程入口。execution 和 builtin 的交付循环保持现有职责，自动交接由后续任务接入。

## 首版约束

已有认领一律保留，查询显示 `unknown`（执行者状态未知），不以请求进程是否退出推断执行者存活；已知失败显示 `failed`。完整存活判断、中断重新认领和失败后的补跑留待后续，因此当前重复请求只复用原认领、错误或报告。Issue #8、#9 的 CLI 验收覆盖共享线程、业务修复、阶段恢复、后续页引用、可证明归属的后代及读取缺口。实际正文、经引用校验后的严重程度和引用原样保留，SOFA 另附可核对引用、实际材料和读取缺口。所有建议都只作为报告返回。
