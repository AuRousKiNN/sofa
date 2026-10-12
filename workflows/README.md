# 独立工作流源码

`quality.ts` 执行 engineer/request 和 code/quality 两个阶段，全部适用检查通过后显式 finish；`scout.ts` 与 `prompt.ts` 执行请求记录和单角色调用，结构、报告及工件核对通过后 finish。`common/request.ts` 校验单个非空请求，存在的文件按启动目录读取，否则按文本处理；空文件或读取错误记录原因并返回 2。`common/roles.ts` 管理独立角色输入、目标绑定和工件核对，`common/role-output.ts` 维护角色输出结构与运行时校验。`probe.ts` 继续用于源码加载、共用模块更新和主包类型解析。

目录声明 ESM；工作流使用宿主传入的能力，通过 `import type` 引用主包类型。仓库开发时在根目录执行 `pnpm install` 建立 `sofa` 的本地开发依赖链接，根目录的检查脚本会检查这里的源码。安装到外部目录时，按需将已安装版本的 SOFA 主包作为开发依赖；仅全局安装 CLI 不会使本地类型自动可见。运行探针会移除主包链接，再验证类型导入已擦除，运行时仍可加载源码。

实际流程与共用源码由人或 agent 单独安装维护，主包不承担复制或更新。tsx 负责运行时加载；类型检查使用本目录的独立 tsconfig，不由 tsx 执行。

2.4 已实现宿主 workflows Module。实际入口为安装目录顶层的 `.ts` 文件，共用源码置于 `common/` 等子目录；使用 `sofa workflow list` 查看来源限定名称，列表不执行源码。具名 `options(registrar)` 与 `workspaceAccess(input)` 的类型通过主包导出，注册方法及公共保留名称见[工作流加载 Interface](../docs/decisions/workflows-interface.md)。probe 是阶段 0 的技术探针，quality 按 3.3 接入，scout/prompt 按 4.5 接入，plan 按 5.1 接入；其他业务工作流随后续阶段实现。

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

quality 显式声明 write 访问，独占实际执行工作树。它调用宿主检查，保存请求、命令结果与日志，零模型调用，不自动 Git 提交或生成项目级正式报告。`--run-id` 可固定新 ID 或在原项目、原工作树顺序复用已有 ID；前次历史保留，本次只按本次阶段判定。CLI 的阶段、检查摘要实时呈现；完整 stdout/stderr 通过本机日志查询。Ctrl+C 请求取消并等待收尾，第二次立即升级终止；`--cancel-grace-ms` 设置本次宽限毫秒数，默认 1000，范围 0–60000。正常取消分别使用 SIGINT 的 130 或 SIGTERM 的 143，晚到取消保留已成立的完成结果；退出未知或结束未提交使用 1 并保留占用。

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

scout 以及 prompt 的 scout/reviewer 声明 read，允许业务只读共享；builder（默认）和 decomposer 声明 write。planner/documenter 及未知角色在准入前拒绝，只读工作流不能调用 builder。普通请求文件按启动目录定位，绑定只读；decomposer 将原参数视为实际执行工作树内的相对 `.md` 规格路径，不读取成请求正文，规格只读，任务输出绑定同名 `.tickets` 目录。decomposer 仅 ready 可成功，其他 outcome 必须 fail；4.5 核对角色输出与实际工件，任务元数据、依赖图和宿主索引发布留待阶段 5，不宣称任务集合已经发布或验收。

角色必须在本次调用的本机 reportDirectory 保存 `<角色>.md`，并在 artifacts 引用实际普通文件；报告缺失、空报告、工件别名或不存在均失败。scout 无发现可成功，reviewer 的正常 approved=false 可成功，角色 status=fail 保存后使阶段失败。报告、输出 JSON、turn 协议日志与交接保留在本机调用资料；独立入口不调用 documenter、不发布正式执行报告、不自动提交 Git。

`--run-id` 可顺序复用原项目、原执行工作树的记录，保留历史；同 ID 活动执行互斥，thread 续接还须符合已保存的 idle 与兼容条件。CLI 呈现调用进展及本次摘要；show/logs 查询调用、输出校验、thread、事件、父子用量和本机路径。运行中显示最近已保存事件，turn 退出后保存完整序列；原始日志在角色保护结束后落盘。未知用量明确标注，历史累计用量不作为本次用量重复统计，成本没有计费事实时显示未知。Ctrl+C、二次升级、宽限及占用释放沿用 quality 的宿主收尾合同。

## plan 的独立安装与调用

单独安装 `plan.ts`、`common/request.ts`、`common/role-output.ts` 与 `prompts/planner.md`，保持本目录布局；两种来源均使用 ESM package.json。主程序仍不复制工作流，更新前保留并合并定制。planner 模型与委派沿用配置继承；启用调查子代理时按上节准备实际执行树的角色文件。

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

5.1 的 SOFA 操作 skill 源码位于 [sofa](../.agents/skills/sofa/SKILL.md)，仅交付规划、等待、观察及失败边界。由人或 agent 单独安装此目录，更新时保留定制；当前不包含完整数据库维护、任务或交付恢复指南。
