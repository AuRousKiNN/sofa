import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../storage/index.js';
import { createConfiguration, ConfigurationError } from './index.js';
import type { Configuration } from './index.js';

function environment(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-configuration-'));
  const global = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const project = openDatabase({
    scope: 'project',
    path: join(directory, 'project.db'),
  });
  t.after(() => {
    project.close();
    global.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const configuration = createConfiguration({
    globalDatabase: global,
    projectDatabase: project,
  });
  return { directory, global, project, configuration };
}
function quality(configuration: Configuration) {
  for (const name of ['test', 'lint', 'typecheck', 'build'])
    configuration.set('project', `quality.checks.${name}.argv`, ['pnpm', name]);
}

await test('首次配置建立、初始六角色与重复打开保留修改及全局缺失', (t) => {
  const env = environment(t);
  const initial = env.configuration.snapshot({}, { requireQuality: false });
  assert.equal(initial.values.agents.planner.model, 'gpt-6-astra');
  assert.equal(initial.values.agents.builder.model, 'gpt-6.1-sol');
  assert.deepEqual(initial.values.agents.reviewer.writes, []);
  assert.equal(initial.values.agents.builder.writes, null);
  assert.equal(initial.values.agents.decomposer.subagents.max_concurrent, 6);
  assert.equal(initial.values.agents.scout.subagents.enabled, true);
  assert.equal(initial.sources['agents.builder.writes'], 'global');
  assert.deepEqual(env.configuration.list('project').values, {});
  assert.equal(
    env.global.db.all(sql`SELECT * FROM configuration_initialization`).length,
    1,
  );
  env.configuration.set('global', 'codex.fast_mode', true);
  env.configuration.unset('global', 'defaults.model');
  env.global.close();
  const reopened = openDatabase({
    scope: 'global',
    path: join(env.directory, 'global.db'),
  });
  try {
    const config = createConfiguration({ globalDatabase: reopened });
    assert.deepEqual(config.get('codex.fast_mode', 'global').values, {
      codex: { fast_mode: true },
    });
    assert.deepEqual(config.get('defaults.model', 'global').values, {});
    assert.throws(
      () => config.snapshot({}, { requireQuality: false }),
      /defaults.model.*缺少必需/,
    );
    config.unset('global', 'codex');
    const again = createConfiguration({ globalDatabase: reopened });
    assert.deepEqual(again.get('codex', 'global').values, {});
  } finally {
    reopened.close();
  }
});

await test('对象逐项继承、数组替换、来源及 unset 恢复继承', (t) => {
  const { configuration } = environment(t);
  configuration.set('global', 'workspace.prepare', [
    ['pnpm', 'install'],
    ['pnpm', 'build'],
  ]);
  configuration.set('project', 'workspace.prepare', [
    ['pnpm', 'install', '--offline'],
  ]);
  configuration.set('project', 'codex', {
    fast_mode: true,
    turn_timeout_s: 600,
  });
  configuration.set('project', 'agents.planner', {
    thinking: 'high',
    subagents: { max_concurrent: 2 },
    writes: ['specs/example/'],
  });
  const snapshot = configuration.snapshot({}, { requireQuality: false });
  assert.equal(snapshot.values.codex.fast_mode, true);
  assert.equal(snapshot.values.codex.turn_timeout_s, 600);
  assert.equal(snapshot.values.codex.startup_timeout_s, 30);
  assert.equal(snapshot.values.agents.planner.model, 'gpt-6-astra');
  assert.equal(snapshot.values.agents.planner.thinking, 'high');
  assert.equal(snapshot.values.agents.planner.subagents.enabled, true);
  assert.equal(snapshot.values.agents.planner.subagents.max_concurrent, 2);
  assert.deepEqual(snapshot.values.workspace.prepare, [
    ['pnpm', 'install', '--offline'],
  ]);
  assert.equal(snapshot.sources['codex.fast_mode'], 'project');
  assert.equal(snapshot.sources['codex.startup_timeout_s'], 'global');
  assert.equal(
    snapshot.sources['agents.planner.subagents.max_concurrent'],
    'project',
  );
  assert.deepEqual(configuration.get('agents.planner', 'project').values, {
    agents: {
      planner: {
        thinking: 'high',
        subagents: { max_concurrent: 2 },
        writes: ['specs/example/'],
      },
    },
  });
  configuration.unset('project', 'agents.planner');
  configuration.unset('project', 'workspace.prepare');
  configuration.unset('project', 'codex.fast_mode');
  configuration.unset('project', 'codex.fast_mode');
  const inherited = configuration.snapshot({}, { requireQuality: false });
  assert.equal(inherited.values.agents.planner.thinking, 'xhigh');
  assert.equal(inherited.values.agents.planner.subagents.max_concurrent, 6);
  assert.deepEqual(inherited.values.workspace.prepare, [
    ['pnpm', 'install'],
    ['pnpm', 'build'],
  ]);
  assert.equal(inherited.values.codex.fast_mode, false);
  assert.equal(inherited.sources['codex.fast_mode'], 'global');
  assert.equal(inherited.values.codex.turn_timeout_s, 600);
});

await test('本次参数最高优先级、不写回，输入与后续写入均不能改变冻结快照', (t) => {
  const { configuration } = environment(t);
  quality(configuration);
  configuration.set('project', 'codex.fast_mode', true);
  const before = configuration.list('project');
  const parameters = {
    codex: { fast_mode: false },
    workspace: { prepare: [['pnpm', 'install']] },
  };
  const snapshot = configuration.snapshot(parameters);
  assert.equal(snapshot.values.codex.fast_mode, false);
  assert.equal(snapshot.sources['codex.fast_mode'], 'parameters');
  parameters.workspace.prepare[0]?.push('--offline');
  assert.deepEqual(snapshot.values.workspace.prepare, [['pnpm', 'install']]);
  assert.deepEqual(configuration.list('project'), before);
  configuration.set('global', 'codex.turn_timeout_s', 400);
  configuration.set('project', 'quality.checks.test.argv', [
    'pnpm',
    'test:updated',
  ]);
  assert.equal(snapshot.values.codex.turn_timeout_s, 2400);
  assert.deepEqual(snapshot.values.quality.checks.test?.argv, ['pnpm', 'test']);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.values.codex), true);
  assert.equal(
    Object.isFrozen(snapshot.values.quality.checks.test?.argv),
    true,
  );
  assert.equal(Reflect.set(snapshot.values.codex, 'fast_mode', true), false);
});

