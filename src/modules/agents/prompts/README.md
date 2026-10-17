# 参考提示词

来源：用户选定的 `skills` 仓库 `skills/engineering/`，采集日期 2026-10-17，参考 checkout HEAD `49dd158d1076134a641b33efb035946536778336`。许可见 [LICENSE](LICENSE)。

planner、decomposer、builder、reviewer 分别取自 to-spec、to-tickets、implement、code-review 的正文。SOFA 适配输入指令、直接 GitHub 发布、针对性测试、宿主检查与提交、固定审查基准和结构化结果；保留规格模板、纵向切片与 expand–contract、TDD 方法、双子 agent 审查及完整 smell baseline。

builder 附带 tdd、tests、mocking 和 codebase-design 参考资料，运行时嵌入角色指令。它们来自已安装的同源 skills；缺少 Skill 工具时仍可执行。默认角色提示词和资料随构建复制到 dist，运行时无需访问开发者的 skills 目录。配置 promptFile 在默认方法之后追加项目指令。

业务规则的权威来源是[工作流合同](../../../../docs/decisions/workflow-roles-acceptance.md)。
