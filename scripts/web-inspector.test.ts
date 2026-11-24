import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import { build } from 'esbuild';
import * as react from 'react';
import * as reactDom from 'react-dom';
import * as reactDomClient from 'react-dom/client';
import * as reactJsxRuntime from 'react/jsx-runtime';
import * as zod from 'zod';
import { Window } from 'happy-dom';
import ts from 'typescript';
import { openHistory } from '../dist/modules/history/index.js';
import { serveHistory } from '../dist/modules/web/index.js';

const externals = new Map<string, unknown>([
  ['react', react],
  ['react/jsx-runtime', reactJsxRuntime],
  ['react-dom', reactDom],
  ['react-dom/client', reactDomClient],
  ['zod', zod],
]);

async function loadWebModule<T>(entryPoint: string): Promise<T> {
  const result = await build({
    entryPoints: [resolve(entryPoint)],
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: [...externals.keys()],
  });
  const output = result.outputFiles[0];
  assert.ok(output, `expected bundled output for ${entryPoint}`);
  const fn = compileFunction(output.text, ['require', 'module', 'exports']) as (
    load: (specifier: string) => unknown,
    module: { exports: unknown },
    exports: unknown,
  ) => void;
  const mod: { exports: unknown } = { exports: {} };
  fn(
    (specifier: string) => {
      assert.ok(externals.has(specifier), `未声明的测试外部依赖: ${specifier}`);
      return externals.get(specifier);
    },
    mod,
    mod.exports,
  );
  return mod.exports as T;
}

interface ShapingModule {
  shapeInspectorHeader: (input: {
    detail: unknown;
    runDetail: unknown;
    nowMs?: number;
  }) => {
    round: number;
    executionAttempt: number;
    executionId: string;
    attemptNumber: number;
    attemptId: string;
    status: string;
    statusTone: string;
    statusLabel: string;
    elapsedLabel: string;
    reviewBaseSha: string | null;
    reviewBaseShortSha: string | null;
    roleMeta: {
      agentMeta: {
        model: string | null;
        provider: string | null;
        reasoningEffort: string | null;
      };
      totalTokens: number | null;
      totalTokensLabel: string;
      contextWindowStats: {
        lastTokens: number | null;
        contextWindow: number | null;
        contextPct: number | null;
        threshold: string | null;
      };
    } | null;
    siblingAttempts: Array<{
      attemptId: string;
      attemptNumber: number;
      executionAttempt: number | null;
      status: string;
      active: boolean;
    }>;
  };
  shapePinnedErrorBanner: (detail: unknown) => {
    attemptError: string | null;
    cleanupErrors: string[];
    copyText: string;
  } | null;
  shapeOutputTab: (input: {
    detail: unknown;
    runDetail: unknown;
    reviewReportExpanded: { standards: boolean; spec: boolean };
    retroReportExpanded: boolean;
  }) => (
    | {
        kind: 'reviewer';
        approved: boolean;
        spec: { blockingCount: number; reportExpanded: boolean };
      }
    | {
        kind: 'quality';
        passed: boolean | null;
        checks: Array<{
          passed: boolean;
          exitCode: number | null;
          commandId: string | null;
        }>;
      }
    | {
        kind: 'retro';
        reportExpanded: boolean;
      }
    | {
        kind: 'builder';
        hasViolations: boolean;
        protectionChecked: boolean;
      }
    | {
        kind: 'implementation-commit';
        shortCommitSha: string | null;
      }
    | {
        kind: 'review-base';
        shortSha: string;
      }
    | {
        kind: 'acceptance';
        acceptance: 'passed' | 'failed';
      }
    | {
        kind: 'unknown-result';
        entries: Array<{ key: string }>;
      }
    | {
        kind: 'planner' | 'decomposer' | 'scout' | 'running-empty';
      }
  ) & {
    gateStages: Array<{ key: string }>;
  };
  shapeModelTab: (input: {
    detail: unknown;
    promptCollapsed: { input: boolean; instructions: boolean };
    promptViewMode: {
      input: 'text' | 'markdown';
      instructions: 'text' | 'markdown';
    };
  }) => {
    comparisonRows: Array<{
      key: string;
      actualValue: string | null;
      settingsValue: string | null;
      differs: boolean;
    }>;
    tokenRows: Array<{
      key: string;
      value: number | null;
      formatted: string;
    }>;
    contextWindow: {
      lastTokens: number | null;
      contextWindow: number | null;
      contextPct: number | null;
      threshold: string | null;
    };
    prompts: Array<{
      id: 'input' | 'instructions';
      charCount: number;
      lineCount: number;
      collapsed: boolean;
      viewMode: 'text' | 'markdown';
    }>;
  } | null;
}