await test('类型、空值、未知项、路径与复杂值校验失败不写入半份配置', (t) => {
  const { configuration } = environment(t);
  const before = configuration.list('global');
  const invalid: readonly [string, unknown][] = [
    ['defaults.model', '  '],
    ['defaults.model', null],
    ['defaults.thinking', 'unknown'],
    ['codex.fast_mode', 'true'],
    ['codex.turn_timeout_s', 0],
    ['codex.turn_timeout_s', 1.5],
    ['codex', { fast_mode: true, typo: 3 }],
    ['codex', []],
    ['codex.auth', 'secret'],
    ['codex.approval_mode', 'never'],
    ['codex.command_network_access', true],
    ['workspace.prepare', [['pnpm'], []]],
    ['workspace.prepare', 'pnpm install'],
    ['quality.checks.test.argv', []],
    ['quality.checks.test.argv', ['', 'test']],
    ['quality.checks.test.argv', ['pnpm', 1]],
    ['quality.not_applicable.build', ''],
    ['agents.planner.writes', ['/outside/']],
    ['agents.planner.writes', ['specs/../src/']],
    ['agents.planner.subagents.max_concurrent', 7],
    ['agents.planner.subagents.role', 'bad.role'],
    ['defaults.subagents.enabled', true],
    ['agents.builder.subagents.enabled', true],
    ['agents.reviewer.subagents.enabled', true],
    ['quality.checks.__proto__.argv', ['echo']],
    ['unknown', 1],
  ];
  for (const [key, value] of invalid)
    assert.throws(
      () => configuration.set('global', key, value),
      ConfigurationError,
      key,
    );
  assert.deepEqual(configuration.list('global'), before);
  assert.throws(() => configuration.snapshot(null), ConfigurationError);
  assert.throws(
    () => configuration.unset('global', 'typo'),
    ConfigurationError,
  );
  assert.throws(() => configuration.get(''), ConfigurationError);
});

