import assert from 'node:assert/strict';
import {
  access,
  cp,
  link,
  readFile,
  rename,
  rm,
  writeFile,
  mkdir,
} from 'node:fs/promises';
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

function projectId(output: string): string {
  const match = /项目已(?:初始化|重新关联)：([^\s]+)/u.exec(output);
  assert.ok(match?.[1], output);
  return match[1];
}

scenario(
  '首次安装在排除规则失败后可重试，复用已保存身份且未提前登记',
  async (env) => {
    const fresh = join(env.state, 'fresh');
    await mkdir(fresh);
    const initialized = await env.command('git', ['init', '-b', 'main'], fresh);
    assert.equal(initialized.code, 0, initialized.stderr);
    const exclude = join(fresh, '.git/info/exclude');
    const original = await readFile(exclude, 'utf8');
    const alias = join(env.state, 'exclude-alias');
    // 硬链接仍是普通文件，安装在保存身份之后拒绝修改非独立排除文件。
    await link(exclude, alias);
    const failed = await env.cli(['project', 'init'], 2, fresh);
    assert.match(failed.stderr, /Git 排除文件不是独立普通文件/);
    await access(join(fresh, '.sofa/project.db'));
    assert.equal(await readFile(exclude, 'utf8'), original);
    await env.cli(['config', 'get', 'defaults.model'], 2, fresh);
    const partial = join(env.state, 'partial-copy');
    await cp(fresh, partial, { recursive: true });
    await rm(alias);
    await writeFile(exclude, original + '\n/.sofa/\n');
    // 必要目录和排除已齐备，普通查询仍拒绝，直到 init 完成登记。
    await env.cli(['config', 'get', 'defaults.model'], 2, fresh);
    const retried = projectId(
      (await env.cli(['project', 'init'], 0, fresh)).stdout,
    );
    assert.equal(
      projectId((await env.cli(['project', 'init'], 0, fresh)).stdout),
      retried,
    );
    await env.cli(['config', 'get', 'defaults.model'], 0, fresh);
    // 独立重关联失败时留下的副本，公开结果证明首次失败已保存相同 ID。
    assert.equal(
      projectId(
        (await env.cli(['project', 'relink', '--move'], 0, partial)).stdout,
      ),
      retried,
    );
  },
);

scenario('项目移动须显式 relink，保留身份、配置和原运行历史', async (env) => {
  const id = projectId((await env.cli(['project', 'init'])).stdout);
  await env.cli([
    'config',
    'set',
    'defaults.model',
    '"moved-model"',
    '--project',
  ]);
  await env.cli([
    'run',
    'global:quality',
    '移动前运行',
    '--run-id',
    'before-move',
  ]);
  const moved = join(env.state, 'moved');
  await rename(env.repo, moved);
  await env.cli(['project', 'init'], 2, moved);
  await env.cli(['config', 'get', 'defaults.model'], 2, moved);
  assert.equal(
    projectId((await env.cli(['project', 'relink'], 0, moved)).stdout),
    id,
  );
  assert.match(
    (await env.cli(['config', 'get', 'defaults.model'], 0, moved)).stdout,
    /moved-model/,
  );
  const history = await env.cli(['runs', 'list'], 0, moved);
  assert.match(history.stdout, /before-move\tsuccess/);
  assert.ok(history.stdout.includes(env.repo), history.stdout);
});

scenario(
  '完整复制须选择身份，新身份保留配置并隔离历史，move 则迁移原身份',
  async (env) => {
    const id = projectId((await env.cli(['project', 'init'])).stdout);
    await env.cli([
      'config',
      'set',
      'defaults.model',
      '"copied-model"',
      '--project',
    ]);
    await env.cli([
      'run',
      'global:quality',
      '复制前运行',
      '--run-id',
      'before-copy',
    ]);
    const copy = join(env.state, 'copy');
    await cp(env.repo, copy, { recursive: true });
    await env.cli(['project', 'init'], 2, copy);
    await env.cli(['project', 'relink'], 2, copy);
    assert.match((await env.cli(['runs', 'list'])).stdout, /before-copy/);
    const newId = projectId(
      (await env.cli(['project', 'init', '--new-identity'], 0, copy)).stdout,
    );
    assert.notEqual(newId, id);
    assert.equal(
      projectId((await env.cli(['project', 'init'], 0, copy)).stdout),
      newId,
    );
    assert.match(
      (await env.cli(['config', 'get', 'defaults.model'], 0, copy)).stdout,
      /copied-model/,
    );
    assert.doesNotMatch(
      (await env.cli(['runs', 'list'], 0, copy)).stdout,
      /before-copy/,
    );
    assert.equal(projectId((await env.cli(['project', 'init'])).stdout), id);
    const migration = join(env.state, 'migration-copy');
    await cp(env.repo, migration, { recursive: true });
    assert.equal(
      projectId(
        (await env.cli(['project', 'relink', '--move'], 0, migration)).stdout,
      ),
      id,
    );
    assert.match(
      (await env.cli(['runs', 'list'], 0, migration)).stdout,
      /before-copy/,
    );
    await env.cli(['config', 'get', 'defaults.model'], 2);
  },
);

