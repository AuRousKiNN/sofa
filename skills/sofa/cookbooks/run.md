# 运行、观测与恢复

## 选择入口

核对所选命令的 `--help`，按请求确定 checkout 和输入。

| 意图           | 命令                         | 输入                               |
| -------------- | ---------------------------- | ---------------------------------- |
| 形成规格       | `sofa plan "指令"`           | 需求、GitHub 仓库和 tracker 上下文 |
| 规划并拆分任务 | `sofa plan-decompose "指令"` | 需求与 GitHub 仓库上下文           |
| 拆分任务       | `sofa decompose "指令"`      | 规格 issue 引用和拆分要求          |
| 实施工作       | `sofa build "指令"`          | 实施要求及相关 issue 引用          |
| 调查问题       | `sofa scout "指令"`          | 问题及调查上下文                   |
| 整组质量检查   | `sofa quality`               | 当前配置中的全部检查               |

这些入口接受 `--cwd <path>`，默认当前目录，不向父目录搜索配置。除 quality 外，指令不能为空。规格与任务使用 GitHub issue 引用，不添加本地 `--spec`、`--ticket` 或 `--target` 参数。

按 [调度边界](../SKILL.md#调度边界)原样传递用户指令。例如用户输入 `plan-decompose docs/local/director-design 只关注后端，不含剧本`，执行 `sofa plan-decompose "docs/local/director-design 只关注后端，不含剧本"`，保留原始路径和措辞。

需求正文、GitHub 仓库及 tracker 上下文由工作流中的角色从用户引用、AGENTS.md 与 Git remote 读取。调度 agent 仅在缺少启动所需信息时向用户澄清。

## 启动与等待

并行运行多个工作树时，先按[并行运行](worktree.md#并行运行)核对各自配置和外部资源隔离。

1. 读取目标 checkout 的 `sofa.json`，确认 quality 已按仓库配置。需要初始化时转到[初始化项目](setup.md)。
2. 启动前台命令，记录输出中的运行 ID，等待命令结束；用户要求状态时查询相关运行。
3. 用户要求取消时，向当前进程发送取消信号，等待 SOFA 完成收尾，再报告实际结果。
4. 命令结束后结合摘要报告运行 ID、checkout、issue 引用、检查、提交、审查、验收及错误；中断时说明恢复命令。

进度写入 stderr，最终摘要与查询结果使用 JSON。退出 0 表示满足相应工作流成功条件；1 表示未通过、技术中断或 checkout 竞争；2 表示输入或配置拒绝；取消可能返回 130 或 143。独立 quality 的 acceptance 为 unknown，应根据检查结果报告是否通过。

## 观测与恢复

按需要选择查询范围：

- `sofa runs [--cwd <path>]`：查看全局或指定 checkout 的运行。
- `sofa show <run-id>`：查看阶段、尝试、角色输出、检查、提交和错误。
- `sofa logs <run-id>`：列出日志引用；用 `--command <id> --stream stderr --offset <bytes> --limit <bytes>` 读取所需片段。
- `sofa web`：用户需要页面观测时启动本机只读服务，默认监听 `127.0.0.1:4317`。停止页面服务不会停止工作流。

技术中断且用户授权继续时，先读取 show，确认原 checkout 可用、已完成阶段适用于当前代码和 issue，再运行 `sofa resume <run-id>` 并等待结束。resume 使用原运行 ID 和当前配置。

build 已保存验收结果但没有与最后一次执行匹配的成功收尾记录时，排除资源收尾或记录发布故障后，仍可用原 ID resume，复用已完成阶段并重新收尾。即使数据库显示 completed 或修复额度耗尽也适用；这次恢复不增加业务修复轮次，成功后可按原 ID 请求 retro。已有匹配收尾记录的 build、其他工作流已完成或修复额度耗尽、以及需要重做已完成阶段时，应按用户意图新建运行。

GitHub 发布中断先核对已发布的 issue，依据授权补齐，避免重复发布。输入拒绝时可在已有授权范围内修正调用参数；涉及用户配置或工作区内容的变更按相应请求处理。

历史中的 running 仅表示结束尚未确认，不能据此断言进程仍活跃。最终报告区分已观察事实与未知结果，并给出原运行的定位方式。
