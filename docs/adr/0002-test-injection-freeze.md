# 测试注入与真实进程临界区冻结

并发与收尾测试不在 Module 内埋测试钩子，而是通过 `NODE_OPTIONS=--import` 把
`scripts/fixtures/background-control.ts` 与 `scripts/fixtures/cleanup-failure.ts`
注入真实 CLI 与后台进程，替换 `fs`、`child_process`、`node:sqlite` 的同步内建
接口，按工件名在系统调用上定位临界区：命中后写入 `<path>.ready`（含 PID）并以
`Atomics.wait` 自旋，测试确认冻结状态、布置并发方，再写 `<path>.release` 放行。
这使锁竞争、迟到通知、发布竞争等交错可以确定性重演，替代不可靠的 sleep 等待。

替换发生在内建模块对象上，必须调用 `syncBuiltinESMExports()` 才能对 ESM 视角
的 `import fs from 'node:fs'` 生效；两个夹具各自维持这一调用。

## 工件命名合同

夹具识别临界区依赖的工件名提取为 `src/modules/history/artifacts.ts` 的常量
（`.state.lock`、`state.json`、`report.json`、`.executor.<lease>.lock`、
`.<name>.<uuid>.tmp`、`host-completed[.<executionId>].json`），由 history 的
`index.ts` 公开导出，主程序内部与夹具、harness、测试断言同源引用。该文件保持
零依赖，夹具在 Node 类型剥离下直接加载源码 TS；重命名这些工件会在
`tsc --noEmit` 与 ESM 具名导入解析处立即报错，而不是以“等待后台状态超时”
远离根因的方式失败。

切分线在“暂停点依赖且 history 单独拥有的名字”：`sofa.db`、`runs/`、`retro`
目录名横跨 history、execution、background、retro 多个模块的字面量，集中它们
是独立的布局决定；且这些名字即使漂移，夹具也只会在 ready 握手处超时，属于
响亮失败。`retro/index.ts` 的工件诊断消息同样引用 `reportFileName`。

## 仍由本决定约束的耦合

- **同步接口形态**：注入只包裹同步内建（`openSync`、`closeSync`、`linkSync`、
  `renameSync`、`lstatSync`、`mkdirSync`、`DatabaseSync.prototype.close`）。
  相关实现改用 `fs/promises` 或异步句柄会令注入失配，表现为 ready 超时；
  重构锁或发布机制前先核对夹具拦截点。
- **描述符假设**：`background-control.ts` 的迟到通知场景按 `closeSync(3)`
  关闭执行锁句柄，依赖进程当前的 fd 分配顺序。
- **入口与命令名**：夹具按 `background-main`、`supervisor` 的文件名与
  `argv[2]` 命令名区分进程角色；重命名入口或命令需同步夹具。

架构检查为此增加窄例外：`scripts/` 工程脚本可导入 Module 内部文件（如命名
合同叶子）；主程序与 Module 之间的边界规则不变，仍只能经各 `index.ts`。

## 拒绝的选项

- **只写文档不改代码**：重命名仍会静默解除注入，测试失败信息远离根因。
- **显式测试缝（env 门控暂停钩子）**：钩子进入生产代码并需穿越 Module 边界，
  与既有 Module 边界约定冲突最重。
- **夹具改为导入 dist**：类型检查与 lint 依赖先完成构建，干净检出上不稳定。

## 影响范围

| 位置                  | 变化                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| src/modules/history   | 新增零依赖 `artifacts.ts` 命名合同；`background.ts`、`completion.ts` 去除字面量并由 `index.ts` 公开导出 |
| src/modules/retro     | 工件诊断消息引用 `reportFileName`                                                                       |
| scripts/fixtures      | 两夹具按常量构造拦截匹配；harness 读取 `state.json`/`report.json` 同源化                                |
| scripts（测试与检查） | `background-claims`、`retro` 断言引用常量；架构检查允许 scripts/ 深挖 Module 内部                       |
