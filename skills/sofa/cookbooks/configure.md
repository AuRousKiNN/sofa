# 调整配置

读取目标 checkout 的 `sofa.json` 和用户要求，保留未涉及的设置。缺少文件且用户要求初始化时，转到[初始化项目](setup.md)。

## 更新 sofa.json

更新 `sofa.json` 时，先临时备份，再用 `sofa setup` 重新生成，将备份中仍兼容的设置全部回填，核对成功后删除备份；失败时保留备份以便恢复。

## 配置范围

| 字段              | 用途与约束                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `version`         | 当前为 `1`                                                                               |
| `defaults`        | 通用 `model`、`reasoningEffort`、`promptFile`、`subagents`                               |
| `roles`           | planner、decomposer、builder、reviewer、scout、retro 的字段覆盖；未覆盖字段继承 defaults |
| `quality`         | 非空检查数组；每项提供 name、command，可配置 args、cwd、timeoutMs，检查名唯一            |
| `maxRepairRounds` | 初次实施之外的业务修复轮数，非负整数                                                     |
| `protectedPaths`  | checkout 内的相对文件或目录路径，不解释 glob                                             |

`reasoningEffort` 支持 minimal、low、medium、high、xhigh。`promptFile` 指向 checkout 内实际存在的相对文件，`null` 与省略相同；没有提示词覆盖时使用内置提示词。模型标识沿用用户选择，实际可用性由本机 Codex 调用核对。

`subagents` 控制是否允许使用子 agent，只接受布尔值，角色设置覆盖 defaults，默认 `true`。修改对新运行或 resume 后继续执行的部分生效；retro 的快照例外见下文。

`roles.retro` 在工作流启动前按角色规则校验，未指定时继承 defaults 并使用内置提示词。后台复盘固定使用原运行首次执行时保存的角色设置与提示词正文，以便保持本次复盘依据的配置稳定。修改当前配置、修改或删除提示词文件，以及 resume 读取新配置，都不会改变既有运行的复盘快照。旧运行缺少必要快照时，请求复盘会明确报错，查询仍可使用。

quality 通过 command 和 args 直接启动进程，shell 语法需显式使用 shell。cwd 默认 `.`，必须是 checkout 内存在的目录；timeoutMs 为正整数，`null` 或省略表示不限时。args 默认 `[]`。

每条 quality 可配置 `passWhen` JavaScript 表达式，读取 `result`、`stdout`、`stderr` 并严格返回布尔值决定通过与否，省略或为 `null` 时按退出码 0 判断，表达式错误或超时及命令技术异常均中断。

## 修改流程

1. 将用户要求映射到具体字段。提示词覆盖先读取对应文件，路径保持相对 checkout。
2. 涉及 `worktree.create` 或创建脚本时，先按[配置创建脚本](worktree.md#配置创建脚本)处理重要决策，等待适用的未决事项全部确定后修改；其他用户已经明确指定的配置直接修改。需要根据仓库推荐 quality 时，按[初始化项目](setup.md)中的仓库检查与确认步骤处理，确认具体推荐后写入。
3. 检查 JSON、字段、路径和命令，保留其他配置及用户已有修改。报告改动及生效范围：新运行或 resume 使用当前配置，已完成部分不会重新执行；既有运行的 retro 继续使用首次执行快照。

核对配置字段、命令和工作目录。整组 quality 由交付工作流执行。用户授权运行交付任务后，从该次运行的 quality 阶段报告实际检查结果。
