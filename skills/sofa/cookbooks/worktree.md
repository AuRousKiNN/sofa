# 创建工作树

仅在用户明确要求创建工作树时执行此流程。创建与启动工作流是两个独立操作。

1. 核对 `sofa --help` 和 `sofa worktree create --help`。确认用户指定的来源 checkout、分支名及目标路径；未指定来源时使用当前目录。
2. 读取来源 checkout 的 `sofa.json`，确认 `project` 有效且非 `null`，并配置了 `worktree.create`。该项目命令须能独立运行，在来源工作区根目录接受完整的 `{branch}` 和 `{path}` 参数。来源是否干净、分支和目标是否可用、提交起点及环境准备由项目命令决定。
3. 执行 `sofa worktree create <branch> [--cwd <source>] [--path <target>]`。默认目标位于 Git 主工作树同级的 `<project>-worktrees/<branch>`；相对 `--path` 以来源工作区根目录解析。项目标识含 `/` 时必须显式指定目标。SOFA 从来源根目录调用命令，随后核对目标的 Git 工作树登记、仓库和分支。
4. SOFA 保留并校验目标已有的 `sofa.json`；目标没有配置且来源配置被 Git 忽略时，从来源复制。只有目标配置有效且项目标识相同才报告 `ready`。失败时报告步骤与目标路径，保留现场供项目自行处理。创建本身不启动工作流或写入运行历史；仅在用户同时要求时，再从新 checkout 进入[运行工作流](run.md#选择入口)。
