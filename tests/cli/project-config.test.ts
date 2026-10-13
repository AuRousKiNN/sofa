import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios } from '../support/environment.js';

const scenario = scenarios(async (env) => {
  await env.initialize();
});
scenario(
  '项目初始化幂等，项目配置覆盖后可删除并重新继承全局值',
  async (env) => {
    const first = await env.cli(['project', 'init']);
    const second = await env.cli(['project', 'init']);
    assert.equal(first.stdout, second.stdout);
    await env.cli([
      'config',
      'set',
      'defaults.model',
      '"global-model"',
      '--global',
    ]);
    await env.cli([
      'config',
      'set',
      'defaults.model',
      '"project-model"',
      '--project',
    ]);
    assert.match(
      (await env.cli(['config', 'get', 'defaults.model'])).stdout,
      /project-model/,
    );
    await env.cli(['config', 'unset', 'defaults.model', '--project']);
    const inherited = await env.cli(['config', 'get', 'defaults.model']);
    assert.match(inherited.stdout, /global-model/);
    assert.match(inherited.stdout, /global/);
  },
);
scenario('配置参数错误返回 2，基线不继承前一场景的覆盖', async (env) => {
  const baseline = await env.cli(['config', 'get', 'defaults.model']);
  assert.match(baseline.stdout, /gpt-6-sol/);
  await env.cli(['config', 'set', 'defaults.model', '"bad"'], 2);
  await env.cli(['config', 'set', 'codex.fast_mode', '"bad"', '--project'], 2);
  assert.equal(
    (await env.cli(['config', 'get', 'defaults.model'])).stdout,
    baseline.stdout,
  );
});
scenario('同名全局和项目工作流分别发现，列表不执行源码', async (env) => {
  await mkdir(join(env.repo, '.sofa/workflows'), { recursive: true });
  await writeFile(
    join(env.repo, '.sofa/workflows/quality.ts'),
    'throw new Error("列表不能加载我");',
  );
  const result = await env.cli(['workflow', 'list']);
  assert.match(result.stdout, /global:quality/);
  assert.match(result.stdout, /project:quality/);
  const outside = await env.cli(['workflow', 'list'], 0, env.home);
  assert.match(outside.stdout, /global:quality/);
  assert.doesNotMatch(outside.stdout, /project:quality/);
});
