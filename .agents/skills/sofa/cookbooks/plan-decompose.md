# 从请求一次取得规格与任务集合

## 入口与目标

通过 `sofa workflow list` 和所选来源的 `sofa run global:plan-decompose --help` 或 `project:plan-decompose --help` 核对入口。安装时取同一版本的 `workflows/plan-decompose.ts`、`common/planning.ts`、`common/decomposition.ts`、`common/request.ts`、`common/role-output.ts` 和两份 `prompts/planner.md`、`prompts/decomposer.md`，保持相对布局与 ESM 声明；更新共用源码时合并已有定制。planner/decomposer 模型及调查角色沿用实际配置。

请求准备、新建/修订目标、工作树和数据库边界见 [规划操作](plan.md#请求与目标)及其安装说明。新建用未占用目录的 --spec-dir，修订用已有文件的 --spec，两者互斥。普通请求文件按启动目录读取，规格及任务属于实际执行工作树。

```sh
sofa run global:plan-decompose "增加搜索功能" --spec-dir specs/search
sofa run project:plan-decompose ./request.md --spec specs/search/spec.md
```

一次运行依次完成 request、plan、decompose；拆分使用本次已核对的规划规格，任务输出固定在同规格目录的 spec.tickets。已有任务集合登记的 ID 在 planner 启动前关闭，修订用新运行；普通复用不能恢复未完成发布。

## 等待与报告

前台启动后记录 ID，通过进程句柄等待结束。状态请求只定向查询 show/logs 后继续等待；执行期间 SOFA 拥有现场。取消由原终端 Ctrl+C 发起，第二次可升级终止。

结束后报告来源、执行树、运行 ID、整体结果，以及分别保存的规划/拆分阶段和登记进度。成功时列出规格、任务集合、稳定完整 ID 和必要依赖供后续选择；报告和协议日志保留在本机。任务元数据及 outcome 分流见 [任务拆分操作](decompose.md#等待与结果)。多任务生成后结束，不自动进入实施或提交。

planner 失败时拆分未调用；合法受阻规格可登记，但整体保持失败，交接缺失决策及解除条件。规划发布失败同样阻止下游。拆分失败时保留已成功规划的规格，分别报告成功规划和失败拆分。阶段交界取消或索引故障时列出已完成事实、实际 registered/overview-written/indexed 进度及未完成步骤，保留文件、日志和历史，等待用户继续指令。