await test('L4 架构边界：attempt-inspector 不导入跨特性切片或页面/样式层，逻辑与纯视图分层隔离', () => {
  const inspectorDir = resolve('apps/web/src/features/attempt-inspector');
  const files = readdirSync(inspectorDir).filter(
    (name) =>
      name.endsWith('.ts') || name.endsWith('.tsx') || name.endsWith('.css'),
  );
  assert.ok(files.length > 0, 'attempt-inspector should contain source files');
  for (const fileName of files) {
    assert.ok(
      fileName.endsWith('.ts') || fileName.endsWith('.tsx'),
      `不应包含 CSS 文件: ${fileName}`,
    );
    const isTsxView = fileName.endsWith('.tsx');
    const isBarrel = fileName === 'index.ts';
    const filePath = join(inspectorDir, fileName);
    const content = readFileSync(filePath, 'utf8');
    const source = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (spec && ts.isStringLiteral(spec)) {
          const text = spec.text;
          if (text.startsWith('.')) {
            assert.ok(
              !text.includes('/features/run-detail') &&
                !text.includes('/features/run-index') &&
                !text.includes('/features/shell') &&
                !text.includes('/components') &&
                !text.includes('/pages') &&
                !text.includes('/styles'),
              `${fileName} 禁止横向导入其他 feature 或页面/样式层: ${text}`,
            );
            if (!isTsxView && !isBarrel) {
              assert.ok(
                !text.includes('/ui'),
                `逻辑文件 ${fileName} 禁止依赖 L3 UI 基元: ${text}`,
              );
            }
            if (isTsxView) {
              assert.ok(
                !text.includes('/state') && !text.includes('/router'),
                `纯展示视图 ${fileName} 禁止直接依赖状态或路由层: ${text}`,
              );
            }
          } else {
            const allowedExternals = isTsxView
              ? new Set(['react', 'lucide-react'])
              : new Set(['react']);
            assert.ok(
              allowedExternals.has(text),
              `${fileName} 存在未允许的外部依赖: ${text}`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
});

await test('Seam 1 (Output & Header & Error & Model shaping): 覆盖全部角色/程序阶段产出整形与差异对比', async () => {
  const mod = await loadWebModule<ShapingModule>(
    'apps/web/src/features/attempt-inspector/shaping.ts',
  );

  // 1. Reviewer 产出 + 固定摘要头 + 多尝试胶囊 + 置顶错误横幅 + Model 差异对比
  const reviewerDetail = {
    runId: 'run-1',
    stage: { id: 'stg-rev', key: 'reviewer', round: 2, status: 'completed' },
    execution: {
      id: 'exec-2',
      attempt: 2,
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: '2026-11-24T00:01:00.000Z',
      config: {},
      status: 'interrupted',
      error: null,
      cleanupErrors: ['清理 worktree 失败', '释放锁超时'],
    },
    reviewBase: { sha: 'abcdef1234567890abcdef1234567890abcdef12' },
    attempt: {
      id: 'att-rev-2',
      stageId: 'stg-rev',
      executionId: 'exec-2',
      attempt: 2,
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: '2026-11-24T00:00:30.000Z',
      status: 'completed',
      error: '审核发现阻塞问题',
      commands: [],
      result: {
        role: 'reviewer',
        input: 'line1\nline2',
        instructions: 'review carefully',
        settings: {
          model: 'gpt-5',
          provider: 'openai',
          reasoningEffort: 'high',
          fast: false,
          subagents: true,
        },
        executable: 'codex',
        version: '1.2.3',
        threadId: 'thread-1',
        actual: {
          model: 'gpt-5-mini',
          modelProvider: 'openai',
          reasoningEffort: 'medium',
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        },
        turns: [],
        usage: {
          modelContextWindow: 100000,
          last: { totalTokens: 80000 },
          total: {
            inputTokens: 10000,
            cachedInputTokens: 4000,
            outputTokens: 2000,
            reasoningOutputTokens: 500,
            totalTokens: 12000,
          },
        },
        protection: { checked: true, violations: [] },
        error: null,
        result: {
          role: 'reviewer',
          summary: 'Standards 通过但 Spec 存在缺口',
          approved: false,
          standards: {
            report: '# Standards\n\nOK',
            summary: '符合规范',
            findings: [
              {
                finding: '命名清晰',
                evidence: ['src/a.ts:1'],
                blocking: false,
              },
            ],
          },
          spec: {
            report: '# Spec\n\nMissing check',
            summary: '缺少边界校验',
            findings: [
              {
                finding: '未校验空数组',
                evidence: ['src/b.ts:12'],
                blocking: true,
              },
            ],
          },
        },
      },
    },
  };

  const runDetail = {
    id: 'run-1',
    checkout: '/repo/sofa',
    project: 'sofa',
    workflow: 'build',
    request: { version: 2, text: 'Build' },
    specification: null,
    startedAt: '2026-11-24T00:00:00.000Z',
    endedAt: null,
    status: 'running',
    acceptance: 'unknown',
    error: null,
    usage: null,
    usageByAttempt: [],
    executions: [
      {
        id: 'exec-1',
        attempt: 1,
        startedAt: '2026-11-24T00:00:00.000Z',
        endedAt: '2026-11-24T00:00:10.000Z',
        config: {},
        status: 'interrupted',
        error: null,
        cleanupErrors: [],
      },
      reviewerDetail.execution,
    ],
    stages: [
      {
        id: 'stg-qual',
        key: 'quality',
        round: 2,
        status: 'completed',
        result: { passed: true, checks: [] },
        attempts: [
          {
            id: 'att-qual-1',
            executionId: 'exec-2',
            attempt: 1,
            startedAt: '2026-11-24T00:00:00.000Z',
            endedAt: '2026-11-24T00:00:05.000Z',
            status: 'completed',
            result: { passed: true, checks: [] },
            error: null,
            commands: [],
          },
        ],
      },
      {
        id: 'stg-rev',
        key: 'reviewer',
        round: 2,
        status: 'completed',
        result: reviewerDetail.attempt.result,
        attempts: [
          {
            id: 'att-rev-1',
            executionId: 'exec-1',
            attempt: 1,
            startedAt: '2026-11-24T00:00:00.000Z',
            endedAt: '2026-11-24T00:00:02.000Z',
            status: 'interrupted',
            result: null,
            error: 'killed',
            commands: [],
          },
          reviewerDetail.attempt,
        ],
      },
    ],
  };

  const header = mod.shapeInspectorHeader({
    detail: reviewerDetail,
    runDetail,
  });
  assert.equal(header.round, 2);
  assert.equal(header.executionAttempt, 2);
  assert.equal(header.attemptNumber, 2);
  assert.equal(header.status, 'rejected');
  assert.equal(header.statusTone, 'danger');
  assert.equal(header.elapsedLabel, '30.0s');
  assert.equal(
    header.reviewBaseSha,
    'abcdef1234567890abcdef1234567890abcdef12',
  );
  assert.equal(header.reviewBaseShortSha, 'abcdef1');
  assert.equal(header.roleMeta?.agentMeta.model, 'gpt-5-mini');
  assert.equal(header.roleMeta?.agentMeta.provider, 'openai');
  assert.equal(header.roleMeta?.totalTokens, 12000);
  assert.equal(header.roleMeta?.contextWindowStats.contextPct, 80);
  assert.equal(header.roleMeta?.contextWindowStats.threshold, 'warning');
  assert.equal(header.siblingAttempts.length, 2);
  assert.equal(header.siblingAttempts[0]?.active, false);
  assert.equal(header.siblingAttempts[1]?.active, true);

  const banner = mod.shapePinnedErrorBanner(reviewerDetail);
  assert.ok(banner);
  assert.equal(banner.attemptError, '审核发现阻塞问题');
  assert.deepEqual(banner.cleanupErrors, ['清理 worktree 失败', '释放锁超时']);
  assert.ok(banner.copyText.includes('审核发现阻塞问题'));
  assert.ok(banner.copyText.includes('清理 worktree 失败'));

  const revOutput = mod.shapeOutputTab({
    detail: reviewerDetail,
    runDetail,
    reviewReportExpanded: { standards: false, spec: true },
    retroReportExpanded: true,
  });
  assert.equal(revOutput.kind, 'reviewer');
  if (revOutput.kind !== 'reviewer') {
    assert.fail('expected reviewer output');
  }
  assert.equal(revOutput.approved, false);
  assert.equal(revOutput.spec.blockingCount, 1);
  assert.equal(revOutput.spec.reportExpanded, true);
  assert.equal(
    revOutput.gateStages.map((g) => g.key).join(','),
    'quality,reviewer',
  );

  const modelTab = mod.shapeModelTab({
    detail: reviewerDetail,
    promptCollapsed: { input: true, instructions: false },
    promptViewMode: { input: 'text', instructions: 'markdown' },
  });
  assert.ok(modelTab);
  const modelDiff = modelTab.comparisonRows.find((r) => r.key === 'model');
  const effortDiff = modelTab.comparisonRows.find(
    (r) => r.key === 'reasoningEffort',
  );
  const providerRow = modelTab.comparisonRows.find((r) => r.key === 'provider');
  assert.equal(modelDiff?.differs, true);
  assert.equal(effortDiff?.differs, true);
  assert.equal(providerRow?.differs, false);
  assert.equal(modelTab.tokenRows.length, 5);
  assert.equal(modelTab.tokenRows[4]?.value, 12000);
  assert.equal(modelTab.prompts[0]?.charCount, 11);
  assert.equal(modelTab.prompts[0]?.lineCount, 2);
  assert.equal(modelTab.prompts[0]?.collapsed, true);
  assert.equal(modelTab.prompts[1]?.viewMode, 'markdown');

  // 2. Quality 检查项映射至真实 commandId
  const qualityDetail = {
    ...reviewerDetail,
    stage: { id: 'stg-q', key: 'quality', round: 2, status: 'completed' },
    attempt: {
      id: 'att-q-1',
      stageId: 'stg-q',
      executionId: 'exec-2',
      attempt: 1,
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: '2026-11-24T00:00:10.000Z',
      status: 'completed',
      error: null,
      commands: [
        {
          id: 'cmd-lint',
          name: 'lint',
          command: 'pnpm',
          args: ['lint'],
          startedAt: '2026-11-24T00:00:00.000Z',
          endedAt: '2026-11-24T00:00:04.000Z',
          stdout: '/tmp/logs/cmd-lint.stdout.log',
          stderr: '/tmp/logs/cmd-lint.stderr.log',
          result: {
            status: 'exited',
            pid: 1,
            exitCode: 1,
            signal: null,
            error: null,
            cleanupErrors: [],
            outputComplete: true,
            exitObserved: true,
          },
        },
      ],
      result: {
        passed: false,
        checks: [
          {
            name: 'lint',
            stdout: '/tmp/logs/cmd-lint.stdout.log',
            stderr: '/tmp/logs/cmd-lint.stderr.log',
            result: {
              status: 'exited',
              pid: 1,
              exitCode: 1,
              signal: null,
              error: 'lint failed',
              cleanupErrors: [],
              outputComplete: true,
              exitObserved: true,
            },
          },
        ],
      },
    },
  };
  const qOutput = mod.shapeOutputTab({
    detail: qualityDetail,
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(qOutput.kind, 'quality');
  if (qOutput.kind !== 'quality') {
    assert.fail('expected quality output');
  }
  assert.equal(qOutput.passed, false);
  assert.equal(qOutput.checks[0]?.passed, false);
  assert.equal(qOutput.checks[0]?.exitCode, 1);
  assert.equal(qOutput.checks[0]?.commandId, 'cmd-lint');

  // 3. Running empty 与 Unknown result 兜底
  const runningEmptyDetail = {
    ...reviewerDetail,
    stage: { id: 'stg-b', key: 'builder', round: 2, status: 'running' },
    attempt: {
      ...reviewerDetail.attempt,
      status: 'running',
      endedAt: null,
      error: null,
      result: null,
      commands: [],
    },
  };
  const runningOutput = mod.shapeOutputTab({
    detail: runningEmptyDetail,
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(runningOutput.kind, 'running-empty');

  // 4. retro / builder / planner / decomposer / scout / implementation-commit / review-base / acceptance / unknown
  const retroOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: { id: 'stg-retro', key: 'retro', round: 0, status: 'completed' },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          ...reviewerDetail.attempt.result,
          role: 'retro',
          result: {
            role: 'retro',
            report: '# Retro Report\n\n| A | B |\n| - | - |\n| 1 | 2 |',
          },
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(retroOutput.kind, 'retro');
  if (retroOutput.kind !== 'retro') {
    assert.fail('expected retro output');
  }
  assert.equal(retroOutput.reportExpanded, true);

  const builderOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: { id: 'stg-bld', key: 'builder', round: 2, status: 'completed' },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          ...reviewerDetail.attempt.result,
          role: 'builder',
          protection: {
            checked: true,
            violations: [
              {
                path: 'GLOSSARY.md',
                changedPaths: ['GLOSSARY.md'],
                restored: true,
                error: null,
              },
            ],
          },
          result: {
            role: 'builder',
            commitMessage: 'feat: implement #46',
            summary: '完成逻辑层',
            scopeExtensions: ['scripts/web-inspector.test.ts'],
            remainingIssues: ['待接 UI'],
          },
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(builderOutput.kind, 'builder');
  if (builderOutput.kind !== 'builder') {
    assert.fail('expected builder output');
  }
  assert.equal(builderOutput.hasViolations, true);
  assert.equal(builderOutput.protectionChecked, true);

  const plannerOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: { id: 'stg-pln', key: 'planner', round: 0, status: 'completed' },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          ...reviewerDetail.attempt.result,
          role: 'planner',
          result: {
            role: 'planner',
            summary: 'spec ready',
            issue: { url: 'https://github.com/a/b/issues/42', title: '#42' },
          },
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(plannerOutput.kind, 'planner');

  const decomposerOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: {
        id: 'stg-dec',
        key: 'decomposer',
        round: 0,
        status: 'completed',
      },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          ...reviewerDetail.attempt.result,
          role: 'decomposer',
          result: {
            role: 'decomposer',
            summary: '2 tasks',
            tasks: [
              {
                issue: {
                  url: 'https://github.com/a/b/issues/46',
                  title: '#46',
                },
                parent: '#42',
                blockedBy: ['#43', '#44'],
              },
            ],
          },
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(decomposerOutput.kind, 'decomposer');

  const scoutOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: { id: 'stg-sct', key: 'scout', round: 0, status: 'completed' },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          ...reviewerDetail.attempt.result,
          role: 'scout',
          result: {
            role: 'scout',
            summary: 'found root cause',
            findings: [{ finding: 'missing check', evidence: ['a.ts:10'] }],
          },
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(scoutOutput.kind, 'scout');

  const commitOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: {
        id: 'stg-cmt',
        key: 'implementation-commit',
        round: 2,
        status: 'completed',
      },
      attempt: {
        ...reviewerDetail.attempt,
        result: {
          status: 'committed',
          commit: '1234567890abcdef',
          files: ['a.ts', 'b.ts'],
        },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(commitOutput.kind, 'implementation-commit');
  if (commitOutput.kind !== 'implementation-commit') {
    assert.fail('expected implementation-commit output');
  }
  assert.equal(commitOutput.shortCommitSha, '1234567');

  const baseOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: {
        id: 'stg-rb',
        key: 'review-base',
        round: 0,
        status: 'completed',
      },
      attempt: {
        ...reviewerDetail.attempt,
        result: { sha: 'fedcba9876543210' },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(baseOutput.kind, 'review-base');
  if (baseOutput.kind !== 'review-base') {
    assert.fail('expected review-base output');
  }
  assert.equal(baseOutput.shortSha, 'fedcba9');

  const acceptanceOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: {
        id: 'stg-acc',
        key: 'acceptance',
        round: 2,
        status: 'completed',
      },
      attempt: {
        ...reviewerDetail.attempt,
        result: { acceptance: 'passed', simulated: false },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(acceptanceOutput.kind, 'acceptance');
  if (acceptanceOutput.kind !== 'acceptance') {
    assert.fail('expected acceptance output');
  }
  assert.equal(acceptanceOutput.acceptance, 'passed');

  const unknownOutput = mod.shapeOutputTab({
    detail: {
      ...reviewerDetail,
      stage: {
        id: 'stg-custom',
        key: 'custom-step',
        round: 1,
        status: 'completed',
      },
      attempt: {
        ...reviewerDetail.attempt,
        result: { customField: 'hello', count: 3 },
      },
    },
    runDetail,
    reviewReportExpanded: { standards: false, spec: false },
    retroReportExpanded: true,
  });
  assert.equal(unknownOutput.kind, 'unknown-result');
  if (unknownOutput.kind !== 'unknown-result') {
    assert.fail('expected unknown-result output');
  }
  assert.equal(unknownOutput.entries.length, 2);
});

async function startTestServer(
  t: TestContext,
  databasePath: string,
): Promise<string> {
  const controller = new AbortController();
  let url = '';
  const running = serveHistory({
    databasePath,
    port: 0,
    signal: controller.signal,
    ready: (resolvedUrl) => {
      url = resolvedUrl;
    },
  });
  t.after(async () => {
    controller.abort();
    await running;
  });
  const deadline = Date.now() + 3000;
  while (!url && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(url, 'server should become ready');
  return url;
}

function withHappyDom(t: TestContext, url: string) {
  const dom = new Window({ url });
  const keys = [
    'window',
    'document',
    'navigator',
    'location',
    'history',
    'PopStateEvent',
    'Event',
    'MouseEvent',
    'HTMLElement',
  ] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(dom.window, key),
    });
  }
  const previousAct = Object.getOwnPropertyDescriptor(
    globalThis,
    'IS_REACT_ACT_ENVIRONMENT',
  );
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });

  const roots: reactDomClient.Root[] = [];
  t.after(() => {
    for (const root of roots.reverse()) {
      react.act(() => {
        root.unmount();
      });
    }
    dom.close();
    for (const key of keys) {
      const desc = previous.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
    if (previousAct) {
      Object.defineProperty(
        globalThis,
        'IS_REACT_ACT_ENVIRONMENT',
        previousAct,
      );
    } else {
      Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
  });

  return {
    dom,
    mount: (node: react.ReactNode) => {
      const container = dom.document.createElement('div');
      dom.document.body.appendChild(container);
      const root = reactDomClient.createRoot(container);
      roots.push(root);
      react.act(() => {
        root.render(node);
      });
      return container;
    },
  };
}

function toUrlString(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await react.act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

await test('Seam 2 & 3 (useAttemptData & useInspectorTabs): 游标排干、终结停轮询、404 兜底与粘性 Tab 回退', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-inspector-data-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const logDir = join(root, 'runs', 'run-data');
  mkdirSync(logDir, { recursive: true });

  const history = openHistory(dbPath);
  let completedAttemptId = '';
  let runningAttemptId = '';
  let programAttemptId = '';
  try {
    history.start({
      runId: 'run-data',
      executionId: 'exec-1',
      checkout: '/repo/sofa',
      project: 'sofa',
      workflow: 'build',
      request: { version: 2, text: 'Test drain' },
      config: {},
      specification: null,
    });

    const stgDone = history.beginStage('run-data', 'exec-1', 'builder', 1);
    completedAttemptId = stgDone.attemptId;
    for (let i = 1; i <= 120; i += 1) {
      history.recordEvent(completedAttemptId, {
        identity: `tool:item-${i}:completed`,
        kind: 'tool',
        visible: true,
        data: {
          kind: 'tool',
          phase: 'completed',
          threadId: 'thr-1',
          turnId: 'turn-1',
          itemId: `item-${i}`,
          name: 'commandExecution',
          status: i === 55 ? 'failed' : 'completed',
          observedAt: `2026-11-24T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
          startedAt: '2026-11-24T00:00:00.000Z',
          completedAt: '2026-11-24T00:00:01.000Z',
          inputSummary: `cmd-${i}`,
          resultSummary: i === 55 ? 'err' : 'ok',
          details: { exitCode: i === 55 ? 2 : 0 },
        },
      });
    }
    history.finishStage(stgDone, {
      status: 'completed',
      result: {
        role: 'builder',
        input: 'in',
        instructions: 'inst',
        settings: {},
        executable: 'codex',
        version: '1.0.0',
        threadId: 'thr-1',
        actual: {},
        turns: [],
        usage: null,
        protection: { checked: true, violations: [] },
        error: null,
        result: {
          role: 'builder',
          commitMessage: 'ok',
          summary: 'done',
          scopeExtensions: [],
          remainingIssues: [],
        },
      },
    });

    const stgProgram = history.beginStage(
      'run-data',
      'exec-1',
      'review-base',
      0,
    );
    programAttemptId = stgProgram.attemptId;
    history.finishStage(stgProgram, {
      status: 'completed',
      result: { sha: '1111222233334444' },
    });

    const stgRunning = history.beginStage('run-data', 'exec-1', 'reviewer', 1);
    runningAttemptId = stgRunning.attemptId;
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const requestUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const resolvedUrl =
      typeof input === 'string' ? new URL(input, baseUrl) : input;
    requestUrls.push(toUrlString(resolvedUrl));
    return originalFetch(resolvedUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  interface CombinedMod {
    inspector: {
      useAttemptData: (opts: { runId: string; attemptId: string | null }) => {
        lookup: {
          status: string;
          detail?: { attempt: { id: string } };
          events?: Array<{ id: number }>;
          eventsDrained?: boolean;
          message?: string;
        };
        refresh: () => void;
      };
      useInspectorTabs: (opts: {
        attemptId: string | null;
        tabs: Array<{ id: string; disabled: boolean }> | null;
      }) => {
        activeTab: string;
        selectTab: (tab: string) => void;
        jumpToCommandLog: (commandId: string) => void;
        pendingCommandJumpId: string | null;
      };
      computeInspectorTabs: (input: unknown) => Array<{
        id: string;
        disabled: boolean;
      }>;
      shapeOutputTab: (input: unknown) => unknown;
      shapeModelTab: (input: unknown) => unknown;
    };
    state: {
      PollingProvider: react.ComponentType<{ children?: react.ReactNode }>;
      usePollingControl: () => {
        status: string;
        activeIntervalMs: number | null;
        pause: () => void;
        resume: () => void;
      };
    };
    domain: {
      mergeEvents: (events: unknown[]) => unknown[];
    };
  }

  const { mount } = withHappyDom(t, `${baseUrl}/runs/run-data`);
  const loaded = await (async () => {
    const result = await build({
      stdin: {
        contents: `
          export * as inspector from ${JSON.stringify(resolve('apps/web/src/features/attempt-inspector/index.ts'))};
          export * as state from ${JSON.stringify(resolve('apps/web/src/state/index.ts'))};
          export * as domain from ${JSON.stringify(resolve('apps/web/src/domain/index.ts'))};
        `,
        resolveDir: resolve('.'),
        loader: 'ts',
      },
      write: false,
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      jsx: 'automatic',
      external: [...externals.keys()],
    });
    const output = result.outputFiles[0];
    assert.ok(output);
    const fn = compileFunction(output.text, [
      'require',
      'module',
      'exports',
    ]) as (
      load: (s: string) => unknown,
      m: { exports: unknown },
      e: unknown,
    ) => void;
    const mod: { exports: unknown } = { exports: {} };
    fn(
      (s) => {
        assert.ok(externals.has(s), `unexpected external ${s}`);
        return externals.get(s);
      },
      mod,
      mod.exports,
    );
    return mod.exports as CombinedMod;
  })();

  let setAttemptIdExternally: ((id: string | null) => void) | null = null;
  const latestLookupRef: {
    current:
      ReturnType<CombinedMod['inspector']['useAttemptData']>['lookup'] | null;
  } = { current: null };
  const latestTabsRef: {
    current: ReturnType<CombinedMod['inspector']['useInspectorTabs']> | null;
  } = { current: null };
  const latestPollingRef: {
    current: ReturnType<CombinedMod['state']['usePollingControl']> | null;
  } = { current: null };

  function Harness() {
    const [attemptId, setAttemptId] = react.useState<string | null>(
      completedAttemptId,
    );
    setAttemptIdExternally = setAttemptId;
    latestPollingRef.current = loaded.state.usePollingControl();
    const { lookup } = loaded.inspector.useAttemptData({
      runId: 'run-data',
      attemptId,
    });
    latestLookupRef.current = lookup;

    const tabDescriptors = react.useMemo(() => {
      if (lookup.status !== 'ready' || !lookup.detail) return null;
      const merged = loaded.domain.mergeEvents(lookup.events ?? []);
      const output = loaded.inspector.shapeOutputTab({
        detail: lookup.detail,
        runDetail: null,
        reviewReportExpanded: { standards: false, spec: false },
        retroReportExpanded: true,
      });
      const model = loaded.inspector.shapeModelTab({
        detail: lookup.detail,
        promptCollapsed: { input: true, instructions: true },
        promptViewMode: { input: 'text', instructions: 'text' },
      });
      return loaded.inspector.computeInspectorTabs({
        detail: lookup.detail,
        output,
        mergedEvents: merged,
        model,
        activeTab: 'output',
      });
    }, [lookup]);

    latestTabsRef.current = loaded.inspector.useInspectorTabs({
      attemptId,
      tabs: tabDescriptors,
    });

    return react.createElement('div', null, lookup.status);
  }

  mount(
    react.createElement(
      loaded.state.PollingProvider,
      null,
      react.createElement(Harness),
    ),
  );

  await waitForCondition(() => latestLookupRef.current?.status === 'ready');
  assert.equal(latestLookupRef.current?.events?.length, 120);
  assert.equal(latestLookupRef.current?.eventsDrained, true);
  // 120 条事件按 limit=100 应请求两次 events
  const eventCalls = requestUrls.filter((u) => u.includes('/events?'));
  assert.equal(eventCalls.length, 2);
  assert.ok(eventCalls[0]?.includes('limit=100'));
  assert.ok(eventCalls[1]?.includes('after=100'));
  // 终结态尝试排干后停止轮询
  assert.equal(latestPollingRef.current?.activeIntervalMs, null);
  assert.equal(latestPollingRef.current?.status, 'idle');

  // Tab 粘性：选 'model' 后切到另一个不支持 model 的程序阶段 'review-base' -> 回退 'output'
  react.act(() => {
    latestTabsRef.current?.selectTab('model');
  });
  assert.equal(latestTabsRef.current?.activeTab, 'model');

  react.act(() => {
    setAttemptIdExternally?.(programAttemptId);
  });
  await waitForCondition(
    () =>
      latestLookupRef.current?.status === 'ready' &&
      latestLookupRef.current.detail?.attempt.id === programAttemptId,
  );
  assert.equal(latestTabsRef.current?.activeTab, 'output');

  // Jump to command log switches to logs tab
  react.act(() => {
    latestTabsRef.current?.jumpToCommandLog('cmd-42');
  });
  assert.equal(latestTabsRef.current?.pendingCommandJumpId, 'cmd-42');

  // 运行中尝试启用 1500ms 轮询
  react.act(() => {
    setAttemptIdExternally?.(runningAttemptId);
  });
  await waitForCondition(
    () =>
      latestLookupRef.current?.status === 'ready' &&
      latestLookupRef.current.detail?.attempt.id === runningAttemptId,
  );
  assert.equal(latestPollingRef.current?.activeIntervalMs, 1500);
  assert.equal(latestPollingRef.current?.status, 'live');

  // 404 attempt_not_found 兜底且停止轮询
  react.act(() => {
    setAttemptIdExternally?.('att-does-not-exist');
  });
  await waitForCondition(() => latestLookupRef.current?.status === 'not-found');
  assert.equal(latestPollingRef.current?.activeIntervalMs, null);
});

await test('Seam 4 (useCommandLogs): 严格懒加载、探针跳过、64 KiB 分块、2 MiB 上限守卫、Follow tail 与 Abort 重置', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-inspector-logs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const logDir = join(root, 'runs', 'run-logs');
  mkdirSync(logDir, { recursive: true });

  const writeCmdLogs = (id: string, stdoutText: string, stderrText: string) => {
    const out = join(logDir, `${id}.stdout.log`);
    const err = join(logDir, `${id}.stderr.log`);
    writeFileSync(out, stdoutText);
    writeFileSync(err, stderrText);
    return { out, err };
  };

  const probePaths = writeCmdLogs('cmd-probe', 'codex 1.0\n', '');
  const failStdout = `${'A'.repeat(65536)}${'B'.repeat(100)}`;
  const failPaths = writeCmdLogs(
    'cmd-fail',
    failStdout,
    'FATAL: test failed\n',
  );
  const hugeStdout = `${'H'.repeat(2 * 1024 * 1024 + 65536)}${'Z'.repeat(500)}`;
  const hugePaths = writeCmdLogs('cmd-huge', hugeStdout, '');

  const history = openHistory(dbPath);
  let attemptId = '';
  let runningAttemptId = '';
  const tailOutPath = join(logDir, 'cmd-tail.stdout.log');
  const tailErrPath = join(logDir, 'cmd-tail.stderr.log');
  writeFileSync(tailOutPath, 'line-1\n');
  writeFileSync(tailErrPath, '');
  try {
    history.start({
      runId: 'run-logs',
      executionId: 'exec-1',
      checkout: '/repo/sofa',
      project: 'sofa',
      workflow: 'build',
      request: { version: 2, text: 'Test logs' },
      config: {},
      specification: null,
    });
    const stg = history.beginStage('run-logs', 'exec-1', 'quality', 1);
    attemptId = stg.attemptId;
    history.startCommand({
      id: 'cmd-probe',
      attemptId,
      ordinal: 0,
      name: 'codex',
      command: 'codex',
      args: ['--version'],
      cwd: '/repo/sofa',
      stdout: probePaths.out,
      stderr: probePaths.err,
    });
    history.finishCommand('cmd-probe', {
      status: 'exited',
      pid: 1,
      exitCode: 0,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });

    history.startCommand({
      id: 'cmd-fail',
      attemptId,
      ordinal: 1,
      name: 'test',
      command: 'pnpm',
      args: ['test'],
      cwd: '/repo/sofa',
      stdout: failPaths.out,
      stderr: failPaths.err,
    });
    history.finishCommand('cmd-fail', {
      status: 'exited',
      pid: 2,
      exitCode: 1,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });

    history.startCommand({
      id: 'cmd-huge',
      attemptId,
      ordinal: 2,
      name: 'huge',
      command: 'node',
      args: ['huge.js'],
      cwd: '/repo/sofa',
      stdout: hugePaths.out,
      stderr: hugePaths.err,
    });
    history.finishCommand('cmd-huge', {
      status: 'exited',
      pid: 3,
      exitCode: 0,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.finishStage(stg, {
      status: 'completed',
      result: { passed: false, checks: [] },
    });

    const stgRun = history.beginStage('run-logs', 'exec-1', 'builder', 1);
    runningAttemptId = stgRun.attemptId;
    history.startCommand({
      id: 'cmd-tail',
      attemptId: runningAttemptId,
      ordinal: 0,
      name: 'codex',
      command: 'codex',
      args: ['exec'],
      cwd: '/repo/sofa',
      stdout: tailOutPath,
      stderr: tailErrPath,
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const logRequests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const resolvedUrl =
      typeof input === 'string' ? new URL(input, baseUrl) : input;
    const str = toUrlString(resolvedUrl);
    if (str.includes('/logs')) {
      logRequests.push(str);
    }
    return originalFetch(resolvedUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  interface CombinedLogsMod {
    inspector: {
      useCommandLogs: (opts: {
        runId: string;
        attemptId: string | null;
        commands: Array<{
          id: string;
          name: string;
          command: string;
          args: unknown;
          startedAt: string;
          endedAt: string | null;
          result: unknown;
        }>;
        isRunning: boolean;
        enabled: boolean;
        requestedCommandId: string | null;
        onConsumeRequestedCommand: () => void;
      }) => {
        viewModel: {
          selectedCommandId: string | null;
          stream: 'stdout' | 'stderr';
          suggestStderr: boolean;
          text: string;
          offset: number;
          bytesRead: number;
          eof: boolean;
          chunkSize: number;
          batchLoadedBytes: number;
          hitBatchLimit: boolean;
          followTail: boolean;
          showLineNumbers: boolean;
          wrapLines: boolean;
          loading: boolean;
          error: string | null;
        };
        callbacks: {
          onSelectCommand: (id: string) => void;
          onSelectStream: (stream: 'stdout' | 'stderr') => void;
          onLoadNextChunk: () => void;
          onLoadToEnd: () => void;
          onContinuePastLimit: () => void;
          onToggleFollowTail: () => void;
          onReload: () => void;
          onToggleLineNumbers: () => void;
          onToggleWrapLines: () => void;
        };
      };
    };
    state: {
      PollingProvider: react.ComponentType<{ children?: react.ReactNode }>;
      usePollingControl: () => { triggerRefresh: () => void };
    };
  }

  const { mount } = withHappyDom(t, `${baseUrl}/runs/run-logs`);
  const loaded = await (async () => {
    const result = await build({
      stdin: {
        contents: `
          export * as inspector from ${JSON.stringify(resolve('apps/web/src/features/attempt-inspector/index.ts'))};
          export * as state from ${JSON.stringify(resolve('apps/web/src/state/index.ts'))};
        `,
        resolveDir: resolve('.'),
        loader: 'ts',
      },
      write: false,
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      jsx: 'automatic',
      external: [...externals.keys()],
    });
    const output = result.outputFiles[0];
    assert.ok(output);
    const fn = compileFunction(output.text, [
      'require',
      'module',
      'exports',
    ]) as (
      load: (s: string) => unknown,
      m: { exports: unknown },
      e: unknown,
    ) => void;
    const mod: { exports: unknown } = { exports: {} };
    fn(
      (s) => {
        assert.ok(externals.has(s), `unexpected external ${s}`);
        return externals.get(s);
      },
      mod,
      mod.exports,
    );
    return mod.exports as CombinedLogsMod;
  })();

  interface TestCmd {
    id: string;
    name: string;
    command: string;
    args: unknown;
    startedAt: string;
    endedAt: string | null;
    result: unknown;
  }

  const cmdFailList: TestCmd[] = [
    {
      id: 'cmd-probe',
      name: 'codex',
      command: 'codex',
      args: ['--version'],
      startedAt: '2026-11-24T00:00:00.000Z',
      endedAt: '2026-11-24T00:00:01.000Z',
      result: {
        status: 'exited',
        exitCode: 0,
        exitObserved: true,
        outputComplete: true,
        error: null,
        cleanupErrors: [],
        pid: 1,
        signal: null,
      },
    },
    {
      id: 'cmd-fail',
      name: 'test',
      command: 'pnpm',
      args: ['test'],
      startedAt: '2026-11-24T00:00:01.000Z',
      endedAt: '2026-11-24T00:00:05.000Z',
      result: {
        status: 'exited',
        exitCode: 1,
        exitObserved: true,
        outputComplete: true,
        error: null,
        cleanupErrors: [],
        pid: 2,
        signal: null,
      },
    },
    {
      id: 'cmd-huge',
      name: 'huge',
      command: 'node',
      args: ['huge.js'],
      startedAt: '2026-11-24T00:00:05.000Z',
      endedAt: '2026-11-24T00:00:09.000Z',
      result: {
        status: 'exited',
        exitCode: 0,
        exitObserved: true,
        outputComplete: true,
        error: null,
        cleanupErrors: [],
        pid: 3,
        signal: null,
      },
    },
  ];
  const cmdTailList: TestCmd[] = [
    {
      id: 'cmd-tail',
      name: 'codex',
      command: 'codex',
      args: ['exec'],
      startedAt: '2026-11-24T00:00:10.000Z',
      endedAt: null,
      result: null,
    },
  ];

  let setPropsExternally:
    | ((next: {
        attemptId: string;
        commands: TestCmd[];
        isRunning: boolean;
        enabled: boolean;
      }) => void)
    | null = null;
  const latestLogsRef: {
    current: ReturnType<CombinedLogsMod['inspector']['useCommandLogs']> | null;
  } = { current: null };
  const latestTriggerRefreshRef: { current: (() => void) | null } = {
    current: null,
  };

  function LogsHarness() {
    const [propsState, setPropsState] = react.useState({
      attemptId,
      commands: cmdFailList,
      isRunning: false,
      enabled: false,
    });
    setPropsExternally = setPropsState;
    const ctrl = loaded.state.usePollingControl();
    latestTriggerRefreshRef.current = ctrl.triggerRefresh;
    const logsResult = loaded.inspector.useCommandLogs({
      runId: 'run-logs',
      attemptId: propsState.attemptId,
      commands: propsState.commands,
      isRunning: propsState.isRunning,
      enabled: propsState.enabled,
      requestedCommandId: null,
      onConsumeRequestedCommand: () => {},
    });
    latestLogsRef.current = logsResult;
    return react.createElement(
      'div',
      null,
      logsResult.viewModel.selectedCommandId ?? 'none',
    );
  }

  mount(
    react.createElement(
      loaded.state.PollingProvider,
      null,
      react.createElement(LogsHarness),
    ),
  );

  // 1. 非 logs Tab 时严格不发任何 /logs 请求
  await react.act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(logRequests.length, 0);

  // 2. 切入 logs Tab：跳过 --version 探针，默认选中失败命令 cmd-fail，读取首块 64 KiB，提示切换 stderr
  react.act(() => {
    setPropsExternally?.({
      attemptId,
      commands: cmdFailList,
      isRunning: false,
      enabled: true,
    });
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.bytesRead === 65536,
  );
  assert.equal(latestLogsRef.current?.viewModel.selectedCommandId, 'cmd-fail');
  assert.equal(latestLogsRef.current?.viewModel.suggestStderr, true);
  assert.equal(latestLogsRef.current?.viewModel.eof, false);

  // 3. 加载下一段 64 KiB -> 读完剩余 100 字节到达 EOF
  react.act(() => {
    latestLogsRef.current?.callbacks.onLoadNextChunk();
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.eof === true,
  );
  assert.equal(latestLogsRef.current?.viewModel.bytesRead, 65636);

  // 4. 切换至 stderr -> 重置偏移并读取 stderr 内容
  react.act(() => {
    latestLogsRef.current?.callbacks.onSelectStream('stderr');
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.stream === 'stderr' &&
      latestLogsRef.current.viewModel.text.includes('FATAL: test failed'),
  );
  assert.equal(latestLogsRef.current?.viewModel.suggestStderr, false);
  assert.equal(
    latestLogsRef.current?.viewModel.bytesRead,
    'FATAL: test failed\n'.length,
  );

  // 5. 切换至 2.1 MiB 大命令并切回 stdout 执行「加载至末尾」-> 2 MiB 处停下并标记 hitBatchLimit，手动继续后读完
  react.act(() => {
    latestLogsRef.current?.callbacks.onSelectCommand('cmd-huge');
    latestLogsRef.current?.callbacks.onSelectStream('stdout');
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.selectedCommandId === 'cmd-huge' &&
      latestLogsRef.current.viewModel.bytesRead === 65536,
  );
  react.act(() => {
    latestLogsRef.current?.callbacks.onLoadToEnd();
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.hitBatchLimit === true,
  );
  assert.equal(latestLogsRef.current?.viewModel.eof, false);
  assert.equal(
    latestLogsRef.current?.viewModel.batchLoadedBytes,
    2 * 1024 * 1024,
  );

  react.act(() => {
    latestLogsRef.current?.callbacks.onContinuePastLimit();
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.eof === true,
  );
  assert.equal(latestLogsRef.current?.viewModel.hitBatchLimit, false);
  assert.equal(
    latestLogsRef.current?.viewModel.bytesRead,
    2 * 1024 * 1024 + 65536 + 500,
  );

  // 6. 切换至运行中尝试 + 开启 Follow tail -> 文件追加后增量追读
  react.act(() => {
    setPropsExternally?.({
      attemptId: runningAttemptId,
      commands: cmdTailList,
      isRunning: true,
      enabled: true,
    });
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      !latestLogsRef.current.viewModel.loading &&
      latestLogsRef.current.viewModel.selectedCommandId === 'cmd-tail' &&
      latestLogsRef.current.viewModel.text === 'line-1\n',
  );
  react.act(() => {
    latestLogsRef.current?.callbacks.onToggleFollowTail();
  });
  assert.equal(latestLogsRef.current?.viewModel.followTail, true);
  writeFileSync(tailOutPath, 'line-1\nline-2\n');
  react.act(() => {
    latestTriggerRefreshRef.current?.();
  });
  await waitForCondition(
    () =>
      latestLogsRef.current !== null &&
      latestLogsRef.current.viewModel.text === 'line-1\nline-2\n',
  );

  // 6b. Follow tail 越过 2 MiB 后不计入 batchLoadedBytes 也不触发 hitBatchLimit
  const extraTailBytes = 'T'.repeat(2 * 1024 * 1024 + 1024);
  const expectedTailTotal = 'line-1\nline-2\n'.length + extraTailBytes.length;
  writeFileSync(tailOutPath, `line-1\nline-2\n${extraTailBytes}`);
  for (let i = 0; i < 40; i += 1) {
    const prevOffset = latestLogsRef.current?.viewModel.offset ?? 0;
    if (prevOffset >= expectedTailTotal) break;
    react.act(() => {
      latestTriggerRefreshRef.current?.();
    });
    await waitForCondition(
      () => (latestLogsRef.current?.viewModel.offset ?? 0) > prevOffset,
    );
  }
  assert.equal(latestLogsRef.current?.viewModel.eof, true);
  assert.equal(latestLogsRef.current?.viewModel.hitBatchLimit, false);
  assert.equal(latestLogsRef.current?.viewModel.bytesRead, expectedTailTotal);
  assert.equal(
    latestLogsRef.current?.viewModel.batchLoadedBytes,
    'line-1\n'.length,
  );

  // 7. 在途日志请求在切换流/尝试/卸载时立即通过 AbortController 中止并重置偏移
  const capturedLogSignals: AbortSignal[] = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const str = toUrlString(input);
    if (str.includes('/logs') && str.includes('stream=stderr')) {
      if (init?.signal) capturedLogSignals.push(init.signal);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    return prevFetch(input, init);
  };
  try {
    react.act(() => {
      latestLogsRef.current?.callbacks.onSelectStream('stderr');
    });
    assert.equal(capturedLogSignals.length, 1);
    assert.equal(capturedLogSignals[0]?.aborted, false);
    assert.equal(latestLogsRef.current?.viewModel.offset, 0);
    assert.equal(latestLogsRef.current?.viewModel.text, '');

    react.act(() => {
      latestLogsRef.current?.callbacks.onSelectStream('stdout');
    });
    assert.equal(capturedLogSignals[0]?.aborted, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

await test('Seam 5 (useAttemptInspector): 端到端编排、quality 跳日志、事件检索/首个失败定位、JSON 折叠、Abort 中止与 404 复位', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sofa-web-inspector-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'history.db');
  const logDir = join(root, 'runs', 'run-e2e');
  mkdirSync(logDir, { recursive: true });

  const lintOut = join(logDir, 'cmd-lint.stdout.log');
  const lintErr = join(logDir, 'cmd-lint.stderr.log');
  const testOut = join(logDir, 'cmd-test.stdout.log');
  const testErr = join(logDir, 'cmd-test.stderr.log');
  writeFileSync(lintOut, 'lint ok\n');
  writeFileSync(lintErr, '');
  writeFileSync(testOut, 'running test...\n');
  writeFileSync(testErr, 'AssertionError: expected 1 to equal 2\n');

  const history = openHistory(dbPath);
  let qualityAttemptId = '';
  let builderAttemptId = '';
  try {
    history.start({
      runId: 'run-e2e',
      executionId: 'exec-1',
      checkout: '/repo/sofa',
      project: 'sofa',
      workflow: 'build',
      request: { version: 2, text: 'E2E' },
      config: {},
      specification: null,
    });

    const stgBuilder = history.beginStage('run-e2e', 'exec-1', 'builder', 1);
    builderAttemptId = stgBuilder.attemptId;
    history.recordEvent(builderAttemptId, {
      identity: 'tool:e1:completed',
      kind: 'tool',
      visible: true,
      data: {
        kind: 'tool',
        phase: 'completed',
        threadId: 'th-1',
        turnId: 'tu-1',
        itemId: 'e1',
        name: 'commandExecution',
        status: 'completed',
        observedAt: '2026-11-24T00:00:01.000Z',
        startedAt: '2026-11-24T00:00:00.000Z',
        completedAt: '2026-11-24T00:00:01.000Z',
        inputSummary: 'ls -la',
        resultSummary: 'ok',
        details: { exitCode: 0 },
      },
    });
    history.recordEvent(builderAttemptId, {
      identity: 'tool:e2:completed',
      kind: 'tool',
      visible: true,
      data: {
        kind: 'tool',
        phase: 'completed',
        threadId: 'th-1',
        turnId: 'tu-1',
        itemId: 'e2',
        name: 'commandExecution',
        status: 'failed',
        observedAt: '2026-11-24T00:00:02.000Z',
        startedAt: '2026-11-24T00:00:01.000Z',
        completedAt: '2026-11-24T00:00:02.000Z',
        inputSummary: 'pnpm test',
        resultSummary: 'failed',
        details: { exitCode: 1 },
      },
    });
    history.finishStage(stgBuilder, {
      status: 'completed',
      result: {
        role: 'builder',
        input: 'build it',
        instructions: 'follow AGENTS.md',
        settings: { model: 'gpt-5', reasoningEffort: 'high' },
        executable: 'codex',
        version: '1.0.0',
        threadId: 'th-1',
        actual: {
          model: 'gpt-5',
          modelProvider: 'openai',
          reasoningEffort: 'high',
        },
        turns: [],
        usage: { modelContextWindow: 128000, total: { totalTokens: 5000 } },
        protection: { checked: true, violations: [] },
        error: null,
        result: {
          role: 'builder',
          commitMessage: 'feat: done',
          summary: 'implemented',
          scopeExtensions: [],
          remainingIssues: [],
        },
      },
    });

    const stgQuality = history.beginStage('run-e2e', 'exec-1', 'quality', 1);
    qualityAttemptId = stgQuality.attemptId;
    history.startCommand({
      id: 'cmd-lint',
      attemptId: qualityAttemptId,
      ordinal: 0,
      name: 'lint',
      command: 'pnpm',
      args: ['lint'],
      cwd: '/repo/sofa',
      stdout: lintOut,
      stderr: lintErr,
    });
    history.finishCommand('cmd-lint', {
      status: 'exited',
      pid: 10,
      exitCode: 0,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.startCommand({
      id: 'cmd-test',
      attemptId: qualityAttemptId,
      ordinal: 1,
      name: 'test',
      command: 'pnpm',
      args: ['test'],
      cwd: '/repo/sofa',
      stdout: testOut,
      stderr: testErr,
    });
    history.finishCommand('cmd-test', {
      status: 'exited',
      pid: 11,
      exitCode: 1,
      signal: null,
      error: null,
      cleanupErrors: [],
      outputComplete: true,
      exitObserved: true,
    });
    history.finishStage(stgQuality, {
      status: 'completed',
      result: {
        passed: false,
        checks: [
          {
            name: 'lint',
            stdout: lintOut,
            stderr: lintErr,
            result: {
              status: 'exited',
              pid: 10,
              exitCode: 0,
              signal: null,
              error: null,
              cleanupErrors: [],
              outputComplete: true,
              exitObserved: true,
            },
          },
          {
            name: 'test',
            stdout: testOut,
            stderr: testErr,
            result: {
              status: 'exited',
              pid: 11,
              exitCode: 1,
              signal: null,
              error: 'failed',
              cleanupErrors: [],
              outputComplete: true,
              exitObserved: true,
            },
          },
        ],
      },
    });
  } finally {
    history.close();
  }

  const baseUrl = await startTestServer(t, dbPath);
  const abortedSignals: AbortSignal[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (init?.signal) {
      abortedSignals.push(init.signal);
    }
    const resolvedUrl =
      typeof input === 'string' ? new URL(input, baseUrl) : input;
    return originalFetch(resolvedUrl, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  interface CombinedE2E {
    inspector: {
      useAttemptInspector: (opts: {
        runId: string;
        attemptId: string | null;
        runDetail: unknown;
        matrixCollapsed: boolean;
        onSelectAttempt: (id: string) => void;
        onToggleMatrixCollapsed: () => void;
        onResetToDefaultAttempt: () => void;
      }) => {
        viewModel: {
          state: string;
          activeTab?: string;
          tabs?: Array<{
            id: string;
            count: number | null;
            hasFailure: boolean;
            disabled: boolean;
          }>;
          output?: {
            kind: string;
            checks?: Array<{ name: string; commandId: string | null }>;
          };
          events?: {
            items: Array<{ rowKey: string; failed: boolean }>;
            counts: { all: number; failed: number };
            firstFailedRowKey: string | null;
            highlightedRowKey: string | null;
            expandedKeys: ReadonlySet<string>;
          };
          logs?: {
            selectedCommandId: string | null;
            text: string;
          };
          json?: {
            topLevelEntries: Array<{ key: string; collapsible: boolean }>;
            collapsedKeys: ReadonlySet<string>;
          };
        };
        callbacks: {
          onResetToDefaultAttempt: () => void;
          onSelectTab: (tab: string) => void;
          output: {
            onJumpToCommandLog: (cmdId: string) => void;
          };
          events: {
            onChangeFilter: (f: string) => void;
            onChangeQuery: (q: string) => void;
            onJumpToFirstFailed: () => void;
          };
          json: {
            onCollapseAll: () => void;
            onExpandAll: () => void;
          };
        };
      };
    };
    api: {
      fetchRunDetail: (runId: string, signal: AbortSignal) => Promise<unknown>;
    };
    state: {
      PollingProvider: react.ComponentType<{ children?: react.ReactNode }>;
    };
  }

  const { mount } = withHappyDom(t, `${baseUrl}/runs/run-e2e`);
  const loaded = await (async () => {
    const result = await build({
      stdin: {
        contents: `
          export * as inspector from ${JSON.stringify(resolve('apps/web/src/features/attempt-inspector/index.ts'))};
          export * as api from ${JSON.stringify(resolve('apps/web/src/api/index.ts'))};
          export * as state from ${JSON.stringify(resolve('apps/web/src/state/index.ts'))};
        `,
        resolveDir: resolve('.'),
        loader: 'ts',
      },
      write: false,
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      jsx: 'automatic',
      external: [...externals.keys()],
    });
    const output = result.outputFiles[0];
    assert.ok(output);
    const fn = compileFunction(output.text, [
      'require',
      'module',
      'exports',
    ]) as (
      load: (s: string) => unknown,
      m: { exports: unknown },
      e: unknown,
    ) => void;
    const mod: { exports: unknown } = { exports: {} };
    fn(
      (s) => {
        assert.ok(externals.has(s), `unexpected external ${s}`);
        return externals.get(s);
      },
      mod,
      mod.exports,
    );
    return mod.exports as CombinedE2E;
  })();

  const ac = new AbortController();
  const runDetail = await loaded.api.fetchRunDetail('run-e2e', ac.signal);

  let setAttemptIdExternally: ((id: string | null) => void) | null = null;
  let resetCalled = 0;
  const latestPropsRef: {
    current: ReturnType<CombinedE2E['inspector']['useAttemptInspector']> | null;
  } = { current: null };

  function E2EHarness() {
    const [attemptId, setAttemptId] = react.useState<string | null>(
      builderAttemptId,
    );
    setAttemptIdExternally = setAttemptId;
    const props = loaded.inspector.useAttemptInspector({
      runId: 'run-e2e',
      attemptId,
      runDetail,
      matrixCollapsed: false,
      onSelectAttempt: setAttemptId,
      onToggleMatrixCollapsed: () => {},
      onResetToDefaultAttempt: () => {
        resetCalled += 1;
        setAttemptId(builderAttemptId);
      },
    });
    latestPropsRef.current = props;
    return react.createElement('div', null, props.viewModel.state);
  }

  mount(
    react.createElement(
      loaded.state.PollingProvider,
      null,
      react.createElement(E2EHarness),
    ),
  );

  // 1. Builder ready -> 验证事件流筛选与 jumpToFirstFailed + JSON 全部折叠/展开
  await waitForCondition(
    () => latestPropsRef.current?.viewModel.state === 'ready',
  );
  assert.equal(latestPropsRef.current?.viewModel.events?.counts.all, 2);
  assert.equal(latestPropsRef.current?.viewModel.events?.counts.failed, 1);

  react.act(() => {
    latestPropsRef.current?.callbacks.events.onJumpToFirstFailed();
  });
  const firstFailedKey =
    latestPropsRef.current?.viewModel.events?.firstFailedRowKey;
  assert.ok(firstFailedKey);
  assert.equal(
    latestPropsRef.current?.viewModel.events?.highlightedRowKey,
    firstFailedKey,
  );
  assert.equal(
    latestPropsRef.current?.viewModel.events?.expandedKeys.has(firstFailedKey),
    true,
  );

  react.act(() => {
    latestPropsRef.current?.callbacks.events.onChangeFilter('failed');
    latestPropsRef.current?.callbacks.events.onChangeQuery('pnpm');
  });
  assert.equal(latestPropsRef.current?.viewModel.events?.items.length, 1);

  react.act(() => {
    latestPropsRef.current?.callbacks.json.onCollapseAll();
  });
  assert.ok(
    (latestPropsRef.current?.viewModel.json?.collapsedKeys.size ?? 0) > 0,
  );
  react.act(() => {
    latestPropsRef.current?.callbacks.json.onExpandAll();
  });
  assert.equal(latestPropsRef.current?.viewModel.json?.collapsedKeys.size, 0);

  // 2. 切到 quality 并从检查项一键跳到命令日志的 lint 命令
  react.act(() => {
    setAttemptIdExternally?.(qualityAttemptId);
  });
  await waitForCondition(
    () =>
      latestPropsRef.current?.viewModel.state === 'ready' &&
      latestPropsRef.current.viewModel.output?.kind === 'quality',
  );
  // 切换尝试时应已中止/重置事件展开态
  assert.equal(latestPropsRef.current?.viewModel.events?.expandedKeys.size, 0);
  assert.equal(
    latestPropsRef.current?.viewModel.output?.checks?.[0]?.commandId,
    'cmd-lint',
  );

  react.act(() => {
    latestPropsRef.current?.callbacks.output.onJumpToCommandLog('cmd-lint');
  });
  await waitForCondition(
    () =>
      latestPropsRef.current?.viewModel.activeTab === 'logs' &&
      latestPropsRef.current.viewModel.logs?.selectedCommandId === 'cmd-lint' &&
      latestPropsRef.current.viewModel.logs?.text === 'lint ok\n',
  );

  // 3. 切到不存在的尝试 -> not-found -> 回调复位默认尝试
  react.act(() => {
    setAttemptIdExternally?.('att-missing-404');
  });
  await waitForCondition(
    () => latestPropsRef.current?.viewModel.state === 'not-found',
  );
  react.act(() => {
    latestPropsRef.current?.callbacks.onResetToDefaultAttempt();
  });
  assert.equal(resetCalled, 1);
  await waitForCondition(
    () => latestPropsRef.current?.viewModel.state === 'ready',
  );
});
