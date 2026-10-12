import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  AgentCall,
  AgentCallContext,
  AgentGateReport,
  AgentOutput,
  AgentRole,
  DeliveryDocumentContext,
  DeliveryWorkflow,
  QualityCheckResult,
  WorkflowConfiguration,
} from '../../workflow-contract.js';
import { getAgentCall, listAgentCalls } from '../agents/index.js';
import type { AgentCallRecord } from '../agents/index.js';
import { getCheckRecord, listCheckRecords } from '../checks/index.js';
import type { Workspaces } from '../workspaces/index.js';
import type { StorageExecutor } from '../storage/index.js';
import type { PlanningContext } from './types.js';
import { read, revision, publicationError } from './artifacts.js';
import { buildRepository } from './build-repository.js';
import {
  checkpoint,
  buildOutput,
  checkResult,
  documentOutput,
  reviewOutput,
} from './values.js';
import { validateVerdict, decide } from './routing.js';
import {
  immutable,
  reportHistory,
  preparePublication,
  recoverPublication,
  syncPublication,
} from './publication.js';
import { parseOverview } from './overview.js';
interface BuildContext extends PlanningContext {
  readonly dataPath: string;
  readonly configuration: WorkflowConfiguration;
  readonly workspaces: Workspaces;
}
export function createBuildDelivery(context: BuildContext) {
  const database = context.database;
  let active = false;
  let capturing = 0;
  const repo = () => buildRepository(database.db);
  const availableChecks = () =>
    Object.keys(context.configuration.quality.checks).filter(
      (name) =>
        !Object.hasOwn(context.configuration.quality.not_applicable, name),
    );
  function saved() {
    const result = repo().checkpoint(context.runId);
    if (
      !active ||
      !result ||
      result.status !== 'running' ||
      result.hostProcessId !== context.hostProcessId
    )
      throw new Error('本次没有活动的规格交付检查点');
    return result;
  }
  async function spec() {
    const state = saved();
    const definition = await read(
      context.workspacePath,
      join(context.workspacePath, state.specPath),
    );
    if (!definition?.trim()) throw new Error('绑定规格不存在或为空');
    revision(definition);
    return definition;
  }
  function call(role: AgentRole, output: unknown): AgentCallRecord {
    const record = listAgentCalls(database, context.runId)
      .filter(
        (item) =>
          item.role === role && item.hostProcessId === context.hostProcessId,
      )
      .at(-1);
    if (
      !record ||
      record.status !== 'success' ||
      !record.evidenceComplete ||
      record.workspacePath !== context.workspacePath ||
      record.projectId !== context.projectId ||
      !isDeepStrictEqual(record.output, output)
    )
      throw new Error(`交付需要本次真实、完整且匹配的 ${role} 调用`);
    return record;
  }
  async function checkEvidence(input: QualityCheckResult, buildId: number) {
    const record = listCheckRecords(
      database,
      context.runId,
      context.hostProcessId,
    )
      .filter((item) => item.name === input.name)
      .at(-1);
    const build = getAgentCall(database, buildId);
    if (
      !record ||
      !build?.endedAt ||
      record.startedAt < build.endedAt ||
      !record.logsComplete ||
      record.endedAt === null ||
      record.status === 'evidence-failed'
    )
      throw new Error('检查不属于当前实施后的完整事实');
    const result = checkResult({
      name: record.name,
      area: record.area,
      operation: record.operation,
      argv: record.argv,
      cwd: record.cwd,
      status: record.status,
      passed: record.status === 'passed',
      exitCode: record.exitCode,
      signal: record.signal,
      durationSeconds: record.durationSeconds,
      stdoutPath: record.stdoutPath,
      stderrPath: record.stderrPath,
      outputTail: record.outputTail,
      error: input.error,
    });
    if (
      !isDeepStrictEqual(result, input) ||
      !isDeepStrictEqual(
        record.argv,
        context.configuration.quality.checks[input.name]?.argv,
      ) ||
      record.cwd !== context.workspacePath ||
      (record.error === null) !== (input.error === null)
    )
      throw new Error('检查业务结果、命令或执行工作树与真实事实不一致');
    if (
      (await read(context.dataPath, record.stdoutPath)) === null ||
      (await read(context.dataPath, record.stderrPath)) === null
    )
      throw new Error('检查实际日志缺失，不能作为交付依据');
    return record.id;
  }
  async function artifacts(
    output: AgentOutput,
    callContext: AgentCallContext,
    role: AgentRole,
  ) {
    const expected = join(callContext.reportDirectory, role + '.md');
    if (
      !output.artifacts.some(
        (item) => resolve(context.workspacePath, item.path) === expected,
      )
    )
      throw new Error('角色必须声明本次实际报告');
    for (const item of output.artifacts) {
      const path = resolve(context.workspacePath, item.path);
      const root = path.startsWith(context.dataPath + '/')
        ? context.dataPath
        : context.workspacePath;
      if (!(await read(root, path))?.trim())
        throw new Error(`角色工件不存在或为空：${path}`);
    }
  }
  const workflow: DeliveryWorkflow = {
    async start(path, prompt = '交付绑定规格并完成全部验收义务') {
      context.signal.throwIfAborted();
      const key = /^specs\/([A-Za-z0-9][A-Za-z0-9._-]*)\/spec\.md$/.exec(
        path,
      )?.[1];
      if (!key || !prompt.trim())
        throw new Error('build 需要已有 specs/<spec_key>/spec.md');
      if (active || repo().checkpoint(context.runId))
        throw new Error('交付只接受新运行；已有检查点请按恢复规则处理');
      const definition = await read(
        context.workspacePath,
        join(context.workspacePath, path),
      );
      if (!definition?.trim())
        throw new Error(
          '执行工作树中规格不存在或为空；新工作树仅包含所选提交中的资料',
        );
      revision(definition);
      const overview = await read(
        context.workspacePath,
        join(context.workspacePath, 'specs', key, 'README.md'),
      );
      if (overview !== null) parseOverview(overview, path);
      const changes = await context.workspaces.changes(
        context.workspacePath,
        undefined,
        { signal: context.signal },
      );
      const initial = checkpoint({
        version: 1,
        specPath: path,
        prompt,
        buildBase: changes.baseline,
        repairs: 0,
        verifications: 0,
        requiredChecks: availableChecks().sort(),
        build: null,
        previousReview: null,
        checks: [],
      });
      if (!initial.requiredChecks.includes('test'))
        throw new Error('交付要求 test 必跑');
      database.transaction((db) =>
        buildRepository(db).start({
          runId: context.runId,
          hostProcessId: context.hostProcessId,
          projectId: context.projectId,
          workspacePath: context.workspacePath,
          specPath: path,
          status: 'running',
          checkpoint: JSON.stringify(initial),
          facts: JSON.stringify({
            buildCallId: null,
            reviewCallId: null,
            checkIds: [],
            documentCallId: null,
          }),
          updatedAt: new Date().toISOString(),
        }),
      );
      active = true;
      return initial;
    },
    async save(input) {
      context.signal.throwIfAborted();
      const state = saved(),
        next = checkpoint(input),
        old = state.checkpoint;
      if (
        next.version !== 1 ||
        next.specPath !== old.specPath ||
        next.prompt !== old.prompt ||
        next.buildBase !== old.buildBase ||
        next.repairs < old.repairs ||
        next.repairs > old.repairs + 1 ||
        next.repairs > 3 ||
        next.verifications < old.verifications ||
        next.verifications > old.verifications + 1 ||
        next.verifications > 2 ||
        old.requiredChecks.some(
          (name) => !next.requiredChecks.includes(name),
        ) ||
        next.requiredChecks.some((name) => !availableChecks().includes(name))
      )
        throw new Error('交付绑定、预算或必需检查变更无效');
      if (old.previousReview && next.previousReview === null)
        throw new Error('交付不能丢弃已有评审义务');
      if (
        new Set(next.checks.map((check) => check.name)).size !==
        next.checks.length
      )
        throw new Error('交付检查名称不能重复');
      const prior = repo().reviews(context.runId).at(-1)?.contents.decision;
      if (
        next.repairs > old.repairs &&
        (prior?.action !== 'repair' ||
          next.build !== null ||
          next.checks.length)
      )
        throw new Error('修复预算须在清除 builder 和下游结果后先保存');
      if (next.verifications > old.verifications && prior?.action !== 'verify')
        throw new Error('补验预算须按已保存的宿主分流先保存');
      const buildCall = next.build ? call('builder', next.build) : null;
      const reviewCall = next.previousReview
        ? call('reviewer', next.previousReview)
        : null;
      const ids: number[] = [];
      if (next.checks.length && !buildCall)
        throw new Error('没有 builder 事实，不能保存检查');
      for (const result of next.checks) {
        if (!buildCall) throw new Error('当前实施事实缺失');
        ids.push(await checkEvidence(result, buildCall.id));
      }
      const facts = {
        ...state.facts,
        buildCallId: buildCall?.id ?? null,
        reviewCallId: reviewCall?.id ?? null,
        checkIds: ids,
      };
      database.transaction((db) =>
        buildRepository(db).save(context.runId, {
          checkpoint: JSON.stringify(next),
          facts: JSON.stringify(facts),
          updatedAt: new Date().toISOString(),
        }),
      );
    },
    async changes() {
      const state = saved();
      const actual = await context.workspaces.changes(
        context.workspacePath,
        state.checkpoint.buildBase,
        { signal: context.signal },
      );
      const diffPath = join(
        context.dataPath,
        'delivery',
        `changes-${++capturing}.diff`,
      );
      await mkdir(dirname(diffPath), { recursive: true, mode: 0o700 });
      await writeFile(diffPath, actual.diff, { flag: 'wx', mode: 0o600 });
      return {
        baseline: actual.baseline,
        buildBase: actual.base,
        changedFiles: actual.changedFiles,
        diffPath,
      };
    },
    async route(input) {
      const state = saved();
      const review = validateVerdict(input, state.checkpoint.previousReview);
      const record = call('reviewer', review);
      const builder =
        state.facts.buildCallId === null
          ? null
          : getAgentCall(database, state.facts.buildCallId);
      if (!builder?.endedAt || record.startedAt < builder.endedAt)
        throw new Error('评审必须在本次实施后完成');
      for (const id of state.facts.checkIds) {
        const check = getCheckRecord(database, id);
        if (!check?.endedAt || check.endedAt > record.startedAt)
          throw new Error('评审没有覆盖当前检查');
      }
      const previous = repo()
        .reviews(context.runId)
        .find((row) => row.callId === record.id);
      if (previous) return previous.contents.decision;
      const changes = await workflow.changes();
      const receiptPath = join(
        context.dataPath,
        'review-routing',
        `call-${record.id}.json`,
      );
      const decision = {
        ...decide(
          review,
          state.checkpoint,
          state.checkpoint.checks,
          availableChecks(),
        ),
        receiptPath,
      };
      const receipt = {
        runId: context.runId,
        specPath: state.specPath,
        buildBase: state.checkpoint.buildBase,
        baseline: changes.baseline,
        review,
        decision,
        checks: state.checkpoint.checks,
        callId: record.id,
        checkIds: state.facts.checkIds,
      };
      await immutable(
        context.dataPath,
        receiptPath,
        JSON.stringify(receipt, null, 2) + '\n',
      );
      database.transaction((db) =>
        buildRepository(db).review({
          runId: context.runId,
          callId: record.id,
          baseline: changes.baseline,
          receiptPath,
          contents: JSON.stringify(receipt),
        }),
      );
      return decision;
    },
    async documentContext() {
      const state = saved();
      const receipt = repo().reviews(context.runId).at(-1);
      if (
        !receipt ||
        !['approve', 'handoff'].includes(receipt.contents.decision.action)
      )
        throw new Error('文档仅用于批准或交接的确定分流');
      if (repo().publication(context.runId))
        throw new Error('本次文档目标已经绑定');
      const specText = await spec(),
        specKey = state.specPath.split('/')[1];
      if (!specKey) throw new Error('规格键缺失');
      const executionId = randomUUID();
      const changes = await workflow.changes();
      const bound: DeliveryDocumentContext = {
        executionId,
        executionDraftPath: 'drafts/execution.md',
        overviewDraftPath: 'drafts/overview.md',
        documentPath: `specs/${specKey}/executions/${encodeURIComponent(context.runId)}/${executionId}.md`,
        specPath: state.specPath,
        specText,
        overview: await read(
          context.workspacePath,
          join(context.workspacePath, 'specs', specKey, 'README.md'),
        ),
        history: await reportHistory(context, specKey),
        changes: { ...changes, baseline: receipt.baseline },
        checks: receipt.contents.checks,
        review: receipt.contents.review,
        decision: receipt.contents.decision,
      };
      const contents = {
        projectId: context.projectId,
        workspacePath: context.workspacePath,
        dataPath: context.dataPath,
        specKey,
        revision: revision(specText),
        observedAt: new Date().toISOString(),
        context: bound,
        reportText: null,
        overviewText: null,
        indexBefore: await read(
          context.workspacePath,
          join(context.workspacePath, 'specs/README.md'),
        ),
        indexAfter: null,
        projection: null,
        projectionIndexBefore: null,
        projectionIndex: null,
        handoffPath: join(
          context.dataPath,
          'handoff',
          'executions',
          executionId + '.md',
        ),
      };
      database.transaction((db) =>
        buildRepository(db).createPublication({
          runId: context.runId,
          executionId,
          state: 'drafting',
          finishState: 'pending_finish',
          contents: JSON.stringify(contents),
        }),
      );
      return bound;
    },
    async publish(input) {
      const state = saved(),
        output = documentOutput(input);
      const actual = call('documenter', output);
      if (state.facts.documentCallId !== actual.id)
        throw new Error('documenter 不属于绑定发布目标');
      const publication = repo().publication(context.runId);
      if (!publication || publication.state !== 'drafting')
        throw new Error('缺少尚待验证的文档发布');
      if ((await spec()) !== publication.contents.context.specText)
        throw new Error('规格在文档绑定后改变');
      const contents = await preparePublication(context, publication, output);
      database.transaction((db) =>
        buildRepository(db).updatePublication(publication.executionId, {
          state: 'prepared',
          contents: JSON.stringify(contents),
        }),
      );
      await recoverPublication(context, publication.executionId);
    },
  };
  return {
    workflow,
    get active() {
      return active;
    },
    bindCall(record: AgentCallRecord, db: StorageExecutor) {
      if (!active || record.role !== 'documenter') return;
      const state = saved(),
        publication = repo().publication(context.runId);
      if (!publication || publication.state !== 'drafting')
        throw new Error('documenter 缺少宿主文档绑定');
      const bound = {
        ...publication.contents.context,
        executionDraftPath: join(
          record.directory,
          'reports/drafts/execution.md',
        ),
        overviewDraftPath: join(record.directory, 'reports/drafts/overview.md'),
      };
      buildRepository(db).updatePublication(publication.executionId, {
        contents: JSON.stringify({ ...publication.contents, context: bound }),
      });
      buildRepository(db).save(context.runId, {
        facts: JSON.stringify({ ...state.facts, documentCallId: record.id }),
      });
    },
    async options<T extends AgentOutput>(
      role: AgentRole,
      input: AgentCall<T>,
    ): Promise<AgentCall<T>> {
      if (!active) return input;
      const state = saved();
      await spec();
      if (
        !['builder', 'scout', 'reviewer', 'documenter'].includes(role) ||
        input.target ||
        input.planningTarget ||
        input.decompositionTarget
      )
        throw new Error('规格交付只允许绑定的交付角色');
      const gate = async (
        output: T,
        callContext: AgentCallContext,
      ): Promise<AgentGateReport> => {
        const violations: string[] = [];
        if (output.status === 'fail') return { violations };
        try {
          if (role === 'documenter') {
            const publication = repo().publication(context.runId);
            if (!publication) throw new Error('文档绑定缺失');
            await preparePublication(
              context,
              publication,
              documentOutput(output),
            );
          } else {
            await artifacts(output, callContext, role);
            if (role === 'reviewer') {
              const review = validateVerdict(
                output,
                state.checkpoint.previousReview,
              );
              for (const obligation of review.requiredVerification)
                if (obligation.satisfied)
                  for (const path of obligation.evidence) {
                    const absolute = resolve(context.workspacePath, path);
                    const root = absolute.startsWith(context.dataPath + '/')
                      ? context.dataPath
                      : context.workspacePath;
                    if ((await read(root, absolute)) === null)
                      throw new Error('验证义务引用的实际证据不存在');
                  }
            }
            if (role === 'builder') buildOutput(output);
          }
        } catch (cause) {
          if (context.signal.aborted) throw cause;
          violations.push(publicationError(cause));
        }
        return { violations };
      };
      if (role === 'builder') {
        const count = listAgentCalls(database, context.runId).filter(
          (item) =>
            item.role === 'builder' &&
            item.hostProcessId === context.hostProcessId,
        ).length;
        if (state.checkpoint.build !== null || count > state.checkpoint.repairs)
          throw new Error('builder 调用前须先保存对应修复预算和失效结果');
      }
      return {
        ...input,
        prompt:
          input.prompt +
          '\n宿主固定交付目标：' +
          JSON.stringify({
            specPath: state.specPath,
            prompt: state.checkpoint.prompt,
            buildBase: state.checkpoint.buildBase,
          }),
        readonlyPaths: [
          ...(input.readonlyPaths ?? []),
          join(context.workspacePath, state.specPath),
        ],
        ...(role === 'documenter'
          ? { target: { kind: 'directory' as const, path: 'drafts' } }
          : {}),
        gates: [...(input.gates ?? []), gate],
      };
    },
    async finish() {
      const state = saved(),
        publication = repo().publication(context.runId),
        receipt = repo().reviews(context.runId).at(-1);
      if (
        !publication ||
        publication.state !== 'published' ||
        !receipt ||
        !['approve', 'handoff'].includes(receipt.contents.decision.action)
      )
        throw new Error('交付 finish 需要已发布文档和宿主最终评审回执');
      const review = reviewOutput(receipt.contents.review);
      const actualReview = call('reviewer', review);
      if (actualReview.id !== receipt.callId)
        throw new Error('最终评审与宿主回执不一致');
      if ((await spec()) !== publication.contents.context.specText)
        throw new Error('规格在文档绑定后改变');
      await immutable(
        context.dataPath,
        receipt.receiptPath,
        JSON.stringify(receipt.contents, null, 2) + '\n',
      );
      await recoverPublication(context, publication.executionId);
      const finalChecks: QualityCheckResult[] = [];
      if (state.facts.buildCallId === null || state.checkpoint.build === null)
        throw new Error('缺少最终 builder 事实');
      call('builder', state.checkpoint.build);
      for (const result of state.checkpoint.checks) {
        await checkEvidence(result, state.facts.buildCallId);
        finalChecks.push(result);
      }
      const decision = decide(
        review,
        state.checkpoint,
        finalChecks,
        availableChecks(),
      );
      const accepted =
        receipt.contents.decision.action === 'approve' &&
        decision.action === 'approve';
      if (accepted && !publication.commitSha) {
        const paths = (
          await context.workspaces.changes(context.workspacePath, undefined, {
            signal: context.signal,
          })
        ).changedFiles.filter(
          (path) =>
            !path.startsWith('.sofa/') &&
            !join(context.workspacePath, path).startsWith(
              context.dataPath + '/',
            ),
        );
        const documenter =
          state.facts.documentCallId === null
            ? null
            : getAgentCall(database, state.facts.documentCallId);
        const message =
          state.checkpoint.build.commitMessage.trim() ||
          '实现绑定规格并记录验证结果';
        const docsMessage = documenter
          ? documentOutput(documenter.output).commitMessage.trim()
          : '';
        const sha = await context.workspaces.commit(
          context.workspacePath,
          message + (docsMessage ? '\n\n' + docsMessage : ''),
          paths,
          { signal: context.signal },
        );
        database.transaction((db) =>
          buildRepository(db).updatePublication(publication.executionId, {
            commitSha: sha,
          }),
        );
      }
      database.transaction((db) =>
        buildRepository(db).updatePublication(publication.executionId, {
          finishState: 'pending_projection',
          accepted,
          finishedAt: new Date().toISOString(),
        }),
      );
      await syncPublication(
        context,
        context.workspaces,
        publication.executionId,
      );
      return { accepted, reason: decision.reason };
    },
    stop(status: 'success' | 'fail' | 'cancelled', reason: string | null) {
      if (!active) return;
      const state = repo().checkpoint(context.runId);
      if (!state || state.hostProcessId !== context.hostProcessId)
        throw new Error('停止检查点的宿主归属冲突');
      database.transaction((db) =>
        buildRepository(db).save(context.runId, {
          status: status === 'success' ? 'completed' : 'stopped',
          error:
            status === 'success' ? null : (reason ?? '交付未验收或收尾失败'),
          updatedAt: new Date().toISOString(),
        }),
      );
    },
  };
}
