# 参考提示词

来源：用户选定的 [mattpocock/skills](https://github.com/mattpocock/skills) 仓库 `skills/engineering/`，采集日期 2026-10-17，参考 checkout HEAD `49dd158d1076134a641b33efb035946536778336`。许可见 [LICENSE](../guides/LICENSE)。

planner、decomposer、builder、reviewer 分别取自 to-spec、to-tickets、implement、code-review 的正文。SOFA 适配输入指令、直接 GitHub 发布、针对性测试、宿主检查与提交、固定审查基准和结构化结果；保留规格模板、纵向切片与 expand–contract、TDD 方法、双子 agent 审查及完整 smell baseline。

reviewer 主线程核对固定基准和待审提交，按配置并行派发或在当前线程完成 Standards 与 Spec。Standards 自行读取仓库规范和随包的 [smell baseline](../guides/smell-baseline.md)，Spec 直接读取显式需求引用。两轴审查累计差异并按需读取当轮质量证据引用的日志，分别返回 400 词以内的报告。

builder 在需要 TDD、测试设计、测试替身或接口设计时读取 tdd、tests、mocking 和 codebase-design 资料。角色提示词放在 `prompts/`，参考指南放在同级的 [guides/](../guides/)，构建时分别复制到 dist。CLI 在调用 builder 或 reviewer 前将所需的内置指南及其附件同步到 `~/.sofa/guides/`，提示词按当前用户主目录引用，避免依赖安装位置。同步按文件原子替换，仅更新内置文件。配置 promptFile 在默认方法之后追加项目指令。

业务规则的权威来源是仓库现有工作流实现与测试。

retro 与 writing-for-agents 使用父规格 #6 指定的固定提交 [`5beb35b040e3de97e54fa9e386d7e42d15c295c2`](https://github.com/mattpocock/skills/tree/5beb35b040e3de97e54fa9e386d7e42d15c295c2) 的两份完整英文 `SKILL.md`，分别来自 `skills/engineering/retro/` 与 `skills/productivity/writing-for-agents/`。两份原文保存在 [retro.md](retro.md) 和 [writing-for-agents.md](../guides/writing-for-agents.md)，在角色调用开始时完整嵌入系统指令，无运行时网络依赖；保留七个调查方向及适用条件，机械性错误建议确定性检查，判断性规范交给审查角色。retro 直接执行两份 skill，仅附原运行证据范围、只读权限、子 agent 开关及Markdown 正文输出要求，不附其他角色的 GitHub 发布、提交和文件保护指令。

这两份固定来源文件通过根目录 `.prettierignore` 排除格式化，以保留上游完整原文，包括 frontmatter 引号格式；SOFA 自有提示词和本说明继续接受格式检查。