scenario(
  '关联工作树共享配置和源码，重复初始化补齐目录但保留已有内容',
  async (env) => {
    const id = projectId((await env.cli(['project', 'init'])).stdout);
    const linked = join(env.state, 'linked');
    await env.git('worktree', 'add', '-b', 'linked', linked);
    await env.cli(
      ['config', 'set', 'defaults.model', '"shared-model"', '--project'],
      0,
      linked,
    );
    assert.match(
      (await env.cli(['config', 'get', 'defaults.model'])).stdout,
      /shared-model/,
    );
    const source = join(env.repo, '.sofa/workflows/shared.ts');
    await writeFile(source, 'export default () => 0;');
    await rm(join(env.repo, '.sofa/indexes'), { recursive: true });
    await env.cli(['workflow', 'list'], 2, linked);
    await assert.rejects(access(join(env.repo, '.sofa/indexes')), {
      code: 'ENOENT',
    });
    assert.equal(
      projectId((await env.cli(['project', 'init'], 0, linked)).stdout),
      id,
    );
    await access(join(env.repo, '.sofa/indexes'));
    await assert.rejects(access(join(linked, '.sofa')), { code: 'ENOENT' });
    assert.equal(await readFile(source, 'utf8'), 'export default () => 0;');
    assert.match(
      (await env.cli(['config', 'get', 'defaults.model'], 0, linked)).stdout,
      /shared-model/,
    );
    const listing = await env.cli(['workflow', 'list'], 0, linked);
    assert.match(listing.stdout, /project:shared/);
    assert.ok(listing.stdout.includes(source));
    assert.equal(await env.git('status', '--porcelain'), '');
  },
);

scenario(
  '对象逐项继承，数组整体替换且空数组不回退，unset 恢复全局值与来源',
  async (env) => {
    await env.cli([
      'config',
      'set',
      'defaults',
      '{"model":"array-model","writes":["src/","docs/"]}',
      '--global',
    ]);
    await env.cli([
      'config',
      'set',
      'defaults',
      '{"writes":["src/"]}',
      '--project',
    ]);
    assert.deepEqual(
      JSON.parse((await env.cli(['config', 'get', 'defaults.writes'])).stdout),
      {
        values: { defaults: { writes: ['src/'] } },
        sources: { 'defaults.writes': 'project' },
      },
    );
    assert.deepEqual(
      JSON.parse((await env.cli(['config', 'get', 'defaults.model'])).stdout),
      {
        values: { defaults: { model: 'array-model' } },
        sources: { 'defaults.model': 'global' },
      },
    );
    await env.cli(['config', 'set', 'defaults.writes', '[]', '--project']);
    assert.deepEqual(
      JSON.parse((await env.cli(['config', 'get', 'defaults.writes'])).stdout),
      {
        values: { defaults: { writes: [] } },
        sources: { 'defaults.writes': 'project' },
      },
    );
    await env.cli(['config', 'unset', 'defaults.writes', '--project']);
    assert.deepEqual(
      JSON.parse((await env.cli(['config', 'get', 'defaults.writes'])).stdout),
      {
        values: { defaults: { writes: ['src/', 'docs/'] } },
        sources: { 'defaults.writes': 'global' },
      },
    );
  },
);

scenario(
  '发现仅列顶层合法 TypeScript 候选，缺少全局目录时列表为空',
  async (env) => {
    const directory = join(env.repo, '.sofa/workflows');
    await mkdir(join(directory, 'common'));
    for (const name of [
      'visible.ts',
      'types.d.ts',
      'ignored.js',
      '_invalid.ts',
      'common/nested.ts',
    ])
      await writeFile(
        join(directory, name),
        'throw new Error("不应加载候选");',
      );
    const listing = await env.cli(
      ['workflow', 'list', '--cwd', env.repo],
      0,
      env.home,
    );
    assert.match(listing.stdout, /project:visible/);
    assert.doesNotMatch(
      listing.stdout,
      /project:(types|ignored|_invalid|nested)/,
    );
    await rm(join(env.home, '.sofa/workflow'), { recursive: true });
    assert.doesNotMatch(
      (await env.cli(['workflow', 'list'], 0, env.home)).stdout,
      /global:/,
    );
    await env.cli(['run', 'global:quality', '缺少源码'], 2);
  },
);