await test('质量占位、缺失与不适用合同，支持额外检查登记', (t) => {
  const { configuration } = environment(t);
  assert.throws(() => configuration.snapshot(), /占位命令/);
  quality(configuration);
  configuration.set('project', 'quality.checks.test.argv', [
    'pnpm',
    'test',
    'src/placeholder.test.ts',
  ]);
  assert.deepEqual(configuration.snapshot().values.quality.checks.test?.argv, [
    'pnpm',
    'test',
    'src/placeholder.test.ts',
  ]);
  assert.deepEqual(configuration.snapshot().values.quality.not_applicable, {});
  configuration.set('project', 'quality.checks.build.argv', [
    'echo',
    'PLACEHOLDER build',
  ]);
  configuration.set(
    'project',
    'quality.not_applicable.build',
    '该项目不产生编译产物',
  );
  assert.equal(
    configuration.snapshot().values.quality.not_applicable.build,
    '该项目不产生编译产物',
  );
  configuration.set('project', 'quality.not_applicable.test', 'skip');
  assert.throws(() => configuration.snapshot(), /test 为必跑/);
  configuration.unset('project', 'quality.not_applicable.test');
  configuration.set('project', 'quality.not_applicable.missing', 'not present');
  assert.throws(() => configuration.snapshot(), /必须引用已登记/);
  configuration.unset('project', 'quality.not_applicable.missing');
  configuration.unset('global', 'quality.checks.lint');
  assert.throws(
    () => configuration.snapshot(),
    /quality.checks.lint.*缺少必需/,
  );
  configuration.set('global', 'quality.checks.lint', {
    argv: ['pnpm', 'lint'],
    area: 'backend',
    operation: 'lint',
    timeout_seconds: 120,
  });
  configuration.set('project', 'quality.checks.integration_test', {
    argv: ['pnpm', 'test:integration'],
    area: 'backend',
    operation: 'build',
    timeout_seconds: 600,
  });
  assert.deepEqual(
    configuration.snapshot().values.quality.checks.integration_test?.argv,
    ['pnpm', 'test:integration'],
  );
});

await test('项目不能扩大写入、保护路径和委派授权；全局收紧后快照重新核查', (t) => {
  const { configuration } = environment(t);
  const denied: readonly [string, unknown][] = [
    ['agents.scout.writes', ['src/']],
    ['agents.reviewer.writes', null],
    ['agents.planner.writes', ['src/']],
    ['defaults.protected_files', []],
    ['agents.planner.subagents.max_concurrent', 6],
    ['agents.planner.subagents.config_file', '.codex/agents/untrusted.toml'],
    ['agents.planner.subagents.role', 'untrusted'],
  ];
  configuration.set('global', 'agents.planner.subagents.max_concurrent', 3);
  const before = configuration.list('project');
  for (const [key, value] of denied)
    assert.throws(
      () => configuration.set('project', key, value),
      /不能扩大/,
      key,
    );
  assert.deepEqual(configuration.list('project'), before);
  configuration.set('project', 'agents.planner.subagents.max_concurrent', 2);
  configuration.set('project', 'agents.planner.subagents.enabled', false);
  configuration.set('project', 'defaults.protected_files', [
    '.sofa/',
    '.codex/agents/',
    'secrets/',
  ]);
  configuration.set('project', 'agents.builder.writes', ['src/']);
  configuration.set('project', 'agents.planner.writes', ['specs/example/']);
  configuration.snapshot({}, { requireQuality: false });
  configuration.set('global', 'agents.builder.writes', []);
  assert.throws(
    () => configuration.snapshot({}, { requireQuality: false }),
    /agents.builder.writes.*不能扩大/,
  );
  // 参数收紧不能掩盖已经越权的项目配置。
  assert.throws(
    () =>
      configuration.snapshot(
        { agents: { builder: { writes: [] } } },
        { requireQuality: false },
      ),
    /agents.builder.writes.*不能扩大/,
  );
  configuration.set('global', 'agents.planner.writes', []);
  configuration.unset('project', 'agents.builder.writes');
  assert.throws(
    () => configuration.snapshot({}, { requireQuality: false }),
    /agents.planner.writes.*不能扩大/,
  );
  configuration.unset('project', 'agents.planner.writes');
  configuration.snapshot({}, { requireQuality: false });
  assert.throws(
    () =>
      configuration.snapshot(
        { agents: { scout: { writes: ['src/'] } } },
        { requireQuality: false },
      ),
    /不能扩大/,
  );
});

