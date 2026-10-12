# 继续或重做停止的规格交付

## 选择并核对来源

用户明确要求继续时使用 resume，明确要求重新实施时使用 retry；已有授权不再确认同一个动作。先用 runs show 核对来源 ID、global/project:build、原项目/执行树、规格路径、stopped、预算和未关闭义务。缺少合法 stopped、未知检查点版本、running、completed 或非交付入口时，报告拒绝及现场，不修改数据库来制造可恢复状态。

核对主程序和来源 build 入口、common/request.ts、common/delivery.ts、角色输出与提示词是否提供当前恢复接口，合并保留用户定制。恢复读取当前配置和源码，保持用户选定的模型及等级；缺少真实质量能力时报告缺口。目标固定为原树及原规格，不能用 --cwd、新工作树或普通 ID 复用绕过恢复。

## 启动、等待和报告

```sh
sofa runs resume <source-run-id>
sofa runs retry <source-run-id>
sofa runs resume <source-run-id> --run-id <new-run-id> "本次附加实施指令"
sofa runs retry <source-run-id> --run-id <new-run-id> ./recovery-request.md
```

附加请求文件按命令启动目录定位。resume 保留有效阶段与已耗预算；retry 保留业务改动，重跑 builder 及下游、重置预算。附加实施指令使实施及下游失效，resume 预算仍保留。resume 的复用不证明代码、模型和质量命令与旧运行完全相同；需要重新实施及执行当前检查时使用 retry。

前台启动一次，记录新 ID 和来源 ID，等待实际进程结束。SOFA 拥有业务现场；外层 agent 等待，状态请求定向查询，当前终端 Ctrl+C 取消，第二次升级。合法 stopped 不代替资源准入；占用冲突时保留现场，不自动清理遗留进程或占用。

结束后查询新 ID 的 show/logs，报告恢复模式、原树、实际复用/失效及重跑阶段、预算、保留义务、本次发布、提交、范围验收和运行结果。复用调用/检查仍指向来源事实，完整旧日志用来源 ID 查询。新运行再次失败时收集必要证据并停止外层编排，等待用户明确继续；只有实际保存的新 stopped 才可作为后续恢复来源。

文档引用缺失或冲突保留原内容并报告，不能代调用兜底 documenter。只补已验证发布或同步确定结束事实时，使用[文档辅助操作](build.md#文档辅助操作)中的 recover/sync；它们与新建业务恢复运行分别处理。来源历史、业务改动和已确定验收保持原值。
