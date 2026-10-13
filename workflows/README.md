# 独立工作流源码

`quality.ts` 执行 engineer/request 和 code/quality 两个阶段，全部适用检查通过后显式 finish；`scout.ts` 与 `prompt.ts` 执行请求记录和单角色调用，结构、报告及工件核对通过后 finish。`common/request.ts` 校验单个非空请求，存在的文件按启动目录读取，否则按文本处理；空文件或读取错误记录原因并返回 2。`common/roles.ts` 管理独立角色输入、目标绑定和工件核对，`common/role-output.ts` 维护角色输出结构、按角色区分的返回类型与运行时校验。`common/planning.ts` 和 `common/decomposition.ts` 复用规划及拆分步骤，由各入口负责组合和 finish。

目录声明 ESM；工作流使用宿主传入的能力，通过 `import type` 引用主包类型。仓库开发时在根目录执行 `pnpm install` 建立 `sofa` 的本地开发依赖链接，根目录的检查脚本会检查这里的源码。安装到外部目录时，按需将已安装版本的 SOFA 主包作为开发依赖；仅全局安装 CLI 不会使本地类型自动可见。

实际流程与共用源码由人或 agent 单独安装维护，主包不承担复制或更新。tsx 负责运行时加载；类型检查使用本目录的独立 tsconfig，不由 tsx 执行。

2.4 已实现宿主 workflows Module。实际入口为安装目录顶层的 `.ts` 文件，共用源码置于 `common/` 等子目录；使用 `sofa workflow list` 查看来源限定名称，列表不执行源码。具名 `options(registrar)` 与 `workspaceAccess(input)` 的类型通过主包导出，注册方法及公共保留名称见[工作流加载 Interface](../docs/decisions/workflows-interface.md)。quality 按 3.3 接入，scout/prompt 按 4.5 接入，plan 按 5.1、decompose 按 5.2、plan-decompose 按 5.3、build 的已有规格目标按 6.1、停止交付恢复按 6.2 接入；其他业务工作流随后续阶段实现。

## quality 的独立安装与调用

由人或 agent 将 `quality.ts` 与 `common/request.ts` 分别放入 `~/.sofa/workflow/` 和其 `common/` 子目录，或主工作区 `.sofa/workflows/` 中的同样布局。安装目录使用 ESM（`package.json` 声明 `"type": "module"`）；已有源码须保留和合并定制，不由主程序复制或更新。仓库内的 `link:..` 只用于开发，外部类型检查依赖按实际安装位置配置。

项目须先显式初始化，登记真实 test 命令；其他检查仅在提供不适用理由后排除。调用示例：

```sh
sofa run global:quality "验证本次改动"
sofa run project:quality ./request.md --cwd ../other-worktree
sofa run global:quality --help
sofa runs list
sofa runs show <run-id>
sofa runs logs <run-id>
```

quality 显式声明 write 访问，独占实际执行工作树。它调用宿主检查，保存请求、命令结果与日志，零模型调用，不自动 Git 提交或生成项目级正式报告。`--run-id` 可固定新 ID 或在原项目、原工作树顺序复用已有 ID；前次历史保留，本次只按本次阶段判定。CLI 的阶段、检查摘要实时呈现；完整 stdout/stderr 通过本机日志查询。Ctrl+C 请求取消并等待收尾，第二次立即升级终止；`--cancel-grace-ms` 设置本次宽限毫秒数，默认 1000，范围 0–60000。正常取消分别使用 SIGINT 的 130 或 SIGTERM 的 143，晚到取消保留已成立的完成结果；退出未知或结束未提交使用 1，保留实际结果与诊断，并在有限清理后释放文件锁。

## 调查子代理角色文件

[codex-agents/sofa_recon.toml](codex-agents/sofa_recon.toml) 提供 4.4 所需的只读调查角色模板。启用 planner/scout/decomposer 的调查委派前，由人或 agent 将它放到实际执行工作树 `.codex/agents/sofa_recon.toml`；新增工作树也须有该文件，宿主不复制或修改用户配置。模型和推理等级可按本机可用能力维护。