scenario('新运行读取最新入口及共用源码，显式同名来源各自执行', async (env) => {
  const directory = join(env.repo, '.sofa/workflows');
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  await mkdir(join(directory, 'common'));
  await writeFile(
    join(directory, 'common/message.ts'),
    'export const message = "common-v1";',
  );
  const source = join(directory, 'refresh.ts');
  await writeFile(
    source,
    'import { message } from "./common/message.js"; export default async (ctx) => { await ctx.phase({name: "source", kind: "code", owner: "test", description: "观察源码版本"}, async (phase) => { phase.log({message, entry: "entry-v1"}); }); return ctx.finish(); };',
  );
  await writeFile(
    join(env.home, '.sofa/workflow/refresh.ts'),
    'export default async (ctx) => { await ctx.phase({name: "source", kind: "code", owner: "test", description: "观察源码来源"}, async (phase) => { phase.log({message: "global-only"}); }); return ctx.finish(); };',
  );
  await env.cli(['run', 'project:refresh', '--run-id', 'refresh-first']);
  const first = (await env.cli(['runs', 'logs', 'refresh-first'])).stdout;
  assert.match(first, /common-v1/);
  assert.match(first, /entry-v1/);
  await writeFile(
    join(directory, 'common/message.ts'),
    'export const message = "common-v2";',
  );
  await writeFile(
    source,
    'import { message } from "./common/message.js"; export default async (ctx) => { await ctx.phase({name: "source", kind: "code", owner: "test", description: "观察源码版本"}, async (phase) => { phase.log({message, entry: "entry-v2"}); }); return ctx.finish(); };',
  );
  await env.cli(['run', 'project:refresh', '--run-id', 'refresh-second']);
  const second = (await env.cli(['runs', 'logs', 'refresh-second'])).stdout;
  assert.match(second, /common-v2/);
  assert.match(second, /entry-v2/);
  assert.doesNotMatch(second, /common-v1|entry-v1|global-only/);
  await env.cli(['run', 'global:refresh', '--run-id', 'refresh-global']);
  const global = (await env.cli(['runs', 'logs', 'refresh-global'])).stdout;
  assert.match(global, /global-only/);
  assert.doesNotMatch(global, /common-v[12]|entry-v[12]/);
});

scenario(
  '入口及依赖加载错误保留诊断且不回退同名来源，不创建运行记录',
  async (env) => {
    const directory = join(env.repo, '.sofa/workflows');
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    const cases = [
      { name: 'missing', source: null, error: /not-found/ },
      {
        name: 'invalid',
        source: 'export default 42;',
        error: /默认导出必须是函数/,
      },
      {
        name: 'syntax',
        source: 'export default (',
        error: /源码或依赖加载失败/,
      },
      {
        name: 'dependency',
        source: 'import "./missing-dependency.js"; export default () => 0;',
        error: /missing-dependency/,
      },
      {
        name: 'top-level',
        source: 'throw new Error("加载失败标记"); export default () => 0;',
        error: /加载失败标记/,
      },
    ];
    for (const item of cases) {
      await writeFile(
        join(env.home, `.sofa/workflow/${item.name}.ts`),
        'export default () => 0;',
      );
      if (item.source !== null)
        await writeFile(join(directory, `${item.name}.ts`), item.source);
      const id = `rejected-${item.name}`;
      const result = await env.cli(
        ['run', `project:${item.name}`, '--run-id', id],
        2,
      );
      assert.match(result.stderr, item.error);
      assert.ok(result.stderr.includes(`project:${item.name}`));
      assert.doesNotMatch(
        (await env.cli(['runs', 'list'])).stdout,
        new RegExp(id),
      );
    }
  },
);

scenario(
  '初始化拒绝覆盖用户文件、未知配置及已跟踪安装，保留冲突现场',
  async (env) => {
    for (const name of [
      'user-file',
      'unknown-config',
      'tracked-installation',
    ]) {
      const fresh = join(env.state, name);
      await mkdir(fresh);
      const initialized = await env.command(
        'git',
        ['init', '-b', 'main'],
        fresh,
      );
      assert.equal(initialized.code, 0, initialized.stderr);
      const installation = join(fresh, '.sofa');
      await mkdir(installation);
      const conflict = join(
        installation,
        name === 'unknown-config'
          ? 'config.json'
          : name === 'user-file'
            ? 'workflows'
            : 'tracked.txt',
      );
      await writeFile(conflict, '用户内容必须保留');
      if (name === 'tracked-installation') {
        const added = await env.command(
          'git',
          ['add', '.sofa/tracked.txt'],
          fresh,
        );
        assert.equal(added.code, 0, added.stderr);
      }
      const before = await readFile(join(fresh, '.git/info/exclude'), 'utf8');
      const result = await env.cli(['project', 'init'], 2, fresh);
      assert.match(result.stderr, /冲突/);
      assert.equal(await readFile(conflict, 'utf8'), '用户内容必须保留');
      assert.equal(
        await readFile(join(fresh, '.git/info/exclude'), 'utf8'),
        before,
      );
      await assert.rejects(access(join(installation, 'project.db')), {
        code: 'ENOENT',
      });
    }
  },
);
