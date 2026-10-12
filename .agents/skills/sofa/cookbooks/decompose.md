# 从规格取得任务集合

## 安装与目标

先通过 `sofa workflow list` 和所选来源的 `sofa run global:decompose --help` 或 `project:decompose --help` 核对入口。安装本片时取同一源码版本的 `workflows/decompose.ts`、`common/decomposition.ts`、`common/role-output.ts` 和 `prompts/decomposer.md`，保持相对目录结构，放到全局或项目安装目录并声明 ESM；已有定制先核对并合并。模型和调查角色文件按实际配置保留；schema 不兼容时进入所用版本的核查、备份及已发布迁移流程，当前指南未交付完整维护操作。

选择执行工作树内已有 `specs/<spec_key>/spec.md`，通过 --spec 传入。目标输出固定到同规格目录的 spec.tickets。新建工作树只包含所选提交中的资料；规格缺失时说明工作树和起点事实，交由用户决定，不隐式搬运主树未提交定义。

```sh
sofa run global:decompose --spec specs/search/spec.md
sofa run project:decompose --spec specs/search/spec.md --cwd ../feature-tree
sofa runs show <run-id>
sofa runs logs <run-id>
```

任务修订由新运行读取已有定义；完整 ID 和路径保持稳定。已有任务集合登记记录的运行 ID 不能再次拆分，未完成发布也保留原记录，使用新运行不等于恢复或重放旧发布。

## 等待与结果

前台启动后记录运行 ID，等待进程结束；用户请求状态时定向查询 show/logs 后继续等待。等待期间由 SOFA 拥有执行树，外层 agent 不改任务、规格或代码。取消由原终端 Ctrl+C 发起，第二次可升级终止。

结束后报告来源、执行树、运行结果、outcome、任务集合及本机报告路径。成功要求 status=success、outcome=ready 和宿主 indexed；列出完整任务 ID 与必要依赖供用户选择。任务定义就绪只表示可交接，不代表已实施或验收。该入口不会自动实施、遍历任务或提交 Git。

needs_spec_revision 交接规格缺口，needs_decision 交接决策缺口，artifact_error 交接工件问题；保留真实失败并等待用户继续指令。有用工件的存在不能覆盖失败。发布故障分别报告 decomposer 调用事实、registered/overview-written/indexed 进度、错误和未完成步骤，保留现场及旧历史；外层 agent 不自动重跑模型或把缓存当成当前定义。
