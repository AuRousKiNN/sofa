import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createConfiguration,
  validateQualityConfiguration,
} from '../src/modules/configuration/index.js';
import {
  createProcessScope,
  listProcessRecords,
} from '../src/modules/processes/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import {
  createChecks,
  listCheckRecords,
  getCheckRecord,
  CheckOperationError,
} from '../src/modules/checks/index.js';
import type { CheckContext } from '../src/modules/checks/index.js';
import type {
  QualityConfiguration,
  QualityCheckConfiguration,
} from '../src/workflow-contract.js';

function environment(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-checks-')));
  const workspacePath = join(directory, '执行工作区 with spaces');
  mkdirSync(workspacePath);
  const database = openDatabase({
    scope: 'global',
    path: join(directory, 'global.db'),
  });
  const scope = createProcessScope({
    database,
    runId: '检查运行',
    graceMs: 30,
  });
  const config = createConfiguration({ globalDatabase: database });
  const initial = config.snapshot({}, { requireQuality: false }).values.quality;
  const test = {
    ...initial.checks.test,
    area: 'backend' as const,
    operation: 'build' as const,
    argv: [process.execPath, '-e', "console.log('真实检查成功');"],
    timeout_seconds: 2,
  };
  const quality: QualityConfiguration = {
    checks: { ...initial.checks, test },
    not_applicable: {
      lint: '没有静态风格规则',
      typecheck: '没有类型源码',
      build: '没有编译产物',
    },
  };
  const checks = createChecks({
    database,
    processes: scope,
    validateConfiguration: validateQualityConfiguration,
  });
  const context: CheckContext = {
    configuration: quality,
    workspacePath,
    dataPath: join(directory, 'data'),
    workspaceAccess: 'write',
    signal: new AbortController().signal,
    onRecord: () => {},
  };
  t.after(async () => {
    const closed = await scope.close({ force: true });
    database.close();
    rmSync(directory, { recursive: true, force: true });
    assert.equal(closed.childrenExited, true);
  });
  return {
    directory,
    workspacePath,
    database,
    scope,
    quality,
    checks,
    context,
  };
}

await test('3.2 checks 执行必跑 test 和额外适用检查，保存完整字节日志、实际退出码及耗时', async (t) => {
  const env = environment(t);
  const source =
    "process.stdout.write(Buffer.from([0xe4,0xb8])); process.stdout.write(Buffer.from([0xad])); console.log(process.cwd()); console.log('x'.repeat(200000)); console.error('标准错误内容'); require('node:fs').writeFileSync('检查现场', '保留');";
  const configuration: QualityConfiguration = {
    checks: {
      ...env.quality.checks,
      test: {
        ...env.quality.checks.test,
        area: 'backend',
        operation: 'build',
        argv: [process.execPath, '-e', source],
        timeout_seconds: 2,
      },
      extra: {
        argv: [process.execPath, '-e', "console.log('额外登记成功')"],
        area: 'frontend',
        operation: 'lint',
        timeout_seconds: 2,
      },
    },
    not_applicable: env.quality.not_applicable,
  };
  const result = await env.checks.run({ ...env.context, configuration }, [
    'extra',
    'test',
    'extra',
  ]);
  assert.equal(result.passed, true);
  assert.deepEqual(
    result.checks.map((check) => check.name),
    ['test', 'extra'],
  );
  assert.equal(result.checks[0]?.exitCode, 0);
  const records = listCheckRecords(env.database, env.scope.host.runId);
  assert.equal(records.length, 2);
  const record = records[0];
  assert.ok(record);
  assert.equal(record.status, 'passed');
  assert.equal(record.logsComplete, true);
  assert.equal(record.cwd, env.workspacePath);
  assert.equal(record.hostProcessId, env.scope.host.id);
  assert.deepEqual(record.argv, configuration.checks.test?.argv);
  assert.ok(record.durationSeconds !== null && record.durationSeconds > 0);
  assert.ok(record.startedAt <= (record.endedAt ?? ''));
  assert.equal(
    readFileSync(record.stdoutPath, 'utf8'),
    '中' + env.workspacePath + '\n' + 'x'.repeat(200000) + '\n',
  );
  assert.equal(readFileSync(record.stderrPath, 'utf8'), '标准错误内容\n');
  assert.ok(result.checks[0].outputTail.length <= 4000);
  assert.ok(result.checks[0].outputTail.endsWith('标准错误内容\n'));
  assert.equal(
    readFileSync(join(env.workspacePath, '检查现场'), 'utf8'),
    '保留',
  );
  const processes = listProcessRecords(env.database, env.scope.host.runId);
  assert.equal(
    processes.find((row) => row.id === record.processRecordId)?.exitCode,
    0,
  );
  assert.deepEqual(getCheckRecord(env.database, record.id), record);
  assert.equal(getCheckRecord(env.database, -1), undefined);
});

