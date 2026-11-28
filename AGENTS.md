## Agent skills

阅读或修改 `.ts`、`.tsx` 文件前，加载并遵循 `typescript-best-practices` skill。

### 规则与强制手段

| 规则 | 要求 | 强制手段 |
| --- | --- | --- |
| 后端 Module 边界 | 跨 Module 仅经 `src/modules/<name>/index.ts` 导入，严守依赖表与无环约束 | `scripts/architecture.ts`（`check:architecture`） |
| 前端 5 层架构 | 按 `api`→`domain`→`router`/`state`/`ui`→`features`→`pages` 单向依赖、经 `index.ts` 导出；`features/*/*.tsx` 纯视图不直导 `api`/`router`/`state` | `scripts/frontend-architecture.ts`（`check:architecture`） |
| ESLint 零警告与测试纪律 | 零警告；用 Zod/守卫/`satisfies` 替代未校验 `as`/尖括号/`!`，用 `role`/`aria-*`/`data-*` 替代 Tailwind 类名断言，测试复用 `scripts/fixtures/web-test-harness.ts`（不直导 `esbuild`/`happy-dom`/`node:vm`/`react-dom`） | `eslint.config.js`（`--max-warnings 0`） |
| 门禁检查 | 本地提交前过静态门禁，交付前过含测试的全量门禁 | `.githooks/pre-commit` / `pnpm run check` |
| Issue 唯一权威源 | 生成规格、拆分任务或维护 issue 时以 GitHub Issue 为唯一源，沿用现有标签与工作流 | 人工判断 |
| 领域术语与行为变更 | 改术语同步 `GLOSSARY.md`；调整持久化、工作流、恢复、Web 观测、文件保护或 Git 行为时沿用既有契约，修改既有决定同步文档与测试并说明理由 | 人工判断 |

### Domain docs

- 修改领域术语时更新 `GLOSSARY.md`；记录架构决策时保留决定、理由与影响范围。
- 改动后台角色与收尾（`0001`）、冻结夹具与工件命名（`0002`）、项目归属与 Web 导航（`0003`）、worktree 创建（`0004`）、quality 证据交接（`0005`）或审查基准 SHA（`0006`）前，先读对应 `docs/adr/` 文档。
