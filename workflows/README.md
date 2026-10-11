# 独立工作流源码

当前 `probe.ts` 只验证源码加载、共用模块更新和主包类型解析，不是正式业务工作流。完整执行上下文及九个业务入口随后续阶段实现。

目录声明 ESM；工作流使用宿主传入的能力，通过 `import type` 引用主包类型。仓库开发时在根目录执行 `pnpm install` 建立 `sofa` 的本地开发依赖链接，根目录的检查脚本会检查这里的源码。安装到外部目录时，按需将已安装版本的 SOFA 主包作为开发依赖；仅全局安装 CLI 不会使本地类型自动可见。运行探针会移除主包链接，再验证类型导入已擦除，运行时仍可加载源码。

实际流程与共用源码由人或 agent 单独安装维护，主包不承担复制或更新。tsx 负责运行时加载；类型检查使用本目录的独立 tsconfig，不由 tsx 执行。

2.4 已实现宿主 workflows Module。实际入口为安装目录顶层的 `.ts` 文件，共用源码置于 `common/` 等子目录；使用 `sofa workflow list` 查看来源限定名称，列表不执行源码。具名 `options(registrar)` 与 `workspaceAccess(input)` 的类型通过主包导出，注册方法及公共保留名称见[工作流加载 Interface](../docs/decisions/workflows-interface.md)。当前 probe 仍是阶段 0 的独立技术探针，完整宿主上下文及业务工作流随后续运行阶段接入。