await test('禁用的调查委派不能由项目重新开启，通配授权采用可证明的收窄', (t) => {
  const { configuration } = environment(t);
  configuration.set('global', 'agents.scout.subagents.enabled', false);
  assert.throws(
    () => configuration.set('project', 'agents.scout.subagents.enabled', true),
    /不能扩大/,
  );
  configuration.set('project', 'agents.decomposer.writes', [
    'specs/*/spec.tickets/**',
  ]);
  assert.throws(
    () => configuration.set('project', 'agents.decomposer.writes', ['specs/']),
    /不能扩大/,
  );
  configuration.set('project', 'agents.decomposer.writes', []);
  assert.deepEqual(
    configuration.snapshot({}, { requireQuality: false }).values.agents
      .decomposer.writes,
    [],
  );
});

await test('读取持久化 JSON 时重新校验，拒绝损坏 JSON 与非叶记录', (t) => {
  const { global, configuration } = environment(t);
  global.db.run(
    sql`UPDATE configuration SET value = 'truee' WHERE key = 'codex.fast_mode'`,
  );
  assert.throws(() => configuration.list(), /JSON 损坏/);
  global.db.run(
    sql`UPDATE configuration SET value = '"true"' WHERE key = 'codex.fast_mode'`,
  );
  assert.throws(() => configuration.list(), /必须是布尔值/);
  global.db.run(
    sql`UPDATE configuration SET value = 'false' WHERE key = 'codex.fast_mode'`,
  );
  global.db.run(
    sql`INSERT INTO configuration (key, value) VALUES ('codex', '{}')`,
  );
  assert.throws(() => configuration.snapshot(), /叶字段/);
});

await test('对象写入失败时 SQLite 整体回滚，scope 和未提供项目库明确拒绝', (t) => {
  const { global, project, configuration } = environment(t);
  const before = configuration.list('global');
  global.db.run(
    sql.raw(
      `CREATE TRIGGER fail_config_write BEFORE INSERT ON configuration WHEN NEW.key = 'codex.turn_timeout_s' BEGIN SELECT RAISE(ABORT, '故障注入'); END`,
    ),
  );
  assert.throws(
    () =>
      configuration.set('global', 'codex', {
        fast_mode: true,
        turn_timeout_s: 500,
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error && error.cause instanceof Error);
      assert.match(error.cause.message, /故障注入/);
      return true;
    },
  );
  global.db.run(sql.raw('DROP TRIGGER fail_config_write'));
  assert.deepEqual(configuration.list('global'), before);
  assert.throws(
    () => createConfiguration({ globalDatabase: project }),
    TypeError,
  );
  assert.throws(
    () =>
      createConfiguration({ globalDatabase: global, projectDatabase: global }),
    TypeError,
  );
  const globalOnly = createConfiguration({ globalDatabase: global });
  assert.throws(
    () => globalOnly.set('project', 'codex.fast_mode', true),
    /未提供项目/,
  );
});

await test('首次配置保存失败整体回滚，修复后重试一次且不重置后续修改', (t) => {
  const { directory } = environment(t);
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'initialize-failure.db'),
  });
  try {
    database.db.run(
      sql.raw(
        `CREATE TRIGGER fail_initialization BEFORE INSERT ON configuration_initialization BEGIN SELECT RAISE(ABORT, '初始化故障'); END`,
      ),
    );
    assert.throws(() => createConfiguration({ globalDatabase: database }));
    assert.deepEqual(database.db.all(sql`SELECT * FROM configuration`), []);
    assert.deepEqual(
      database.db.all(sql`SELECT * FROM configuration_initialization`),
      [],
    );
    database.db.run(sql.raw('DROP TRIGGER fail_initialization'));
    const configuration = createConfiguration({ globalDatabase: database });
    configuration.set('global', 'codex.fast_mode', true);
    const again = createConfiguration({ globalDatabase: database });
    assert.equal(
      again.snapshot({}, { requireQuality: false }).values.codex.fast_mode,
      true,
    );
  } finally {
    database.close();
  }
});
