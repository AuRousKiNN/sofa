# 创建工作树

仅在用户明确要求创建工作树时执行此流程。创建与启动工作流是两个独立操作。

1. 核对 `sofa --help` 和 `sofa worktree create --help`，确认当前安装版本支持该命令；在源码仓库中可构建后使用 `node dist/main.js`。确定用户指定的来源 checkout、分支名及目标路径，保留其原样；未指定来源时使用当前目录。
2. 读取来源 checkout 的 `sofa.json`，确认 `project` 有效且非 `null`。检查 Git 工作区干净，包括普通未跟踪文件；确认分支可新建。默认目标位于 Git 主工作树同级的 `<project>-worktrees/<branch>`，分支名中的斜杠保留为目录层级。从子工作树发起时，默认位置仍由主树决定，起点为来源 checkout 的 HEAD。用户指定 `--path` 时，绝对路径直接使用，相对路径以来源工作树根目录解析；`project` 含 `/` 时必须指定 `--path`。
3. 执行 `sofa worktree create <branch> [--cwd <source>] [--path <target>]`。命令会在创建前校验配置、工作区、分支和目标；目标须不存在或为空目录，并且可写、未登记为 Git 工作树。跟踪的 `sofa.json` 随提交检出，被 Git 忽略的本地配置从来源复制。若配置了 `worktree.afterCreate`，命令在新树根目录执行一次初始化；其命令与参数直接传给进程，不经过 shell 展开。
4. 读取命令结果。成功时报告 `status: ready`、新工作树绝对路径、分支和来源；创建本身不启动工作流，也不写入运行历史。前置校验失败时报告原因；配置复制或初始化失败时报告失败步骤与目标路径，并说明已创建的工作树和分支会保留，供用户在现场继续处理。仅在用户同时要求启动工作流时，再从新 checkout 进入[运行工作流](run.md#选择入口)。

`worktree.afterCreate` 可使用 `SOFA_SOURCE_CHECKOUT`、`SOFA_MAIN_WORKTREE` 和 `SOFA_NEW_WORKTREE` 三个绝对路径环境变量。需要项目特定的环境复制或依赖安装时，先配置该命令，再创建工作树。
