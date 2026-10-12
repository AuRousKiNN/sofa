# 独立工作流源码

`quality.ts` 是首条可运行的业务工作流，执行 engineer/request 和 code/quality 两个阶段，全部适用检查通过后显式 finish。`common/request.ts` 校验单个非空请求，存在的文件按启动目录读取，否则按文本处理；空文件或读取错误记录原因并返回 2。`probe.ts` 继续用于源码加载、共用模块更新和主包类型解析；其余业务入口随后续阶段实现。

目录声明 ESM；工作流使用宿主传入的能力，通过 `import type` 引用主包类型。仓库开发时在根目录执行 `pnpm install` 建立 `sofa` 的本地开发依赖链接，根目录的检查脚本会检查这里的源码。安装到外部目录时，按需将已安装版本的 SOFA 主包作为开发依赖；仅全局安装 CLI 不会使本地类型自动可见。运行探针会移除主包链接，再验证类型导入已擦除，运行时仍可加载源码。

实际流程与共用源码由人或 agent 单独安装维护，主包不承担复制或更新。tsx 负责运行时加载；类型检查使用本目录的独立 tsconfig，不由 tsx 执行。

2.4 已实现宿主 workflows Module。实际入口为安装目录顶层的 `.ts` 文件，共用源码置于 `common/` 等子目录；使用 `sofa workflow list` 查看来源限定名称，列表不执行源码。具名 `options(registrar)` 与 `workspaceAccess(input)` 的类型通过主包导出，注册方法及公共保留名称见[工作流加载 Interface](../docs/decisions/workflows-interface.md)。probe 仍是阶段 0 的独立技术探针，quality 已按 3.3 接入公开宿主上下文，其余业务工作流随后续阶段接入。

## quality 的独立安装与调用

由人或 agent 将 `quality.ts` 与 `common/request.ts` 分别放入 `~/.sofa/workflow/` 和其 `common/` 子目录，或主工作区 `.sofa/workflows/` 中的同样布局。安装目录使用 ESM（`package.json` 声明 `"type": "module"`）；已有源码须保留和合并定制，不由主程序复制或更新。仓库内的 `link:..` 只用于开发，外部类型检查依赖按实际安装位置配置。

项目须先显式初始化，登记真实 test 命令；其他检查仅在提供不适用理由后排除。调用示例：

```sh
sofa run global:quality "验证本次改动"
sofa run project:quality ./request.md --cwd ../other-worktree
sofa run global:quality --help
sofa runs list
sofa runs show <run-id>
sofa runs logs <run-id>
```

quality 显式声明 write 访问，独占实际执行工作树。它调用宿主检查，保存请求、命令结果与日志，零模型调用，不自动 Git 提交或生成项目级正式报告。`--run-id` 可固定新 ID 或在原项目、原工作树顺序复用已有 ID；前次历史保留，本次只按本次阶段判定。CLI 的阶段、检查摘要实时呈现；完整 stdout/stderr 通过本机日志查询。Ctrl+C 请求取消并等待收尾，第二次立即升级终止；`--cancel-grace-ms` 设置本次宽限毫秒数，默认 1000，范围 0–60000。正常取消分别使用 SIGINT 的 130 或 SIGTERM 的 143，晚到取消保留已成立的完成结果；退出未知或结束未提交使用 1 并保留占用。

## 调查子代理角色文件

[codex-agents/sofa_recon.toml](codex-agents/sofa_recon.toml) 提供 4.4 所需的只读调查角色模板。启用 planner/scout/decomposer 的调查委派前，由人或 agent 将它放到实际执行工作树 `.codex/agents/sofa_recon.toml`；新增工作树也须有该文件，宿主不复制或修改用户配置。模型和推理等级可按本机可用能力维护。

宿主校验名称、权限及禁止递归/调用 SOFA orchestrator skill 的声明，固定内容快照，并传入委派开关和并发上限。若工作树已有 `.agents/skills/sofa/SKILL.md`，角色文件还须增加 `[[skills.config]]`，用该文件的绝对路径和 `enabled = false` 明确禁用；所有配置的 skill 路径均使用绝对路径，避免快照改变相对路径含义。SOFA skill 的正式分发仍属后续阶段。

策略监督及实际验证边界见[agents Interface](../docs/decisions/agents-interface.md#原生调查委派监督44)。真实 Codex 的角色加载和只读效果由用户手动验证；scout/prompt 正式入口在 4.5 接入。
