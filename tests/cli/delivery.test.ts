import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from '../support/environment.js';
import { openDatabase } from '../../src/modules/storage/index.js';
import { getRunDetails } from '../../src/modules/runs/index.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
  await mkdir(join(env.repo, 'specs/search'), { recursive: true });
  await writeFile(
    join(env.repo, 'specs/search/spec.md'),
    '---\nrevision: 1\n---\n# 搜索\n提供搜索功能。\n',
  );
  await env.git('add', 'specs');
  await env.git('commit', '-m', '登记搜索规格');
});
const builder = {
  files: {
    '$REPORT/builder.md': '已实现搜索',
    '$WORKSPACE/search.txt': 'search implemented',
  },
  output: {
    status: 'success',
    summary: '已实现搜索',
    artifacts: [{ path: '$REPORT/builder.md' }],
    handoff: '',
    commitMessage: '实现搜索功能',
  },
};
const scout = {
  files: { '$REPORT/scout.md': 'search.txt 提供实现' },
  output: {
    status: 'success',
    summary: '找到实现',
    artifacts: [{ path: '$REPORT/scout.md' }],
    handoff: '',
    findings: [{ file: 'search.txt', note: '已实现' }],
  },
};
const reviewer = {
  files: { '$REPORT/reviewer.md': '检查通过，需求已满足' },
  output: {
    status: 'success',
    summary: '批准交付',
    artifacts: [{ path: '$REPORT/reviewer.md' }],
    handoff: '',
    approved: true,
    findings: [
      {
        requirement: '搜索',
        met: true,
        evidence: 'search.txt 已实现；检查通过',
      },
    ],
    blocking: [],
    requiredVerification: [],
  },
};
const documenter = {
  files: {
    '$REPORT/drafts/execution.md': '# 执行报告\n已实现搜索且检查通过。',
    '$REPORT/drafts/overview.md': '# 现状\n搜索已实现。',
  },
  output: {
    status: 'success',
    summary: '记录交付',
    artifacts: [
      { path: '$REPORT/drafts/execution.md' },
      { path: '$REPORT/drafts/overview.md' },
    ],
    handoff: '',
    executionDraftPath: '$REPORT/drafts/execution.md',
    overviewDraftPath: '$REPORT/drafts/overview.md',
    documentedFiles: ['search.txt'],
    commitMessage: '记录搜索交付结果',
  },
};
scenario(
  '已有规格 build 经实施检查评审发布和 Git 收尾，正式结果可查询',
  async (env) => {
    const head = await env.git('rev-parse', 'HEAD');
    await writeFile(
      join(env.state, 'codex.json'),
      JSON.stringify([builder, scout, reviewer, documenter]),
    );
    await env.cli([
      'run',
      'global:build',
      '--spec',
      'specs/search/spec.md',
      '--run-id',
      'delivered',
    ]);
    assert.notEqual(await env.git('rev-parse', 'HEAD'), head);
    assert.equal(
      await readFile(join(env.repo, 'search.txt'), 'utf8'),
      'search implemented',
    );
    assert.match(
      await readFile(join(env.repo, 'specs/search/README.md'), 'utf8'),
      /搜索/,
    );
    const db = openDatabase({
      path: join(env.home, '.sofa/sofa.db'),
      scope: 'global',
    });
    try {
      const result = getRunDetails(db, 'delivered');
      assert.ok(result);
      assert.equal(result.run.status, 'success');
      assert.equal(result.agentCalls.length, 4);
      assert.equal(result.delivery.checkpoint?.status, 'completed');
    } finally {
      db.close();
    }
    await env.cli(['index']);
    await env.cli(['sync', '--run-id', 'delivered']);
  },
);
for (const mode of ['resume', 'retry']) {
  scenario(
    `文档角色失败保存真实 stopped，${mode} 在原树用新 ID 完成交付`,
    async (env) => {
      const failedDocument = {
        ...documenter,
        output: {
          ...documenter.output,
          status: 'fail',
          summary: '文档环境阻塞',
        },
      };
      await writeFile(
        join(env.state, 'codex.json'),
        JSON.stringify([
          builder,
          scout,
          reviewer,
          failedDocument,
          failedDocument,
        ]),
      );
      await env.cli(
        [
          'run',
          'global:build',
          '--spec',
          'specs/search/spec.md',
          '--run-id',
          'stopped',
        ],
        1,
      );
      const db = openDatabase({
        path: join(env.home, '.sofa/sofa.db'),
        scope: 'global',
      });
      try {
        assert.equal(
          getRunDetails(db, 'stopped')?.delivery.checkpoint?.status,
          'stopped',
        );
      } finally {
        db.close();
      }
      await rm(join(env.state, 'codex.json.cursor'));
      await writeFile(
        join(env.state, 'codex.json'),
        JSON.stringify(
          mode === 'resume'
            ? [documenter]
            : [builder, scout, reviewer, documenter],
        ),
      );
      await env.cli(['runs', mode, 'stopped', '--run-id', 'recovered']);
      const query = openDatabase({
        path: join(env.home, '.sofa/sofa.db'),
        scope: 'global',
      });
      try {
        const result = getRunDetails(query, 'recovered');
        assert.ok(result);
        assert.equal(result.run.status, 'success');
        assert.equal(result.agentCalls.length, mode === 'resume' ? 1 : 4);
        assert.equal(getRunDetails(query, 'stopped')?.run.status, 'fail');
      } finally {
        query.close();
      }
      assert.match(
        (await env.cli(['runs', 'show', 'recovered'])).stdout,
        /stopped/,
      );
    },
  );
}
