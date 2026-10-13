import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from '../support/environment.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});
scenario(
  'prompt 默认 builder 通过真实协议保存本机报告，不自动提交',
  async (env) => {
    const head = await env.git('rev-parse', 'HEAD');
    await writeFile(
      join(env.state, 'codex.json'),
      JSON.stringify([
        {
          files: { '$REPORT/builder.md': '已完成检查' },
          output: {
            status: 'success',
            summary: 'builder 完成',
            artifacts: [{ path: '$REPORT/builder.md' }],
            handoff: '',
            commitMessage: '',
          },
        },
      ]),
    );
    await env.cli([
      'run',
      'global:prompt',
      '检查项目',
      '--run-id',
      'prompt-builder',
    ]);
    assert.match(
      (await env.cli(['runs', 'show', 'prompt-builder'])).stdout,
      /builder/,
    );
    assert.equal(await env.git('rev-parse', 'HEAD'), head);
  },
);
scenario('scout 无发现仍保存报告，业务文件保持原样', async (env) => {
  await writeFile(
    join(env.state, 'codex.json'),
    JSON.stringify([
      {
        files: { '$REPORT/scout.md': '没有发现' },
        output: {
          status: 'success',
          summary: '没有发现',
          artifacts: [{ path: '$REPORT/scout.md' }],
          handoff: '',
          findings: [],
        },
      },
    ]),
  );
  await env.cli(['run', 'global:scout', '调查项目', '--run-id', 'scout-empty']);
  assert.equal(
    await readFile(join(env.repo, 'README.md'), 'utf8'),
    '# 测试项目\n',
  );
  assert.match(
    (await env.cli(['runs', 'logs', 'scout-empty'])).stdout,
    /没有发现/,
  );
});
scenario(
  '独立 reviewer 否决仍表示调用成功，prompt 禁止 planner',
  async (env) => {
    await writeFile(
      join(env.state, 'codex.json'),
      JSON.stringify([
        {
          files: { '$REPORT/reviewer.md': '未通过评审' },
          output: {
            status: 'success',
            summary: '否决',
            artifacts: [{ path: '$REPORT/reviewer.md' }],
            handoff: '',
            approved: false,
            findings: [],
            blocking: [],
            requiredVerification: [],
          },
        },
      ]),
    );
    await env.cli([
      'run',
      'global:prompt',
      '评审',
      '--agent',
      'reviewer',
      '--run-id',
      'review-denied',
    ]);
    await env.cli(['run', 'global:prompt', '规划', '--agent', 'planner'], 2);
  },
);
