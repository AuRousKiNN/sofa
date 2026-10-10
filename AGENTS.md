## Agent skills

### Issue tracker
个人项目，不使用任务跟踪器。见 docs/agents/issue-tracker.md。

### Domain docs
采用单一上下文布局。见 docs/agents/domain.md。

### 代码规范
编写或修改 TypeScript、测试、构建及检查配置前，读取 [代码规范](docs/agents/coding.md)，执行与当前任务相关的规则。

### 架构规范
新增 Module、调整职责、跨 Module 调用、公开 Interface 或持久化操作前，读取 [基座代码架构](docs/adr/0001-foundation-module-architecture.md)。
涉及具体业务行为时，沿 [决策地图](docs/sofa-plan.md) 查阅对应决策。变更与既有决策冲突时，明确说明冲突及理由，并同步相关决策文档。
