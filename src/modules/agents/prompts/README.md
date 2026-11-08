# 参考提示词

来源：用户选定的 [mattpocock/skills](https://github.com/mattpocock/skills) 仓库 `skills/engineering/`，采集日期 2026-10-17，参考 checkout HEAD `49dd158d1076134a641b33efb035946536778336`。许可见 [LICENSE](LICENSE)。

planner、decomposer、builder、reviewer 分别取自 to-spec、to-tickets、implement、code-review 的正文。SOFA 适配输入指令、直接 GitHub 发布、针对性测试、宿主检查与提交、固定审查基准和结构化结果；保留规格模板、纵向切片与 expand–contract、TDD 方法、双子 agent 审查及完整 smell baseline。

reviewer 以 code-review 原文正文为基础，保留并行启动 Standards、Spec 子 agent、自包含 brief、各维度 400 词限制及分别汇总报告的流程。仅适配 SOFA 已提供的固定基准、GitHub 需求来源、空差异验收、两个 brief 中的 quality 证据文件引用及状态解释规则和结构化结果；配置关闭子 agent 时，运行时将并行步骤切换为当前线程内依次审查两个维度。

builder 附带 tdd、tests、mocking 和 codebase-design 参考资料，运行时嵌入角色指令。它们来自已安装的同源 skills；缺少 Skill 工具时仍可执行。默认角色提示词和资料随构建复制到 dist，运行时无需访问开发者的 skills 目录。配置 promptFile 在默认方法之后追加项目指令。

业务规则的权威来源是仓库现有工作流实现与测试。

retro 与 writing-for-agents 使用父规格 #6 指定的固定提交 [`5beb35b040e3de97e54fa9e386d7e42d15c295c2`](https://github.com/mattpocock/skills/tree/5beb35b040e3de97e54fa9e386d7e42d15c295c2) 的两份完整英文 `SKILL.md`，分别来自 `skills/engineering/retro/` 与 `skills/productivity/writing-for-agents/`。两份原文保存在 [retro.md](retro.md) 和 [writing-for-agents.md](writing-for-agents.md)，在角色调用开始时完整嵌入系统指令，无运行时网络依赖；保留七个调查方向及适用条件，机械性错误建议确定性检查，判断性规范交给审查角色。retro 直接执行两份 skill，仅附原运行证据范围、只读权限、子 agent 开关及Markdown 正文输出要求，不附其他角色的 GitHub 发布、提交和文件保护指令。

这两份固定来源文件通过根目录 `.prettierignore` 排除格式化，以保留上游完整原文，包括 frontmatter 引号格式；SOFA 自有提示词和本说明继续接受格式检查。