宿主校验名称、权限及禁止递归/调用 SOFA orchestrator skill 的声明，固定内容快照，并传入委派开关和并发上限。若工作树已有 `.agents/skills/sofa/SKILL.md`，角色文件还须增加 `[[skills.config]]`，用该文件的绝对路径和 `enabled = false` 明确禁用；所有配置的 skill 路径均使用绝对路径，避免快照改变相对路径含义。SOFA skill 的正式分发仍属后续阶段。

策略监督及实际验证边界见[agents Interface](../docs/decisions/agents-interface.md#原生调查委派监督44)。真实 Codex 的角色加载和只读效果由用户手动验证。

## scout/prompt 的独立安装与调用

由人或 agent 将 `scout.ts`、`prompt.ts`、`common/` 中相关源码及 `prompts/` 下四份 Markdown 提示词，按仓库布局放到全局 `~/.sofa/workflow/` 或主工作区 `.sofa/workflows/`。安装目录声明 ESM，并单独配置 SOFA 主包开发依赖供类型检查；主程序发布包排除这些源码，不自动安装或更新。启用调查委派时，还须按上节安装调查角色文件。

```sh
sofa run global:scout "查找配置加载入口"
sofa run project:prompt ./request.md
sofa run global:prompt "评审当前改动" --agent reviewer
sofa run project:prompt specs/search/spec.md --agent decomposer
sofa run global:prompt --help
sofa runs show <run-id>
sofa runs logs <run-id>
```

scout 以及 prompt 的 scout/reviewer 声明 read，builder（默认）和 decomposer 声明 write；访问声明约束业务能力，工作树准入统一按 [ADR 0002](../docs/adr/0002-worktree-lock-best-effort-cleanup.md) 独占。planner/documenter 及未知角色在准入前拒绝，只读工作流不能调用 builder。普通请求文件按启动目录定位，绑定只读；decomposer 将原参数视为实际执行工作树内的相对 `.md` 规格路径，不读取成请求正文，规格只读，任务输出绑定同名 `.tickets` 目录。decomposer 仅 ready 可成功，其他 outcome 必须 fail；4.5 核对角色输出与实际工件，独立 prompt 不接通任务元数据、依赖图和宿主索引登记；需要完整任务集合时使用下文的正式 decompose。

角色必须在本次调用的本机 reportDirectory 保存 `<角色>.md`，并在 artifacts 引用实际普通文件；报告缺失、空报告、工件别名或不存在均失败。scout 无发现可成功，reviewer 的正常 approved=false 可成功，角色 status=fail 保存后使阶段失败。报告、输出 JSON、turn 协议日志与交接保留在本机调用资料；独立入口不调用 documenter、不发布正式执行报告、不自动提交 Git。

`--run-id` 可顺序复用原项目、原执行工作树的记录，保留历史；同 ID 活动执行互斥，thread 续接还须符合已保存的 idle 与兼容条件。CLI 呈现调用进展及本次摘要；show/logs 查询调用、输出校验、thread、事件、父子用量和本机路径。运行中显示最近已保存事件，turn 退出后保存完整序列；原始日志在角色保护结束后落盘。未知用量明确标注，历史累计用量不作为本次用量重复统计，成本没有计费事实时显示未知。Ctrl+C、二次升级、宽限及占用释放沿用 quality 的宿主收尾合同。

## plan 的独立安装与调用

单独安装 `plan.ts`、`common/planning.ts`、`common/request.ts`、`common/role-output.ts` 与 `prompts/planner.md`，保持本目录布局；两种来源均使用 ESM package.json。主程序仍不复制工作流，更新前保留并合并定制。planner 模型与委派沿用配置继承；启用调查子代理时按上节准备实际执行树的角色文件。

```sh
sofa run global:plan "增加搜索功能" --spec-dir specs/search
sofa run project:plan ./request.md --spec specs/search/spec.md
sofa run global:plan --help
sofa runs show <run-id>
sofa runs logs <run-id>
```

新建与修订目标必选且互斥，固定为 `specs/<spec_key>/spec.md`；新建目录必须未被占用，修订文件必须在执行工作树存在。普通请求文件保持启动目录语义。write 访问独占执行树；新建工作树从所选提交取得资料，不复制主树未提交规格。规划不依赖 quality 准入、不调用 builder/documenter，不自动提交 Git。

输出结构与提示词要求规格、`reports/planner.md` 和完全一致的 `handoff/plan.md` 都真实存在且非空。规格 frontmatter 使用唯一的十进制正整数 revision；新建为 1，改动精确加一，原文不变保留原修订。工作流向 phase.call 提供 planningTarget，宿主固定目标、附加 gate，角色保护结束后登记规格，更新概览、执行树的规格导航及按工作树隔离的本机索引。具体 Interface 及失败语义见[规格规划与登记](../docs/decisions/planning-specifications-interface.md)。

planner 缺少决策仍返回 fail，合法受阻规格可登记但阶段与运行保持失败。登记、概览或索引更新失败保留实际文件、角色输出、进度和错误；show 呈现 planner 状态、规格 revision/SHA-256 及 registered/overview-written/indexed 进度。角色报告和交接副本留在本机。规划不产生实施或验收事实。

`--run-id` 可在原项目、原执行树顺序复用同一目标；改变目标或在运行之外改变已登记定义时要求新运行。更新主程序后已有数据库按已发布迁移显式维护，普通 plan 不自动升级。

SOFA 操作 skill 源码位于 [sofa](../.agents/skills/sofa/SKILL.md)，提供规划、拆分、交付、恢复、等待、观察及失败边界。由人或 agent 单独安装此目录，更新时保留定制；当前不包含完整数据库维护指南。

## decompose 的独立安装与调用

安装 `decompose.ts`、`common/decomposition.ts`、`common/role-output.ts` 和 `prompts/decomposer.md`，保持本目录布局与 ESM package.json；已有源码先核对并合并定制。主程序不自动安装工作流。启用调查委派时准备实际执行树中的调查角色文件。

```sh
sofa run global:decompose --spec specs/search/spec.md
sofa run project:decompose --spec specs/search/spec.md --cwd ../feature-tree
sofa run global:decompose --help
sofa runs show <run-id>
sofa runs logs <run-id>
```

只接受已有 `specs/<spec_key>/spec.md`，规格和任务均按实际执行工作树解析，write 访问独占执行树，规格原文只读。输出固定为 `spec.tickets/ticket-set.md` 和 `tickets/<spec_key>_<局部标识>.md`；集合及任务使用 schema_version、revision、source_spec/tickets 或 id/kind/profile/blocked_by/requirements 的 YAML 元数据。新建为 revision 1，全文改变加一，未改变保留。依赖必须引用同集合完整 ID，成员/依赖无重复，无未知依赖、自依赖和循环。

只有 success 且 ready 并通过宿主 gate 才登记；失败 outcome 和无效工件保留调用、文件和错误，不能登记为新集合。保护结束后宿主保存定义、更新规格概览及导航，再保存按项目/工作树/规格隔离的本机任务缓存；没有 Git 内机器 index.json。show 显示真实 registered/overview-written/indexed 进度；索引故障和并发文档修改使运行失败，已完成事实保留。具体字段与边界见[任务拆分 Interface](../docs/decisions/decomposition-tasks-interface.md)。

多个任务产出后退出，不调用 builder、不自动遍历或提交。已有登记的运行 ID 不再拆分；修订使用新运行并保持任务 ID/路径稳定。本片可取得定义，不提供前置任务验收、任务交付或验收签发。操作分流见 [decompose 指南](../.agents/skills/sofa/cookbooks/decompose.md)。

## plan-decompose 的独立安装与调用

安装 `plan-decompose.ts`、`common/planning.ts`、`common/decomposition.ts`、`common/request.ts`、`common/role-output.ts` 和 `prompts/planner.md`、`prompts/decomposer.md`，保持目录布局与 ESM package.json。共用源码须与入口同步更新，已有定制先核对并合并；无需同时安装 plan/decompose 的顶层入口。主程序与 skill 的安装责任沿用上文。

```sh
sofa run global:plan-decompose "增加搜索功能" --spec-dir specs/search
sofa run project:plan-decompose ./request.md --spec specs/search/spec.md
sofa run global:plan-decompose --help
sofa runs show <run-id>
sofa runs logs <run-id>
```

新建/修订、请求文件及执行工作树语义与 plan 相同，write 访问独占实际执行树；规划与拆分无需登记 quality 检查。一次运行依次记录 request、plan、decompose，规划阶段完成规格登记和索引后，将已核对的 planner 输出 specPath 交给拆分目标，再登记任务集合并 finish。直接调用共用步骤，不嵌套启动 SOFA CLI。

planner 失败或规划发布故障阻止拆分，合法受阻规格的登记不改变失败；拆分失败保留已完成规划，整体仍失败。交界取消及索引故障保留阶段、调用、文件和实际发布进度，show/logs 可分别查询。已有任务集合登记的运行 ID 在 planner 启动前拒绝，修订用新 ID；普通复用不提供发布恢复。

多任务产出后结束，不进入实施、自动提交或持续等待。操作分流见 [plan-decompose 指南](../.agents/skills/sofa/cookbooks/plan-decompose.md)，阶段证据见 [5.3 记录](../docs/implementation-sequence/stage-5.md#53-实现与验证)。

## build 的独立安装与调用

按仓库布局单独安装 build.ts、common/request.ts、common/delivery.ts、common/role-output.ts 及 prompts/builder.md、scout.md、reviewer.md、documenter.md，安装目录声明 ESM。主包和源码使用提供 6.2 恢复公开类型的同一版本；更新合并既有定制。启用 scout 调查委派时，按上节准备实际执行树的角色文件；builder/reviewer/documenter 禁用委派。主程序发布包继续排除独立源码，不自动安装。

项目须已初始化，已有规格使用无链接、非空、revision 合法的 specs/<key>/spec.md，质量配置提供真实 test 及其余适用命令；不适用项保留理由。执行树有 HEAD，已有脏改动属于检查、评审及批准后的整体提交集合。已有数据库需按实际现场核查、备份并显式维护到新迁移，普通启动不会自动升级。

```sh
sofa run global:build --spec specs/search/spec.md
sofa run project:build --spec specs/search/spec.md --cwd ../other-worktree
sofa run global:build --spec specs/search/spec.md --new-worktree
sofa runs show <run-id>
sofa runs logs <run-id>
sofa index --cwd ../other-worktree
sofa recover --run-id <run-id> --execution-id <execution-id>
sofa sync --run-id <run-id>
sofa runs resume <run-id>
sofa runs retry <run-id>
```

规格交付最多修复三轮、补验两轮；检查失败不能被 reviewer 批准覆盖。人工、规格、环境或外部阻塞保存责任与解除条件后交接退出。documenter 只写本机两份正文，宿主发布正式执行报告、概览/索引和交接副本。批准路径提交实施与正式文档，再保存范围验收及同步提交；交接不自动提交。独立输出和机器验收不进入 Git。

show 分别显示 stopped/completed、已耗预算、评审回执、发布及结束同步、提交 SHA 和范围验收。报告已发布不代表验收或运行成功。recover 只补齐已保存并验证的发布；sync 只同步确定结束事实，未知结束结果拒绝。两者从来源定位原树，不调用模型或重新 finish，保持原运行失败；概览/索引冲突保护人工修改。辅助命令遇到原树占用立即拒绝。

本片只支持已有规格目标，运行 ID 为新建。resume/retry 使用合法 stopped，在原树以新 ID 读取当前配置和源码；resume 复用有效阶段并保留预算，retry 保留改动重做实施及下游并重置预算。可选附加请求使实施及下游失效，文件按命令启动目录定位。来源历史保持原值，show 可查来源及预算。直接请求和任务目标尚不可用。取消沿用当前终端 Ctrl+C、第二次升级与占用收尾，保留实际工作树和改动。详细合同见[规格交付](../docs/decisions/specification-delivery-interface.md)，外层操作见[build 指南](../.agents/skills/sofa/cookbooks/build.md)。
