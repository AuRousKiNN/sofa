import { readFile } from 'node:fs/promises';
import type { AgentOutput, DeliveryCheckpoint, RunContext } from 'sofa';
import { roleOutput } from './role-output.js';

async function instructions(role: string): Promise<string> {
  return readFile(new URL(`../prompts/${role}.md`, import.meta.url), 'utf8');
}
/** 角色顺序与有限循环由源码组织；检查点、分流、发布和验收事实由宿主核验。 */
export async function deliverSpecification(
  ctx: RunContext,
  spec: string | undefined,
  recoveryInstructions?: string,
): Promise<0 | 1> {
  let restoredApproval = false;
  let state: DeliveryCheckpoint = await ctx.phase(
    {
      name: ctx.recovery ? 'recovery_input' : 'delivery_input',
      kind: 'code',
      owner: 'delivery',
      description: ctx.recovery
        ? '核验 stopped 检查点、真实引用和当前配置，绑定新运行'
        : '读取已有规格并固定交付目标和原始代码基线',
    },
    async (phase) => {
      if (ctx.recovery) {
        const restored = await phase.delivery.restore(recoveryInstructions);
        restoredApproval = restored.approval !== null;
        phase.log({
          source: ctx.recovery.sourceRunId,
          mode: ctx.recovery.mode,
          reusedBuild: restored.checkpoint.build !== null,
          reusedChecks: restored.checkpoint.checks.map((check) => check.name),
          reusedApproval: restoredApproval,
        });
        return restored.checkpoint;
      }
      if (spec === undefined) throw new Error('已有规格目标缺失');
      return phase.delivery.start(spec);
    },
  );
  async function save(next: DeliveryCheckpoint): Promise<void> {
    await ctx.phase(
      {
        name: 'delivery_checkpoint',
        kind: 'code',
        owner: 'delivery',
        description: '在下轮操作前整体保存交付结果、失效状态与已耗预算',
      },
      (phase) => phase.delivery.save(next),
    );
    state = next;
  }
  async function implement(name: string, previous: AgentOutput | null) {
    const contract = roleOutput('builder');
    const build = await ctx.phase(
      {
        name,
        kind: 'agent',
        owner: 'builder',
        retries: 1,
        description: '实施固定规格，保留已有改动并处理前次评审反馈',
      },
      async (phase) =>
        phase.call({
          prompt:
            state.prompt +
            (ctx.recovery
              ? '\n恢复来源和停止原因：' +
                JSON.stringify(ctx.recovery) +
                '\n检查并保留已有部分实施，完成同一目标及保留的评审义务。'
              : '') +
            '\n规格：' +
            state.specPath +
            '\n前序评审：' +
            JSON.stringify(previous),
          developerInstructions: await instructions('builder'),
          outputSchema: contract.schema,
          validate: contract.validate,
        }),
    );
    await save({ ...state, build });
  }
  if (!state.build) await implement('build', state.previousReview);
  let round = 0;
  while (true) {
    round++;
    if (!restoredApproval) {
      if (
        !state.requiredChecks.every((name) =>
          state.checks.some((check) => check.name === name && check.passed),
        )
      ) {
        const quality = await ctx.phase(
          {
            name: `checks_${round}`,
            kind: 'code',
            owner: 'quality',
            description: '执行全部适用已登记检查，保存真实退出码与日志',
          },
          (phase) => phase.checks(),
        );
        await save({ ...state, checks: quality.checks });
      }
      const changes = await ctx.phase(
        {
          name: `changes_${round}`,
          kind: 'code',
          owner: 'git',
          description: '捕获原始基线到实际工作树的差异及未跟踪文件',
        },
        (phase) => phase.delivery.changes(),
      );
      const scoutContract = roleOutput('scout');
      const scout = await ctx.phase(
        {
          name: `scout_${round}`,
          kind: 'agent',
          owner: 'scout',
          description: '只读调查实现位置及检查证据，为独立评审提供依据',
        },
        async (phase) =>
          phase.call({
            prompt:
              '调查绑定规格及实际差异、检查日志，给出位置与证据：' +
              JSON.stringify({
                spec: state.specPath,
                changes,
                checks: state.checks,
              }),
            developerInstructions: await instructions('scout'),
            outputSchema: scoutContract.schema,
            validate: scoutContract.validate,
          }),
      );
      const reviewContract = roleOutput('reviewer');
      const review = await ctx.phase(
        {
          name: `review_${round}`,
          kind: 'agent',
          owner: 'reviewer',
          retries: 1,
          description:
            '逐需求独立评审，保留前次验证义务并给出结构化责任和解除条件',
        },
        async (phase) =>
          phase.call({
            prompt:
              '评审固定规格与实际工作树，核对检查、调查证据及全部保留义务：' +
              JSON.stringify({
                spec: state.specPath,
                changes,
                checks: state.checks,
                scout,
                previousReview: state.previousReview,
                recovery: ctx.recovery ?? null,
                notApplicable: ctx.configuration.quality.not_applicable,
              }),
            developerInstructions: await instructions('reviewer'),
            outputSchema: reviewContract.schema,
            validate: reviewContract.validate,
          }),
      );
      await save({ ...state, previousReview: review });
      const decision = await ctx.phase(
        {
          name: `route_${round}`,
          kind: 'code',
          owner: 'delivery',
          description: '保存宿主评审回执，按真实检查、阻塞责任及剩余预算分流',
        },
        (phase) => phase.delivery.route(review),
      );
      if (decision.action === 'repair') {
        await save({
          ...state,
          repairs: state.repairs + 1,
          build: null,
          checks: [],
          requiredChecks: [
            ...new Set([...state.requiredChecks, ...decision.checks]),
          ].sort(),
        });
        await implement(`revise_${state.repairs}`, review);
        continue;
      }
      if (decision.action === 'verify') {
        await save({
          ...state,
          verifications: state.verifications + 1,
          checks: [],
          requiredChecks: [
            ...new Set([...state.requiredChecks, ...decision.checks]),
          ].sort(),
        });
        continue;
      }
    }
    if (restoredApproval) {
      const restoredDocument = await ctx.phase(
        {
          name: 'restore_document',
          kind: 'code',
          owner: 'delivery',
          description: '复用有效草稿，按新运行绑定正式报告、概览与发布元数据',
        },
        (phase) => phase.delivery.restoreDocument(),
      );
      if (restoredDocument) return ctx.finish();
    }
    const bound = await ctx.phase(
      {
        name: 'document_input',
        kind: 'code',
        owner: 'delivery',
        description: '绑定正式报告、历史、累计现状与本次调用草稿位置',
      },
      (phase) => phase.delivery.documentContext(),
    );
    const documentContract = roleOutput('documenter');
    const document = await ctx.phase(
      {
        name: 'document',
        kind: 'agent',
        owner: 'documenter',
        retries: 1,
        description: '根据宿主事实起草执行报告与累计概览正文',
      },
      async (phase) =>
        phase.call({
          prompt:
            '只起草两份正文。草稿位置使用宿主上下文 target.path 下的 execution.md 与 overview.md，输出绝对路径；artifacts 恰好包含两份草稿。累计概览保留现状及历史，记录本次实现、检查、评审和未关闭义务：' +
            JSON.stringify(bound),
          developerInstructions: await instructions('documenter'),
          outputSchema: documentContract.schema,
          validate: documentContract.validate,
        }),
    );
    await ctx.phase(
      {
        name: 'publish',
        kind: 'code',
        owner: 'delivery',
        description: '验证并分步发布不可变报告、概览、索引和本机交接副本',
      },
      (phase) => phase.delivery.publish(document),
    );
    return ctx.finish();
  }
}
