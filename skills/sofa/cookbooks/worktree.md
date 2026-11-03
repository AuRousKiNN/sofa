# 创建工作树

仅在用户明确要求创建工作树时执行此流程。创建与启动工作流是两个独立操作。

1. 核对 `sofa --help` 和 `sofa worktree create --help`。确认用户指定的来源 checkout、分支名及目标路径；未指定来源时使用当前目录。
2. 读取来源 checkout 的 `sofa.json`，确认 `project` 有效且非 `null`，并配置了 `worktree.create`。该项目命令须能独立运行，在来源工作区根目录接受完整的 `{branch}` 和 `{path}` 参数。来源是否干净、分支和目标是否可用、提交起点及环境准备由项目命令决定。
3. 执行 `sofa worktree create <branch> [--cwd <source>] [--path <target>]`。默认目标位于 Git 主工作树同级的 `<project>-worktrees/<branch>`；相对 `--path` 以来源工作区根目录解析。项目标识含 `/` 时必须显式指定目标。SOFA 从来源根目录调用命令，随后核对目标的 Git 工作树登记、仓库和分支。
4. SOFA 保留并校验目标已有的 `sofa.json`；目标没有配置且来源配置被 Git 忽略时，从来源复制。只有目标配置有效且项目标识相同才报告 `ready`。失败时报告步骤与目标路径，保留现场供项目自行处理。创建本身不启动工作流或写入运行历史；仅在用户同时要求时，再从新 checkout 进入[运行工作流](run.md#选择入口)。

## 并行运行

同一仓库的主工作树与关联工作树、两棵关联工作树均可并行运行 `sofa build`。从各自 checkout 启动，或用 `--cwd` 指定目标；每个工作区独立读取自己的 `sofa.json`，同一真实工作区由一次运行独占。

项目负责隔离质量检查使用的外部资源。例如，为两个工作树分别配置 `shop_test_a`、`shop_test_b` 测试数据库，让测试服务监听端口 `0` 申请空闲端口。

同一份 SOFA 运行历史中，相同 `project` 的工作区归入同一项目。分别记录各次运行 ID，通过[观测与恢复](run.md#观测与恢复)中的 `sofa show <run-id>` 和 `sofa logs <run-id>` 核对各自工作区、实现验收、提交与检查日志。