await test('3.2 配置、占位、不适用和未登记选择在执行前拒绝，不能绕过必跑项', async (t) => {
  const env = environment(t);
  const { checks, not_applicable } = env.quality;
  const missingTest = { ...checks };
  delete missingTest.test;
  const cases: readonly [string, unknown, readonly string[] | undefined][] = [
    ['缺失 test', { checks: missingTest, not_applicable }, undefined],
    [
      '排除 test',
      { checks, not_applicable: { ...not_applicable, test: '不能排除' } },
      undefined,
    ],
    [
      '空理由',
      { checks, not_applicable: { ...not_applicable, build: ' ' } },
      undefined,
    ],
    [
      '不适用名称未登记',
      { checks, not_applicable: { ...not_applicable, missing: '理由' } },
      undefined,
    ],
    [
      '占位 test',
      {
        checks: {
          ...checks,
          test: { ...checks.test, argv: ['echo', 'PLACEHOLDER test'] },
        },
        not_applicable,
      },
      undefined,
    ],
    [
      '适用其他检查占位',
      { checks, not_applicable: { build: '没有产物', typecheck: '没有类型' } },
      undefined,
    ],
    [
      '结构错误',
      {
        checks: { ...checks, test: { ...checks.test, argv: 'node' } },
        not_applicable,
      },
      undefined,
    ],
    [
      '超时溢出',
      {
        checks: {
          ...checks,
          test: { ...checks.test, timeout_seconds: 2_147_484 },
        },
        not_applicable,
      },
      undefined,
    ],
    ['未登记名称', env.quality, ['test', 'free-text-command']],
    ['空选择', env.quality, []],
    ['缺少 test 选择', env.quality, ['lint']],
    ['不能执行不适用项', env.quality, ['test', 'build']],
  ];
  for (const [label, quality, names] of cases) {
    await assert.rejects(
      async () => {
        // 外部数据仍从共同校验入口进入。
        const validated = validateQualityConfiguration(quality);
        await env.checks.run(
          { ...env.context, configuration: validated },
          names,
        );
      },
      () => true,
      label,
    );
  }
  const extra = {
    argv: [process.execPath, '-e', 'process.exit(0)'],
    area: 'backend' as const,
    operation: 'build' as const,
    timeout_seconds: 2,
  };
  await assert.rejects(
    env.checks.run(
      {
        ...env.context,
        configuration: { checks: { ...checks, extra }, not_applicable },
      },
      ['test'],
    ),
    /不能排除必跑检查：extra/,
  );
  assert.deepEqual(listCheckRecords(env.database, env.scope.host.runId), []);
  assert.equal(
    listProcessRecords(env.database, env.scope.host.runId).length,
    1,
  );
  assert.equal(existsSync(env.context.dataPath), false);
});

await test('3.2 非零退出及启动失败是业务结果，保留真实 stdout/stderr 和独立启动起因', async (t) => {
  for (const [label, argv, status, code] of [
    [
      '非零',
      [
        process.execPath,
        '-e',
        "console.log('失败输出'); console.error('失败错误'); process.exit(7)",
      ],
      'failed',
      7,
    ],
    ['启动失败', ['/sofa-missing-executable-3.2'], 'not-started', null],
  ] as const)
    await t.test(label, async (t) => {
      const env = environment(t);
      const test = env.quality.checks.test;
      assert.ok(test);
      const result = await env.checks.run({
        ...env.context,
        configuration: {
          ...env.quality,
          checks: { ...env.quality.checks, test: { ...test, argv } },
        },
      });
      assert.equal(result.passed, false);
      assert.equal(result.checks[0]?.status, status);
      assert.equal(result.checks[0]?.exitCode, code);
      const record = listCheckRecords(env.database, env.scope.host.runId)[0];
      assert.ok(record);
      assert.equal(record.status, status);
      assert.equal(record.logsComplete, true);
      assert.equal(record.exitCode, code);
      if (code === 7) {
        assert.equal(readFileSync(record.stdoutPath, 'utf8'), '失败输出\n');
        assert.equal(readFileSync(record.stderrPath, 'utf8'), '失败错误\n');
      } else {
        assert.equal(record.processRecordId, null);
        assert.match(JSON.stringify(record.error), /ENOENT/);
        assert.equal(readFileSync(record.stderrPath, 'utf8'), '');
      }
    });
});

