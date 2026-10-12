# 交付已有规格与文档恢复

## 准备并启动

通过 workflow list 和所选来源 build --help 核对安装，使用同一版本的主程序、build 入口、common/delivery.ts、common/role-output.ts 与四份角色提示词，保留 ESM 及定制。完整安装边界见[工作流说明](../../../../workflows/README.md#build-的独立安装与调用)。核对有效质量配置、执行树和本树 specs/<key>/spec.md；新树仅含所选提交中的资料。缺少规格、质量命令或需要人决定的执行起点时，先整理缺项。已有数据库不兼容时保留现场并报告所需维护，完整数据库维护指南随后续阶段提供。

本版只执行已有规格目标，用新运行 ID。保留用户指定来源、树、模型和推理等级。已有脏改动属于批准后的整体提交；若用户尚未指定应交付的规格或起点，先明确目标再启动。

```sh
sofa run global:build --spec specs/search/spec.md
sofa run project:build --spec specs/search/spec.md --cwd ../other-worktree
```

前台启动一次，记录 ID 和现场，通过进程句柄等待结束；状态请求定向查询 show/logs 后继续等待。运行期间由 SOFA 拥有现场，外层 agent 不并行修复业务代码。取消由原终端 Ctrl+C 请求，第二次可升级终止。

## 结果与交接

结束后用 show/logs 汇总整体结果及真实阶段、检查、评审回执、修复/补验预算、正式报告、两次 Git 收尾、范围验收和占用状态。角色成功、published、范围验收通过和运行成功分别报告；即使最终失败，也保留已确定的报告或验收事实。

人工/规格/环境/外部阻塞及预算耗尽报告责任方、依据、解除条件和后续操作，保持失败交接并等待用户继续指令。角色、工件、权限、检查、运行时和发布失败同样保留现场与原始错误。用户明确要求继续或重做时，按[交付恢复操作](recovery.md)使用 runs resume/retry。原失败、发布和验收事实保持原值，不通过复用 ID 代替恢复。

## 文档辅助操作

用户授权补齐发布时，先查询来源 show，确认 execution ID、原树和实际进度。没有经过验证的 prepared 内容时 recover 拒绝，未知结束事实 pending_finish 时 sync 拒绝；报告缺失或冲突需要保留并交接。

```sh
sofa index --cwd ../other-worktree
sofa recover --run-id <run-id> --execution-id <execution-id>
sofa sync --run-id <run-id>
```

index 重建本树索引并提示未完成项；recover 补齐已验证报告、概览、索引及本机交接副本；sync 同步确定结束事实，批准路径可完成已验证正式报告/概览/索引的剩余文档同步提交。它们从来源定位原树，持有独占占用，不调用模型、重新 finish 或补签缺失任务验收，也不改写来源运行失败。完成后复查进度、文件、验收和必要提交，报告实际补齐步骤。遇到占用、异内容历史报告或人工修改冲突时停止，保留双方内容并等待明确处理。
