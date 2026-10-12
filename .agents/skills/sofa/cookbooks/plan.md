# 形成或修订规格

## 安装与入口核对

主程序、工作流源码和 skill 分别维护。先用 `sofa workflow list` 确认来源限定入口；读取所选 `sofa run global:plan --help` 或 `project:plan --help`。实际入口以安装现场为准。

需要安装本片源码时，从当前 SOFA 源码版本取 `workflows/plan.ts`、`workflows/common/planning.ts`、`workflows/common/request.ts`、`workflows/common/role-output.ts` 和 `workflows/prompts/planner.md`，保持相对目录结构，放入全局 `~/.sofa/workflow/` 或主工作区 `.sofa/workflows/`。安装目录的 package.json 声明 type=module。已有文件先核对、保留并合并用户定制；主程序不会复制或更新这些内容。

planner 模型及运行设置通过配置 CLI 核对，保持用户选择。启用调查委派时，实际执行工作树必须有已核对的 `.codex/agents/sofa_recon.toml`；调查角色以 read-only 执行，禁用递归和 SOFA skill。若本 skill 安装在 `.agents/skills/sofa/SKILL.md`，角色 TOML 的 skills.config 用该 skill 的绝对路径与 enabled=false 明确禁用它。

已有库若提示 schema 不兼容，保留现场，进入所用源码版本的核查、备份和已发布迁移流程；plan 不自动升级数据库。当前指南没有交付完整数据库维护或交付恢复步骤。

## 请求与目标

保留原请求的范围、约束、已有决策及完成条件。工程师未给出的产品决策继续交给 planner 明确缺口。

新建选择未占用的 `specs/<spec_key>`，使用 `--spec-dir`；修订使用已有 `specs/<spec_key>/spec.md` 的 `--spec`。两者互斥，路径传给 CLI。spec_key 使用字母或数字开头，其后可用字母、数字、点、下划线和连字符。

```sh
sofa run global:plan "增加搜索功能" --spec-dir specs/search
sofa run project:plan ./request.md --spec specs/search/spec.md
```

普通请求文件按启动目录解析；规格及概览、索引按实际执行工作树解析。使用 `--cwd` 或新建工作树时保持这个区别。新树只含所选提交的资料；缺少主树未提交规格时说明原因，由用户决定起点，不隐式搬运或提交它。

同运行 ID 只能顺序复用原项目、原工作树和原规划目标。目标或已登记定义在运行之外改变时使用新运行，普通 ID 复用不代表交付恢复。

## 等待、取消与报告

前台启动后记录运行 ID，通过已有进程等待句柄等待结束。用户要求状态时定向执行 `sofa runs show <run-id>` 或 `sofa runs logs <run-id>`，回答后继续等待；没有新日志不说明失败。

取消由原前台终端 Ctrl+C 发起，第二次可升级终止。无法操作原终端时说明限制，不提供跨终端取消假象。

结束后报告实际请求、来源、工作树、运行 ID、阶段和运行结果，以及规格与本机报告路径。登记条目分别呈现 planner 状态和 registered/overview-written/indexed 进度。规划成功只表示规格可供后续工作，不代表实施、测试或验收完成，也不会自动提交 Git。

planner 缺少决策可保存并登记合法受阻规格；调用、阶段和运行仍失败，交接说明缺失输入、影响及解除条件。工件存在或索引完成都不能将它改写为成功，更不能自行启动实施。登记或文档更新失败时保留文件、原输出及可查询进度，报告未完成步骤。