await test('3.2 超时与取消保存真实退出信号，停止命令并保留此前输出', async (t) => {
  for (const cancel of [false, true])
    await t.test(cancel ? '取消' : '超时', async (t) => {
      const env = environment(t);
      const marker = join(env.directory, '已启动');
      const controller = new AbortController();
      const original = env.quality.checks.test;
      assert.ok(original);
      const configuration = {
        ...env.quality,
        checks: {
          ...env.quality.checks,
          test: {
            ...original,
            timeout_seconds: 1,
            argv: [
              process.execPath,
              '-e',
              `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); console.log('中断前输出'); console.error('中断前错误'); setInterval(()=>{}, 1000);`,
            ],
          },
        },
      };
      const running = env.checks.run({
        ...env.context,
        configuration,
        signal: controller.signal,
      });
      const deadline = setTimeout(
        () => controller.abort(new Error('测试上限')),
        5000,
      );
      try {
        if (cancel) {
          while (!existsSync(marker) && !controller.signal.aborted)
            await new Promise((resolve) => setTimeout(resolve, 10));
          assert.ok(existsSync(marker));
          controller.abort(new Error('主动取消'));
        }
        const result = await running;
        assert.equal(result.passed, false);
        assert.equal(
          result.checks[0]?.status,
          cancel ? 'cancelled' : 'timed-out',
        );
        assert.equal(result.checks[0]?.exitCode, null);
        assert.equal(result.checks[0]?.signal, 'SIGTERM');
        const record = listCheckRecords(env.database, env.scope.host.runId)[0];
        assert.ok(record);
        assert.equal(readFileSync(record.stdoutPath, 'utf8'), '中断前输出\n');
        assert.equal(readFileSync(record.stderrPath, 'utf8'), '中断前错误\n');
        assert.match(
          JSON.stringify(record.processResult),
          cancel ? /aborted/ : /timeout/,
        );
      } finally {
        clearTimeout(deadline);
        controller.abort();
        await running;
      }
    });
});

await test('3.2 只读及已取消上下文均拒绝启动检查', async (t) => {
  const env = environment(t);
  await assert.rejects(
    env.checks.run({ ...env.context, workspaceAccess: 'read' }),
    /只读/,
  );
  const controller = new AbortController();
  controller.abort(new Error('提前取消'));
  await assert.rejects(
    env.checks.run({ ...env.context, signal: controller.signal }),
    /提前取消/,
  );
  assert.deepEqual(listCheckRecords(env.database, env.scope.host.runId), []);
  assert.equal(
    listProcessRecords(env.database, env.scope.host.runId).length,
    1,
  );
});

