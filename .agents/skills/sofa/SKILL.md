---
name: sofa
description: 用户明确要求通过 SOFA 规划规格、交付实现、调查、执行质量检查、更新文档，或继续运行、查询结果与取消时使用。
---

# SOFA

执行或准备 SOFA 请求时，读取[操作约定](../../../docs/decisions/sofa-skill.md)，完成能力核对、入口选择、启动等待及结果报告。

当前设计与交付进度见[实施顺序](../../../docs/implementation-sequence/README.md)。实际执行使用已交付 CLI 的帮助和能力；所需语义尚未实现时报告具体缺口。

第 1 片已提供 `quality`、`runs`、`show`、`logs`；执行语法及中断处理见[当前可执行指南](../../../docs/decisions/sofa-skill.md#当前可执行指南)。角色工作流与 resume 尚待后续交付。