await test('3.2 初次记录或关联失败整体回滚且不执行命令', async (t) => {
  const env = environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER reject_check BEFORE INSERT ON quality_checks BEGIN SELECT RAISE(ABORT, '检查登记失败'); END`,
  );
  await assert.rejects(env.checks.run(env.context), CheckOperationError);
  assert.deepEqual(listCheckRecords(env.database, env.scope.host.runId), []);
  env.database.db.run(sql`DROP TRIGGER reject_check`);
  await assert.rejects(
    env.checks.run({
      ...env.context,
      onRecord: () => {
        throw new Error('阶段关联失败');
      },
    }),
    CheckOperationError,
  );
  assert.deepEqual(listCheckRecords(env.database, env.scope.host.runId), []);
  assert.equal(
    listProcessRecords(env.database, env.scope.host.runId).length,
    1,
  );
});

await test('3.2 日志失败保存不完整事实；结果持久化失败保留命令起因、日志和独立收尾错误', async (t) => {
  await t.test('日志无法创建', async (t) => {
    const env = environment(t);
    mkdirSync(env.context.dataPath);
    writeFileSync(join(env.context.dataPath, 'logs'), '路径被文件占用');
    await assert.rejects(env.checks.run(env.context), CheckOperationError);
    const record = listCheckRecords(env.database, env.scope.host.runId)[0];
    assert.ok(record);
    assert.equal(record.status, 'evidence-failed');
    assert.equal(record.logsComplete, false);
    assert.equal(record.processRecordId, null);
    assert.match(JSON.stringify(record.error), /EEXIST|ENOTDIR/);
    assert.equal(
      listProcessRecords(env.database, env.scope.host.runId).length,
      1,
    );
  });
  await t.test('执行后数据库写入失败', async (t) => {
    const env = environment(t);
    env.database.db.run(
      sql`CREATE TRIGGER reject_check_result BEFORE UPDATE ON quality_checks BEGIN SELECT RAISE(ABORT, '检查结果保存失败'); END`,
    );
    const original = env.quality.checks.test;
    assert.ok(original);
    await assert.rejects(
      env.checks.run({
        ...env.context,
        configuration: {
          ...env.quality,
          checks: {
            ...env.quality.checks,
            test: {
              ...original,
              argv: [
                process.execPath,
                '-e',
                "console.log('事实保留'); process.exit(8)",
              ],
            },
          },
        },
      }),
      (error) => {
        assert.ok(error instanceof CheckOperationError);
        assert.match(String(error.cause), /退出码 8/);
        assert.match(
          JSON.stringify(
            error.cleanupErrors.map((error) =>
              error instanceof Error ? String(error.cause) : String(error),
            ),
          ),
          /检查结果保存失败/,
        );
        return true;
      },
    );
    const record = listCheckRecords(env.database, env.scope.host.runId)[0];
    assert.ok(record);
    assert.equal(record.status, 'running');
    assert.equal(record.logsComplete, false);
    assert.equal(readFileSync(record.stdoutPath, 'utf8'), '事实保留\n');
    assert.equal(
      listProcessRecords(env.database, env.scope.host.runId).at(-1)?.exitCode,
      8,
    );
  });
});

await test('3.2 全部适用的基础检查必跑，非零结果仍收集后续检查且本次配置固定', async (t) => {
  const env = environment(t);
  const names = ['build', 'lint', 'typecheck', 'test'];
  const extraArgs = [process.execPath, '-e', "console.log('额外原配置')"];
  const entries: [string, QualityCheckConfiguration][] = names.map((name) => [
    name,
    {
      argv: [
        process.execPath,
        '-e',
        `console.log('${name}'); process.exit(${name === 'test' ? 4 : 0})`,
      ],
      area: 'backend',
      operation: 'build',
      timeout_seconds: 2,
    },
  ]);
  entries.push([
    'extra',
    {
      argv: extraArgs,
      area: 'backend',
      operation: 'build',
      timeout_seconds: 2,
    },
  ]);
  const quality: QualityConfiguration = {
    checks: Object.fromEntries(entries),
    not_applicable: {},
  };
  await assert.rejects(
    env.checks.run({ ...env.context, configuration: quality }, [
      'test',
      'extra',
    ]),
    /不能排除必跑检查/,
  );
  const result = await env.checks.run({
    ...env.context,
    configuration: quality,
    onRecord: () => {
      extraArgs[2] = "console.log('不得使用后续修改')";
    },
  });
  assert.equal(result.passed, false);
  assert.equal(result.checks.length, 5);
  assert.equal(result.checks[0]?.name, 'test');
  assert.deepEqual(
    result.checks.map((check) => check.status),
    ['failed', 'passed', 'passed', 'passed', 'passed'],
  );
  assert.equal(
    readFileSync(result.checks.at(-1)?.stdoutPath ?? '', 'utf8'),
    '额外原配置\n',
  );
});

await test('3.2 命令已启动后进程登记失败仍保存实际日志和收尾证据，不返回普通成功', async (t) => {
  const env = environment(t);
  env.database.db.run(
    sql`CREATE TRIGGER fail_process_registration BEFORE INSERT ON processes WHEN NEW.kind = 'quality:test' BEGIN SELECT RAISE(ABORT, '实际启动后进程登记失败'); END`,
  );
  await assert.rejects(env.checks.run(env.context), (error) => {
    assert.ok(error instanceof CheckOperationError);
    assert.match(
      String(error.cause instanceof Error ? error.cause.cause : error.cause),
      /实际启动后进程登记失败/,
    );
    return true;
  });
  const record = listCheckRecords(env.database, env.scope.host.runId)[0];
  assert.ok(record);
  assert.equal(record.status, 'evidence-failed');
  assert.equal(record.processRecordId, null);
  assert.ok(record.processResult !== null);
  assert.match(JSON.stringify(record.error), /实际启动后进程登记失败/);
  assert.ok(existsSync(record.stdoutPath));
  assert.ok(existsSync(record.stderrPath));
});
